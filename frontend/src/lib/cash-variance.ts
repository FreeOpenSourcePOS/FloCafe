/** Shapes returned by /api/cash-variances and /api/staff-reports. Money is integer minor units. */
export type VarianceFlag = 'over' | 'short';

export interface VarianceItem {
  id: number;
  scope: 'session' | 'day';
  kind: 'flagged' | 'system_closed';
  business_date: string;
  z_number: number | null;
  staff_id: string | null;
  staff_name: string | null;
  closed_by_name: string | null;
  expected_cash_cents: number;
  counted_cash_cents: number;
  variance_cents: number;
  variance_flag: VarianceFlag | null;
  notes: string | null;
  review: {
    reviewed_by: string;
    reviewed_by_name: string | null;
    reviewed_at: string;
    note: string | null;
  } | null;
}

export interface StaffComparisonRow {
  staff_id: string;
  name: string;
  collected_cents: number | null;
  refunded_cents: number | null;
  refund_rate: number | null;
  avg_ticket_cents: number | null;
  variance_cents: number | null;
  bill_count: number;
  orders_taken: number;
  discounts_applied: number;
  voids: number;
  cancellations: number;
  shifts_worked: number;
  flagged_shifts: number;
  unreviewed_flagged_shifts: number;
  system_closed_shifts: number;
  estimated: boolean;
}

/** Mirrors the backend rule: flag only when the tolerance is set and |variance| exceeds it. */
export function previewVarianceFlag(
  varianceCents: number | null,
  toleranceCents: number | null,
): VarianceFlag | null {
  if (varianceCents === null || toleranceCents === null) return null;
  if (Math.abs(varianceCents) <= toleranceCents) return null;
  return varianceCents > 0 ? 'over' : 'short';
}

/** Quote every cell so names with commas or quotes stay in their column. */
export function toCsv(rows: Array<Array<string | number | null>>): string {
  // Text that a spreadsheet would run as a formula gets a leading apostrophe, as in main/lib/csv.ts.
  const text = (cell: string | number | null) =>
    typeof cell === 'string' && /^\s*[=+\-@]/.test(cell) ? `'${cell}` : String(cell ?? '');
  return rows
    .map((row) => row.map((cell) => `"${text(cell).replace(/"/g, '""')}"`).join(','))
    .join('\r\n');
}
