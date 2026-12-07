import { INVALID_PHONE_ERROR, parsePhoneParts, stripPhoneDigits } from '../../shared/phone';

export { stripPhoneDigits };

export function parsePhoneE164(
  input: string,
  defaultCountry: string,
): { e164: string; countryCode: string } | null {
  // libphonenumber-js ignores defaultCountry for a number already in full E.164
  // form (leading '+'), so routes without a resolvable store country can still
  // accept complete international numbers (e.g. pre-login support tickets).
  const parsed = parsePhoneParts(input, defaultCountry, {
    allowE164WithoutDefaultCountry: true,
  });
  return parsed ? { e164: parsed.e164, countryCode: parsed.countryCode } : null;
}

export type NormalizedPhoneResult = {
  valid: boolean;
  e164: string | null;
  countryCode: string | null;
  error?: string;
};

export function normalizeOptionalPhone(
  input: unknown,
  defaultCountry: string,
): NormalizedPhoneResult {
  if (input === undefined || input === null) {
    return { valid: true, e164: null, countryCode: null };
  }
  const raw = String(input).trim();
  if (raw === '') {
    return { valid: true, e164: null, countryCode: null };
  }
  const parsed = parsePhoneE164(raw, defaultCountry);
  if (!parsed) {
    return {
      valid: false,
      e164: null,
      countryCode: null,
      error: INVALID_PHONE_ERROR,
    };
  }
  return { valid: true, e164: parsed.e164, countryCode: parsed.countryCode };
}
