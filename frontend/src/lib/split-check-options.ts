export interface SplitCheckOption {
  id: number;
  bill_number?: string | null;
  label?: string | null;
  total?: number | string | null;
  balance?: number | string | null;
}

/** The open checks listed by a 409 SPLIT_CHECK_REQUIRED answer, or null for any other error. */
export function getSplitCheckOptions(error: unknown): SplitCheckOption[] | null {
  const data = (error as { response?: { status?: unknown; data?: Record<string, unknown> } })
    ?.response?.data;
  if (data?.code !== 'SPLIT_CHECK_REQUIRED' || !Array.isArray(data.split_checks)) return null;
  const checks = (data.split_checks as SplitCheckOption[]).filter(
    (check) => check && Number.isFinite(Number(check.id)),
  );
  return checks.length > 0 ? checks : null;
}
