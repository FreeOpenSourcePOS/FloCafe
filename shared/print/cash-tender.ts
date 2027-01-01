import { optionalPaymentAmount } from './document-numbers';

/** Cash receipt rows beyond the applied payment amount. */
export interface CashTenderProjection {
  /** Cash received: the persisted tendered amount, falling back to the applied amount. */
  readonly tendered: number;
  /** Change handed back; zero keeps the change row off the receipt. */
  readonly change: number;
}

/**
 * Project the optional tender fields of one cash payment. Rows print only when
 * the tender exceeded the applied amount or the persisted change is positive,
 * so exact payments and legacy records without the optional fields keep their
 * existing output and never show derived change.
 */
export function projectCashTender(payment: {
  readonly method: string;
  readonly amount: number;
  readonly tendered?: number;
  readonly change?: number;
}): CashTenderProjection | null {
  if (payment.method.toLowerCase() !== 'cash') return null;
  const tendered = optionalPaymentAmount(payment.tendered);
  const change = optionalPaymentAmount(payment.change);
  const overTendered = tendered !== undefined && tendered > payment.amount;
  const positiveChange = change !== undefined && change > 0 ? change : 0;
  if (!overTendered && positiveChange === 0) return null;
  return { tendered: tendered ?? payment.amount, change: positiveChange };
}
