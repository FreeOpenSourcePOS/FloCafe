export const BILL_RETENTION_IMPACT_KEYS = [
  'billItems',
  'payments',
  'refunds',
  'loyalty',
  'prints',
  'whatsApp',
  'inventory',
  'supplies',
] as const;

export interface BillRetentionImpact {
  archived: boolean;
  canArchive: boolean;
  canDelete: boolean;
  customer: { name: string; canDeactivate: boolean; canDeactivateAfterReversal: boolean } | null;
  reversiblePoints: number;
  counts: Record<(typeof BILL_RETENTION_IMPACT_KEYS)[number], number>;
}
