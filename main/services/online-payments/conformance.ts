import type { PaymentProvider } from './types';

export type ConformanceResult = { name: string; passed: boolean; detail?: string };

/**
 * Behavioural checks every adapter must pass before its registry entry may be marked verified.
 * `settle` returns the webhook that drives the provider (or its fixture) to a paid state.
 * `idOnlyPing` is for providers whose webhook carries no signature: the adapter must instead
 * reject an id the provider does not know. `unsigned` supplies a payload whose signature is
 * absent when the signature travels inside the body rather than in a header.
 */
export async function runProviderConformance(
  provider: PaymentProvider,
  fixtures: { settle: (reference: string) => { body: Buffer; headers: Record<string, string> } },
  options: {
    idOnlyPing?: boolean;
    unsigned?: (reference: string) => { body: Buffer; headers: Record<string, string> };
  } = {},
): Promise<ConformanceResult[]> {
  const results: ConformanceResult[] = [];
  const reference = `conformance-${Date.now()}`;
  let providerReference = '';
  const expect = (condition: boolean, message: string) => {
    if (!condition) throw new Error(message);
  };
  const check = async (name: string, run: () => Promise<void>) => {
    try {
      await run();
      results.push({ name, passed: true });
    } catch (error) {
      results.push({
        name,
        passed: false,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  };

  await check('checkout returns a url and provider reference', async () => {
    const checkout = await provider.createCheckout({
      reference,
      amountMinor: '1025',
      currency: 'USD',
      description: 'Conformance',
      returnUrl: 'https://example.test/return',
      cancelUrl: 'https://example.test/cancel',
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
      metadata: {},
    });
    expect(
      checkout.url.length > 0 && checkout.providerReference.length > 0,
      'missing url or reference',
    );
    providerReference = checkout.providerReference;
  });
  await check('pending payment is not reported as paid', async () => {
    expect((await provider.fetchStatus(providerReference)).state === 'pending', 'expected pending');
  });
  await check(
    options.idOnlyPing ? 'unknown payment id is rejected' : 'unsigned webhook is rejected',
    async () => {
      let rejected = false;
      try {
        const probe = options.unsigned
          ? options.unsigned(providerReference)
          : fixtures.settle(options.idOnlyPing ? 'tr_unknown' : providerReference);
        await provider.verifyWebhook(probe.body, {});
      } catch {
        rejected = true;
      }
      expect(rejected, 'unverifiable webhook accepted');
    },
  );
  await check('verified webhook leads to a paid status from the provider', async () => {
    const { body, headers } = fixtures.settle(providerReference);
    const verified = await provider.verifyWebhook(body, headers);
    expect(
      verified.reference === providerReference || verified.reference === reference,
      'reference mismatch',
    );
    const status = await provider.fetchStatus(providerReference);
    expect(
      status.state === 'succeeded' && status.amountMinor === '1025' && status.currency === 'USD',
      'status not paid',
    );
  });
  if (provider.capabilities().refunds) {
    await check('refund succeeds for a paid payment', async () => {
      expect(
        (await provider.refund(providerReference)).refundReference.length > 0,
        'missing refund reference',
      );
    });
  }
  return results;
}
