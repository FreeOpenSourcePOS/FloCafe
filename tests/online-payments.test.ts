import { strict as assert } from 'node:assert';
import {
  PAYMENT_PROVIDERS,
  validatePaymentProviderRegistry,
  visiblePaymentProviders,
} from '../shared/payment-providers';
import { COUNTRIES, getCurrencyFractionDigits } from '../main/countries';
import {
  currencyFractionDigits,
  fromMinorUnits,
  toMinorUnits,
} from '../main/services/online-payments/money';
import { SimulatorPaymentProvider } from '../main/services/online-payments/simulator';
import { sanitizeLogTail } from '../main/lib/log-sanitizer';
import { crc16Ccitt, pixPayload, promptPayPayload, upiPayload } from '../shared/payment-qr';
import { runProviderConformance } from '../main/services/online-payments/conformance';

async function main() {
  assert.deepEqual(validatePaymentProviderRegistry(), []);
  assert.equal(
    new Set(PAYMENT_PROVIDERS.map((provider) => provider.id)).size,
    PAYMENT_PROVIDERS.length,
  );
  assert.equal(
    visiblePaymentProviders().some((provider) => provider.status === 'unverified'),
    false,
  );
  assert.equal(visiblePaymentProviders({ developer: true }).length, PAYMENT_PROVIDERS.length);
  assert.equal(visiblePaymentProviders({ demo: true }).length, 0);
  assert.equal(currencyFractionDigits('JPY'), 0);
  assert.equal(currencyFractionDigits('KWD'), 3);
  assert.equal(currencyFractionDigits('LYD'), 3);
  assert.equal(toMinorUnits('10.25', 'USD'), '1025');
  assert.equal(toMinorUnits('10', 'JPY'), '10');
  assert.equal(toMinorUnits('1.255', 'LYD'), '1255');
  assert.equal(fromMinorUnits('10250', 'KWD'), '10.250');
  assert.equal(fromMinorUnits('1255', 'LYD'), '1.255');
  assert.throws(() => toMinorUnits('1.001', 'USD'), /fraction/);
  for (const currency of new Set(COUNTRIES.map((country) => country.currency))) {
    assert.ok(
      currencyFractionDigits(currency) >= getCurrencyFractionDigits(currency),
      `online-payments/money must support all tenant fraction digits for ${currency}`,
    );
  }

  const simulator = new SimulatorPaymentProvider('test-secret');
  const checkout = await simulator.createCheckout({
    reference: 'ref-1',
    amountMinor: '1025',
    currency: 'USD',
    description: 'Order',
    returnUrl: 'https://example.test/return',
    cancelUrl: 'https://example.test/cancel',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    metadata: {},
  });
  assert.match(checkout.url, /^flocafe-simulator:/);
  const body = Buffer.from(JSON.stringify({ id: 'evt-1', reference: 'ref-1', state: 'succeeded' }));
  await assert.rejects(
    () => simulator.verifyWebhook(body, { 'x-flo-simulator-signature': 'bad' }),
    /invalid_signature/,
  );
  const event = await simulator.verifyWebhook(body, {
    'x-flo-simulator-signature': simulator.sign(body),
  });
  assert.deepEqual(event, { eventId: 'evt-1', reference: 'ref-1' });
  assert.equal((await simulator.fetchStatus('ref-1')).state, 'succeeded');
  await simulator.refund('ref-1');
  assert.equal((await simulator.fetchStatus('ref-1')).state, 'refunded');
  const kitProvider = new SimulatorPaymentProvider('kit-secret');
  const results = await runProviderConformance(kitProvider, {
    settle: (reference) => {
      const body = Buffer.from(
        JSON.stringify({ id: `evt-${reference}`, reference, state: 'succeeded' }),
      );
      return { body, headers: { 'x-flo-simulator-signature': kitProvider.sign(body) } };
    },
  });
  assert.deepEqual(
    results.filter((result) => !result.passed),
    [],
  );
  assert.ok(results.length >= 5);
  assert.equal(crc16Ccitt('123456789'), '29B1');
  const upi = upiPayload({
    payeeAddress: 'cafe@upi',
    payeeName: 'Flo Cafe',
    amount: '10.25',
    reference: 'ORD1',
  });
  assert.deepEqual(upi, {
    ok: true,
    payload: 'upi://pay?pa=cafe%40upi&pn=Flo%20Cafe&am=10.25&cu=INR&tr=ORD1',
  });
  assert.equal(upiPayload({ payeeAddress: 'bad', payeeName: 'x' }).ok, false);
  assert.equal(upiPayload({ payeeAddress: 'cafe@upi', payeeName: 'x', amount: '1.234' }).ok, false);
  const pix = pixPayload({
    key: 'cafe@example.com',
    merchantName: 'Café Flo',
    merchantCity: 'São Paulo',
    amount: '10.25',
  });
  assert.ok(pix.ok);
  if (pix.ok) {
    assert.match(pix.payload, /^00020126\d\d0014br\.gov\.bcb\.pix.*5802BR.*6304[0-9A-F]{4}$/);
    assert.ok(pix.payload.includes('br.gov.bcb.pix'));
    assert.ok(pix.payload.includes('540510.25'));
    assert.ok(pix.payload.includes('5908CAFE FLO6009SAO PAULO'));
    assert.equal(crc16Ccitt(pix.payload.slice(0, -4)), pix.payload.slice(-4));
  }
  assert.equal(pixPayload({ key: '', merchantName: 'x', merchantCity: 'y' }).ok, false);
  assert.equal(
    pixPayload({ key: 'josé@example.com', merchantName: 'x', merchantCity: 'y' }).ok,
    false,
    'a PIX key outside the ASCII key formats cannot produce a QR whose lengths disagree',
  );
  assert.equal(
    pixPayload({ key: '12345678901', merchantName: 'x', merchantCity: 'y' }).ok,
    true,
    'a CPF key is accepted',
  );
  const promptPay = promptPayPayload({ target: '0812345678', amount: '10.25' });
  assert.ok(promptPay.ok);
  if (promptPay.ok) {
    assert.ok(
      promptPay.payload.startsWith(
        '00020101021229370016A000000677010111011300668123456785303764540510.255802TH6304',
      ),
    );
    assert.equal(crc16Ccitt(promptPay.payload.slice(0, -4)), promptPay.payload.slice(-4));
  }
  assert.equal(promptPayPayload({ target: '123' }).ok, false);
  const logged = [
    'sk_live_51HabcdefGHIJ',
    'sk_sbox_abcdef123456',
    'whsec_abcdef123456fixture',
    'rzp_test_AbCdEf123456',
    'FLWSECK_TEST-abcdef1234567890-X',
    'APP_USR-123456789012-abcdef',
    'TEST-1234567890123456-021212-abcdef',
    '{"secretKey":"plain-secret-value","webhookSecret":"hook-secret-value"}',
  ].join(' ');
  const cleaned = sanitizeLogTail(logged);
  for (const secret of [
    '51HabcdefGHIJ',
    'abcdef123456',
    'abcdef123456fixture',
    'ixture',
    'AbCdEf123456',
    'abcdef1234567890',
    'plain-secret-value',
    'hook-secret-value',
    '1234567890123456',
  ]) {
    assert.ok(!cleaned.includes(secret), `log sanitizer leaked ${secret}`);
  }
  assert.equal(
    sanitizeLogTail('whsec_abcdef123456fixture'),
    '[REDACTED]',
    'mixed-character whsec_ secret starting with hex is fully redacted',
  );
  assert.equal(
    sanitizeLogTail('whsec_abcdef123456.fixture'),
    '[REDACTED]',
    'mixed-character whsec_ secret with dot suffix is fully redacted',
  );
  assert.equal(
    sanitizeLogTail('whsec_0123456789abcdef'),
    'whsec_[REDACTED]',
    'all-hex integration whsec_ secret retains prefix redaction',
  );
  assert.equal(
    sanitizeLogTail('whsec_0123456789abcdef.'),
    'whsec_[REDACTED].',
    'all-hex integration whsec_ secret preserves trailing punctuation',
  );
  console.log('online payments: ok');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
