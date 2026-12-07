import { isCui, isValidCui, isValidNit, normalizeReceiverId } from '../../../shared/fel-receiver';
import { FelBuildError } from './types';

export { isCui, isValidCui, isValidNit };

export const FEL_CF_LIMIT_CENTS = 250000;

export function normalizeReceiverInput(raw: string | null | undefined): {
  isCf: boolean;
  nit: string;
} {
  const { isCf, id } = normalizeReceiverId(raw);
  return { isCf, nit: id };
}

export function assertReceiverAllowed(receiver: { isCf: boolean }, totalCents: number): void {
  if (receiver.isCf && totalCents >= FEL_CF_LIMIT_CENTS) {
    throw new FelBuildError('fel_nit_required', 'NIT is required for totals of Q2,500.00 or more');
  }
}
