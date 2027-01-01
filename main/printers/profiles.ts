import { findDbProfile, findDbProfileById } from './capability-db';
import {
  GENERIC_THERMAL_CAPABILITIES,
  LATIN_THERMAL_CAPABILITIES,
  mergeThermalCapabilities,
  type ThermalPrinterCapabilities,
} from '../../shared/print/thermal-capabilities';

export type PrinterCommandSet = 'escpos';
export type PrinterCutMode = 'full' | 'partial';

export interface SupportedPrinterProfile {
  id: string;
  make: string;
  model: string;
  aliases: string[];
  commandSet: PrinterCommandSet;
  defaultPaperWidth:
    | 'cols-32'
    | 'cols-36'
    | 'cols-40'
    | 'cols-42'
    | 'cols-44'
    | 'cols-48'
    | '58mm'
    | '58mm-36'
    | '80mm-42'
    | '80mm';
  defaultPort: number;
  fontAColumns: number;
  fontBColumns: number;
  printWidthMm?: number;
  cutMode: PrinterCutMode;
  /** Legacy override for Arabic shaping capability. @deprecated Use capabilities.shaping.arabic. */
  arabicShaping?: boolean;
  /** Text encoding, shaping, representability, transliteration, and warning policy. */
  capabilities: ThermalPrinterCapabilities;
  notes?: string;
}

export const SUPPORTED_PRINTER_PROFILES: SupportedPrinterProfile[] = [
  {
    id: 'xprinter-xp-v320m-v330m',
    make: 'Xprinter',
    model: 'XP-V320M / XP-V330M',
    aliases: ['xprinter xp-v320m', 'xprinter xp-v330m', 'xp-v320m', 'xp-v330m', 'v320m', 'v330m'],
    commandSet: 'escpos',
    defaultPaperWidth: 'cols-48',
    defaultPort: 9100,
    fontAColumns: 48,
    fontBColumns: 64,
    printWidthMm: 72,
    cutMode: 'partial',
    capabilities: {
      ...LATIN_THERMAL_CAPABILITIES,
      raster: {
        enabled: true,
        widthDots: 576,
        maxBandHeight: 200,
        modes: ['mixed', 'whole-receipt'],
      },
    },
    notes:
      '80mm ESC/POS receipt printer. This profile declares 72mm print width and 576 dots/line, which is 48 Font A and 64 Font B columns; vendor listings also give 42/56 for the 512-dot variant, which is what generic-escpos-80 assumes.',
  },
  {
    id: 'escpos-impact-76',
    make: 'Epson',
    model: 'TM-U220 / 76mm Impact',
    aliases: [
      'epson tm-u',
      'epson tm u',
      'tm-u series',
      'tm u series',
      'tm-u220',
      'tm u220',
      'tm-u220a',
      'tm-u220b',
      'tm-u220d',
      'tm-u230',
      'tm u230',
      'tm-u',
      'u220',
      'srp-275',
      'srp-270',
      'bixolon srp-275',
      'xp-76',
      'xp-76i',
      'xp-c76',
      'xprinter xp-76',
      '76mm impact',
      'impact 76',
    ],
    commandSet: 'escpos',
    defaultPaperWidth: 'cols-32',
    defaultPort: 9100,
    fontAColumns: 32,
    fontBColumns: 40,
    printWidthMm: 64,
    cutMode: 'partial',
    capabilities: {
      ...LATIN_THERMAL_CAPABILITIES,
      raster: {
        enabled: false,
        widthDots: 0,
        maxBandHeight: 0,
        modes: [],
      },
    },
    notes:
      '76mm (3-inch) ESC/POS impact / dot-matrix receipt & kitchen printer (Epson TM-U220A/B/D, Bixolon SRP-275, Xprinter XP-76). Raster graphics (GS v 0) and native QR commands are disabled.',
  },
  {
    id: 'epson-tm-series',
    make: 'Epson',
    model: 'TM Series ESC/POS',
    aliases: [
      'epson tm',
      'tm series',
      'epson tm-t',
      'epson tm-m',
      'epson tm-p',
      'epson tm-h',
      'tm-t',
      'tm t',
      'tm-m',
      'tm m',
      'tm-p',
      'tm p',
      'tm-h',
      'tm h',
      'tm-t88',
      'tm-t82',
      'tm-t81',
      'tm-t70',
      'tm-t60',
      'tm-t20',
      'tm-t100',
      'tm-m30',
      'tm-m10',
      'tm-m50',
      'tm-p20',
      'tm-p80',
      'tm-h600',
      'tm-h6000',
      'srp-330',
      'srp-350',
      'ct-s310',
      'ct-e351',
      'mp-4200',
    ],
    commandSet: 'escpos',
    defaultPaperWidth: 'cols-48',
    defaultPort: 9100,
    fontAColumns: 48,
    fontBColumns: 64,
    cutMode: 'partial',
    capabilities: {
      ...LATIN_THERMAL_CAPABILITIES,
      raster: {
        enabled: true,
        widthDots: 576,
        maxBandHeight: 200,
        modes: ['mixed', 'whole-receipt'],
      },
    },
  },
  {
    id: 'generic-escpos-80',
    make: 'Generic',
    model: 'ESC/POS 80mm',
    aliases: ['generic 80mm', '80mm thermal', 'thermal 80'],
    commandSet: 'escpos',
    defaultPaperWidth: 'cols-42',
    defaultPort: 9100,
    fontAColumns: 42,
    fontBColumns: 64,
    cutMode: 'full',
    capabilities: {
      ...GENERIC_THERMAL_CAPABILITIES,
      encoding: { codePages: ['ascii'], preferredCodePage: 'ascii' },
      raster: {
        enabled: true,
        widthDots: 576,
        maxBandHeight: 200,
        modes: ['mixed', 'whole-receipt'],
      },
    },
  },
  {
    id: 'generic-escpos-58',
    make: 'Generic',
    model: 'ESC/POS 58mm',
    aliases: ['generic 58mm', '58mm thermal', 'thermal 58'],
    commandSet: 'escpos',
    defaultPaperWidth: 'cols-32',
    defaultPort: 9100,
    fontAColumns: 32,
    fontBColumns: 56,
    cutMode: 'full',
    capabilities: {
      ...GENERIC_THERMAL_CAPABILITIES,
      encoding: { codePages: ['ascii'], preferredCodePage: 'ascii' },
      raster: {
        enabled: true,
        widthDots: 384,
        maxBandHeight: 200,
        modes: ['mixed', 'whole-receipt'],
      },
    },
  },
];

export function getSupportedPrinterProfiles(): SupportedPrinterProfile[] {
  return SUPPORTED_PRINTER_PROFILES;
}

export function isValidPrinterProfileId(value: unknown): value is string {
  return typeof value === 'string' && SUPPORTED_PRINTER_PROFILES.some((p) => p.id === value);
}

export function matchSupportedPrinterProfile(
  ...parts: Array<string | null | undefined>
): SupportedPrinterProfile | null {
  const haystack = parts.filter(Boolean).join(' ').toLowerCase().replace(/[_]+/g, '-');

  if (!haystack) return null;

  if (
    /\b(?:tm[-\s]?l\d*|ecotank|workforce|stylus|expression|et-\d\w*|wf-\d\w*|l3\d*|l4\d*)\b/.test(
      haystack,
    )
  ) {
    return null;
  }

  for (const profile of SUPPORTED_PRINTER_PROFILES) {
    if (profile.id === 'epson-tm-series' && /\b(?:tm[-\s]?u\w*|u220\w*|u230\w*)\b/.test(haystack)) {
      continue;
    }
    const tokens = [`${profile.make} ${profile.model}`, profile.model, ...profile.aliases].map(
      (s) => s.toLowerCase(),
    );
    if (tokens.some((token) => haystack.includes(token))) return profile;
  }

  return null;
}

export function resolvePrinterProfile(printer: any): SupportedPrinterProfile {
  const explicit = printer?.profile_id || printer?.profileId;
  if (explicit) {
    const profile =
      SUPPORTED_PRINTER_PROFILES.find((p) => p.id === explicit) ?? findDbProfileById(explicit);
    if (profile) return profile;
  }

  const matched = matchSupportedPrinterProfile(printer?.name, printer?.make, printer?.model);
  if (matched) return matched;

  // Fallback only: shipped profiles always win, and an unmatched name still reaches the width step.
  const dbProfile = findDbProfile(
    [printer?.name, printer?.make, printer?.model].filter(Boolean).join(' '),
  );
  if (dbProfile) return dbProfile;

  const paperWidth = printer?.paper_width || printer?.paperWidth;
  return String(paperWidth || '').startsWith('58mm')
    ? SUPPORTED_PRINTER_PROFILES.find((p) => p.id === 'generic-escpos-58')!
    : SUPPORTED_PRINTER_PROFILES.find((p) => p.id === 'generic-escpos-80')!;
}

export function getPrinterCapabilities(
  profile: SupportedPrinterProfile,
  arabicShapingOverride?: boolean,
): ThermalPrinterCapabilities {
  return mergeThermalCapabilities(
    profile.capabilities || GENERIC_THERMAL_CAPABILITIES,
    arabicShapingOverride,
  );
}

/** Maps paper_width string to canonical raster dot width, or null if unrecognized. */
export function dotsForPaperWidth(paperWidth: string): number | null {
  const colsMatch = String(paperWidth || '').match(/^cols-(3[2-9]|4[0-8])$/);
  const cols = colsMatch
    ? Number(colsMatch[1])
    : (({ '58mm': 32, '58mm-36': 36, '80mm-42': 42, '80mm': 48 } as Record<string, number>)[
        paperWidth
      ] ?? null);
  if (cols === null) return null;
  if (cols <= 32) return 384;
  if (cols <= 36) return 432;
  if (cols <= 40) return 480;
  if (cols <= 42) return 504;
  return 576;
}

/** Widest layout that fits 58mm paper. */
const NARROW_PAPER_MAX_DOTS = 432;

/** Returns printer capabilities, capping raster widthDots if paper_width is narrower than hardware. */
export function capabilitiesForPrinter(
  profile: SupportedPrinterProfile,
  paperWidth: string | null | undefined,
  arabicShapingOverride?: boolean,
): ThermalPrinterCapabilities {
  const capabilities = getPrinterCapabilities(profile, arabicShapingOverride);
  if (!capabilities.raster.enabled || !capabilities.raster.widthDots) return capabilities;
  const configuredDots = dotsForPaperWidth(String(paperWidth || ''));
  if (configuredDots === null || configuredDots >= capabilities.raster.widthDots)
    return capabilities;
  return {
    ...capabilities,
    raster: { ...capabilities.raster, widthDots: configuredDots },
    // An 80mm printer centres across 80mm unless told that the paper is narrower.
    ...(configuredDots <= NARROW_PAPER_MAX_DOTS ? { printAreaDots: configuredDots } : {}),
  };
}
