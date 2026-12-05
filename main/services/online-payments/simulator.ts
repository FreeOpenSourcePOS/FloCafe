import { createHmac, timingSafeEqual } from 'node:crypto';
import type { CheckoutRequest, PaymentProvider, PaymentStatus } from './types';

export class SimulatorPaymentProvider implements PaymentProvider {
  readonly id = 'simulator';
  private readonly states = new Map<string, PaymentStatus>();
  constructor(private readonly secret = 'flocafe-simulator') {}

  async createCheckout(input: CheckoutRequest) {
    this.states.set(input.reference, {
      reference: input.reference,
      state: 'pending',
      amountMinor: input.amountMinor,
      currency: input.currency,
    });
    return {
      url: `flocafe-simulator://checkout/${encodeURIComponent(input.reference)}`,
      providerReference: input.reference,
    };
  }

  sign(rawBody: Buffer): string {
    return createHmac('sha256', this.secret).update(rawBody).digest('hex');
  }

  async verifyWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>) {
    const supplied = String(headers['x-flo-simulator-signature'] ?? '');
    const expected = this.sign(rawBody);
    const a = Buffer.from(supplied);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new Error('invalid_signature');
    const event = JSON.parse(rawBody.toString('utf8')) as {
      id: string;
      reference: string;
      state: PaymentStatus['state'];
    };
    const current = this.states.get(event.reference);
    if (!current || !event.id) throw new Error('invalid_event');
    this.states.set(event.reference, { ...current, state: event.state, providerEventId: event.id });
    return { eventId: event.id, reference: event.reference };
  }

  async fetchStatus(reference: string) {
    const status = this.states.get(reference);
    if (!status) throw new Error('not_found');
    return status;
  }

  async refund(reference: string, amountMinor?: string) {
    const status = await this.fetchStatus(reference);
    if (status.state !== 'succeeded') throw new Error('not_paid');
    if (amountMinor && amountMinor !== status.amountMinor)
      throw new Error('partial_refund_not_supported');
    this.states.set(reference, { ...status, state: 'refunded' });
    return { refundReference: `sim-refund-${reference}` };
  }

  capabilities() {
    return { currencies: ['*'], countries: ['*'], refunds: true, partialRefunds: false };
  }
}
