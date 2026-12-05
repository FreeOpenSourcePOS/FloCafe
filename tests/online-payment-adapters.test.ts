import { createHmac } from 'node:crypto';
import { PAYMENT_PROVIDERS } from '../shared/payment-providers';
import { PROVIDER_ADAPTERS } from '../main/services/online-payments/adapters';
import { runProviderConformance } from '../main/services/online-payments/conformance';
import { paymentProvider } from '../main/services/online-payments/providers';
import { assertEqualOrThrow, assertOrThrow } from './helpers/test-setup';
import { FIXTURES, NOW } from './fixtures/online-payment-adapters';

async function rejects(work: () => Promise<unknown>): Promise<boolean> {
  try {
    await work();
  } catch {
    return true;
  }
  return false;
}

async function main() {
  const automated = PAYMENT_PROVIDERS.filter((provider) => provider.level === 'automated').map(
    (provider) => provider.id,
  );
  assertEqualOrThrow(
    Object.keys(PROVIDER_ADAPTERS).sort().join(),
    [...automated].sort().join(),
    'every automated provider has an adapter',
  );
  assertEqualOrThrow(
    Object.keys(FIXTURES).sort().join(),
    [...automated].sort().join(),
    'every adapter has a fixture',
  );

  for (const id of automated) {
    const registry = PAYMENT_PROVIDERS.find((provider) => provider.id === id)!;
    assertEqualOrThrow(
      registry.status,
      'unverified',
      `${id} stays unverified without a sandbox run`,
    );
    assertEqualOrThrow(registry.conformanceRun, null, `${id} records no conformance run`);
    assertOrThrow(
      await rejects(async () => paymentProvider(id)),
      `${id} is not reachable at runtime`,
    );

    const fixture = FIXTURES[id]();
    const provider = PROVIDER_ADAPTERS[id](fixture.config(fixture.fetch));
    assertEqualOrThrow(provider.id, id, `${id} adapter id`);
    const results = await runProviderConformance(
      provider,
      { settle: fixture.settle },
      { idOnlyPing: fixture.idOnlyPing, unsigned: fixture.unsigned },
    );
    const failed = results.filter((result) => !result.passed);
    assertEqualOrThrow(JSON.stringify(failed), '[]', `${id} passes the conformance kit`);
    assertOrThrow(results.length >= 4, `${id} ran the kit`);

    if (fixture.tamper) {
      const fresh = FIXTURES[id]();
      const adapter = PROVIDER_ADAPTERS[id](fresh.config(fresh.fetch));
      const checkout = await adapter.createCheckout({
        reference: 'tamper-1',
        amountMinor: '1025',
        currency: 'USD',
        description: 'Tamper',
        returnUrl: 'https://example.test/r',
        cancelUrl: 'https://example.test/c',
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        metadata: {},
      });
      const signed = fresh.settle(checkout.providerReference);
      assertOrThrow(
        await rejects(() => adapter.verifyWebhook(fresh.tamper!(signed.body), signed.headers)),
        `${id} rejects a body changed after signing`,
      );
      await adapter.verifyWebhook(signed.body, signed.headers);
    }
  }

  // A stale timestamp is refused even when the signature is valid.
  const stale = FIXTURES.stripe();
  const stripe = PROVIDER_ADAPTERS.stripe({
    ...stale.config(stale.fetch),
    now: () => NOW + 3_600_000,
  });
  const settled = stale.settle('cs_test_1');
  assertOrThrow(
    await rejects(() => stripe.verifyWebhook(settled.body, settled.headers)),
    'stripe rejects a stale webhook',
  );
  const replayed = {
    ...settled.headers,
    'Stripe-Signature': settled.headers['Stripe-Signature'].replace(
      /v1=.*/,
      `v1=${createHmac('sha256', 'wrong').update('x').digest('hex')}`,
    ),
  };
  assertOrThrow(
    await rejects(() =>
      PROVIDER_ADAPTERS.stripe(stale.config(stale.fetch)).verifyWebhook(settled.body, replayed),
    ),
    'stripe rejects a wrong signature',
  );

  // Provider errors never leak a response body.
  const failing = PROVIDER_ADAPTERS.stripe({
    secretKey: 'sk_test_x',
    webhookSecret: 'w',
    fetch: (async () => new Response('sk_test_leaked', { status: 402 })) as typeof fetch,
  });
  try {
    await failing.fetchStatus('cs');
    assertOrThrow(false, 'a failing provider call throws');
  } catch (error) {
    assertEqualOrThrow((error as Error).message, 'provider_http_402', 'error carries status only');
  }
  console.log('online payment adapters: ok');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
