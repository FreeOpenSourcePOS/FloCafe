import { getCountryCallingCode, parsePhoneNumber, type CountryCode } from 'libphonenumber-js';

export const INVALID_PHONE_ERROR =
  'Invalid phone number format. Please provide a valid phone number with optional country code.';

export interface ParsedPhoneParts {
  e164: string;
  countryCode: string;
  digits: string;
}

export interface ParsePhoneOptions {
  /** Allow full '+'-prefixed E.164 input even when defaultCountry is empty. */
  allowE164WithoutDefaultCountry?: boolean;
}

/** Parse a phone string into E.164, calling code (e.g. `'+91'`), and national digits. */
export function parsePhoneParts(
  input: string | null | undefined,
  defaultCountry: string,
  options: ParsePhoneOptions = {},
): ParsedPhoneParts | null {
  try {
    const raw = String(input || '').trim();
    if (!raw) return null;
    const isFullE164 = raw.startsWith('+');
    if (!defaultCountry && !(options.allowE164WithoutDefaultCountry && isFullE164)) {
      return null;
    }
    const country = defaultCountry ? (defaultCountry.toUpperCase() as CountryCode) : undefined;
    const parsed = parsePhoneNumber(raw, { defaultCountry: country, extract: false });
    if (!parsed?.isValid()) return null;
    return {
      e164: parsed.number,
      countryCode: `+${parsed.countryCallingCode}`,
      digits: parsed.nationalNumber,
    };
  } catch {
    return null;
  }
}

export function stripPhoneDigits(input: string): string {
  return String(input || '').replace(/\D/g, '');
}

/** ISO country code -> calling code (`'IN' -> '+91'`). Returns empty string when unknown or empty. */
export function dialCodeFor(code: string): string {
  if (!code) return '';
  try {
    return `+${getCountryCallingCode(code.toUpperCase() as CountryCode)}`;
  } catch {
    return '';
  }
}
