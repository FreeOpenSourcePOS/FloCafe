import { stripCurrencyTokens } from './currency';
import type { PrinterTextSize } from './text-size';

/**
 * Capability policy shared by the backend ESC/POS and WebUSB encoders.
 * Raster support is additive and remains profile-owned; locale never enables it.
 */

export type ThermalCodePage = 'ascii' | 'cp437' | 'cp850' | 'cp858' | 'windows1252';
export type ThermalScript = 'ascii' | 'latin' | 'arabic';
export type UnsupportedTextPolicy = 'skip';
export type FinancialTextPolicy = 'refuse';
export type OrderTypeFallbackPolicy = 'ascii';
export type ThermalRasterMode = 'mixed' | 'whole-receipt';

export interface ThermalRasterCapabilities {
  /** False unless this exact profile has been validated on real hardware. */
  readonly enabled: boolean;
  /** Printable head width in dots, supplied by the profile, not locale. */
  readonly widthDots: number;
  /** Maximum rows in one GS v 0 command. */
  readonly maxBandHeight: number;
  readonly modes: readonly ThermalRasterMode[];
  readonly font?: { readonly family: string; readonly dataUrl: string };
}

export interface ThermalPrinterCapabilities {
  encoding: {
    codePages: readonly ThermalCodePage[];
    preferredCodePage: ThermalCodePage;
  };
  shaping: {
    arabic: boolean;
  };
  representability: {
    scripts: readonly ThermalScript[];
  };
  transliteration: {
    enabled: boolean;
  };
  warnings: {
    unsupportedText: UnsupportedTextPolicy;
    financialText: FinancialTextPolicy;
    orderTypeFallback: OrderTypeFallbackPolicy;
  };
  /** Additive raster contract; disabled for all unverified shipped profiles. */
  readonly raster: ThermalRasterCapabilities;
  /** Print area to set when the paper is narrower than the printer; absent leaves it alone. */
  readonly printAreaDots?: number;
  /** Per-printer text enlargement; absent means normal. */
  readonly textSize?: PrinterTextSize;
}

export const GENERIC_THERMAL_CAPABILITIES: ThermalPrinterCapabilities = {
  encoding: { codePages: ['ascii'], preferredCodePage: 'ascii' },
  shaping: { arabic: false },
  representability: { scripts: ['ascii'] },
  transliteration: { enabled: true },
  warnings: { unsupportedText: 'skip', financialText: 'refuse', orderTypeFallback: 'ascii' },
  raster: { enabled: false, widthDots: 0, maxBandHeight: 0, modes: [] },
};

export const LATIN_THERMAL_CAPABILITIES: ThermalPrinterCapabilities = {
  ...GENERIC_THERMAL_CAPABILITIES,
  encoding: {
    codePages: ['cp437', 'cp850', 'cp858', 'windows1252', 'ascii'],
    preferredCodePage: 'cp437',
  },
  representability: { scripts: ['ascii', 'latin'] },
  transliteration: { enabled: true },
};

// Base ASCII map, applied before extended multi-char/stroke folding and NFD stripping.
const LATIN_ASCII_MAP: Record<string, string> = {
  Ä: 'AE',
  Ö: 'OE',
  Ü: 'UE',
  ä: 'ae',
  ö: 'oe',
  ü: 'ue',
  ß: 'ss',
  Ç: 'C',
  ç: 'c',
  Ë: 'E',
  ë: 'e',
};

const LATIN_EXTENDED_ASCII_MAP: Record<string, string> = {
  Æ: 'AE',
  æ: 'ae',
  Œ: 'OE',
  œ: 'oe',
  Ø: 'O',
  ø: 'o',
  Ł: 'L',
  ł: 'l',
  Đ: 'D',
  đ: 'd',
  Ð: 'D',
  ð: 'd',
  Þ: 'TH',
  þ: 'th',
  Ğ: 'G',
  ğ: 'g',
  İ: 'I',
  ı: 'i',
  Ş: 'S',
  ş: 's',
  Ơ: 'O',
  ơ: 'o',
  Ư: 'U',
  ư: 'u',
};

const LATIN_PUNCTUATION_ASCII_MAP: Record<string, string> = {
  Ɓ: 'B',
  ɓ: 'b',
  Ɗ: 'D',
  ɗ: 'd',
  Ƙ: 'K',
  ƙ: 'k',
  '×': 'x',
  '¡': '',
  '¿': '',
  '‘': "'",
  '’': "'",
  '“': '"',
  '”': '"',
  '«': '"',
  '»': '"',
  '–': '-',
  '—': '-',
  '…': '.',
  '\u00A0': ' ',
  '\u202F': ' ',
};

const CODE_PAGE_CHARACTERS: Record<Exclude<ThermalCodePage, 'ascii'>, string> = {
  cp437:
    'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ',
  cp850:
    'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´­±‗¾¶§÷¸°¨·¹³²■ ',
  cp858:
    'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈ€ÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´­±‗¾¶§÷¸°¨·¹³²■ ',
  windows1252:
    '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜š›œžŸÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖØÙÚÛÜÝÞßàáâãäåæçèéêëìíîïðñòóôõöøùúûüýþÿ',
};

const ARABIC_SCRIPT_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const ARABIC_SCRIPT_GLOBAL_RE =
  /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g;
const SHAPING_ALLOWED_GLOBAL_RE = /[\u200C\u200D\u200F\u2026]/g;
const LATIN_LETTER_RE = /\p{Script=Latin}/u;
const LETTER_RE = /\p{Letter}/u;

function codePageCanRepresent(text: string, codePage: ThermalCodePage): boolean {
  if (codePage === 'ascii') return !/[^\x00-\x7F]/.test(text);
  const characters = CODE_PAGE_CHARACTERS[codePage];
  return [...text].every((character) => character <= '\x7F' || characters.includes(character));
}

function transliterateThermalText(text: string, capabilities: ThermalPrinterCapabilities): string {
  if (!capabilities.transliteration.enabled) return text;
  if (capabilities.representability.scripts.includes('latin')) {
    const hasNativeCodePage = capabilities.encoding.codePages.some(
      (codePage) => codePage !== 'ascii' && codePageCanRepresent(text, codePage),
    );
    if (hasNativeCodePage) return text;
  }
  const withBaseMap = foldBaseLatin(text);
  // With image output off, an ASCII-only printer has no other way to print an accented letter.
  // Lines with Arabic script keep their accents, so a mixed line is still refused.
  if (
    capabilities.raster.enabled ||
    capabilities.representability.scripts.includes('latin') ||
    hasArabicScript(text)
  )
    return withBaseMap;
  return foldLatinPunctuation(stripLatinAccents(nameLatinCurrencies(withBaseMap)));
}

function foldBaseLatin(text: string): string {
  return text.replace(/[À-ÿ]/g, (character) => LATIN_ASCII_MAP[character] ?? character);
}

/** The symbols zł and Kč become their codes, since "zl" and "Kc" would change the currency shown. */
function nameLatinCurrencies(text: string): string {
  return text.replace(/(?<!\p{L})(zł|Kč)(?!\p{L})/gu, (symbol) =>
    symbol === 'zł' ? 'PLN' : 'CZK',
  );
}

/** N° becomes No; a degree or ordinal sign after a digit stays, since "12o" could read as 120. */
function foldLatinPunctuation(text: string): string {
  return text
    .replace(/(?<!\p{L})([Nn]\.?)[°º]/gu, '$1o')
    .replace(
      /[ƁɓƊɗƘƙ×¡¿‘’“”«»–—…\u00A0\u202F]/g,
      (character) => LATIN_PUNCTUATION_ASCII_MAP[character] ?? character,
    );
}

function stripLatinAccents(text: string): string {
  return [...text]
    .map((character) => LATIN_EXTENDED_ASCII_MAP[character] ?? character)
    .join('')
    .replace(/\p{Script=Latin}\p{Mark}*/gu, (segment) =>
      segment
        .normalize('NFD')
        .replace(/\p{Diacritic}/gu, '')
        .normalize('NFC'),
    );
}

/** The symbol as this printer can show it, or null when the caller must use an ASCII code. */
export function representableCurrencySymbol(
  symbol: string,
  capabilities: ThermalPrinterCapabilities,
): string | null {
  if (!symbol.trim()) return null;
  // A symbol such as zł must become PLN, never a letter-stripped "zl".
  if (!capabilities.representability.scripts.includes('latin'))
    return /[^\x00-\x7F]/.test(symbol) ? null : symbol;
  const normalized = normalizeThermalText(symbol, capabilities);
  return selectThermalCodePage(normalized, capabilities) === null ? null : normalized;
}

export function normalizeThermalText(
  text: string,
  capabilities: ThermalPrinterCapabilities,
): string {
  if (capabilities.raster.enabled === true && !isThermalTextRepresentable(text, capabilities)) {
    return text;
  }
  if (!capabilities.transliteration.enabled) return text;
  if (capabilities.representability.scripts.includes('latin')) {
    const hasNativeCodePage = capabilities.encoding.codePages.some(
      (codePage) => codePage !== 'ascii' && codePageCanRepresent(text, codePage),
    );
    if (hasNativeCodePage) return text;
    return stripLatinAccents(nameLatinCurrencies(foldBaseLatin(text)));
  }
  return transliterateThermalText(text, capabilities);
}

export function hasArabicScript(text: string): boolean {
  return ARABIC_SCRIPT_RE.test(text);
}

export function isArabicShapingSafeLine(text: string): boolean {
  if (!hasArabicScript(text)) return false;
  const textWithoutCurrency = stripCurrencyTokens(text);
  return !/[^\x00-\x7F]/.test(
    textWithoutCurrency.replace(ARABIC_SCRIPT_GLOBAL_RE, '').replace(SHAPING_ALLOWED_GLOBAL_RE, ''),
  );
}

export function selectThermalCodePage(
  text: string,
  capabilities: ThermalPrinterCapabilities,
): ThermalCodePage | null {
  const normalized = transliterateThermalText(text, capabilities);
  for (const codePage of capabilities.encoding.codePages) {
    if (codePageCanRepresent(normalized, codePage)) return codePage;
  }
  return null;
}

export function isThermalTextRepresentable(
  text: string,
  capabilities: ThermalPrinterCapabilities,
): boolean {
  const normalized = transliterateThermalText(text, capabilities);
  if (capabilities.shaping.arabic && isArabicShapingSafeLine(normalized)) return true;
  if (hasArabicScript(normalized)) return false;
  if (
    capabilities.representability.scripts.includes('latin') &&
    [...normalized].some(
      (character) => LETTER_RE.test(character) && !LATIN_LETTER_RE.test(character),
    )
  ) {
    return false;
  }
  return (
    selectThermalCodePage(normalized, capabilities) !== null &&
    capabilities.representability.scripts.includes('ascii') &&
    (!/[^\x00-\x7F]/.test(normalized) || capabilities.representability.scripts.includes('latin'))
  );
}

export function thermalTextFallback(
  value: string,
  fallback: string,
  capabilities: ThermalPrinterCapabilities,
): string {
  const normalized = transliterateThermalText(value, capabilities);
  return isThermalTextRepresentable(normalized, capabilities) ? normalized : fallback;
}

export function shouldUseOrderTypeFallback(
  localizedText: string,
  capabilities: ThermalPrinterCapabilities,
): boolean {
  if (capabilities.warnings.orderTypeFallback !== 'ascii') return false;
  const nativeCapabilities = capabilities.transliteration.enabled
    ? { ...capabilities, transliteration: { enabled: false } }
    : capabilities;
  return !isThermalTextRepresentable(localizedText, nativeCapabilities);
}

export function escPosCodePageId(codePage: ThermalCodePage): number {
  // ESC/POS values are the Epson-compatible IDs used by the shipped profiles.
  return { ascii: 0, cp437: 0, cp850: 2, cp858: 19, windows1252: 16 }[codePage];
}

export function mergeThermalCapabilities(
  capabilities: ThermalPrinterCapabilities | undefined,
  arabicShapingOverride?: boolean,
): ThermalPrinterCapabilities {
  const base = capabilities ?? GENERIC_THERMAL_CAPABILITIES;
  if (typeof arabicShapingOverride !== 'boolean') return base;
  return { ...base, shaping: { ...base.shaping, arabic: arabicShapingOverride } };
}
