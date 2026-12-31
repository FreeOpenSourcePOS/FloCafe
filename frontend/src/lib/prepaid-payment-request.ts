import type { Bill } from '@/lib/types';

export interface PrepaidPaymentLine {
  method: string;
  payment_method_id?: number;
  amount: number;
  transaction_id?: string;
}

export interface PrepaidPaymentRequest {
  payments: PrepaidPaymentLine[];
  customer_id: string | number | null;
}

/**
 * Settles a bill with nothing left to pay. The server refuses a zero amount while a balance
 * remains, so this can never record money that was not taken.
 */
const ZERO_SETTLEMENT_LINE: PrepaidPaymentLine = { method: 'cash', amount: 0 };

const isZeroSettlement = (payments: unknown[]): boolean =>
  payments.length === 1 && JSON.stringify(payments[0]) === JSON.stringify(ZERO_SETTLEMENT_LINE);

/** Cash handed over for a zero bill is all change, so it is not sent as a payment. */
export const prepaidPaymentLinesForBill = (
  lines: PrepaidPaymentLine[],
  bill: Pick<Bill, 'balance'>,
): PrepaidPaymentLine[] =>
  bill.balance != null &&
  Number(bill.balance) === 0 &&
  lines.every((line) => line.method === 'cash' && line.payment_method_id === undefined)
    ? [ZERO_SETTLEMENT_LINE]
    : lines;

/** Reads a saved request back, or returns null when it cannot be trusted. */
export const parsePrepaidPaymentRequest = (serialized: string): PrepaidPaymentRequest | null => {
  try {
    const value: unknown = JSON.parse(serialized);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    if (
      Object.keys(record).sort().join(',') !== 'customer_id,payments' ||
      !Array.isArray(record.payments) ||
      (record.customer_id !== null &&
        typeof record.customer_id !== 'string' &&
        typeof record.customer_id !== 'number')
    )
      return null;
    const customer_id = record.customer_id as string | number | null;
    // Older versions saved an empty list for a zero total.
    if (record.payments.length === 0 || isZeroSettlement(record.payments))
      return { payments: [ZERO_SETTLEMENT_LINE], customer_id };
    const payments: PrepaidPaymentLine[] = [];
    for (const line of record.payments) {
      if (!line || typeof line !== 'object' || Array.isArray(line)) return null;
      const payment = line as Record<string, unknown>;
      const keys = Object.keys(payment).sort().join(',');
      if (
        ![
          'amount,method',
          'amount,method,payment_method_id',
          'amount,method,transaction_id',
          'amount,method,payment_method_id,transaction_id',
        ].includes(keys) ||
        typeof payment.method !== 'string' ||
        payment.method.length === 0 ||
        typeof payment.amount !== 'number' ||
        !Number.isFinite(payment.amount) ||
        payment.amount <= 0 ||
        (payment.payment_method_id !== undefined &&
          typeof payment.payment_method_id !== 'number') ||
        (payment.transaction_id !== undefined && typeof payment.transaction_id !== 'string')
      )
        return null;
      payments.push({
        method: payment.method,
        ...(payment.payment_method_id !== undefined
          ? { payment_method_id: payment.payment_method_id as number }
          : {}),
        amount: payment.amount,
        ...(payment.transaction_id !== undefined
          ? { transaction_id: payment.transaction_id as string }
          : {}),
      });
    }
    return { payments, customer_id };
  } catch {
    return null;
  }
};
