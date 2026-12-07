/** Guatemala FEL receiver identifiers, shared by checkout validation and the invoice builder. */

/** Municipalities per department (01-22) in RENAP's CUI numbering. */
const MUNICIPALITIES_PER_DEPARTMENT = [
  17, 8, 16, 16, 13, 14, 19, 8, 24, 21, 9, 30, 32, 21, 8, 17, 14, 5, 11, 11, 7, 17,
];

/** Upper case without spaces or hyphens; empty, `CF` and `C/F` mean Consumidor Final. */
export function normalizeReceiverId(raw: string | null | undefined): {
  isCf: boolean;
  id: string;
} {
  const id = (raw ?? '').toUpperCase().replace(/[\s-]/g, '');
  if (id === '' || id === 'CF' || id === 'C/F') return { isCf: true, id: 'CF' };
  return { isCf: false, id };
}

/** SAT's NIT check: the last character is mod-11 of the weighted body, with 10 written as K. */
export function isValidNit(nit: string): boolean {
  if (!/^[0-9]+[0-9K]$/.test(nit)) return false;
  const body = nit.slice(0, -1);
  const total = [...body].reduce((sum, digit, i) => sum + Number(digit) * (body.length + 1 - i), 0);
  const check = (11 - (total % 11)) % 11;
  return nit.slice(-1) === (check === 10 ? 'K' : String(check));
}

/** A CUI (DPI) has 13 digits; a NIT never does. */
export function isCui(id: string): boolean {
  return /^\d{13}$/.test(id);
}

/** CUI = 8-digit number, check digit, 2-digit department, 2-digit municipality. */
export function isValidCui(cui: string): boolean {
  if (!isCui(cui)) return false;
  const total = [...cui.slice(0, 8)].reduce((sum, digit, i) => sum + Number(digit) * (i + 2), 0);
  if (total % 11 !== Number(cui[8])) return false;
  const department = Number(cui.slice(9, 11));
  const municipality = Number(cui.slice(11, 13));
  const municipalities = MUNICIPALITIES_PER_DEPARTMENT[department - 1];
  return municipalities !== undefined && municipality >= 1 && municipality <= municipalities;
}

/** Why a typed receiver cannot be invoiced, or null when it is CF or a valid NIT/CUI. */
export function receiverIdProblem(
  raw: string | null | undefined,
): 'invalid_nit' | 'invalid_cui' | null {
  const { isCf, id } = normalizeReceiverId(raw);
  if (isCf) return null;
  if (isCui(id)) return isValidCui(id) ? null : 'invalid_cui';
  return isValidNit(id) ? null : 'invalid_nit';
}
