const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** Orders names the way people count: `Table 2` before `Table 10`. */
export function compareNatural(a: unknown, b: unknown): number {
  return collator.compare(String(a ?? ''), String(b ?? ''));
}
