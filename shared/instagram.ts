export const INSTAGRAM_USERNAME_MAX_LENGTH = 30;

export const INSTAGRAM_USERNAME_MESSAGE =
  'Instagram username can use only letters, numbers, periods and underscores (30 max), without @ or spaces, and cannot start or end with a period or have two in a row.';

const USERNAME_PATTERN = /^(?!\.)(?!.*\.\.)(?!.*\.$)[A-Za-z0-9._]{1,30}$/;

/** An empty value is valid: the field is optional. */
export function isValidInstagramUsername(value: string): boolean {
  return value === '' || USERNAME_PATTERN.test(value);
}

/** Periods are only checked on save, since a trailing one is normal mid-typing. */
export function isInstagramUsernameInput(value: string): boolean {
  return /^[A-Za-z0-9._]{0,30}$/.test(value);
}

/** Anything that is not a bare username (including older saved values) is shown as stored. */
export function formatInstagramHandle(value: string): string {
  return value !== '' && isValidInstagramUsername(value) ? `@${value}` : value;
}
