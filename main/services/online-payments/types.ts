export type CheckoutRequest = {
  reference: string;
  amountMinor: string;
  currency: string;
  description: string;
  returnUrl: string;
  cancelUrl: string;
  expiresAt: string;
  metadata: Record<string, string>;
};

export type PaymentStatus = {
  reference: string;
  state: 'pending' | 'succeeded' | 'failed' | 'expired' | 'refunded';
  amountMinor: string;
  currency: string;
  providerEventId?: string;
};

export type VerifiedWebhook = {
  eventId: string;
  reference: string;
  occurredAt?: string;
};

export type ProviderCapabilities = {
  currencies: readonly string[];
  countries: readonly string[];
  refunds: boolean;
  partialRefunds: boolean;
};

export interface PaymentProvider {
  readonly id: string;
  createCheckout(input: CheckoutRequest): Promise<{ url: string; providerReference: string }>;
  verifyWebhook(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): Promise<VerifiedWebhook>;
  fetchStatus(reference: string): Promise<PaymentStatus>;
  refund(reference: string, amountMinor?: string): Promise<{ refundReference: string }>;
  capabilities(): ProviderCapabilities;
}
