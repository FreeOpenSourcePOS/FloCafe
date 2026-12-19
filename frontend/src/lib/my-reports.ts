/** Shapes returned by GET /api/my-reports/*. Money is integer minor units. */
export interface MyReportSummary {
  staff: { id: string; name: string };
  from: string;
  to: string;
  session_id: number | null;
  minor_factor: number;
  collected_cents: number;
  refunded_cents: number;
  net_cents: number;
  bill_count: number;
  orders_taken: number;
  avg_ticket_cents: number;
  payment_methods: Array<{ method: string; total_cents: number }>;
  /** True when some lines had no recorded collector and used a fallback. */
  estimated: boolean;
  discounts_applied: number;
  cancellations: number;
}

export interface MyReportShift {
  id: number;
  status: string;
  opened_at: string;
  closed_at: string | null;
  opening_float_cents: number;
  closure_id: number | null;
  z_number: number | null;
  expected_cash_cents: number | null;
  counted_cash_cents: number | null;
  variance_cents: number | null;
  variance_flag?: 'over' | 'short' | null;
  system_closed?: number | boolean | null;
}

export type MyReportPreset = 'today' | 'thisShift' | 'yesterday' | 'custom';

/** Pure YYYY-MM-DD arithmetic; timezone-safe because no clock is involved. */
export function shiftBusinessDate(yyyymmdd: string, deltaDays: number): string {
  const d = new Date(`${yyyymmdd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}
