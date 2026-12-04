import { fromMinorUnits, toMinorUnits } from '../money';
import type { PaymentProvider, PaymentStatus } from '../types';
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

/** Webhook is an id-only ping: the adapter confirms the payment exists at the provider. */
export function mollieProvider(cfg: AdapterConfig): PaymentProvider {
  const base = cfg.baseUrl ?? 'https://api.mollie.com';
  const headers = jsonHeaders(`Bearer ${cfg.secretKey}`);
  const payment = (id: string) =>
    callJson(cfg, `${base}/v2/payments/${encodeURIComponent(id)}`, { headers });
  return {
    id: 'mollie',
    capabilities: capabilitiesFor('mollie'),
    async createCheckout(input) {
      const created = await callJson(cfg, `${base}/v2/payments`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          amount: {
            currency: input.currency,
            value: fromMinorUnits(input.amountMinor, input.currency),
          },
          description: input.description,
          redirectUrl: input.returnUrl,
          cancelUrl: input.cancelUrl,
          webhookUrl: cfg.webhookUrl,
          expiresAt: input.expiresAt.slice(0, 10),
          metadata: { reference: input.reference },
        }),
      });
      return {
        url: created._links.checkout.href as string,
        providerReference: created.id as string,
      };
    },
    async verifyWebhook(rawBody) {
      const id = new URLSearchParams(rawBody.toString('utf8')).get('id') ?? '';
      if (!/^tr_[A-Za-z0-9]+$/.test(id)) throw new Error('invalid_event');
      const current = await payment(id);
      return { eventId: `${id}:${current.status}`, reference: id };
    },
    async fetchStatus(reference): Promise<PaymentStatus> {
      const current = await payment(reference);
      const state =
        current.status === 'paid'
          ? 'succeeded'
          : current.status === 'expired'
            ? 'expired'
            : ['failed', 'canceled'].includes(current.status)
              ? 'failed'
              : 'pending';
      return {
        reference,
        state,
        amountMinor: toMinorUnits(current.amount.value, current.amount.currency),
        currency: current.amount.currency,
      };
    },
    async refund(reference, amountMinor) {
      const current = await payment(reference);
      const refund = await callJson(
        cfg,
        `${base}/v2/payments/${encodeURIComponent(reference)}/refunds`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            amount: {
              currency: current.amount.currency,
              value: amountMinor
                ? fromMinorUnits(amountMinor, current.amount.currency)
                : current.amount.value,
            },
          }),
        },
      );
      return { refundReference: refund.id as string };
    },
  };
}

/** Payment Links. `secretKey` is `<key id>:<key secret>`. */
export function razorpayProvider(cfg: AdapterConfig): PaymentProvider {
  const base = cfg.baseUrl ?? 'https://api.razorpay.com';
  const headers = jsonHeaders(`Basic ${Buffer.from(cfg.secretKey).toString('base64')}`);
  const link = (id: string) =>
    callJson(cfg, `${base}/v1/payment_links/${encodeURIComponent(id)}`, { headers });
  return {
    id: 'razorpay',
    capabilities: capabilitiesFor('razorpay'),
    async createCheckout(input) {
      const created = await callJson(cfg, `${base}/v1/payment_links`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          amount: Number(input.amountMinor),
          currency: input.currency,
          reference_id: input.reference,
          description: input.description,
          expire_by: unixSeconds(input.expiresAt),
          callback_url: input.returnUrl,
          callback_method: 'get',
        }),
      });
      return { url: created.short_url as string, providerReference: created.id as string };
    },
    async verifyWebhook(rawBody, incoming) {
      requireSignature(
        safeEqual(
          header(incoming, 'x-razorpay-signature'),
          hmac('sha256', cfg.webhookSecret, rawBody),
        ),
      );
      const event = JSON.parse(rawBody.toString('utf8'));
      const id = event.payload?.payment_link?.entity?.id;
      if (!id) throw new Error('unsupported_event');
      return {
        eventId: header(incoming, 'x-razorpay-event-id') || `${event.event}:${id}`,
        reference: id as string,
      };
    },
    async fetchStatus(reference): Promise<PaymentStatus> {
      const current = await link(reference);
      const state =
        current.status === 'paid'
          ? 'succeeded'
          : ['expired', 'cancelled'].includes(current.status)
            ? 'expired'
            : 'pending';
      return { reference, state, amountMinor: String(current.amount), currency: current.currency };
    },
    async refund(reference, amountMinor) {
      const current = await link(reference);
      const paymentId = current.payments?.[0]?.payment_id;
      if (!paymentId) throw new Error('not_paid');
      const refund = await callJson(
        cfg,
        `${base}/v1/payments/${encodeURIComponent(paymentId)}/refund`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify(amountMinor ? { amount: Number(amountMinor) } : {}),
        },
      );
      return { refundReference: refund.id as string };
    },
  };
}

/** The reference is ours. The webhook is signed with the secret key; `webhookSecret` is unused. */
export function paystackProvider(cfg: AdapterConfig): PaymentProvider {
  const base = cfg.baseUrl ?? 'https://api.paystack.co';
  const headers = jsonHeaders(`Bearer ${cfg.secretKey}`);
  const verify = async (reference: string) =>
    (
      await callJson(cfg, `${base}/transaction/verify/${encodeURIComponent(reference)}`, {
        headers,
      })
    ).data;
  return {
    id: 'paystack',
    capabilities: capabilitiesFor('paystack'),
    async createCheckout(input) {
      const created = await callJson(cfg, `${base}/transaction/initialize`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          email: input.metadata.customer_email ?? 'customer@example.com',
          amount: input.amountMinor,
          currency: input.currency,
          reference: input.reference,
          callback_url: input.returnUrl,
          metadata: input.metadata,
        }),
      });
      return {
        url: created.data.authorization_url as string,
        providerReference: created.data.reference as string,
      };
    },
    async verifyWebhook(rawBody, incoming) {
      requireSignature(
        safeEqual(header(incoming, 'x-paystack-signature'), hmac('sha512', cfg.secretKey, rawBody)),
      );
      const event = JSON.parse(rawBody.toString('utf8'));
      if (!event.data?.reference) throw new Error('unsupported_event');
      return {
        eventId: `${event.event}:${event.data.id}`,
        reference: event.data.reference as string,
      };
    },
    async fetchStatus(reference): Promise<PaymentStatus> {
      const current = await verify(reference);
      const state =
        current.status === 'success'
          ? 'succeeded'
          : current.status === 'failed'
            ? 'failed'
            : 'pending';
      return { reference, state, amountMinor: String(current.amount), currency: current.currency };
    },
    async refund(reference, amountMinor) {
      const refund = await callJson(cfg, `${base}/refund`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          transaction: reference,
          ...(amountMinor ? { amount: amountMinor } : {}),
        }),
      });
      return { refundReference: String(refund.data.id) };
    },
  };
}

/** v3 API. Amounts are major units. `webhookSecret` is the dashboard secret hash sent as `verif-hash`. */
export function flutterwaveProvider(cfg: AdapterConfig): PaymentProvider {
  const base = cfg.baseUrl ?? 'https://api.flutterwave.com';
  const headers = jsonHeaders(`Bearer ${cfg.secretKey}`);
  const verify = async (reference: string) =>
    (
      await callJson(
        cfg,
        `${base}/v3/transactions/verify_by_reference?tx_ref=${encodeURIComponent(reference)}`,
        { headers },
      )
    ).data;
  return {
    id: 'flutterwave',
    capabilities: capabilitiesFor('flutterwave'),
    async createCheckout(input) {
      const created = await callJson(cfg, `${base}/v3/payments`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          tx_ref: input.reference,
          amount: fromMinorUnits(input.amountMinor, input.currency),
          currency: input.currency,
          redirect_url: input.returnUrl,
          customer: { email: input.metadata.customer_email ?? 'customer@example.com' },
          customizations: { title: input.description },
        }),
      });
      return { url: created.data.link as string, providerReference: input.reference };
    },
    async verifyWebhook(rawBody, incoming) {
      requireSignature(safeEqual(header(incoming, 'verif-hash'), cfg.webhookSecret));
      const event = JSON.parse(rawBody.toString('utf8'));
      const data = event.data ?? event;
      if (!data.tx_ref) throw new Error('unsupported_event');
      return { eventId: `${event.event ?? 'charge'}:${data.id}`, reference: data.tx_ref as string };
    },
    async fetchStatus(reference): Promise<PaymentStatus> {
      const current = await verify(reference);
      const state =
        current.status === 'successful'
          ? 'succeeded'
          : current.status === 'failed'
            ? 'failed'
            : 'pending';
      return {
        reference,
        state,
        amountMinor: toMinorUnits(String(current.amount), current.currency),
        currency: current.currency,
      };
    },
    async refund(reference, amountMinor) {
      const current = await verify(reference);
      const refund = await callJson(cfg, `${base}/v3/transactions/${current.id}/refund`, {
        method: 'POST',
        headers,
        body: JSON.stringify(
          amountMinor ? { amount: fromMinorUnits(amountMinor, current.currency) } : {},
        ),
      });
      return { refundReference: String(refund.data.id) };
    },
  };
}

/** Checkout Pro preferences. The reference is the `external_reference`; amounts are major units. */
export function mercadoPagoProvider(cfg: AdapterConfig): PaymentProvider {
  const base = cfg.baseUrl ?? 'https://api.mercadopago.com';
  const headers = jsonHeaders(`Bearer ${cfg.secretKey}`);
  const clock = () => (cfg.now ?? Date.now)();
  const approvedOrLatest = async (reference: string) => {
    const found = await callJson(
      cfg,
      `${base}/v1/payments/search?external_reference=${encodeURIComponent(reference)}&sort=date_created&criteria=desc`,
      { headers },
    );
    const results = (found.results ?? []) as { status: string }[];
    return results.find((entry) => entry.status === 'approved') ?? results[0] ?? null;
  };
  return {
    id: 'mercado-pago',
    capabilities: capabilitiesFor('mercado-pago'),
    async createCheckout(input) {
      const created = await callJson(cfg, `${base}/checkout/preferences`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          items: [
            {
              title: input.description,
              quantity: 1,
              currency_id: input.currency,
              unit_price: Number(fromMinorUnits(input.amountMinor, input.currency)),
            },
          ],
          external_reference: input.reference,
          back_urls: {
            success: input.returnUrl,
            failure: input.cancelUrl,
            pending: input.returnUrl,
          },
          notification_url: cfg.webhookUrl,
          expires: true,
          expiration_date_to: input.expiresAt,
        }),
      });
      return { url: created.init_point as string, providerReference: input.reference };
    },
    async verifyWebhook(rawBody, incoming) {
      const parts = Object.fromEntries(
        header(incoming, 'x-signature')
          .split(',')
          .map((part) => part.trim().split('=') as [string, string]),
      );
      const event = JSON.parse(rawBody.toString('utf8'));
      const id = String(event.data?.id ?? '');
      const manifest = `id:${id};request-id:${header(incoming, 'x-request-id')};ts:${parts.ts};`;
      requireSignature(safeEqual(parts.v1 ?? '', hmac('sha256', cfg.webhookSecret, manifest)));
      requireFresh(Number(parts.ts) / 1000, clock());
      const payment = await callJson(cfg, `${base}/v1/payments/${encodeURIComponent(id)}`, {
        headers,
      });
      return {
        eventId: `${id}:${payment.status}`,
        reference: payment.external_reference as string,
      };
    },
    async fetchStatus(reference): Promise<PaymentStatus> {
      const current = (await approvedOrLatest(reference)) as any;
      if (!current) return { reference, state: 'pending', amountMinor: '0', currency: '' };
      const state =
        current.status === 'approved'
          ? 'succeeded'
          : ['rejected', 'cancelled'].includes(current.status)
            ? 'failed'
            : 'pending';
      return {
        reference,
        state,
        amountMinor: toMinorUnits(String(current.transaction_amount), current.currency_id),
        currency: current.currency_id,
      };
    },
    async refund(reference, amountMinor) {
      const current = (await approvedOrLatest(reference)) as any;
      if (!current || current.status !== 'approved') throw new Error('not_paid');
      const refund = await callJson(cfg, `${base}/v1/payments/${current.id}/refunds`, {
        method: 'POST',
        headers: {
          ...headers,
          'X-Idempotency-Key': `refund-${reference}-${amountMinor ?? 'full'}`,
        },
        body: JSON.stringify(
          amountMinor ? { amount: Number(fromMinorUnits(amountMinor, current.currency_id)) } : {},
        ),
      });
      return { refundReference: String(refund.id) };
    },
  };
}
