/** The guest label a split check prints, or an empty string for an ordinary bill. */
export function splitCheckLabel(
  bill: { split_group_id?: unknown; split_label?: unknown } | null | undefined,
): string {
  if (!bill?.split_group_id) return '';
  return String(bill.split_label ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** True once money or a final status is attached to a check, so its split can no longer change. */
export function isSettledCheck(bill: {
  paid_amount?: number | string | null;
  payment_status?: string | null;
  total?: number | string | null;
}): boolean {
  if (Number(bill.paid_amount || 0) > 0) return true;
  if (bill.payment_status === 'paid') return Number(bill.total || 0) > 0;
  return bill.payment_status !== 'unpaid';
}

/** True when every check is settled, including free checks that never took money. */
export function isFullySettledSplit(checks: Array<{ payment_status?: string | null }>): boolean {
  return checks.every((check) => check.payment_status === 'paid');
}

/** A closed order keeps its checks, and so does a split with any settled check. */
export function canUndoSplit(
  orderStatus: string,
  checks: Array<Parameters<typeof isSettledCheck>[0]>,
): boolean {
  return (
    checks.length > 0 &&
    !['completed', 'cancelled'].includes(orderStatus) &&
    !checks.some(isSettledCheck) &&
    !isFullySettledSplit(checks)
  );
}
