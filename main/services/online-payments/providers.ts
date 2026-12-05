import { app } from 'electron';
import { isDemoMode } from '../../demo/runtime';
import type { PaymentProvider } from './types';
import { SimulatorPaymentProvider } from './simulator';

const simulator = new SimulatorPaymentProvider();

export const simulatorAllowed = () => isDemoMode() || app?.isPackaged === false;

/** Fail-closed: only a verified adapter is callable; the simulator exists only in Demo mode or an unpackaged build. */
export function paymentProvider(id: string): PaymentProvider {
  if (id === 'simulator' && simulatorAllowed()) return simulator;
  throw Object.assign(new Error('provider_unverified'), { statusCode: 409 });
}

export function resetSimulatorProvider(): void {
  // The singleton intentionally owns checkout state for the life of the process.
  // Demo reset restarts the application, so no mutable production credential is retained here.
}
