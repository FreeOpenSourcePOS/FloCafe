import type { PaymentProvider } from './types';
import { SimulatorPaymentProvider } from './simulator';

const simulator = new SimulatorPaymentProvider();

/**
 * Runtime provider resolution is fail-closed. Wave 1 metadata is available for
 * adapter development, but no external adapter is callable before conformance.
 */
export function paymentProvider(id: string): PaymentProvider {
  if (id === 'simulator') return simulator;
  throw Object.assign(new Error('provider_unverified'), { statusCode: 409 });
}

export function resetSimulatorProvider(): void {
  // The singleton intentionally owns checkout state for the life of the process.
  // Demo reset restarts the application, so no mutable production credential is retained here.
}
