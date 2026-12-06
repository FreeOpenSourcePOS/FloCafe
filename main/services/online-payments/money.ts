import Decimal from 'decimal.js';

const ZERO_DECIMAL = new Set([
  'BIF',
  'CLP',
  'DJF',
  'GNF',
  'ISK',
  'JPY',
  'KMF',
  'KRW',
  'PYG',
  'RWF',
  'UGX',
  'VND',
  'VUV',
  'XAF',
  'XOF',
  'XPF',
]);
const THREE_DECIMAL = new Set(['BHD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND']);

export function currencyFractionDigits(currency: string): number {
  const code = currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) throw new Error('invalid_currency');
  return ZERO_DECIMAL.has(code) ? 0 : THREE_DECIMAL.has(code) ? 3 : 2;
}

export function toMinorUnits(amount: string | number, currency: string): string {
  const value = new Decimal(amount);
  if (!value.isFinite() || value.isNegative()) throw new Error('invalid_amount');
  const factor = new Decimal(10).pow(currencyFractionDigits(currency));
  const minor = value.mul(factor);
  if (!minor.isInteger()) throw new Error('amount_has_too_many_fraction_digits');
  return minor.toFixed(0);
}

export function fromMinorUnits(amountMinor: string, currency: string): string {
  if (!/^\d+$/.test(amountMinor)) throw new Error('invalid_minor_amount');
  return new Decimal(amountMinor)
    .div(new Decimal(10).pow(currencyFractionDigits(currency)))
    .toFixed(currencyFractionDigits(currency));
}
