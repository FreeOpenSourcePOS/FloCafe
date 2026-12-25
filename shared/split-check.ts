/** The guest label a split check prints, or an empty string for an ordinary bill. */
export function splitCheckLabel(
  bill: { split_group_id?: unknown; split_label?: unknown } | null | undefined,
): string {
  if (!bill?.split_group_id) return '';
  return String(bill.split_label ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}
