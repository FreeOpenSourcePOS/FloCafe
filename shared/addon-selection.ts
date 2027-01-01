/** Add-ons a group needs at least; a required group always needs one. */
export function effectiveMinSelection(isRequired: boolean | number, minSelection: number): number {
  const min = Number(minSelection) || 0;
  return isRequired ? Math.max(1, min) : min;
}

/** True when `count` is over the group's maximum. A maximum of 0 (or none) means no limit. */
export function exceedsMaxSelection(
  count: number,
  maxSelection: number | null | undefined,
): boolean {
  const max = Number(maxSelection) || 0;
  return max > 0 && count > max;
}
