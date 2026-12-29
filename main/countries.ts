import { getCountryCallingCode, type CountryCode } from 'libphonenumber-js';
import { isSyntacticallyValidCurrencyCode } from '../shared/print/currency';
import { defaultLocaleOptions, type CountryLocaleOptions } from './country-locale-options';
export { localeWithDigits } from './country-locale-options';
export type { CountryLocaleOptions };

export interface TaxIdFormat {
  // JS RegExp source (no slashes/flags) — validated case-insensitively.
  pattern: string;
  description: string;
}

export interface Country {
  code: string;
  name: string;
  currency: string;
  timezone: string;
  dialCode: string;
  locale: string;
  taxIdLabel?: string;
  taxName?: string;
  // Format enforced only when an official tax pack is active (undefined = no format enforced).
  taxIdFormat?: TaxIdFormat;
  // Locale display preferences available for this country (undefined = none).
  localeOptions?: CountryLocaleOptions;
}

const dn = new Intl.DisplayNames(['en'], { type: 'region' });

interface Row {
  locale: string;
  currency: string;
  tz: string;
  taxIdLabel?: string;
  taxName?: string;
  taxIdFormat?: TaxIdFormat;
  localeOptions?: CountryLocaleOptions;
}

const SUPPORTED: Record<string, Row> = {
  IN: {
    locale: 'en-IN',
    currency: 'INR',
    tz: 'Asia/Kolkata',
    taxIdLabel: 'GSTIN',
    taxName: 'GST',
    taxIdFormat: {
      pattern: '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$',
      description:
        '15 characters: 2-digit state code + 10-character PAN + entity code + "Z" + checksum (e.g. 29ABCDE1234F1Z5)',
    },
  },
  AR: {
    locale: 'es-AR',
    currency: 'ARS',
    tz: 'America/Argentina/Buenos_Aires',
    taxIdLabel: 'CUIT',
    taxName: 'IVA',
  },
  US: {
    locale: 'en-US',
    currency: 'USD',
    tz: 'America/New_York',
    taxIdLabel: 'EIN',
    taxName: 'Sales Tax',
  },
  CA: {
    locale: 'en-CA',
    currency: 'CAD',
    tz: 'America/Toronto',
    taxIdLabel: 'BN',
    taxName: 'GST/HST',
  },
  GB: { locale: 'en-GB', currency: 'GBP', tz: 'Europe/London', taxIdLabel: 'VAT', taxName: 'VAT' },
  TH: {
    locale: 'th-TH',
    currency: 'THB',
    tz: 'Asia/Bangkok',
    taxIdLabel: 'Tax ID',
    taxName: 'VAT',
  },
  SG: { locale: 'en-SG', currency: 'SGD', tz: 'Asia/Singapore', taxIdLabel: 'UEN', taxName: 'GST' },
  MY: { locale: 'ms-MY', currency: 'MYR', tz: 'Asia/Kuala_Lumpur', taxName: 'SST' },
  ID: { locale: 'id-ID', currency: 'IDR', tz: 'Asia/Jakarta', taxIdLabel: 'NPWP', taxName: 'VAT' },
  PH: { locale: 'en-PH', currency: 'PHP', tz: 'Asia/Manila', taxIdLabel: 'TIN', taxName: 'VAT' },
  VN: {
    locale: 'vi-VN',
    currency: 'VND',
    tz: 'Asia/Ho_Chi_Minh',
    taxIdLabel: 'MST',
    taxName: 'VAT',
  },
  AU: {
    locale: 'en-AU',
    currency: 'AUD',
    tz: 'Australia/Sydney',
    taxIdLabel: 'ABN',
    taxName: 'GST',
  },
  NZ: {
    locale: 'en-NZ',
    currency: 'NZD',
    tz: 'Pacific/Auckland',
    taxIdLabel: 'IRD',
    taxName: 'GST',
  },
  AE: { locale: 'ar-AE', currency: 'AED', tz: 'Asia/Dubai', taxIdLabel: 'TRN', taxName: 'VAT' },
  SA: { locale: 'ar-SA', currency: 'SAR', tz: 'Asia/Riyadh', taxIdLabel: 'VAT', taxName: 'VAT' },
  ZA: {
    locale: 'en-ZA',
    currency: 'ZAR',
    tz: 'Africa/Johannesburg',
    taxIdLabel: 'VAT',
    taxName: 'VAT',
  },
  MA: {
    locale: 'fr-MA',
    currency: 'MAD',
    tz: 'Africa/Casablanca',
    taxIdLabel: 'Tax ID',
    taxName: 'VAT',
  },
  KE: { locale: 'en-KE', currency: 'KES', tz: 'Africa/Nairobi', taxIdLabel: 'PIN', taxName: 'VAT' },
  NG: { locale: 'en-NG', currency: 'NGN', tz: 'Africa/Lagos', taxIdLabel: 'TIN', taxName: 'VAT' },
  BR: {
    locale: 'pt-BR',
    currency: 'BRL',
    tz: 'America/Sao_Paulo',
    taxIdLabel: 'CNPJ',
    taxName: 'ICMS',
  },
  MX: {
    locale: 'es-MX',
    currency: 'MXN',
    tz: 'America/Mexico_City',
    taxIdLabel: 'RFC',
    taxName: 'IVA',
  },
  CL: {
    locale: 'es-CL',
    currency: 'CLP',
    tz: 'America/Santiago',
    taxIdLabel: 'RUT',
    taxName: 'IVA',
  },
  UY: {
    locale: 'es-UY',
    currency: 'UYU',
    tz: 'America/Montevideo',
    taxIdLabel: 'RUT',
    taxName: 'IVA',
  },
  PY: {
    locale: 'es-PY',
    currency: 'PYG',
    tz: 'America/Asuncion',
    taxIdLabel: 'RUC',
    taxName: 'IVA',
  },
  JP: { locale: 'ja-JP', currency: 'JPY', tz: 'Asia/Tokyo', taxName: 'VAT' },
  KR: { locale: 'ko-KR', currency: 'KRW', tz: 'Asia/Seoul', taxIdLabel: 'BRN', taxName: 'VAT' },
  CN: { locale: 'zh-CN', currency: 'CNY', tz: 'Asia/Shanghai', taxIdLabel: 'USCC', taxName: 'VAT' },
  HK: { locale: 'zh-HK', currency: 'HKD', tz: 'Asia/Hong_Kong' },
  TW: { locale: 'zh-TW', currency: 'TWD', tz: 'Asia/Taipei', taxIdLabel: 'UBN', taxName: 'VAT' },
  PK: { locale: 'en-PK', currency: 'PKR', tz: 'Asia/Karachi', taxIdLabel: 'NTN', taxName: 'GST' },
  BD: { locale: 'bn-BD', currency: 'BDT', tz: 'Asia/Dhaka', taxIdLabel: 'TIN', taxName: 'VAT' },
  LK: { locale: 'en-LK', currency: 'LKR', tz: 'Asia/Colombo', taxIdLabel: 'TIN', taxName: 'VAT' },
  NP: { locale: 'ne-NP', currency: 'NPR', tz: 'Asia/Kathmandu', taxIdLabel: 'PAN', taxName: 'VAT' },
  EG: { locale: 'ar-EG', currency: 'EGP', tz: 'Africa/Cairo', taxIdLabel: 'TIN', taxName: 'VAT' },
  IL: { locale: 'he-IL', currency: 'ILS', tz: 'Asia/Jerusalem', taxName: 'VAT' },
  TR: {
    locale: 'tr-TR',
    currency: 'TRY',
    tz: 'Europe/Istanbul',
    taxIdLabel: 'VKN',
    taxName: 'KDV',
  },
  IR: {
    locale: 'fa-IR',
    currency: 'IRR',
    tz: 'Asia/Tehran',
    taxIdLabel: 'Economic Code',
    taxName: 'VAT',
    localeOptions: {
      currencyDisplay: ['rial', 'toman', 'toman_short'],
      digits: ['locale', 'latin'],
      calendar: ['locale', 'persian', 'gregorian'],
    },
  },

  // Eurozone
  DE: { locale: 'de-DE', currency: 'EUR', tz: 'Europe/Berlin', taxIdLabel: 'Steuernummer' },
  FR: { locale: 'fr-FR', currency: 'EUR', tz: 'Europe/Paris' },
  IT: { locale: 'it-IT', currency: 'EUR', tz: 'Europe/Rome' },
  ES: { locale: 'es-ES', currency: 'EUR', tz: 'Europe/Madrid' },
  PT: { locale: 'pt-PT', currency: 'EUR', tz: 'Europe/Lisbon' },
  NL: { locale: 'nl-NL', currency: 'EUR', tz: 'Europe/Amsterdam' },
  BE: { locale: 'nl-BE', currency: 'EUR', tz: 'Europe/Brussels' },
  IE: { locale: 'en-IE', currency: 'EUR', tz: 'Europe/Dublin' },
  AT: { locale: 'de-AT', currency: 'EUR', tz: 'Europe/Vienna' },
  GR: { locale: 'el-GR', currency: 'EUR', tz: 'Europe/Athens' },
  FI: { locale: 'fi-FI', currency: 'EUR', tz: 'Europe/Helsinki' },
  LU: { locale: 'fr-LU', currency: 'EUR', tz: 'Europe/Luxembourg' },
  MT: { locale: 'en-MT', currency: 'EUR', tz: 'Europe/Malta' },
  CY: { locale: 'el-CY', currency: 'EUR', tz: 'Asia/Nicosia' },
  SK: { locale: 'sk-SK', currency: 'EUR', tz: 'Europe/Bratislava' },
  SI: { locale: 'sl-SI', currency: 'EUR', tz: 'Europe/Ljubljana' },
  EE: { locale: 'et-EE', currency: 'EUR', tz: 'Europe/Tallinn' },
  LV: { locale: 'lv-LV', currency: 'EUR', tz: 'Europe/Riga' },
  LT: { locale: 'lt-LT', currency: 'EUR', tz: 'Europe/Vilnius' },
  HR: { locale: 'hr-HR', currency: 'EUR', tz: 'Europe/Zagreb' },
  AD: { locale: 'ca-AD', currency: 'EUR', tz: 'Europe/Andorra' },
  AX: { locale: 'sv-AX', currency: 'EUR', tz: 'Europe/Mariehamn' },
  MC: { locale: 'fr-MC', currency: 'EUR', tz: 'Europe/Monaco' },
  ME: { locale: 'sr-ME', currency: 'EUR', tz: 'Europe/Podgorica' },
  SM: { locale: 'it-SM', currency: 'EUR', tz: 'Europe/San_Marino' },
  VA: { locale: 'it-VA', currency: 'EUR', tz: 'Europe/Vatican' },
  XK: { locale: 'sq-XK', currency: 'EUR', tz: 'Europe/Belgrade' },

  // Europe (non-euro)
  CH: { locale: 'de-CH', currency: 'CHF', tz: 'Europe/Zurich' },
  SE: { locale: 'sv-SE', currency: 'SEK', tz: 'Europe/Stockholm' },
  NO: { locale: 'nb-NO', currency: 'NOK', tz: 'Europe/Oslo' },
  DK: { locale: 'da-DK', currency: 'DKK', tz: 'Europe/Copenhagen' },
  PL: { locale: 'pl-PL', currency: 'PLN', tz: 'Europe/Warsaw' },
  CZ: { locale: 'cs-CZ', currency: 'CZK', tz: 'Europe/Prague' },
  HU: { locale: 'hu-HU', currency: 'HUF', tz: 'Europe/Budapest' },
  RO: { locale: 'ro-RO', currency: 'RON', tz: 'Europe/Bucharest' },
  BG: { locale: 'bg-BG', currency: 'BGN', tz: 'Europe/Sofia' },
  IS: { locale: 'is-IS', currency: 'ISK', tz: 'Atlantic/Reykjavik' },
  RS: { locale: 'sr-RS', currency: 'RSD', tz: 'Europe/Belgrade' },
  UA: { locale: 'uk-UA', currency: 'UAH', tz: 'Europe/Kyiv' },
  AL: { locale: 'sq-AL', currency: 'ALL', tz: 'Europe/Tirane' },
  MK: { locale: 'mk-MK', currency: 'MKD', tz: 'Europe/Skopje' },
  BA: { locale: 'bs-BA', currency: 'BAM', tz: 'Europe/Sarajevo' },
  MD: { locale: 'ro-MD', currency: 'MDL', tz: 'Europe/Chisinau' },
  GE: { locale: 'ka-GE', currency: 'GEL', tz: 'Asia/Tbilisi' },
  AM: { locale: 'hy-AM', currency: 'AMD', tz: 'Asia/Yerevan' },
  AZ: { locale: 'az-AZ', currency: 'AZN', tz: 'Asia/Baku' },
  BY: { locale: 'be-BY', currency: 'BYN', tz: 'Europe/Minsk' },
  FO: { locale: 'fo-FO', currency: 'DKK', tz: 'Atlantic/Faroe' },
  GG: { locale: 'en-GG', currency: 'GBP', tz: 'Europe/Guernsey' },
  GI: { locale: 'en-GI', currency: 'GIP', tz: 'Europe/Gibraltar' },
  IM: { locale: 'en-IM', currency: 'GBP', tz: 'Europe/Isle_of_Man' },
  JE: { locale: 'en-JE', currency: 'GBP', tz: 'Europe/Jersey' },
  LI: { locale: 'de-LI', currency: 'CHF', tz: 'Europe/Vaduz' },
  RU: { locale: 'ru-RU', currency: 'RUB', tz: 'Europe/Moscow' },
  SJ: { locale: 'nb-SJ', currency: 'NOK', tz: 'Arctic/Longyearbyen' },

  // Middle East (GCC & Levant)
  QA: { locale: 'ar-QA', currency: 'QAR', tz: 'Asia/Qatar' },
  KW: { locale: 'ar-KW', currency: 'KWD', tz: 'Asia/Kuwait' },
  BH: { locale: 'ar-BH', currency: 'BHD', tz: 'Asia/Bahrain' },
  OM: { locale: 'ar-OM', currency: 'OMR', tz: 'Asia/Muscat' },
  JO: { locale: 'ar-JO', currency: 'JOD', tz: 'Asia/Amman' },
  LB: { locale: 'ar-LB', currency: 'LBP', tz: 'Asia/Beirut' },
  SY: { locale: 'ar-SY', currency: 'SYP', tz: 'Asia/Damascus' },
  IQ: { locale: 'ar-IQ', currency: 'IQD', tz: 'Asia/Baghdad' },
  YE: { locale: 'ar-YE', currency: 'YER', tz: 'Asia/Aden' },
  PS: { locale: 'ar-PS', currency: 'ILS', tz: 'Asia/Hebron' },

  // Africa
  GH: { locale: 'en-GH', currency: 'GHS', tz: 'Africa/Accra' },
  TZ: { locale: 'en-TZ', currency: 'TZS', tz: 'Africa/Dar_es_Salaam' },
  UG: { locale: 'en-UG', currency: 'UGX', tz: 'Africa/Kampala' },
  ET: { locale: 'am-ET', currency: 'ETB', tz: 'Africa/Addis_Ababa' },
  RW: { locale: 'en-RW', currency: 'RWF', tz: 'Africa/Kigali' },
  CI: { locale: 'fr-CI', currency: 'XOF', tz: 'Africa/Abidjan' },
  SN: { locale: 'fr-SN', currency: 'XOF', tz: 'Africa/Dakar' },
  CM: { locale: 'fr-CM', currency: 'XAF', tz: 'Africa/Douala' },
  ZM: { locale: 'en-ZM', currency: 'ZMW', tz: 'Africa/Lusaka' },
  MU: { locale: 'en-MU', currency: 'MUR', tz: 'Indian/Mauritius' },
  TN: { locale: 'ar-TN', currency: 'TND', tz: 'Africa/Tunis' },
  DZ: { locale: 'ar-DZ', currency: 'DZD', tz: 'Africa/Algiers' },
  BW: { locale: 'en-BW', currency: 'BWP', tz: 'Africa/Gaborone' },
  NA: { locale: 'en-NA', currency: 'NAD', tz: 'Africa/Windhoek' },
  MZ: { locale: 'pt-MZ', currency: 'MZN', tz: 'Africa/Maputo' },
  AO: { locale: 'pt-AO', currency: 'AOA', tz: 'Africa/Luanda' },
  AC: { locale: 'en-AC', currency: 'SHP', tz: 'Atlantic/St_Helena' },
  BF: { locale: 'fr-BF', currency: 'XOF', tz: 'Africa/Ouagadougou' },
  BI: { locale: 'fr-BI', currency: 'BIF', tz: 'Africa/Bujumbura' },
  BJ: { locale: 'fr-BJ', currency: 'XOF', tz: 'Africa/Porto-Novo' },
  CD: { locale: 'fr-CD', currency: 'CDF', tz: 'Africa/Kinshasa' },
  CF: { locale: 'fr-CF', currency: 'XAF', tz: 'Africa/Bangui' },
  CG: { locale: 'fr-CG', currency: 'XAF', tz: 'Africa/Brazzaville' },
  // pt-PT avoids CLDR's U+200B zero-width-space narrowSymbol for CVE in pt-CV.
  CV: { locale: 'pt-PT', currency: 'CVE', tz: 'Atlantic/Cape_Verde' },
  DJ: { locale: 'fr-DJ', currency: 'DJF', tz: 'Africa/Djibouti' },
  EH: { locale: 'ar-EH', currency: 'MAD', tz: 'Africa/El_Aaiun' },
  ER: { locale: 'ti-ER', currency: 'ERN', tz: 'Africa/Asmara' },
  GA: { locale: 'fr-GA', currency: 'XAF', tz: 'Africa/Libreville' },
  GM: { locale: 'en-GM', currency: 'GMD', tz: 'Africa/Banjul' },
  GN: { locale: 'fr-GN', currency: 'GNF', tz: 'Africa/Conakry' },
  GQ: { locale: 'es-GQ', currency: 'XAF', tz: 'Africa/Malabo' },
  GW: { locale: 'pt-GW', currency: 'XOF', tz: 'Africa/Bissau' },
  KM: { locale: 'fr-KM', currency: 'KMF', tz: 'Indian/Comoro' },
  LR: { locale: 'en-LR', currency: 'LRD', tz: 'Africa/Monrovia' },
  LS: { locale: 'en-LS', currency: 'LSL', tz: 'Africa/Maseru' },
  LY: { locale: 'ar-LY', currency: 'LYD', tz: 'Africa/Tripoli' },
  MG: { locale: 'fr-MG', currency: 'MGA', tz: 'Indian/Antananarivo' },
  ML: { locale: 'fr-ML', currency: 'XOF', tz: 'Africa/Bamako' },
  MR: { locale: 'ar-MR', currency: 'MRU', tz: 'Africa/Nouakchott' },
  MW: { locale: 'en-MW', currency: 'MWK', tz: 'Africa/Blantyre' },
  NE: { locale: 'fr-NE', currency: 'XOF', tz: 'Africa/Niamey' },
  RE: { locale: 'fr-RE', currency: 'EUR', tz: 'Indian/Reunion' },
  SC: { locale: 'en-SC', currency: 'SCR', tz: 'Indian/Mahe' },
  SD: { locale: 'ar-SD', currency: 'SDG', tz: 'Africa/Khartoum' },
  SH: { locale: 'en-SH', currency: 'SHP', tz: 'Atlantic/St_Helena' },
  SL: { locale: 'en-SL', currency: 'SLE', tz: 'Africa/Freetown' },
  SO: { locale: 'so-SO', currency: 'SOS', tz: 'Africa/Mogadishu' },
  SS: { locale: 'en-SS', currency: 'SSP', tz: 'Africa/Juba' },
  ST: { locale: 'pt-ST', currency: 'STN', tz: 'Africa/Sao_Tome' },
  SZ: { locale: 'en-SZ', currency: 'SZL', tz: 'Africa/Mbabane' },
  TA: { locale: 'en-TA', currency: 'GBP', tz: 'Atlantic/St_Helena' },
  TD: { locale: 'fr-TD', currency: 'XAF', tz: 'Africa/Ndjamena' },
  TG: { locale: 'fr-TG', currency: 'XOF', tz: 'Africa/Lome' },
  YT: { locale: 'fr-YT', currency: 'EUR', tz: 'Indian/Mayotte' },
  ZW: { locale: 'en-ZW', currency: 'USD', tz: 'Africa/Harare' },

  // Asia (remaining)
  KZ: { locale: 'kk-KZ', currency: 'KZT', tz: 'Asia/Almaty' },
  UZ: { locale: 'uz-UZ', currency: 'UZS', tz: 'Asia/Tashkent' },
  MN: { locale: 'mn-MN', currency: 'MNT', tz: 'Asia/Ulaanbaatar' },
  MM: { locale: 'my-MM', currency: 'MMK', tz: 'Asia/Yangon' },
  KH: { locale: 'km-KH', currency: 'KHR', tz: 'Asia/Phnom_Penh' },
  LA: { locale: 'lo-LA', currency: 'LAK', tz: 'Asia/Vientiane' },
  BN: { locale: 'ms-BN', currency: 'BND', tz: 'Asia/Brunei' },
  MO: { locale: 'zh-MO', currency: 'MOP', tz: 'Asia/Macau' },
  MV: { locale: 'dv-MV', currency: 'MVR', tz: 'Indian/Maldives' },
  BT: { locale: 'dz-BT', currency: 'BTN', tz: 'Asia/Thimphu' },
  AF: { locale: 'fa-AF', currency: 'AFN', tz: 'Asia/Kabul' },
  CC: { locale: 'en-CC', currency: 'AUD', tz: 'Indian/Cocos' },
  CX: { locale: 'en-CX', currency: 'AUD', tz: 'Indian/Christmas' },
  IO: { locale: 'en-IO', currency: 'USD', tz: 'Indian/Chagos' },
  KG: { locale: 'ky-KG', currency: 'KGS', tz: 'Asia/Bishkek' },
  KP: { locale: 'ko-KP', currency: 'KPW', tz: 'Asia/Pyongyang' },
  TJ: { locale: 'tg-TJ', currency: 'TJS', tz: 'Asia/Dushanbe' },
  TL: { locale: 'pt-TL', currency: 'USD', tz: 'Asia/Dili' },
  TM: { locale: 'tk-TM', currency: 'TMT', tz: 'Asia/Ashgabat' },

  // Americas (remaining)
  GT: { locale: 'es-GT', currency: 'GTQ', tz: 'America/Guatemala' },
  CR: { locale: 'es-CR', currency: 'CRC', tz: 'America/Costa_Rica' },
  PA: { locale: 'es-PA', currency: 'PAB', tz: 'America/Panama' },
  DO: { locale: 'es-DO', currency: 'DOP', tz: 'America/Santo_Domingo' },
  HN: { locale: 'es-HN', currency: 'HNL', tz: 'America/Tegucigalpa' },
  SV: { locale: 'es-SV', currency: 'USD', tz: 'America/El_Salvador' },
  NI: { locale: 'es-NI', currency: 'NIO', tz: 'America/Managua' },
  BZ: { locale: 'en-BZ', currency: 'BZD', tz: 'America/Belize' },
  JM: { locale: 'en-JM', currency: 'JMD', tz: 'America/Jamaica' },
  TT: { locale: 'en-TT', currency: 'TTD', tz: 'America/Port_of_Spain' },
  BS: { locale: 'en-BS', currency: 'BSD', tz: 'America/Nassau' },
  BB: { locale: 'en-BB', currency: 'BBD', tz: 'America/Barbados' },
  HT: { locale: 'fr-HT', currency: 'HTG', tz: 'America/Port-au-Prince' },
  BO: { locale: 'es-BO', currency: 'BOB', tz: 'America/La_Paz' },
  EC: { locale: 'es-EC', currency: 'USD', tz: 'America/Guayaquil' },
  CO: { locale: 'es-CO', currency: 'COP', tz: 'America/Bogota' },
  PE: { locale: 'es-PE', currency: 'PEN', tz: 'America/Lima' },
  VE: { locale: 'es-VE', currency: 'VES', tz: 'America/Caracas' },
  AG: { locale: 'en-AG', currency: 'XCD', tz: 'America/Antigua' },
  AI: { locale: 'en-AI', currency: 'XCD', tz: 'America/Anguilla' },
  AW: { locale: 'nl-AW', currency: 'AWG', tz: 'America/Aruba' },
  BL: { locale: 'fr-BL', currency: 'EUR', tz: 'America/St_Barthelemy' },
  BM: { locale: 'en-BM', currency: 'BMD', tz: 'Atlantic/Bermuda' },
  BQ: { locale: 'nl-BQ', currency: 'USD', tz: 'America/Kralendijk' },
  CU: { locale: 'es-CU', currency: 'CUP', tz: 'America/Havana' },
  CW: { locale: 'nl-CW', currency: 'XCG', tz: 'America/Curacao' },
  DM: { locale: 'en-DM', currency: 'XCD', tz: 'America/Dominica' },
  FK: { locale: 'en-FK', currency: 'FKP', tz: 'Atlantic/Stanley' },
  GD: { locale: 'en-GD', currency: 'XCD', tz: 'America/Grenada' },
  GF: { locale: 'fr-GF', currency: 'EUR', tz: 'America/Cayenne' },
  GL: { locale: 'kl-GL', currency: 'DKK', tz: 'America/Nuuk' },
  GP: { locale: 'fr-GP', currency: 'EUR', tz: 'America/Guadeloupe' },
  GY: { locale: 'en-GY', currency: 'GYD', tz: 'America/Guyana' },
  KN: { locale: 'en-KN', currency: 'XCD', tz: 'America/St_Kitts' },
  KY: { locale: 'en-KY', currency: 'KYD', tz: 'America/Cayman' },
  LC: { locale: 'en-LC', currency: 'XCD', tz: 'America/St_Lucia' },
  MF: { locale: 'fr-MF', currency: 'EUR', tz: 'America/Marigot' },
  MQ: { locale: 'fr-MQ', currency: 'EUR', tz: 'America/Martinique' },
  MS: { locale: 'en-MS', currency: 'XCD', tz: 'America/Montserrat' },
  PM: { locale: 'fr-PM', currency: 'EUR', tz: 'America/Miquelon' },
  PR: { locale: 'es-PR', currency: 'USD', tz: 'America/Puerto_Rico' },
  SR: { locale: 'nl-SR', currency: 'SRD', tz: 'America/Paramaribo' },
  SX: { locale: 'en-SX', currency: 'XCG', tz: 'America/Lower_Princes' },
  TC: { locale: 'en-TC', currency: 'USD', tz: 'America/Grand_Turk' },
  VC: { locale: 'en-VC', currency: 'XCD', tz: 'America/St_Vincent' },
  VG: { locale: 'en-VG', currency: 'USD', tz: 'America/Tortola' },
  VI: { locale: 'en-VI', currency: 'USD', tz: 'America/St_Thomas' },

  // Oceania (remaining)
  FJ: { locale: 'en-FJ', currency: 'FJD', tz: 'Pacific/Fiji' },
  PG: { locale: 'en-PG', currency: 'PGK', tz: 'Pacific/Port_Moresby' },
  AS: { locale: 'en-AS', currency: 'USD', tz: 'Pacific/Pago_Pago' },
  CK: { locale: 'en-CK', currency: 'NZD', tz: 'Pacific/Rarotonga' },
  FM: { locale: 'en-FM', currency: 'USD', tz: 'Pacific/Pohnpei' },
  GU: { locale: 'en-GU', currency: 'USD', tz: 'Pacific/Guam' },
  KI: { locale: 'en-KI', currency: 'AUD', tz: 'Pacific/Tarawa' },
  MH: { locale: 'en-MH', currency: 'USD', tz: 'Pacific/Majuro' },
  MP: { locale: 'en-MP', currency: 'USD', tz: 'Pacific/Saipan' },
  NC: { locale: 'fr-NC', currency: 'XPF', tz: 'Pacific/Noumea' },
  NF: { locale: 'en-NF', currency: 'AUD', tz: 'Pacific/Norfolk' },
  NR: { locale: 'en-NR', currency: 'AUD', tz: 'Pacific/Nauru' },
  NU: { locale: 'en-NU', currency: 'NZD', tz: 'Pacific/Niue' },
  PF: { locale: 'fr-PF', currency: 'XPF', tz: 'Pacific/Tahiti' },
  PW: { locale: 'en-PW', currency: 'USD', tz: 'Pacific/Palau' },
  SB: { locale: 'en-SB', currency: 'SBD', tz: 'Pacific/Guadalcanal' },
  TK: { locale: 'en-TK', currency: 'NZD', tz: 'Pacific/Fakaofo' },
  TO: { locale: 'to-TO', currency: 'TOP', tz: 'Pacific/Tongatapu' },
  TV: { locale: 'en-TV', currency: 'AUD', tz: 'Pacific/Funafuti' },
  VU: { locale: 'en-VU', currency: 'VUV', tz: 'Pacific/Efate' },
  WF: { locale: 'fr-WF', currency: 'XPF', tz: 'Pacific/Wallis' },
  WS: { locale: 'en-WS', currency: 'WST', tz: 'Pacific/Apia' },
};

function build(code: string): Country {
  const r = SUPPORTED[code];
  return {
    code,
    name: dn.of(code) ?? code,
    currency: r.currency,
    timezone: r.tz,
    dialCode: (() => {
      try {
        return `+${getCountryCallingCode(code as CountryCode)}`;
      } catch {
        return '+1';
      }
    })(),
    locale: r.locale,
    taxIdLabel: r.taxIdLabel,
    taxName: r.taxName,
    taxIdFormat: r.taxIdFormat,
    localeOptions: r.localeOptions ?? defaultLocaleOptions(code),
  };
}

export const COUNTRIES: Country[] = Object.keys(SUPPORTED)
  .map(build)
  .sort((a, b) => {
    if (a.code === 'IN') return -1;
    if (b.code === 'IN') return 1;
    if (a.code === 'AR') return -1;
    if (b.code === 'AR') return 1;
    return a.name.localeCompare(b.name);
  });

export const getCountryByCode = (code: string): Country | undefined => {
  if (!code) return undefined;
  return COUNTRIES.find((c) => c.code === code.toUpperCase());
};

// countryCode is required: regional settings come from signup, never from a
// fallback (docs/reference/product-invariants.md). Every caller resolves this from an
// already-configured store's settings/tenant, so RegionalNotConfiguredError
// here indicates a real bug upstream, not a state to silently paper over.
export function resolveTenantCurrency(currency: unknown, countryCode: string): string {
  // The country must be real before an explicit currency is ever trusted —
  // otherwise a syntactically-valid-but-bogus currency (e.g. 'ZZZ') masks an
  // unresolvable country and this never throws, silently processing money
  // under invalid regional settings.
  const country = getCountryByCode(countryCode);
  if (!country) throw new RegionalNotConfiguredError(countryCode);
  if (typeof currency === 'string') {
    const normalized = currency.trim().toUpperCase();
    if (isSyntacticallyValidCurrencyCode(normalized)) return normalized;
  }
  return country.currency;
}

// Neutral fallback preferences for locales without country-specific options.
const NEUTRAL_LOCALE_PREFERENCES = {
  currency_display: 'rial',
  number_digits: 'locale',
  calendar: 'locale',
} as const;

export type LocalePreferenceKey = keyof typeof NEUTRAL_LOCALE_PREFERENCES;

const LOCALE_OPTION_FIELDS: Record<LocalePreferenceKey, keyof CountryLocaleOptions> = {
  currency_display: 'currencyDisplay',
  number_digits: 'digits',
  calendar: 'calendar',
};

export function isLocalePreferenceKey(key: string): key is LocalePreferenceKey {
  return key === 'currency_display' || key === 'number_digits' || key === 'calendar';
}

export function isLocalePreferenceSupported(
  key: LocalePreferenceKey,
  value: string,
  countryCode: string,
): boolean {
  if (value === NEUTRAL_LOCALE_PREFERENCES[key]) return true;
  const options = getCountryByCode(countryCode)?.localeOptions?.[LOCALE_OPTION_FIELDS[key]];
  return Array.isArray(options) && (options as readonly string[]).includes(value);
}

export function resolveStoredLocalePreference(
  key: LocalePreferenceKey,
  stored: string | undefined,
  countryCode: string,
): string {
  if (stored && isLocalePreferenceSupported(key, stored, countryCode)) return stored;
  return NEUTRAL_LOCALE_PREFERENCES[key];
}

// Non-sterling pound currencies collapse to bare '£' under Intl narrowSymbol.
const NON_STERLING_POUND_CURRENCIES = new Set(['SYP', 'SSP']);

/** Resolves Intl currencyDisplay so non-sterling pound currencies never render bare '£'. */
export function resolveIntlCurrencyDisplay(
  currency: string,
  locale = 'en-US',
): 'narrowSymbol' | 'symbol' | 'code' {
  const normalized = typeof currency === 'string' ? currency.trim().toUpperCase() : '';
  if (!NON_STERLING_POUND_CURRENCIES.has(normalized)) return 'narrowSymbol';
  try {
    const symbol = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: normalized,
      currencyDisplay: 'symbol',
    })
      .formatToParts(0)
      .find((part) => part.type === 'currency')?.value;
    return symbol && symbol !== '£' && symbol !== '¤' ? 'symbol' : 'code';
  } catch {
    return 'code';
  }
}

export const getCurrencySymbol = (currency: string, locale = 'en-US'): string => {
  if (!currency) return currency;
  try {
    const currencyDisplay = resolveIntlCurrencyDisplay(currency, locale);
    const symbol = new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay })
      .formatToParts(0)
      .find((p) => p.type === 'currency')?.value;
    return symbol && symbol !== '¤' ? symbol : currency;
  } catch {
    return currency;
  }
};

// Iran/Persian display preferences (rendering only; stored amounts remain canonical IRR/Rial).
export type CurrencyDisplay = 'rial' | 'toman' | 'toman_short';
export type DigitMode = 'locale' | 'latin';
export type CalendarMode = 'locale' | 'persian' | 'gregorian';

export interface LocalePreferences {
  currencyDisplay?: CurrencyDisplay;
  digits?: DigitMode;
  calendar?: CalendarMode;
}

const IRAN_CURRENCY = 'IRR';
const TOMAN_PER_RIAL = 10;

const normalizePreferences = (prefs?: LocalePreferences): Required<LocalePreferences> => ({
  currencyDisplay: prefs?.currencyDisplay ?? 'rial',
  digits: prefs?.digits ?? 'locale',
  calendar: prefs?.calendar ?? 'locale',
});

export const formatCurrency = (amount: number, currency: string, locale = 'en-US'): string => {
  if (!currency) return amount.toFixed(2);
  try {
    const currencyDisplay = resolveIntlCurrencyDisplay(currency, locale);
    return new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay }).format(
      amount,
    );
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
};

// Currency display with Iran currencyDisplay/digits preferences applied.
export const formatMoney = (
  amount: number,
  currency: string,
  locale = 'en-US',
  prefs?: LocalePreferences,
): string => {
  const { currencyDisplay, digits } = normalizePreferences(prefs);
  const numberingSystem = digits === 'latin' ? 'latn' : undefined;

  if (currency === IRAN_CURRENCY && currencyDisplay !== 'rial') {
    // 1 Toman = 10 Rial; divide for display only, never for storage.
    const toman = amount / TOMAN_PER_RIAL;
    if (currencyDisplay === 'toman') {
      return `${formatNumber(toman, locale, numberingSystem)} تومان`;
    }
    // toman_short — colloquial shorthand, Persian/Latin suffix by digit mode.
    return `${formatNumber(toman, locale, numberingSystem)}${digits === 'latin' ? 'T' : 'ت'}`;
  }

  if (!currency) return formatNumber(amount, locale, numberingSystem);
  try {
    // Rial display is whole-unit text even though IRR arithmetic retains 2 digits.
    const fractionDigits = currency === IRAN_CURRENCY ? 0 : getCurrencyFractionDigits(currency);
    const formatted = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      currencyDisplay: resolveIntlCurrencyDisplay(currency, locale),
      numberingSystem,
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    }).format(amount);
    if (!formatted.includes('¤')) return formatted;
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      currencyDisplay: 'code',
      numberingSystem,
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    }).format(amount);
  } catch {
    return `${currency} ${formatNumber(amount, locale, numberingSystem)}`;
  }
};

export interface CurrencyUnitAdapter {
  scale: number;
  label: string;
  step: string;
  maxDecimals: number;
  toDisplay: (storedAmount: number) => number;
  toStored: (displayAmount: number) => number;
  formatInput: (displayAmount: number) => string;
}

// Resolves ISO 4217 decimal fraction digits for a currency code, falling back to 2.
export function getCurrencyFractionDigits(currency: string): number {
  if (!currency || typeof currency !== 'string') return 2;
  // FloCafe treats COP as a whole-peso currency in tenant arithmetic and display.
  if (currency === 'COP') return 0;
  if (currency === 'IRR') return 2;
  try {
    const formatter = new Intl.NumberFormat('en-US', { style: 'currency', currency });
    return formatter.resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

// Resolves the minor-unit factor (e.g. 1 for JPY, 100 for USD) for currency arithmetic.
export function getCurrencyMinorUnitFactor(currency: string): number {
  return Math.pow(10, getCurrencyFractionDigits(currency));
}

// Centralized adapter for input/display conversions across currencies and display preferences.
export const getCurrencyUnitAdapter = (
  currency: string,
  countryCode?: string,
  prefs?: LocalePreferences,
): CurrencyUnitAdapter => {
  const { currencyDisplay, digits } = normalizePreferences(prefs);
  if (currency === IRAN_CURRENCY && currencyDisplay !== 'rial') {
    const label = currencyDisplay === 'toman_short' ? (digits === 'latin' ? 'T' : 'ت') : 'تومان';
    return {
      scale: 0.1,
      label,
      step: '0.001',
      maxDecimals: 3,
      toDisplay: (storedAmount: number) => Number((storedAmount / TOMAN_PER_RIAL).toFixed(4)),
      toStored: (displayAmount: number) => Number((displayAmount * TOMAN_PER_RIAL).toFixed(2)),
      formatInput: (displayAmount: number) => String(Number(displayAmount.toFixed(3))),
    };
  }

  // Preserve existing Rial test invariant (step: '0.01', maxDecimals: 2)
  if (currency === IRAN_CURRENCY) {
    return {
      scale: 1,
      label: currency,
      step: '0.01',
      maxDecimals: 2,
      toDisplay: (storedAmount: number) => Number(storedAmount.toFixed(2)),
      toStored: (displayAmount: number) => Number(displayAmount.toFixed(2)),
      formatInput: (displayAmount: number) => String(Number(displayAmount.toFixed(2))),
    };
  }

  const decimals = getCurrencyFractionDigits(currency);
  const step = (10 ** -decimals).toFixed(decimals);
  return {
    scale: 1,
    label: currency,
    step,
    maxDecimals: decimals,
    toDisplay: (storedAmount: number) => Number(storedAmount.toFixed(decimals)),
    toStored: (displayAmount: number) => Number(displayAmount.toFixed(decimals)),
    formatInput: (displayAmount: number) => String(Number(displayAmount.toFixed(decimals))),
  };
};

export const formatCurrencyForTenant = (
  amount: number,
  countryCode: string,
  currency: string,
  prefs?: LocalePreferences,
): string => formatMoney(amount, currency, getCountryByCode(countryCode)?.locale ?? 'en-US', prefs);

// Formats a plain number using the given locale's digits and grouping.
export const formatNumber = (value: number, locale = 'en-US', numberingSystem?: string): string => {
  try {
    return new Intl.NumberFormat(locale, numberingSystem ? { numberingSystem } : undefined).format(
      value,
    );
  } catch {
    return String(value);
  }
};

// Formats a plain number using tenant locale and digit preferences.
export const formatNumberForTenant = (
  value: number,
  countryCode: string,
  prefs?: LocalePreferences,
): string => {
  const { digits } = normalizePreferences(prefs);
  return formatNumber(
    value,
    getCountryByCode(countryCode)?.locale ?? 'en-US',
    digits === 'latin' ? 'latn' : undefined,
  );
};

function calendarOption(calendar: CalendarMode): 'gregory' | 'persian' | undefined {
  if (calendar === 'gregorian') return 'gregory';
  if (calendar === 'persian') return 'persian';
  return undefined;
}

// Formats a date with tenant timezone, preferences, and optional UI locale override.
export const formatDateForTenant = (
  date: Date,
  countryCode: string,
  timezone: string,
  prefs?: LocalePreferences,
  options: Intl.DateTimeFormatOptions = {},
  localeOverride?: string,
): string => {
  const { digits, calendar } = normalizePreferences(prefs);
  const tenantLocale = getCountryByCode(countryCode)?.locale || 'en-US';
  const locale = localeOverride || tenantLocale;
  try {
    // Tenant preferences belong to the tenant profile; resolve defaults before UI override.
    const tenantDateDefaults = new Intl.DateTimeFormat(tenantLocale).resolvedOptions();
    const tenantNumberDefaults = new Intl.NumberFormat(tenantLocale).resolvedOptions();
    const numberingSystem = digits === 'latin' ? 'latn' : tenantNumberDefaults.numberingSystem;
    const calendarValue = calendarOption(calendar) || tenantDateDefaults.calendar;
    return new Intl.DateTimeFormat(locale, {
      timeZone: timezone,
      ...(numberingSystem ? { numberingSystem } : {}),
      ...(calendarValue ? { calendar: calendarValue } : {}),
      ...options,
    }).format(date);
  } catch {
    return date.toISOString();
  }
};

export const countryName = (code: string): string => {
  try {
    return dn.of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
};

// Sourced via native Intl API (offline-first, no bundled tz database).
export const listTimeZones = (): string[] => {
  try {
    const zones = Intl.supportedValuesOf('timeZone');
    return Array.isArray(zones) ? zones.slice().sort() : [];
  } catch {
    // Degrade to empty list if unsupported; selected value remains rendered as fallback.
    return [];
  }
};

// Validates IANA timezone identifier using native Intl.DateTimeFormat (offline-first).
export const isValidTimeZone = (value: unknown): boolean => {
  if (typeof value !== 'string' || value.length === 0 || value.length > 100) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
};

export const DEFAULT_COUNTRY_PROFILE = {
  dialCode: '+1',
  locale: 'en-US',
  taxIdLabel: 'Tax ID',
  taxName: 'Tax',
} as const;

// ── Regional snapshot (docs/architecture/regional-settings.md) ───────────────────────────
//
// The country chosen at signup, and the ISO 4217 currency that follows from
// it, are the only source of a store's regional identity. Everything else
// here is derived from that pair via Intl/ISO/IANA conventions — there is no
// default country, and no per-store override of symbol, position, or
// separators. Timezone is the one exception: country.timezone is only the
// fallback, and a valid stored settings.timezone overrides it, for stores in
// multi-zone countries. See docs/reference/product-invariants.md, "Regional settings
// come from signup, never from a fallback".

/** Thrown when a store has no resolvable country or, via the optional `field`,
 * another required regional setting (e.g. timezone). Callers should surface
 * this as a 409, not substitute a default. statusCode lets the many existing
 * `error.statusCode || 500` route catch blocks map it correctly without each
 * needing an explicit instanceof check. */
export class RegionalNotConfiguredError extends Error {
  readonly statusCode = 409;
  constructor(value: unknown, field: string = 'country') {
    super(`Regional settings are not configured (${field}: ${JSON.stringify(value)})`);
    this.name = 'RegionalNotConfiguredError';
  }
}

export interface RegionalSnapshot {
  country: string;
  locale: string;
  currency: string;
  currencySymbol: string;
  currencyPosition: 'prefix' | 'suffix';
  currencyFractionDigits: number;
  decimalSeparator: string;
  groupSeparator: string;
  timezone: string;
  preferences: { currencyDisplay: CurrencyDisplay; digits: DigitMode; calendar: CalendarMode };
}

// Whether the currency symbol renders before or after the amount for this locale/currency pair.
function regionalCurrencyPosition(locale: string, currency: string): 'prefix' | 'suffix' {
  try {
    const currencyDisplay = resolveIntlCurrencyDisplay(currency, locale);
    const parts = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      currencyDisplay,
    }).formatToParts(1);
    return parts.findIndex((part) => part.type === 'currency') <
      parts.findIndex((part) => part.type === 'integer')
      ? 'prefix'
      : 'suffix';
  } catch {
    return 'prefix';
  }
}

// Decimal and thousands-group separators for this locale, per CLDR via Intl.
function regionalNumberSeparators(locale: string): {
  decimalSeparator: string;
  groupSeparator: string;
} {
  try {
    const parts = new Intl.NumberFormat(locale).formatToParts(12345.6);
    return {
      decimalSeparator: parts.find((part) => part.type === 'decimal')?.value ?? '.',
      groupSeparator: parts.find((part) => part.type === 'group')?.value ?? '',
    };
  } catch {
    return { decimalSeparator: '.', groupSeparator: ',' };
  }
}

/**
 * Resolves a store's regional identity from its settings. Pure: same
 * settings in, same snapshot out, no I/O. Throws RegionalNotConfiguredError
 * when the store has no resolvable country — callers must not substitute a
 * default rather than handling that.
 */
export function resolveRegionalSnapshot(
  settings: Record<string, string | undefined>,
): RegionalSnapshot {
  const country = getCountryByCode(settings.country ?? '');
  if (!country) throw new RegionalNotConfiguredError(settings.country);

  const currency = resolveTenantCurrency(settings.currency, country.code);
  const timezone = isValidTimeZone(settings.timezone)
    ? (settings.timezone as string)
    : country.timezone;
  const { decimalSeparator, groupSeparator } = regionalNumberSeparators(country.locale);

  return {
    country: country.code,
    locale: country.locale,
    currency,
    currencySymbol: getCurrencySymbol(currency, country.locale),
    currencyPosition: regionalCurrencyPosition(country.locale, currency),
    currencyFractionDigits: getCurrencyFractionDigits(currency),
    decimalSeparator,
    groupSeparator,
    timezone,
    preferences: {
      currencyDisplay: resolveStoredLocalePreference(
        'currency_display',
        settings.currency_display,
        country.code,
      ) as CurrencyDisplay,
      digits: resolveStoredLocalePreference(
        'number_digits',
        settings.number_digits,
        country.code,
      ) as DigitMode,
      calendar: resolveStoredLocalePreference(
        'calendar',
        settings.calendar,
        country.code,
      ) as CalendarMode,
    },
  };
}

type AmountFormat = Pick<
  RegionalSnapshot,
  'decimalSeparator' | 'groupSeparator' | 'currencySymbol' | 'locale'
>;

// True if `digits` either has no grouping at all, or its grouping exactly
// matches what Intl would produce for this locale — catching malformed
// grouping (e.g. "1,00" for en-US, a 2-digit trailing group) instead of
// silently stripping it into a wrong value. Locale-correct by construction
// (en-IN's 2-3-3 groups, not just Western 3s), not a hardcoded pattern.
function hasValidLocaleGrouping(
  digits: string,
  format: Pick<AmountFormat, 'groupSeparator' | 'locale'>,
): boolean {
  if (!format.groupSeparator || !digits.includes(format.groupSeparator)) return true;
  const rawDigits = digits.split(format.groupSeparator).join('');
  if (!/^\d+$/.test(rawDigits)) return false;
  try {
    const regrouped = new Intl.NumberFormat(format.locale, {
      useGrouping: true,
      numberingSystem: 'latn',
    }).format(BigInt(rawDigits));
    return regrouped === digits;
  } catch {
    return false;
  }
}

/**
 * Reduces a locale-formatted amount (as typed, or as pasted from a
 * spreadsheet cell) to plain ASCII decimal-point notation, per the
 * snapshot's own separators — never a hardcoded '.'/','. Strips group
 * separators and one occurrence of the snapshot's own currency symbol
 * (with the sign on either side of it, as Intl renders prefix-symbol
 * locales: "-R$ 1.234,56", "-$1,234.56"); swaps the decimal separator
 * to '.'. Returns null for anything that doesn't reduce to a plain
 * number: unknown text, a repeated or misplaced currency symbol, more
 * than one decimal separator, or grouping that doesn't match this
 * locale's actual pattern.
 */
export function canonicalizeLocalizedAmount(raw: string, format: AmountFormat): string | null {
  let cleaned = String(raw ?? '').trim();
  if (!cleaned) return null;

  // The sign may precede the symbol ("-R$ 50,00") or follow it
  // ("R$ -50,00", "-50,00 €"); accept one sign in either position.
  let sign = /^[+-]/.test(cleaned) ? cleaned[0] : '';
  if (sign) cleaned = cleaned.slice(1).trim();

  if (format.currencySymbol) {
    const symbolCount = cleaned.split(format.currencySymbol).length - 1;
    if (symbolCount > 1) return null;
    if (symbolCount === 1) {
      if (!cleaned.startsWith(format.currencySymbol) && !cleaned.endsWith(format.currencySymbol))
        return null;
      cleaned = cleaned.split(format.currencySymbol).join('').trim();
    }
  }

  if (!sign && /^[+-]/.test(cleaned)) {
    sign = cleaned[0];
    cleaned = cleaned.slice(1);
  }

  const decimalParts = format.decimalSeparator ? cleaned.split(format.decimalSeparator) : [cleaned];
  if (decimalParts.length > 2) return null;
  const [integerPart, fractionPart] = decimalParts;

  if (!hasValidLocaleGrouping(integerPart, format)) return null;
  const normalizedInteger = format.groupSeparator
    ? integerPart.split(format.groupSeparator).join('')
    : integerPart;
  const normalized =
    fractionPart !== undefined ? `${normalizedInteger}.${fractionPart}` : normalizedInteger;

  if (!normalized || !/^\d*\.?\d*$/.test(normalized)) return null;
  return sign + normalized;
}

/**
 * Formats an amount for a CSV cell using the snapshot's decimal separator,
 * with ASCII digits and no grouping — CSV numeric fields are not grouped,
 * so canonicalizeLocalizedAmount can read the value straight back. Preserves
 * the value's own precision rather than rounding to currencyFractionDigits:
 * a stored price can carry more precision than its currency's nominal
 * fraction digits (nothing currently enforces that at write time), and
 * rounding on export would silently change the stored value on re-import.
 */
export function formatAmountForCsv(
  value: number,
  snapshot: Pick<RegionalSnapshot, 'decimalSeparator'>,
): string {
  const plain = String(value);
  return snapshot.decimalSeparator === '.' ? plain : plain.replace('.', snapshot.decimalSeparator);
}
