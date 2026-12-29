/** Keep custom payment names bounded and safe for printer command parsers. */
export function sanitizeDeliverySlipPaymentMethod(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001f\u007f{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
}
