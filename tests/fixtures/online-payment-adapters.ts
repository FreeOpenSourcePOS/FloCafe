import { createHmac } from 'node:crypto';
import type { AdapterConfig } from '../../main/services/online-payments/adapters';

/**
 * Recorded-style provider fixtures: the request shapes and response fields follow each provider's
 * public documentation. No test here reaches a live provider.
 */
export const NOW = 1_700_000_000_000;

export type Fixture = {
  id: string;
  config: (fetchImpl: typeof fetch) => AdapterConfig;
  fetch: typeof fetch;
  settle: (reference: string) => { body: Buffer; headers: Record<string, string> };
  tamper?: (body: Buffer) => Buffer;
  idOnlyPing?: boolean;
  unsigned?: (reference: string) => { body: Buffer; headers: Record<string, string> };
};

type Request = { method: string; url: URL; body: string; headers: Record<string, string> };
type Handler = (request: Request) => unknown;

function fakeFetch(handler: Handler): typeof fetch {
  return (async (input: string | URL, init: RequestInit = {}) => {
    try {
      const body = typeof init.body === 'string' ? init.body : '';
      const result = handler({
        method: (init.method ?? 'GET').toUpperCase(),
        url: new URL(String(input)),
        body,
        headers: (init.headers ?? {}) as Record<string, string>,
      });
      return new Response(JSON.stringify(result ?? {}), { status: 200 });
    } catch (error) {
      const status = (error as { status?: number }).status ?? 500;
      return new Response('{}', { status });
    }
  }) as typeof fetch;
}

const notFound = () => Object.assign(new Error('not found'), { status: 404 });
const hex = (algorithm: 'sha256' | 'sha512', key: string | Buffer, data: string | Buffer) =>
  createHmac(algorithm, key).update(data).digest('hex');
const base64 = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data).digest('base64');
const bodyOf = (value: unknown) => Buffer.from(JSON.stringify(value));

function stripe(): Fixture {
  const secret = 'whsec_fixture';
  let paid = false;
  const fetchImpl = fakeFetch(({ method, url, body }) => {
    if (method === 'POST' && url.pathname === '/v1/checkout/sessions') {
      const form = new URLSearchParams(body);
      if (form.get('line_items[0][price_data][unit_amount]') !== '1025') throw new Error('amount');
      if (form.get('line_items[0][price_data][currency]') !== 'usd') throw new Error('currency');
      return { id: 'cs_test_1', url: 'https://checkout.stripe.test/c/pay/cs_test_1' };
    }
    if (url.pathname === '/v1/checkout/sessions/cs_test_1') {
      return {
        id: 'cs_test_1',
        payment_status: paid ? 'paid' : 'unpaid',
        status: paid ? 'complete' : 'open',
        amount_total: 1025,
        currency: 'usd',
        payment_intent: 'pi_1',
      };
    }
    if (method === 'POST' && url.pathname === '/v1/refunds') return { id: 're_1' };
    throw notFound();
  });
  return {
    id: 'stripe',
    fetch: fetchImpl,
    config: (f) => ({ secretKey: 'sk_test_fixture', webhookSecret: secret, fetch: f, now: () => NOW }),
    settle: () => {
      paid = true;
      const body = bodyOf({ id: 'evt_1', type: 'checkout.session.completed', data: { object: { id: 'cs_test_1' } } });
      const t = String(NOW / 1000);
      return { body, headers: { 'Stripe-Signature': `t=${t},v1=${hex('sha256', secret, `${t}.${body.toString()}`)}` } };
    },
    tamper: (body) => Buffer.from(body.toString().replace('cs_test_1', 'cs_test_2')),
  };
}

function paypal(): Fixture {
  let paid = false;
  const fetchImpl = fakeFetch(({ method, url, body }) => {
    if (url.pathname === '/v1/oauth2/token') return { access_token: 'token' };
    if (method === 'POST' && url.pathname === '/v2/checkout/orders') {
      const unit = JSON.parse(body).purchase_units[0];
      if (unit.amount.value !== '10.25') throw new Error('amount is major units');
      return { id: 'ORD1', links: [{ rel: 'payer-action', href: 'https://paypal.test/checkoutnow?token=ORD1' }] };
    }
    if (url.pathname === '/v2/checkout/orders/ORD1') {
      return {
        id: 'ORD1',
        status: paid ? 'COMPLETED' : 'PAYER_ACTION_REQUIRED',
        purchase_units: [
          {
            amount: { currency_code: 'USD', value: '10.25' },
            payments: { captures: [{ id: 'CAP1', amount: { currency_code: 'USD', value: '10.25' } }] },
          },
        ],
      };
    }
    if (url.pathname === '/v1/notifications/verify-webhook-signature') {
      return { verification_status: JSON.parse(body).transmission_sig === 'valid' ? 'SUCCESS' : 'FAILURE' };
    }
    if (url.pathname === '/v2/payments/captures/CAP1/refund') return { id: 'RF1' };
    throw notFound();
  });
  return {
    id: 'paypal',
    fetch: fetchImpl,
    config: (f) => ({ secretKey: 'client:secret', webhookSecret: 'WEBHOOK-ID', fetch: f, now: () => NOW }),
    settle: () => {
      paid = true;
      return {
        body: bodyOf({ id: 'WH-1', event_type: 'CHECKOUT.ORDER.APPROVED', resource: { id: 'ORD1' } }),
        headers: {
          'paypal-transmission-id': 't1',
          'paypal-transmission-time': new Date(NOW).toISOString(),
          'paypal-transmission-sig': 'valid',
          'paypal-cert-url': 'https://api.paypal.test/cert',
          'paypal-auth-algo': 'SHA256withRSA',
        },
      };
    },
  };
}

function adyen(): Fixture {
  const key = 'aabbccddeeff00112233445566778899';
  let paid = false;
  let reference = '';
  const fetchImpl = fakeFetch(({ method, url, body }) => {
    if (method === 'POST' && url.pathname === '/v70/paymentLinks') {
      const sent = JSON.parse(body);
      if (sent.amount.value !== 1025) throw new Error('amount is minor units');
      reference = sent.reference;
      return { id: 'PL1', url: 'https://adyen.test/pay/PL1' };
    }
    if (url.pathname === '/v70/paymentLinks/PL1') {
      return { id: 'PL1', status: paid ? 'paid' : 'active', amount: { value: 1025, currency: 'USD' } };
    }
    throw notFound();
  });
  const item = () => ({
    pspReference: 'PSP1',
    merchantAccountCode: 'FloCafeAcct',
    merchantReference: reference,
    amount: { value: 1025, currency: 'USD' },
    eventCode: 'AUTHORISATION',
    success: 'true',
  });
  return {
    id: 'adyen',
    fetch: fetchImpl,
    config: (f) => ({ secretKey: 'AQE-fixture', webhookSecret: key, merchantAccount: 'FloCafeAcct', fetch: f, now: () => NOW }),
    settle: () => {
      paid = true;
      const entry = item();
      const signed = [entry.pspReference, '', entry.merchantAccountCode, entry.merchantReference, entry.amount.value, entry.amount.currency, entry.eventCode, entry.success].join(':');
      const signature = base64(Buffer.from(key, 'hex'), signed);
      return { body: bodyOf({ notificationItems: [{ NotificationRequestItem: { ...entry, additionalData: { hmacSignature: signature } } }] }), headers: {} };
    },
    tamper: (body) => Buffer.from(body.toString().replace('"value":1025', '"value":1')),
    unsigned: () => ({
      body: bodyOf({ notificationItems: [{ NotificationRequestItem: { ...item(), additionalData: {} } }] }),
      headers: {},
    }),
  };
}

function square(): Fixture {
  const key = 'square-signature-key';
  const notificationUrl = 'https://hooks.example.test/webhooks/square/store';
  let paid = false;
  const fetchImpl = fakeFetch(({ method, url, body }) => {
    if (method === 'POST' && url.pathname === '/v2/online-checkout/payment-links') {
      if (JSON.parse(body).quick_pay.price_money.amount !== 1025) throw new Error('amount is minor units');
      return { payment_link: { id: 'PLSQ', url: 'https://square.test/pay/PLSQ', order_id: 'ORDSQ' } };
    }
    if (url.pathname === '/v2/orders/ORDSQ') {
      return {
        order: {
          id: 'ORDSQ',
          state: paid ? 'COMPLETED' : 'OPEN',
          total_money: { amount: 1025, currency: 'USD' },
          tenders: paid ? [{ id: 'PAY1' }] : [],
        },
      };
    }
    if (url.pathname === '/v2/refunds') return { refund: { id: 'RFSQ' } };
    throw notFound();
  });
  return {
    id: 'square',
    fetch: fetchImpl,
    config: (f) => ({ secretKey: 'EAAA-fixture', webhookSecret: key, locationId: 'LOC1', notificationUrl, fetch: f, now: () => NOW }),
    settle: () => {
      paid = true;
      const body = bodyOf({ event_id: 'E1', type: 'payment.updated', data: { object: { payment: { order_id: 'ORDSQ' } } } });
      return { body, headers: { 'x-square-hmacsha256-signature': base64(key, notificationUrl + body.toString()) } };
    },
    tamper: (body) => Buffer.from(body.toString().replace('ORDSQ', 'ORDXX')),
  };
}

function mollie(): Fixture {
  let paid = false;
  const fetchImpl = fakeFetch(({ method, url, body }) => {
    if (method === 'POST' && url.pathname === '/v2/payments') {
      if (JSON.parse(body).amount.value !== '10.25') throw new Error('amount is a major-unit string');
      return { id: 'tr_abc123', _links: { checkout: { href: 'https://mollie.test/checkout/tr_abc123' } } };
    }
    if (url.pathname === '/v2/payments/tr_abc123') {
      return { id: 'tr_abc123', status: paid ? 'paid' : 'open', amount: { value: '10.25', currency: 'USD' } };
    }
    if (url.pathname === '/v2/payments/tr_abc123/refunds') return { id: 're_mollie' };
    throw notFound();
  });
  return {
    id: 'mollie',
    fetch: fetchImpl,
    idOnlyPing: true,
    config: (f) => ({ secretKey: 'test_fixture', webhookSecret: '', webhookUrl: 'https://hooks.example.test/webhooks/mollie/store', fetch: f, now: () => NOW }),
    settle: (reference) => {
      if (reference === 'tr_abc123') paid = true;
      return { body: Buffer.from(`id=${reference}`), headers: {} };
    },
  };
}

function razorpay(): Fixture {
  const secret = 'razorpay-webhook-secret';
  let paid = false;
  const fetchImpl = fakeFetch(({ method, url, body }) => {
    if (method === 'POST' && url.pathname === '/v1/payment_links') {
      if (JSON.parse(body).amount !== 1025) throw new Error('amount is paise');
      return { id: 'plink_1', short_url: 'https://rzp.test/i/plink_1' };
    }
    if (url.pathname === '/v1/payment_links/plink_1') {
      return {
        id: 'plink_1',
        status: paid ? 'paid' : 'created',
        amount: 1025,
        currency: 'USD',
        payments: paid ? [{ payment_id: 'pay_1' }] : [],
      };
    }
    if (url.pathname === '/v1/payments/pay_1/refund') return { id: 'rfnd_1' };
    throw notFound();
  });
  return {
    id: 'razorpay',
    fetch: fetchImpl,
    config: (f) => ({ secretKey: 'rzp_test_key:secret', webhookSecret: secret, fetch: f, now: () => NOW }),
    settle: () => {
      paid = true;
      const body = bodyOf({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: 'plink_1' } } } });
      return { body, headers: { 'X-Razorpay-Signature': hex('sha256', secret, body), 'X-Razorpay-Event-Id': 'evt_rzp_1' } };
    },
    tamper: (body) => Buffer.from(body.toString().replace('plink_1', 'plink_2')),
  };
}

function paystack(): Fixture {
  const secret = 'sk_test_paystack';
  let paid = false;
  const fetchImpl = fakeFetch(({ method, url, body }) => {
    if (method === 'POST' && url.pathname === '/transaction/initialize') {
      const sent = JSON.parse(body);
      if (sent.amount !== '1025') throw new Error('amount is subunit');
      return { status: true, data: { authorization_url: 'https://checkout.paystack.test/abc', reference: sent.reference } };
    }
    if (url.pathname.startsWith('/transaction/verify/')) {
      return { status: true, data: { status: paid ? 'success' : 'abandoned', amount: 1025, currency: 'USD' } };
    }
    if (url.pathname === '/refund') return { status: true, data: { id: 4321 } };
    throw notFound();
  });
  return {
    id: 'paystack',
    fetch: fetchImpl,
    config: (f) => ({ secretKey: secret, webhookSecret: '', fetch: f, now: () => NOW }),
    settle: (reference) => {
      paid = true;
      const body = bodyOf({ event: 'charge.success', data: { id: 99, reference } });
      return { body, headers: { 'x-paystack-signature': hex('sha512', secret, body) } };
    },
    tamper: (body) => Buffer.from(body.toString().replace('99', '98')),
  };
}

function flutterwave(): Fixture {
  const hash = 'flw-secret-hash';
  let paid = false;
  const fetchImpl = fakeFetch(({ method, url, body }) => {
    if (method === 'POST' && url.pathname === '/v3/payments') {
      if (JSON.parse(body).amount !== '10.25') throw new Error('amount is major units');
      return { status: 'success', data: { link: 'https://checkout.flutterwave.test/pay/abc' } };
    }
    if (url.pathname === '/v3/transactions/verify_by_reference') {
      return { status: 'success', data: { id: 77, status: paid ? 'successful' : 'pending', amount: 10.25, currency: 'USD' } };
    }
    if (url.pathname === '/v3/transactions/77/refund') return { status: 'success', data: { id: 5 } };
    throw notFound();
  });
  return {
    id: 'flutterwave',
    fetch: fetchImpl,
    config: (f) => ({ secretKey: 'FLWSECK_TEST-fixture', webhookSecret: hash, fetch: f, now: () => NOW }),
    settle: (reference) => {
      paid = true;
      return { body: bodyOf({ event: 'charge.completed', data: { id: 77, tx_ref: reference } }), headers: { 'verif-hash': hash } };
    },
  };
}

function mercadoPago(): Fixture {
  const secret = 'mp-webhook-secret';
  let paid = false;
  let reference = '';
  const fetchImpl = fakeFetch(({ method, url, body }) => {
    if (method === 'POST' && url.pathname === '/checkout/preferences') {
      const sent = JSON.parse(body);
      if (sent.items[0].unit_price !== 10.25) throw new Error('amount is major units');
      reference = sent.external_reference;
      return { id: 'pref_1', init_point: 'https://mercadopago.test/checkout/v1/redirect?pref_id=pref_1' };
    }
    if (url.pathname === '/v1/payments/search') {
      return { results: paid ? [{ id: 555, status: 'approved', transaction_amount: 10.25, currency_id: 'USD' }] : [] };
    }
    if (url.pathname === '/v1/payments/555') return { id: 555, status: 'approved', external_reference: reference };
    if (url.pathname === '/v1/payments/555/refunds') return { id: 9 };
    throw notFound();
  });
  return {
    id: 'mercado-pago',
    fetch: fetchImpl,
    config: (f) => ({ secretKey: 'TEST-fixture', webhookSecret: secret, webhookUrl: 'https://hooks.example.test/webhooks/mercado-pago/store', fetch: f, now: () => NOW }),
    settle: () => {
      paid = true;
      const manifest = `id:555;request-id:req-1;ts:${NOW};`;
      return {
        body: bodyOf({ type: 'payment', data: { id: '555' } }),
        headers: { 'x-request-id': 'req-1', 'x-signature': `ts=${NOW},v1=${hex('sha256', secret, manifest)}` },
      };
    },
    tamper: (body) => Buffer.from(body.toString().replace('555', '556')),
  };
}

function checkoutCom(): Fixture {
  const secret = 'cko-webhook-key';
  let paid = false;
  let reference = '';
  const fetchImpl = fakeFetch(({ method, url, body }) => {
    if (method === 'POST' && url.pathname === '/hosted-payments') {
      const sent = JSON.parse(body);
      if (sent.amount !== 1025) throw new Error('amount is minor units');
      reference = sent.reference;
      return { id: 'hpp_1', _links: { redirect: { href: 'https://pay.checkout.test/hpp_1' } } };
    }
    if (url.pathname === '/hosted-payments/hpp_1') return { id: 'hpp_1', payment_id: paid ? 'pay_1' : undefined };
    if (url.pathname === '/payments/pay_1') return { id: 'pay_1', status: 'Captured', amount: 1025, currency: 'USD' };
    if (url.pathname === '/payments/pay_1/refunds') return { action_id: 'act_1' };
    throw notFound();
  });
  return {
    id: 'checkout-com',
    fetch: fetchImpl,
    config: (f) => ({ secretKey: 'sk_sbox_fixture', webhookSecret: secret, processingChannelId: 'pc_1', fetch: f, now: () => NOW }),
    settle: () => {
      paid = true;
      const body = bodyOf({ id: 'evt_1', type: 'payment_captured', data: { id: 'pay_1', reference } });
      return { body, headers: { 'Cko-Signature': hex('sha256', secret, body) } };
    },
    tamper: (body) => Buffer.from(body.toString().replace('pay_1', 'pay_2')),
  };
}

export const FIXTURES: Record<string, () => Fixture> = {
  stripe,
  paypal,
  adyen,
  square,
  mollie,
  razorpay,
  paystack,
  flutterwave,
  'mercado-pago': mercadoPago,
  'checkout-com': checkoutCom,
};
