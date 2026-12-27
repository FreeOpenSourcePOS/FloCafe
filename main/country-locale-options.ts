// Locale display preferences supported by a country's profile.
export interface CountryLocaleOptions {
  currencyDisplay?: ('rial' | 'toman' | 'toman_short')[];
  digits?: ('locale' | 'latin')[];
  calendar?: ('locale' | 'persian' | 'gregorian')[];
}

// Countries whose locale writes numbers with non-Latin digits. Iran has its own fuller profile.
const NON_LATIN_DIGIT_COUNTRIES = new Set(
  'AF BD BH BT EG IQ JO KW LB MM MR NP OM PS QA SA SD SY YE'.split(' '),
);

/** Lets a store in one of these countries show Latin digits instead. */
export function defaultLocaleOptions(countryCode: string): CountryLocaleOptions | undefined {
  return NON_LATIN_DIGIT_COUNTRIES.has(countryCode) ? { digits: ['locale', 'latin'] } : undefined;
}

/** Adds the store's Latin digit choice to a locale tag, so every Intl formatter applies it. */
export function localeWithDigits(locale: string, digits?: 'locale' | 'latin'): string {
  return digits === 'latin' ? `${locale}-u-nu-latn` : locale;
}
