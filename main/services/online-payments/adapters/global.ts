import { fromMinorUnits, toMinorUnits } from '../money';
import type { CheckoutRequest, PaymentProvider, PaymentStatus } from '../types';
import {
  type AdapterConfig,
  callJson,
  capabilitiesFor,
  hmac,
  header,
  jsonHeaders,
  requireFresh,
  requireSignature,
  safeEqual,
  unixSeconds,
} from './shared';

const clock = (cfg: AdapterConfig) => (cfg.now ?? Date.now)();

export function stripeProvider(cfg: AdapterConfig): PaymentProvider {
  const base = cfg.baseUrl ?? 'https://api.stripe.com';
  const auth = { Authorization: `Bearer ${cfg.secretKey}` };
  const form = { ...auth, 'Content-Type': 'application/x-www-form-urlencoded' };
  return {
    id: 'stripe',
    capabilities: capabilitiesFor('stripe'),
    async createCheckout(input: CheckoutRequest) {
      const body = new URLSearchParams({
        mode: 'payment',
        'line_items[0][quantity]': '1',
        'line_items[0][price_data][currency]': input.currency.toLowerCase(),
        'line_items[0][price_data][unit_amount]': input.amountMinor,
        'line_items[0][price_data][product_data][name]': input.description,
        success_url: input.returnUrl,
        cancel_url: input.cancelUrl,
        client_reference_id: input.reference,
        expires_at: String(unixSeconds(input.expiresAt)),
      });
      for (const [key, value] of Object.entries(input.metadata))
        body.set(`metadata[${key}]`, value);
      const session = await callJson(cfg, `${base}/v1/checkout/sessions`, {
        method: 'POST',
        headers: { ...form, 'Idempotency-Key': input.reference },
        body: body.toString(),
      });
      return { url: session.url as string, providerReference: session.id as string };
    },
    async verifyWebhook(rawBody, headers) {
      const parts = header(headers, 'stripe-signature')
        .split(',')
        .map((part) => part.split('='));
      const timestamp = parts.find(([key]) => key === 't')?.[1] ?? '';
      const expected = hmac(
        'sha256',
        cfg.webhookSecret,
        `${timestamp}.${rawBody.toString('utf8')}`,
      );
      requireSignature(
        parts.some(([key, value]) => key === 'v1' && safeEqual(value ?? '', expected)),
      );
      requireFresh(Number(timestamp), clock(cfg));
      const event = JSON.parse(rawBody.toString('utf8'));
      if (!String(event.type).startsWith('checkout.session.')) throw new Error('unsupported_event');
      return { eventId: event.id as string, reference: event.data.object.id as string };
    },
    async fetchStatus(reference): Promise<PaymentStatus> {
      const session = await callJson(
        cfg,
        `${base}/v1/checkout/sessions/${encodeURIComponent(reference)}`,
        { headers: auth },
      );
      const state =
        session.payment_status === 'paid'
          ? 'succeeded'
          : session.status === 'expired'
            ? 'expired'
            : 'pending';
      return {
        reference,
        state,
        amountMinor: String(session.amount_total),
        currency: String(session.currency).toUpperCase(),
      };
    },
    async refund(reference, amountMinor) {
      const session = await callJson(
        cfg,
        `${base}/v1/checkout/sessions/${encodeURIComponent(reference)}`,
        { headers: auth },
      );
      const body = new URLSearchParams({ payment_intent: session.payment_intent as string });
      if (amountMinor) body.set('amount', amountMinor);
      const refund = await callJson(cfg, `${base}/v1/refunds`, {
        method: 'POST',
        headers: { ...form, 'Idempotency-Key': `refund-${reference}-${amountMinor ?? 'full'}` },
        body: body.toString(),
      });
      return { refundReference: refund.id as string };
    },
  };
}

/** `secretKey` is `<client id>:<client secret>`; `webhookSecret` is the webhook id. */
export function paypalProvider(cfg: AdapterConfig): PaymentProvider {
  const base = cfg.baseUrl ?? 'https://api-m.paypal.com';
  const token = async () => {
    const result = await callJson(cfg, `${base}/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(cfg.secretKey).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });
    return jsonHeaders(`Bearer ${result.access_token}`);
  };
  const order = async (id: string) => {
    const headers = await token();
    let current = await callJson(cfg, `${base}/v2/checkout/orders/${encodeURIComponent(id)}`, {
      headers,
    });
    if (current.status === 'APPROVED') {
      current = await callJson(
        cfg,
        `${base}/v2/checkout/orders/${encodeURIComponent(id)}/capture`,
        {
          method: 'POST',
          headers: { ...headers, 'PayPal-Request-Id': `capture-${id}` },
          body: '{}',
        },
      );
    }
    return current;
  };
  return {
    id: 'paypal',
    capabilities: capabilitiesFor('paypal'),
    async createCheckout(input) {
      const created = await callJson(cfg, `${base}/v2/checkout/orders`, {
        method: 'POST',
        headers: { ...(await token()), 'PayPal-Request-Id': input.reference },
        body: JSON.stringify({
          intent: 'CAPTURE',
          purchase_units: [
            {
              custom_id: input.reference,
              description: input.description,
              amount: {
                currency_code: input.currency,
                value: fromMinorUnits(input.amountMinor, input.currency),
              },
            },
          ],
          payment_source: {
            paypal: {
              experience_context: {
                return_url: input.returnUrl,
                cancel_url: input.cancelUrl,
                user_action: 'PAY_NOW',
              },
            },
          },
        }),
      });
      const link = (created.links as { rel: string; href: string }[]).find(
        (entry) => entry.rel === 'payer-action',
      );
      if (!link) throw new Error('missing_checkout_link');
      return { url: link.href, providerReference: created.id as string };
    },
    async verifyWebhook(rawBody, headers) {
      requireFresh(Date.parse(header(headers, 'paypal-transmission-time')) / 1000, clock(cfg));
      const verdict = await callJson(cfg, `${base}/v1/notifications/verify-webhook-signature`, {
        method: 'POST',
        headers: await token(),
        body: JSON.stringify({
          auth_algo: header(headers, 'paypal-auth-algo'),
          cert_url: header(headers, 'paypal-cert-url'),
          transmission_id: header(headers, 'paypal-transmission-id'),
          transmission_sig: header(headers, 'paypal-transmission-sig'),
          transmission_time: header(headers, 'paypal-transmission-time'),
          webhook_id: cfg.webhookSecret,
          webhook_event: JSON.parse(rawBody.toString('utf8')),
        }),
      });
      requireSignature(verdict.verification_status === 'SUCCESS');
      const event = JSON.parse(rawBody.toString('utf8'));
      const orderId =
        event.resource?.supplementary_data?.related_ids?.order_id ?? event.resource?.id;
      return { eventId: event.id as string, reference: orderId as string };
    },
    async fetchStatus(reference): Promise<PaymentStatus> {
      const current = await order(reference);
      const unit = current.purchase_units[0];
      const state =
        current.status === 'COMPLETED'
          ? 'succeeded'
          : current.status === 'VOIDED'
            ? 'failed'
            : 'pending';
      return {
        reference,
        state,
        amountMinor: toMinorUnits(unit.amount.value, unit.amount.currency_code),
        currency: unit.amount.currency_code,
      };
    },
    async refund(reference, amountMinor) {
      const current = await order(reference);
      const capture = current.purchase_units[0].payments.captures[0];
      const body = amountMinor
        ? {
            amount: {
              value: fromMinorUnits(amountMinor, capture.amount.currency_code),
              currency_code: capture.amount.currency_code,
            },
          }
        : {};
      const refund = await callJson(cfg, `${base}/v2/payments/captures/${capture.id}/refund`, {
        method: 'POST',
        headers: {
          ...(await token()),
          'PayPal-Request-Id': `refund-${reference}-${amountMinor ?? 'full'}`,
        },
        body: JSON.stringify(body),
      });
      return { refundReference: refund.id as string };
    },
  };
}

/** Pay by Link. `webhookSecret` is the HMAC key in hex; requires `merchantAccount`. */
export function adyenProvider(cfg: AdapterConfig): PaymentProvider {
  const base = cfg.baseUrl ?? 'https://checkout-test.adyen.com';
  const headers = { 'X-API-Key': cfg.secretKey, 'Content-Type': 'application/json' };
  const escape = (value: unknown) =>
    String(value ?? '')
      .replace(/\\/g, '\\\\')
      .replace(/:/g, '\\:');
  const link = (id: string) =>
    callJson(cfg, `${base}/v70/paymentLinks/${encodeURIComponent(id)}`, { headers });
  return {
    id: 'adyen',
    capabilities: () => ({ ...capabilitiesFor('adyen')(), refunds: false, partialRefunds: false }),
    async createCheckout(input) {
      const created = await callJson(cfg, `${base}/v70/paymentLinks`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          reference: input.reference,
          merchantAccount: cfg.merchantAccount,
          amount: { value: Number(input.amountMinor), currency: input.currency },
          description: input.description,
          returnUrl: input.returnUrl,
          expiresAt: input.expiresAt,
        }),
      });
      return { url: created.url as string, providerReference: created.id as string };
    },
    async verifyWebhook(rawBody, incoming) {
      void incoming;
      const item = JSON.parse(rawBody.toString('utf8')).notificationItems?.[0]
        ?.NotificationRequestItem;
      if (!item) throw new Error('invalid_event');
      const signed = [
        item.pspReference,
        item.originalReference,
        item.merchantAccountCode,
        item.merchantReference,
        item.amount?.value,
        item.amount?.currency,
        item.eventCode,
        item.success,
      ]
        .map(escape)
        .join(':');
      const expected = hmac('sha256', Buffer.from(cfg.webhookSecret, 'hex'), signed, 'base64');
      requireSignature(safeEqual(String(item.additionalData?.hmacSignature ?? ''), expected));
      return {
        eventId: `${item.pspReference}:${item.eventCode}`,
        reference: item.merchantReference as string,
      };
    },
    async fetchStatus(reference): Promise<PaymentStatus> {
      const current = await link(reference);
      const state =
        current.status === 'paid' || current.status === 'completed'
          ? 'succeeded'
          : current.status === 'expired'
            ? 'expired'
            : 'pending';
      return {
        reference,
        state,
        amountMinor: String(current.amount.value),
        currency: current.amount.currency,
      };
    },
    async refund() {
      throw new Error('refund_requires_psp_reference');
    },
  };
}

/** Payment link; the reference is the order id. Requires `locationId` and `notificationUrl`. */
export function squareProvider(cfg: AdapterConfig): PaymentProvider {
  const base = cfg.baseUrl ?? 'https://connect.squareup.com';
  const headers = { ...jsonHeaders(`Bearer ${cfg.secretKey}`), 'Square-Version': '2024-10-17' };
  const order = async (id: string) =>
    (await callJson(cfg, `${base}/v2/orders/${encodeURIComponent(id)}`, { headers })).order;
  return {
    id: 'square',
    capabilities: capabilitiesFor('square'),
    async createCheckout(input) {
      const created = await callJson(cfg, `${base}/v2/online-checkout/payment-links`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          idempotency_key: input.reference,
          quick_pay: {
            name: input.description,
            location_id: cfg.locationId,
            price_money: { amount: Number(input.amountMinor), currency: input.currency },
          },
          checkout_options: { redirect_url: input.returnUrl },
        }),
      });
      return {
        url: created.payment_link.url as string,
        providerReference: created.payment_link.order_id as string,
      };
    },
    async verifyWebhook(rawBody, incoming) {
      const expected = hmac(
        'sha256',
        cfg.webhookSecret,
        `${cfg.notificationUrl ?? ''}${rawBody.toString('utf8')}`,
        'base64',
      );
      requireSignature(safeEqual(header(incoming, 'x-square-hmacsha256-signature'), expected));
      const event = JSON.parse(rawBody.toString('utf8'));
      const object = event.data?.object ?? {};
      const orderId = object.payment?.order_id ?? object.order_updated?.order_id;
      if (!orderId) throw new Error('unsupported_event');
      return {
        eventId: event.event_id as string,
        reference: orderId as string,
        occurredAt: event.created_at,
      };
    },
    async fetchStatus(reference): Promise<PaymentStatus> {
      const current = await order(reference);
      const state =
        current.state === 'COMPLETED'
          ? 'succeeded'
          : current.state === 'CANCELED'
            ? 'failed'
            : 'pending';
      return {
        reference,
        state,
        amountMinor: String(current.total_money.amount),
        currency: current.total_money.currency,
      };
    },
    async refund(reference, amountMinor) {
      const current = await order(reference);
      const tender = current.tenders?.[0];
      if (!tender) throw new Error('not_paid');
      const refund = await callJson(cfg, `${base}/v2/refunds`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          idempotency_key: `refund-${reference}-${amountMinor ?? 'full'}`,
          payment_id: tender.id,
          amount_money: {
            amount: Number(amountMinor ?? current.total_money.amount),
            currency: current.total_money.currency,
          },
        }),
      });
      return { refundReference: refund.refund.id as string };
    },
  };
}

/** Hosted Payments Page. Requires `processingChannelId`. The webhook secret is the Cko-Signature key. */
export function checkoutComProvider(cfg: AdapterConfig): PaymentProvider {
  const base = cfg.baseUrl ?? 'https://api.sandbox.checkout.com';
  const headers = jsonHeaders(`Bearer ${cfg.secretKey}`);
  const page = (id: string) =>
    callJson(cfg, `${base}/hosted-payments/${encodeURIComponent(id)}`, { headers });
  return {
    id: 'checkout-com',
    capabilities: capabilitiesFor('checkout-com'),
    async createCheckout(input) {
      const created = await callJson(cfg, `${base}/hosted-payments`, {
        method: 'POST',
        headers: { ...headers, 'Cko-Idempotency-Key': input.reference },
        body: JSON.stringify({
          amount: Number(input.amountMinor),
          currency: input.currency,
          reference: input.reference,
          description: input.description,
          processing_channel_id: cfg.processingChannelId,
          success_url: input.returnUrl,
          cancel_url: input.cancelUrl,
          failure_url: input.cancelUrl,
          billing: { address: { country: input.metadata.country ?? 'GB' } },
        }),
      });
      return {
        url: created._links.redirect.href as string,
        providerReference: created.id as string,
      };
    },
    async verifyWebhook(rawBody, incoming) {
      requireSignature(
        safeEqual(header(incoming, 'cko-signature'), hmac('sha256', cfg.webhookSecret, rawBody)),
      );
      const event = JSON.parse(rawBody.toString('utf8'));
      const reference = event.data?.reference;
      if (!reference) throw new Error('unsupported_event');
      return {
        eventId: event.id as string,
        reference: reference as string,
        occurredAt: event.created_on,
      };
    },
    async fetchStatus(reference): Promise<PaymentStatus> {
      const current = await page(reference);
      if (!current.payment_id)
        return { reference, state: 'pending', amountMinor: '0', currency: '' };
      const payment = await callJson(
        cfg,
        `${base}/payments/${encodeURIComponent(current.payment_id)}`,
        { headers },
      );
      const state =
        payment.status === 'Captured'
          ? 'succeeded'
          : ['Declined', 'Canceled', 'Voided'].includes(payment.status)
            ? 'failed'
            : 'pending';
      return { reference, state, amountMinor: String(payment.amount), currency: payment.currency };
    },
    async refund(reference, amountMinor) {
      const current = await page(reference);
      if (!current.payment_id) throw new Error('not_paid');
      const refund = await callJson(
        cfg,
        `${base}/payments/${encodeURIComponent(current.payment_id)}/refunds`,
        {
          method: 'POST',
          headers: {
            ...headers,
            'Cko-Idempotency-Key': `refund-${reference}-${amountMinor ?? 'full'}`,
          },
          body: JSON.stringify(amountMinor ? { amount: Number(amountMinor) } : {}),
        },
      );
      return { refundReference: (refund.action_id ?? refund.reference) as string };
    },
  };
}
