import { app } from 'electron';
import { isDemoMode } from '../../demo/runtime';
import type { PaymentProvider } from './types';
import { SimulatorPaymentProvider } from './simulator';

const simulator = new SimulatorPaymentProvider();

export const simulatorAllowed = () => isDemoMode() || app?.isPackaged === false;

/**
 * Runtime provider resolution is fail-closed. Wave 1 metadata is available for
 * adapter development, but no external adapter is callable before conformance.
 * The simulator signs with a public secret, so it exists only in Demo mode or an unpackaged build.
 */
export function paymentProvider(id: string): PaymentProvider {
  if (id === 'simulator' && simulatorAllowed()) return simulator;
  throw Object.assign(new Error('provider_unverified'), { statusCode: 409 });
}

export function resetSimulatorProvider(): void {
  // The singleton intentionally owns checkout state for the life of the process.
  // Demo reset restarts the application, so no mutable production credential is retained here.
}
