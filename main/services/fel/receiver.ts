import { FelBuildError } from './types';

export const FEL_CF_LIMIT_CENTS = 250000;

export function normalizeReceiverInput(raw: string | null | undefined): {
  isCf: boolean;
  nit: string;
} {
  const nit = (raw ?? '').toUpperCase().replace(/[\s-]/g, '');
  if (nit === '' || nit === 'CF' || nit === 'C/F') return { isCf: true, nit: 'CF' };
  return { isCf: false, nit };
}

export function assertReceiverAllowed(receiver: { isCf: boolean }, totalCents: number): void {
  if (receiver.isCf && totalCents >= FEL_CF_LIMIT_CENTS) {
    throw new FelBuildError('fel_nit_required', 'NIT is required for totals of Q2,500.00 or more');
  }
}
