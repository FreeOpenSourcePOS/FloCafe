import {
  dialCodeFor,
  INVALID_PHONE_ERROR,
  parsePhoneParts,
  type ParsedPhoneParts,
} from '../../../shared/phone';

export { dialCodeFor };

export interface NormalizedPhoneResult {
  valid: boolean;
  e164: string | null;
  digits: string | null;
  countryCode: string | null;
  error?: string;
}

/** Parse + return e164, digits, and country code (e.g. `'+91'`). null when invalid or unparseable. */
export function parsePhone(
  input: string | null | undefined,
  defaultCountry: string,
): ParsedPhoneParts | null {
  return parsePhoneParts(input, defaultCountry);
}

/** Normalizes optional phone input; returns valid with null fields
 * when empty, or validates against defaultCountry. */
export function normalizeOptionalPhone(
  input: unknown,
  defaultCountry: string,
): NormalizedPhoneResult {
  if (input === null || input === undefined) {
    return { valid: true, e164: null, digits: null, countryCode: null };
  }
  const raw = String(input).trim();
  if (!raw) {
    return { valid: true, e164: null, digits: null, countryCode: null };
  }
  const parsed = parsePhone(raw, defaultCountry);
  if (!parsed) {
    return {
      valid: false,
      e164: null,
      digits: null,
      countryCode: null,
      error: INVALID_PHONE_ERROR,
    };
  }
  return {
    valid: true,
    e164: parsed.e164,
    digits: parsed.digits,
    countryCode: parsed.countryCode,
  };
}

/** Format phone for display or return original string */
export function formatPhoneDisplay(
  phone: string | null | undefined,
  defaultCountry: string,
): string {
  if (!phone) return '';
  const parsed = parsePhone(phone, defaultCountry);
  return parsed?.e164 || phone;
}
