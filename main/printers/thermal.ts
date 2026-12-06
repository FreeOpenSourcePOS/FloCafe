import * as net from 'net';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import crypto from 'crypto';
import { exec, execFile } from 'child_process';
import { promisify } from 'util';
import { getDatabase, getSettingValue, parseDbTimestamp } from '../db';
import { getKdsPort, getServerPort } from '../server-state';
import { getServerAppPort } from '../server-app-state';
import {
  PrinterCutMode,
  resolvePrinterProfile,
  matchSupportedPrinterProfile,
  getSupportedPrinterProfiles,
  getPrinterCapabilities,
  SupportedPrinterProfile,
  dotsForPaperWidth,
  capabilitiesForPrinter,
} from './profiles';
import {
  getCountryByCode,
  getCurrencyFractionDigits,
  getCurrencySymbol,
  resolveRegionalSnapshot,
  resolveTenantCurrency,
  type CurrencyDisplay,
  type DigitMode,
  type RegionalSnapshot,
} from '../countries';
import { resolveTaxComponents } from '../services/tax-components';
import {
  loadInstalledPrintTemplate,
  parseBillTemplateSelection,
} from '../services/print-templates';
import { renderMerchantReceiptViaDocument } from './document-merchant';
import { correlationId, type FloErrorCode } from '../errors';
import { cloudSync } from '../services/cloud-sync';
import { capturePostHogPrintFailure, capturePostHogPrintRecovered } from '../services/posthog';
import { printLabel } from '../print/print-labels.generated';
import { findDbProfile, findDbProfileById } from './capability-db';
import { withNetworkPortLock } from './network-port-lock';
import { DLE_EOT } from './escpos-status';
import { withWindowsQueueBypass } from './windows-queue-bypass';
import {
  cupsQueuePort,
  printFailureFacts,
  recoveredFacts,
  windowsQueuePort,
  type QueuePort,
} from './print-failure-facts';
import { receiptChargeLines } from '../../shared/charges';
import { isExcludedFromBillReceipt } from '../../shared/order-item-status';
import type { PrintConceptId } from '../../shared/print/concepts';
import {
  declaredTemplateChargeRows,
  fitTemplateLabel,
  resolveTemplateLabel,
  sanitizeTemplateLabelText,
  type TemplateChargeRowId,
} from '../print/template-labels';
import {
  renderBillDocumentToClassicLines,
  renderClassicReceiptViaDocument,
} from './document-classic';
import {
  renderBillDocumentToCompactLines,
  renderCompactReceiptViaDocument,
} from './document-compact';
import { renderKotDocumentToLines, renderKotViaDocument } from './document-kot';
import {
  renderDeliverySlipViaDocument,
  type DeliverySlipItemRow,
  type DeliverySlipOrderRow,
} from './document-delivery-slip';
import { renderMenuViaDocument, type MenuDocument } from './document-menu';
import { qrRasterBytes, slipTextLines, type TableQrSlip } from './document-table-qr';
import type { DeliverySlipAddressSource } from '../../shared/print';
import {
  isThermalTextRepresentable,
  type ThermalCodePage,
  type ThermalPrinterCapabilities,
} from '../../shared/print/thermal-capabilities';
import {
  ippGetPrinters,
  ippGetDefaultPrinterName,
  ippGetPrinterAttributes,
  ippPrintRaw,
} from './ipp-client';
import {
  buildRasterDiagnosticBands,
  encodeRasterFeedAndCut,
  encodeRasterUnits,
  rasterCapabilityEnabled,
} from '../../shared/print/raster';
import type { RasterSemanticLineGroup, RasterTextLayout } from '../../shared/print/raster';
import type { PrintDocument } from '../../shared/print/document';
import {
  layoutColumnsForTextSize,
  normalizePrinterTextSize,
  physicalColumnsForTextSize,
  type PrinterTextSize,
} from '../../shared/print/text-size';
import {
  hasFinancialPrintWarning,
  makeFinancialPrintRefusalMessage,
} from '../../shared/print/warnings';
import {
  columnsForPaperWidth as columnsForConfiguredPaperWidth,
  displayCellWidth,
  padToDisplayCells,
  truncateToDisplayCells,
} from '../../shared/print/width';
import {
  bilingualLabelLines,
  buildZReportDocument,
  containsRtlScript,
  layoutStyledUnit,
  optionalPaymentAmount,
  projectCashTender,
  selectBilingualFit,
  thermalDisplayWidth,
  type SemanticLabel,
  type ThermalLayoutContext,
  type ZReportDocument,
  type ZReportPrintData,
} from '../../shared/print';
import {
  type PrintWarning,
  type RasterLineUnit,
  assertFinancialValueFitsColumns,
  itemNameWidth,
  itemAmountWidth,
  itemRows,
  addonRows,
  financialRows,
  formatCurrency,
  rightAlign,
  truncate,
  truncateShapedLine,
  normalizePrintLanguage,
  wrapText,
  pushWrapped,
  pushCenteredWrapped,
  appendPoweredByFooter,
  normalizeThermalText,
  safePrinterText,
  resolveCurrencyPrefix,
  appendCashDrawerPulse,
  buildEscPos,
  parseAddons,
} from './formatting-helpers';
import { isDemoMode } from '../demo/runtime';

export {
  type PrintWarning,
  type RasterLineUnit,
  itemNameWidth,
  itemAmountWidth,
  itemRows,
  addonRows,
  financialRows,
  formatCurrency,
  rightAlign,
  truncate,
  truncateShapedLine,
  normalizePrintLanguage,
  wrapText,
  pushWrapped,
  pushCenteredWrapped,
  appendPoweredByFooter,
  normalizeThermalText,
  resolveCurrencyPrefix,
  appendCashDrawerPulse,
  buildEscPos,
};

export { hasFinancialPrintWarning, makeFinancialPrintRefusalMessage };

export type PrintResult = {
  ok: boolean;
  code?: FloErrorCode;
  correlationId: string;
  stage: 'prepare' | 'dispatch';
  detail?: string;
  transport?: 'direct_tcp_fallback';
  queuePort?: QueuePort;
  failureClass?: PrintFailureClass;
  platformErrorCode?: number;
  jobId?: number;
  driverName?: string;
  printerStatus?: number;
  warnings?: PrintWarning[];
};

/** Low-level dispatch result — carries the actual OS/driver reason, not just ok/fail. */
export type DispatchResult = {
  ok: boolean;
  detail?: string;
  failureClass?: PrintFailureClass;
  platformErrorCode?: number;
  jobId?: number;
  driverName?: string;
  printerStatus?: number;
  warnings?: PrintWarning[];
  bytes?: number[] | Buffer;
  preview?: boolean;
  connection_type?: string;
  transport?: 'direct_tcp_fallback';
  queuePort?: QueuePort;
};

export type PrintFailureClass =
  | 'not_configured'
  | 'offline'
  | 'needs_attention'
  | 'queue_unavailable'
  | 'spooler_error'
  | 'driver_error'
  | 'permission_denied'
  | 'timeout'
  | 'write_error'
  | 'unsupported'
  | 'unknown';

const XML_ENTITIES: Record<string, string> = {
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&apos;': "'",
  '&amp;': '&',
};

/** Strips PowerShell CLIXML serialization envelopes and extracts clean error text. */
export function sanitizePowerShellStderr(stderr?: string): string {
  if (!stderr) return '';
  const raw = String(stderr).trim();
  if (!raw.includes('#< CLIXML') && !raw.includes('<Objs')) {
    return raw;
  }

  const errorMatches: string[] = [];
  const regex = /<S S="Error">(.*?)<\/S>/gs;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(raw)) !== null) {
    const text = match[1]
      .replace(/_x000D__x000A_/g, '\n')
      .replace(/_x([0-9a-fA-F]{4})_/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/&(?:lt|gt|quot|apos|amp);/g, (entity) => XML_ENTITIES[entity] ?? entity)
      .trim();
    if (text && !text.startsWith('At line:') && !text.startsWith('+ ')) {
      errorMatches.push(text);
    }
  }

  if (errorMatches.length > 0) {
    return errorMatches.join('\n').trim();
  }

  // No structured error-stream content — e.g. only progress-record CLIXML
  // (<Obj S="progress">...), as emitted by module auto-loading during
  // `Add-Type`. Strip every CLIXML envelope wherever it appears in the
  // buffer, not just a leading header, and keep the surrounding plain text.
  return raw
    .replace(/#<\s*CLIXML[\r\n]*/gi, '')
    .replace(/<Objs[^>]*>.*?<\/Objs>/gs, '')
    .replace(/_x000D__x000A_/g, '\n')
    .replace(/_x([0-9a-fA-F]{4})_/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .trim();
}

// A network printer that refuses the socket is as gone as an unplugged one; the
// errnos are matched lowercased because `value` is.
const NETWORK_UNREACHABLE_RE = /\bconnect (?:econnrefused|ehostunreach|enetunreach)\b/;

/** Stable, privacy-safe classification for fleet telemetry. */
export function classifyPrintFailure(detail?: string): PrintFailureClass {
  const value = sanitizePowerShellStderr(detail).toLowerCase();
  if (!value) return 'unknown';
  if (value.includes('no printer configured') || value.includes('no windows printer configured'))
    return 'not_configured';
  // The queue the till was told to use is gone: `lp` cannot even name it. Anchored
  // on `lp:` so a Node filesystem ENOENT is not blamed on the printer.
  if (
    value.includes('lp: no such file or directory') ||
    value.includes('printer or class does not exist') ||
    value.includes('not found in macos printers') ||
    value.includes('no default destination')
  )
    return 'not_configured';
  if (
    value.includes('offline') ||
    value.includes('use printer offline') ||
    value.includes('disconnected') ||
    value.includes('printer is not available') ||
    NETWORK_UNREACHABLE_RE.test(value)
  )
    return 'offline';
  // The printer is present but needs a person: paper, cover, or a vendor error flag.
  if (
    value.includes('out of paper') ||
    value.includes('paper jam') ||
    value.includes('cover is open') ||
    value.includes('needs attention') ||
    value.includes('reported an error')
  )
    return 'needs_attention';
  if (
    value.includes('not accepting') ||
    value.includes('queue is disabled') ||
    value.includes('disabled since') ||
    (value.includes('queue') && value.includes('unavailable')) ||
    value.includes('cannot open printer')
  )
    return 'queue_unavailable';
  if (
    value.includes('spool') ||
    value.includes('startdocprinter') ||
    value.includes('startpageprinter')
  )
    return 'spooler_error';
  if (value.includes('driver') || value.includes('no driver')) return 'driver_error';
  if (value.includes('access denied') || value.includes('permission')) return 'permission_denied';
  if (value.includes('timed out') || value.includes('timeout')) return 'timeout';
  if (value.includes('writeprinter') || (value.includes('accepted') && value.includes('of')))
    return 'write_error';
  if (value.includes('not supported') || value.includes('unsupported')) return 'unsupported';
  return 'unknown';
}

function extractPlatformErrorCode(detail?: string): number | undefined {
  const match = String(detail || '').match(/\b(?:win32 error|error)\s+(\d+)\b/i);
  if (!match) return undefined;
  const code = Number(match[1]);
  return Number.isSafeInteger(code) ? code : undefined;
}

export function isMasRuntime(): boolean {
  return (
    process.env.MAS_BUILD === '1' || (process as NodeJS.Process & { mas?: boolean }).mas === true
  );
}
const PRINTER_DETECTION_TIMEOUT_MS = 10_000;

export type PrinterColumnWidth = 36 | 42 | 48;
export type PrinterCompatibility = 'escpos_thermal' | 'escpos_impact' | 'driver_only';

export interface PrinterInfo {
  name: string;
  make: string;
  model: string;
  connectionType: 'usb' | 'network' | 'bluetooth';
  deviceUri: string;
  driver?: string;
  status: 'idle' | 'printing' | 'offline';
  isDefault: boolean;
  ipAddress?: string;
  port?: number;
  paperWidth?: string;
  profileId?: string;
  compatibility?: PrinterCompatibility;
}

export function isKnownDriverOnlyPrinter(info: {
  name?: string | null;
  make?: string | null;
  model?: string | null;
  driver?: string | null;
  deviceUri?: string | null;
}): boolean {
  const haystack = [info.name, info.make, info.model, info.driver, info.deviceUri]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
    .replace(/[_]+/g, '-');

  return (
    /\b(?:star|tsp100|tsp143|tsp650|tsp700|tsp800|sp700|mc-print|mcp20|mcp30|mcp31)\b/.test(
      haystack,
    ) ||
    /\b(?:ecotank|workforce|stylus|expression|inkjet|laserjet|deskjet|officejet|pixma|maxify|imageclass)\b/.test(
      haystack,
    ) ||
    /\b(?:et-\d\w*|wf-\d\w*|l3\d*|l4\d*|tm[-\s]?l\d*)\b/.test(haystack) ||
    /\b(?:zebra|zd\d|gk420|gx420|zp450|zt\d|dymo|labelwriter|rollo|brother|ql-\d|td-\d|bixolon\s+slp|label)\b/.test(
      haystack,
    ) ||
    /\b(?:canon|hewlett|hp\b|lexmark|ricoh|kyocera|xerox|konica|minolta|pantum)\b/.test(haystack) ||
    /\b(?:pdf\w*|xps|onenote|fax|microsoft\s+print|send\s+to|save\s+as|cups-pdf)\b/.test(haystack)
  );
}

export function classifyDetectedPrinterCompatibility(info: {
  name?: string | null;
  make?: string | null;
  model?: string | null;
  driver?: string | null;
  deviceUri?: string | null;
  profileId?: string | null;
}): PrinterCompatibility {
  const haystack = [info.name, info.make, info.model, info.driver, info.deviceUri]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
    .replace(/[_]+/g, '-');

  if (info.profileId === 'escpos-impact-76') return 'escpos_impact';

  if (isKnownDriverOnlyPrinter(info)) {
    return 'driver_only';
  }

  const matchedProfile = info.profileId
    ? (getSupportedPrinterProfiles().find((p) => p.id === info.profileId) ??
      findDbProfileById(info.profileId) ??
      null)
    : (matchSupportedPrinterProfile(info.name, info.make, info.model, info.driver) ??
      findDbProfile([info.name, info.make, info.model, info.driver].filter(Boolean).join(' ')));

  if (matchedProfile?.id === 'escpos-impact-76') return 'escpos_impact';
  if (matchedProfile) return 'escpos_thermal';

  if (
    /\b(?:escpos|esc\/pos|thermal|pos-?\d+|xp-\d+|srp-\d+|ct-[se]\d+|mp-4200|tm[-\s]?[tmph]\d*|tm\s+series|epson\s+tm\b|58mm|80mm)\b/.test(
      haystack,
    )
  ) {
    return 'escpos_thermal';
  }

  return 'driver_only';
}

export function guessPaperWidth(name: string, model: string): string {
  const profile =
    matchSupportedPrinterProfile(name, model) ??
    findDbProfile([name, model].filter(Boolean).join(' '));
  if (profile) return profile.defaultPaperWidth;
  const s = (name + ' ' + model).toLowerCase();
  if (s.includes('58') || s.includes('tm-u') || s.includes('u220') || s.includes('76mm')) {
    return 'cols-32';
  }
  return 'cols-42';
}

export function annotateProfile(
  info: Omit<PrinterInfo, 'profileId' | 'compatibility'>,
): PrinterInfo {
  const profile =
    matchSupportedPrinterProfile(info.name, info.make, info.model, info.driver) ??
    findDbProfile([info.name, info.make, info.model, info.driver].filter(Boolean).join(' '));
  const compatibility = classifyDetectedPrinterCompatibility({
    ...info,
    profileId: profile?.id,
  });
  if (compatibility === 'driver_only') {
    return { ...info, compatibility };
  }
  return profile
    ? {
        ...info,
        profileId: profile.id,
        paperWidth:
          profile.id === 'escpos-impact-76'
            ? profile.defaultPaperWidth
            : info.paperWidth || profile.defaultPaperWidth,
        compatibility,
      }
    : { ...info, compatibility };
}

function parseDeviceUri(uri: string): { ip?: string; port?: number } {
  const m = uri.match(/(?:socket|ipp|ipps|http|https|lpd):\/\/([^:\/\s]+)(?::(\d+))?/i);
  if (!m) return {};
  const host = m[1];
  const port = m[2] ? parseInt(m[2], 10) : undefined;
  const isIp = /^\d+\.\d+\.\d+\.\d+$/.test(host);
  return { ip: isIp ? host : host, port };
}

export async function detectConnectedPrinters(signal?: AbortSignal): Promise<PrinterInfo[]> {
  const printers: PrinterInfo[] = [];

  if (signal?.aborted) {
    return printers;
  }

  if (isMasRuntime()) {
    // In sandboxed MAS build, access local CUPS daemon via IPP
    // instead of shelling out to lpstat/lpoptions.
    return process.platform === 'darwin' ? await detectPrintersViaIpp(signal) : printers;
  }

  if (process.platform === 'darwin') {
    return await detectMacOSPrinters(signal);
  }

  if (process.platform === 'win32') {
    return detectWindowsPrinters(signal);
  }

  if (process.platform === 'linux') {
    return detectLinuxPrinters(signal);
  }

  return printers;
}

async function detectMacOSPrinters(signal?: AbortSignal): Promise<PrinterInfo[]> {
  const printers: PrinterInfo[] = [];

  try {
    const { stdout: lpStatOutput } = await execFileAsync('lpstat', ['-v'], {
      encoding: 'utf8',
      timeout: PRINTER_DETECTION_TIMEOUT_MS,
      signal,
      maxBuffer: 10 * 1024 * 1024,
    });
    const lines = lpStatOutput.split('\n');

    const printerNames = new Set<string>();

    for (const line of lines) {
      const match = line.match(/device for (\S+):\s*(.+)/);
      if (match) {
        if (signal?.aborted) return printers;
        const name = match[1];
        const uri = match[2].trim();

        if (!printerNames.has(name)) {
          printerNames.add(name);

          const makeModel = await getMacOSPrinterDetails(name, signal);
          const isDefault = await isMacOSDefaultPrinter(name, signal);
          const status = await getMacOSPrinterStatus(name, signal);
          if (signal?.aborted) return printers;
          const isNetwork = /^(socket|ipp|ipps|http|https|lpd):\/\//i.test(uri);
          const { ip, port } = isNetwork ? parseDeviceUri(uri) : {};

          printers.push(
            annotateProfile({
              name,
              make: makeModel.make,
              model: makeModel.model,
              connectionType: isNetwork ? 'network' : 'usb',
              deviceUri: uri,
              status,
              isDefault,
              ipAddress: ip,
              port: port || (isNetwork ? 9100 : undefined),
              paperWidth: guessPaperWidth(name, makeModel.model),
            }),
          );
        }
      }
    }
  } catch (err) {
    console.log('[Printer] Could not detect macOS printers:', err);
  }

  return printers;
}

// MAS-build counterpart to detectMacOSPrinters: same CUPS queues, reached over
// local IPP instead of `lpstat`/`lpoptions` (see ipp-client.ts for why).
async function detectPrintersViaIpp(signal?: AbortSignal): Promise<PrinterInfo[]> {
  const printers: PrinterInfo[] = [];

  try {
    const [groups, defaultName] = await Promise.all([
      ippGetPrinters(signal),
      ippGetDefaultPrinterName(signal).catch(() => null),
    ]);

    for (const group of groups) {
      if (signal?.aborted) return printers;
      const name = group['printer-name']?.[0];
      if (typeof name !== 'string' || !name) continue;

      const deviceUri = String(group['device-uri']?.[0] || '');
      const makeAndModel = String(group['printer-make-and-model']?.[0] || '');
      const isNetwork = /^(socket|ipp|ipps|http|https|lpd):\/\//i.test(deviceUri);
      const { ip, port } = isNetwork ? parseDeviceUri(deviceUri) : {};
      const parsedUsb = !isNetwork ? parseCupsDeviceUri(deviceUri) : null;

      const [make, ...modelParts] = makeAndModel.split(' ');
      const model = modelParts.join(' ') || 'Thermal Printer';

      const state = group['printer-state']?.[0];
      const accepting = group['printer-is-accepting-jobs']?.[0];
      const status: 'idle' | 'printing' | 'offline' =
        accepting === false || state === 5 ? 'offline' : state === 4 ? 'printing' : 'idle';

      printers.push(
        annotateProfile({
          name,
          make: parsedUsb?.make || make || 'Unknown',
          model: parsedUsb?.model || model,
          connectionType: isNetwork ? 'network' : 'usb',
          deviceUri,
          status,
          isDefault: name === defaultName,
          ipAddress: ip,
          port: port || (isNetwork ? 9100 : undefined),
          paperWidth: guessPaperWidth(name, parsedUsb?.model || model),
        }),
      );
    }

    // When CUPS-Get-Default is unset, fall back to the single configured printer.
    if (!defaultName && printers.length === 1) {
      printers[0].isDefault = true;
    }
  } catch (err) {
    console.log('[Printer] Could not detect printers via local IPP:', err);
  }

  return printers;
}

async function getMacOSPrinterStatus(
  name: string,
  signal?: AbortSignal,
): Promise<'idle' | 'printing' | 'offline'> {
  try {
    const { stdout } = await execFileAsync('lpstat', ['-p', name], {
      encoding: 'utf8',
      timeout: PRINTER_DETECTION_TIMEOUT_MS,
      signal,
      maxBuffer: 10 * 1024 * 1024,
    });
    const out = stdout.toLowerCase();
    if (out.includes('disabled')) return 'offline';
    if (out.includes('printing') || out.includes('now printing')) return 'printing';
    return 'idle';
  } catch {
    return 'offline';
  }
}

function isNonTmEpsonPrinter(text: string): boolean {
  const lower = text.toLowerCase().replace(/[_]+/g, '-');
  return /\b(?:ecotank|et-|l3\d*|l4\d*|workforce|wf-|stylus|expression)/.test(lower);
}

export function extractEpsonModel(name: string, info: string = ''): string {
  const combined = `${name} ${info}`.toLowerCase().replace(/[_]+/g, '-');
  if (
    /\btm[-\s]?u(?:\b|\d)/.test(combined) ||
    combined.includes('u220') ||
    combined.includes('u230')
  ) {
    return 'TM-U Series';
  }
  if (isNonTmEpsonPrinter(combined)) {
    return 'Epson Inkjet';
  }
  if (/\btm[-\s]?m30/.test(combined)) return 'TM-m30';
  if (/\btm[-\s]?t88/.test(combined)) return 'TM-T88';
  if (/\btm[-\s]?t82/.test(combined)) return 'TM-T82';
  if (/\btm[-\s]?t20/.test(combined)) return 'TM-T20';
  if (/\btm[-\s]?t60/.test(combined)) return 'TM-T60';
  if (/\btm[-\s]?t100/.test(combined)) return 'TM-T100';
  if (/\btm[-\s]?l90/.test(combined)) return 'TM-L90';
  if (/\btm[-\s]?l(?:\b|\d)/.test(combined)) return 'TM-L Series';
  if (/\btm[-\s]?h600/.test(combined)) return 'TM-H600';
  if (/\btm(?:[-\s]|$)/.test(combined)) return 'TM Series';
  return 'Epson Printer';
}

export async function getMacOSPrinterDetails(
  name: string,
  signal?: AbortSignal,
): Promise<{ make: string; model: string }> {
  let info = '';
  try {
    const { stdout } = await execFileAsync('lpoptions', ['-p', name, '-l'], {
      encoding: 'utf8',
      timeout: PRINTER_DETECTION_TIMEOUT_MS,
      signal,
      maxBuffer: 10 * 1024 * 1024,
    });
    info = stdout;
  } catch {
    info = '';
  }

  const detected = detectWindowsMakeModel(name, info);
  if (detected.make === 'Generic' && detected.model === '58mm Thermal') {
    return { make: 'Generic', model: '58mm Thermal Printer' };
  }
  if (detected.make === 'Generic' && detected.model === '80mm Thermal') {
    return { make: 'Generic', model: '80mm Thermal Printer' };
  }
  return detected;
}

async function isMacOSDefaultPrinter(name: string, signal?: AbortSignal): Promise<boolean> {
  try {
    const { stdout: defaultPrinter } = await execFileAsync('lpstat', ['-d'], {
      encoding: 'utf8',
      timeout: PRINTER_DETECTION_TIMEOUT_MS,
      signal,
      maxBuffer: 10 * 1024 * 1024,
    });
    return defaultPrinter.includes(name);
  } catch {
    return false;
  }
}

// Windows PowerShell 5.1 encodes redirected stdout/stderr with the console/OEM
// code page, so decoding those bytes as UTF-8 turns accented diagnostics into
// replacement characters. Every helper therefore switches its .NET writers to
// UTF-8 explicitly, and the console code page too where a console exists. The
// module-loading progress record is silenced because it is framing, not a
// device reason. Best-effort on purpose: this must never be able to break
// printing, so a failure here leaves the default streams in place.
const POWERSHELL_UTF8_PRELUDE = `
$ProgressPreference = 'SilentlyContinue'
try {
  $floUtf8 = New-Object -TypeName System.Text.UTF8Encoding -ArgumentList $false
  $floOut = New-Object -TypeName System.IO.StreamWriter -ArgumentList ([Console]::OpenStandardOutput()), $floUtf8
  $floErr = New-Object -TypeName System.IO.StreamWriter -ArgumentList ([Console]::OpenStandardError()), $floUtf8
  $floOut.AutoFlush = $true
  $floErr.AutoFlush = $true
  [Console]::SetOut($floOut)
  [Console]::SetError($floErr)
  [Console]::OutputEncoding = $floUtf8
} catch { }
`;

/** Command line for a Windows PowerShell helper, with the UTF-8 stream
 * contract prefixed so no helper can emit console-code-page output. */
function windowsPowerShellCommandArgs(script: string): string[] {
  return [
    '-NoProfile',
    '-NonInteractive',
    '-EncodedCommand',
    Buffer.from(`${POWERSHELL_UTF8_PRELUDE}${script}`, 'utf16le').toString('base64'),
  ];
}

// Enumerate printers via Get-CimInstance (Win32_Printer) using -EncodedCommand.
export const DETECT_WINDOWS_PRINTERS_SCRIPT = `
$ErrorActionPreference = 'Stop'
try {
  Get-CimInstance -ClassName Win32_Printer -Property Name,Default,PrinterStatus,WorkOffline,DriverName |
    Select-Object Name,Default,PrinterStatus,WorkOffline,DriverName |
    ConvertTo-Json -Compress
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  [Console]::Error.Flush()
  exit 1
}
`;

// Win32_Printer.PrinterStatus: 1=Other, 2=Unknown, 3=Idle, 4=Printing, 5=Warming Up, 6=Stopped Printing, 7=Offline.
// USB queues often report Other or Unknown while ready, so only explicit offline signals count.
export function mapWindowsPrinterStatus(entry: {
  PrinterStatus?: unknown;
  WorkOffline?: unknown;
}): 'idle' | 'printing' | 'offline' {
  const { PrinterStatus: status, WorkOffline: workOffline } = entry;
  if (workOffline === true || status === 6 || status === 7) return 'offline';
  return status === 4 ? 'printing' : 'idle';
}

async function detectWindowsPrinters(signal?: AbortSignal): Promise<PrinterInfo[]> {
  const printers: PrinterInfo[] = [];

  try {
    const { stdout } = await execFileAsync(
      'powershell',
      windowsPowerShellCommandArgs(DETECT_WINDOWS_PRINTERS_SCRIPT),
      {
        encoding: 'utf8',
        timeout: PRINTER_DETECTION_TIMEOUT_MS,
        signal,
        windowsHide: true,
        maxBuffer: 10 * 1024 * 1024,
      },
    );

    const trimmed = stdout.trim();
    if (trimmed && trimmed !== 'null') {
      const parsed = JSON.parse(trimmed);
      const entries = Array.isArray(parsed) ? parsed : [parsed];

      for (const entry of entries) {
        const name = typeof entry?.Name === 'string' ? entry.Name.trim() : '';
        if (!name) continue;

        const driver = typeof entry.DriverName === 'string' ? entry.DriverName : '';
        const makeModel = detectWindowsMakeModel(name, driver);

        printers.push(
          annotateProfile({
            name,
            make: makeModel.make,
            model: makeModel.model,
            connectionType: 'usb',
            deviceUri: name,
            driver,
            status: mapWindowsPrinterStatus(entry),
            isDefault: entry.Default === true,
            paperWidth: guessPaperWidth(name, makeModel.model),
          }),
        );
      }
    }
  } catch (err) {
    // The detection script is also passed as -EncodedCommand, and the app log
    // tail is attached to support tickets, so the raw error (whose message
    // embeds the command line) must never be logged.
    const rawDetail =
      sanitizePowerShellStderr(String((err as { stderr?: unknown })?.stderr || '').trim()) ||
      describeWindowsPrintProcessFailure(err);
    const detail = capWindowsPrintDetail(rawDetail);
    console.log(`[Printer] Could not detect Windows printers via Get-CimInstance: ${detail}`);
  }

  return printers;
}

export function detectWindowsMakeModel(
  name: string,
  driver: string = '',
): { make: string; model: string } {
  let make = 'Unknown';
  let model = 'Thermal Printer';

  const lower = `${name} ${driver}`.toLowerCase().replace(/[_]+/g, '-');
  const nameLower = name.toLowerCase().replace(/[_]+/g, '-');

  if (lower.includes('epson') || /\btm[-\s]/.test(nameLower) || lower.includes('u220')) {
    make = 'Epson';
    model = extractEpsonModel(name, driver);
  } else if (lower.includes('bixolon') || lower.includes('srp-')) {
    make = 'Bixolon';
    model = lower.includes('srp-275') || lower.includes('srp-270') ? 'SRP-275' : 'SRP Series';
  } else if (lower.includes('xprinter') || lower.includes('xp-')) {
    make = 'Xprinter';
    model =
      lower.includes('xp-76') || lower.includes('xp-c76')
        ? 'XP-76'
        : lower.includes('80')
          ? 'Xprinter 80mm'
          : 'Xprinter 58mm';
  } else if (
    lower.includes('star') ||
    lower.includes('tsp') ||
    lower.includes('sp700') ||
    lower.includes('mc-print')
  ) {
    make = 'Star';
    model = lower.includes('sp700')
      ? 'SP700'
      : lower.includes('mc-print')
        ? 'mC-Print'
        : 'TSP Thermal';
  } else if (lower.includes('zjiang') || nameLower.includes('zj')) {
    make = 'Zjiang';
    model = '58mm Thermal';
  } else if (lower.includes('zebra')) {
    make = 'Zebra';
    model = 'Zebra Thermal';
  } else if (lower.includes('brother')) {
    make = 'Brother';
    model = 'Brother Thermal';
  } else if (lower.includes('canon')) {
    make = 'Canon';
    model = 'Canon Printer';
  } else if (lower.includes('hp') || lower.includes('hewlett')) {
    make = 'HP';
    model = 'HP Printer';
  } else if (lower.includes('58') || lower.includes('thermal')) {
    make = 'Generic';
    model = '58mm Thermal';
  } else if (lower.includes('80')) {
    make = 'Generic';
    model = '80mm Thermal';
  }

  return { make, model };
}

// USB vendor ID lookup for common thermal printer brands
const THERMAL_PRINTER_VENDORS: Record<string, string> = {
  '04b8': 'Epson',
  '0456': 'Xprinter',
  '0519': 'Star Micronics',
  '0525': 'Star Micronics',
  '0416': 'Zjiang',
  '0419': 'Bixolon',
  '1d90': 'Citizen',
  '04f9': 'Brother',
};

// Bridge chip vendor IDs (not printer brands — these identify the USB-to-serial chip)
const BRIDGE_CHIP_VENDORS = new Set(['1a86', '10c4', '0403']);

function parseCupsDeviceUri(uri: string): { make: string; model: string } | null {
  // USB URIs look like: usb://Epson/TM-T88V?serial=ABC123
  const usbMatch = uri.match(/usb:\/\/([^/?]+)\/([^?]+)/);
  if (usbMatch) {
    return { make: decodeURIComponent(usbMatch[1]), model: decodeURIComponent(usbMatch[2]) };
  }
  // Network URIs look like: socket://192.168.1.100:9100
  return null;
}

async function getMakeModelFromLpstat(
  signal?: AbortSignal,
): Promise<Map<string, { make: string; model: string }>> {
  const result = new Map<string, { make: string; model: string }>();
  try {
    const { stdout: output } = await execFileAsync('lpstat', ['-l', '-p'], {
      encoding: 'utf8',
      timeout: PRINTER_DETECTION_TIMEOUT_MS,
      signal,
      maxBuffer: 10 * 1024 * 1024,
    });
    let currentName = '';
    for (const line of output.split('\n')) {
      const nameMatch = line.match(/^printer (\S+) is/);
      if (nameMatch) currentName = nameMatch[1];
      const uriMatch = line.match(/Device URI:\s*(.+)/);
      if (uriMatch && currentName) {
        const parsed = parseCupsDeviceUri(uriMatch[1].trim());
        if (parsed) result.set(currentName, parsed);
      }
    }
  } catch {
    /* CUPS not available */
  }
  return result;
}

function getUsbPrinterVendorIds(): Map<
  string,
  { vendorId: string; manufacturer: string | null; product: string | null }
> {
  const result = new Map<
    string,
    { vendorId: string; manufacturer: string | null; product: string | null }
  >();
  const devicesDir = '/sys/bus/usb/devices';
  try {
    const entries = fs.readdirSync(devicesDir);
    for (const entry of entries) {
      if (entry.includes(':')) continue; // skip interfaces
      const devPath = `${devicesDir}/${entry}`;
      try {
        const devClass = fs.readFileSync(`${devPath}/bDeviceClass`, 'utf8').trim();
        if (devClass !== '07') continue; // 07 = USB printer class
        const vendorId = fs.readFileSync(`${devPath}/idVendor`, 'utf8').trim();
        const manufacturer = readSysfsSafe(`${devPath}/manufacturer`);
        const product = readSysfsSafe(`${devPath}/product`);
        result.set(entry, { vendorId, manufacturer, product });
      } catch {
        /* skip device */
      }
    }
  } catch {
    /* sysfs not available */
  }
  return result;
}

function readSysfsSafe(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, 'utf8').trim();
  } catch {
    return null;
  }
}

async function detectLinuxPrinters(signal?: AbortSignal): Promise<PrinterInfo[]> {
  const printers: PrinterInfo[] = [];

  try {
    // Layer 1: Get make/model from CUPS Device URI (most reliable)
    const cupsMakeModel = await getMakeModelFromLpstat(signal);
    if (signal?.aborted) return printers;

    // Layer 2: Get USB vendor IDs from sysfs (works without CUPS)
    const usbVendors = getUsbPrinterVendorIds();

    // Get printer list from CUPS
    const { stdout: output } = await execFileAsync('lpstat', ['-v'], {
      encoding: 'utf8',
      timeout: PRINTER_DETECTION_TIMEOUT_MS,
      signal,
      maxBuffer: 10 * 1024 * 1024,
    });
    const lines = output.split('\n');

    for (const line of lines) {
      if (signal?.aborted) return printers;
      const match = line.match(/device for (\S+):\s*(.+)/);
      if (match) {
        const name = match[1];
        const uri = match[2].trim();
        const isNetwork = /^(socket|ipp|ipps|http|https|lpd):\/\//i.test(uri);
        const { ip, port } = isNetwork ? parseDeviceUri(uri) : {};

        // Try CUPS Device URI first, then fall back to Generic
        const cupsInfo = cupsMakeModel.get(name);
        let make = cupsInfo?.make || 'Generic';
        let model = cupsInfo?.model || 'Thermal Printer';

        // For USB printers without CUPS info, try sysfs vendor ID lookup
        if (!cupsInfo && !isNetwork) {
          for (const [, vendorInfo] of usbVendors) {
            // Skip bridge chips — they identify the serial adapter, not the printer
            if (BRIDGE_CHIP_VENDORS.has(vendorInfo.vendorId.toLowerCase())) {
              // But if sysfs has manufacturer/product strings, use those
              if (vendorInfo.manufacturer && vendorInfo.product) {
                make = vendorInfo.manufacturer;
                model = vendorInfo.product;
              }
              continue;
            }
            const vendorMake = THERMAL_PRINTER_VENDORS[vendorInfo.vendorId.toLowerCase()];
            if (vendorMake) {
              make = vendorMake;
              model = vendorInfo.product || 'Thermal Printer';
              break;
            }
          }
        }

        printers.push(
          annotateProfile({
            name,
            make,
            model,
            connectionType: isNetwork ? 'network' : 'usb',
            deviceUri: uri,
            status: 'idle',
            isDefault: false,
            ipAddress: ip,
            port: port || (isNetwork ? 9100 : undefined),
            paperWidth: guessPaperWidth(name, model),
          }),
        );
      }
    }
  } catch {
    console.log('[Printer] Could not detect Linux printers');
  }

  return printers;
}

export async function initPrinter(): Promise<void> {
  try {
    const db = getDatabase();
    const printer = db.prepare('SELECT * FROM printers WHERE is_default = 1').get() as any;
    if (printer) {
      console.log(`[Printer] Default printer: ${printer.name} (${printer.connection_type})`);
    } else {
      console.log('[Printer] No default printer configured');
    }
  } catch (error) {
    console.log('[Printer] Printer initialization skipped (database not ready)');
  }
}

export async function printReceipt(
  order: any,
  bill: any,
  business?: any,
  template: string = 'classic',
  useUnicode: boolean = false,
  isReprint: boolean = false,
  signal?: AbortSignal,
  arabicShapingOverride?: boolean,
  language?: string,
  additionalLanguage?: string,
): Promise<DispatchResult> {
  try {
    if (signal?.aborted) return { ok: false, detail: 'Print cancelled during shutdown' };
    console.log(
      '[Printer] printReceipt called, template:',
      template,
      'useUnicode:',
      useUnicode,
      'isReprint:',
      isReprint,
    );
    const printer = getPrinterConfig();
    if (!printer) {
      console.log('[Printer] No printer configured');
      return { ok: false, detail: 'No printer configured' };
    }
    const prepared = prepareReceipt(
      order,
      bill,
      business,
      template,
      useUnicode,
      isReprint,
      arabicShapingOverride,
      language,
      additionalLanguage,
    );
    const { data, warnings, columns } = await rasterizeReceiptIfEnabled(
      prepared,
      order,
      bill,
      business,
      template,
      useUnicode,
      isReprint,
      arabicShapingOverride,
      language,
      additionalLanguage,
    );
    if (hasFinancialPrintWarning(warnings)) {
      return {
        ok: false,
        detail: makeFinancialPrintRefusalMessage(warnings),
        failureClass: 'unsupported',
        warnings,
      };
    }
    const pulseSetting = getSettingValue('cash_drawer_pulse_enabled');
    const shouldPulse =
      pulseSetting === null
        ? printer.cash_drawer_pulse_enabled === 1
        : pulseSetting === 'true' && shouldPulseForPayment(bill);
    const receiptData = shouldPulse ? appendCashDrawerPulse(data) : data;
    console.log(
      '[Printer] Using printer:',
      printer.name,
      printer.connection_type,
      'columns:',
      columns,
    );
    console.log('[Printer] Receipt data length:', receiptData.length, 'bytes');
    console.log(
      '[Printer] First 100 bytes:',
      Array.from(receiptData.slice(0, 100))
        .map((b) => b.toString(16))
        .join(' '),
    );

    const dispatch = await dispatchPrint(printer, receiptData, signal);
    return warnings.length > 0 ? { ...dispatch, warnings } : dispatch;
  } catch (error: any) {
    console.error('[Printer] Print error:', error);
    return { ok: false, detail: error?.message };
  }
}

/** Determine whether paid bill contains a payment method configured to open cash drawer. */
function shouldPulseForPayment(bill: any): boolean {
  const configured = getSettingValue('cash_drawer_pulse_methods');
  let methods: string[] = ['cash', 'card'];
  try {
    const parsed = configured ? JSON.parse(configured) : methods;
    if (Array.isArray(parsed)) {
      const valid = parsed.filter((value): value is string => typeof value === 'string');
      // Non-empty array without valid strings restores defaults; empty array stays empty.
      methods = parsed.length > 0 && valid.length === 0 ? ['cash', 'card'] : valid;
    }
  } catch {
    /* Keep the safe cash/card defaults. */
  }
  if (!bill?.payment_details) return false;
  try {
    const payments =
      typeof bill.payment_details === 'string'
        ? JSON.parse(bill.payment_details)
        : bill.payment_details;
    if (!Array.isArray(payments)) return false;
    const db = getDatabase();
    return payments.some((payment: any) => {
      if (!payment || Number(payment.amount || 0) <= 0) return false;
      let method = String(payment.method || '').toLowerCase();
      if (method === 'custom' && Number.isSafeInteger(Number(payment.payment_method_id))) {
        const row = db
          .prepare('SELECT name FROM payment_methods WHERE id = ?')
          .get(Number(payment.payment_method_id)) as { name?: string } | undefined;
        method = String(row?.name || method).toLowerCase();
      }
      return methods.some((selected) => selected.toLowerCase() === method);
    });
  } catch {
    return false;
  }
}

export async function printKOT(
  order: any,
  items: any[],
  stationName: string,
  useUnicode: boolean = false,
  targetPrinter?: any,
  signal?: AbortSignal,
  arabicShapingOverride?: boolean,
  language?: string,
): Promise<DispatchResult> {
  try {
    if (signal?.aborted) return { ok: false, detail: 'Print cancelled during shutdown' };
    console.log(
      '[Printer] printKOT called, items count:',
      items?.length || 0,
      'useUnicode:',
      useUnicode,
      'station:',
      stationName,
    );
    const printer = targetPrinter || getPrinterConfig();
    if (!printer) {
      console.log('[Printer] No printer configured');
      return { ok: false, detail: 'No printer configured' };
    }
    console.log('[Printer] Using printer:', printer.name, printer.connection_type);

    const {
      profile,
      columns: cols,
      capabilities,
    } = resolvePrinterContext(printer, arabicShapingOverride);
    const db = getDatabase();
    const biz = db.prepare('SELECT * FROM settings LIMIT 1').get() as any;
    const locale = biz?.country ? (getCountryByCode(biz.country)?.locale ?? 'en-US') : 'en-US';
    // Resolves through the country profile when the stored timezone is
    // missing or invalid, matching resolveRegionalSnapshot's own contract.
    // Throws RegionalNotConfiguredError (naming country, the actual missing
    // field) only when the country itself is unresolvable.
    const timezone = resolveRegionalSnapshot({
      country: getSettingValue('country') ?? undefined,
      currency: getSettingValue('currency') ?? undefined,
      timezone: getSettingValue('timezone') ?? undefined,
    }).timezone;
    const tzOptions = { timeZone: timezone };

    const warnings: PrintWarning[] = [];
    const nativeCapabilities = nativeFallbackCapabilities(capabilities);
    const showLargeOrderNumber =
      typeof order?.show_large_order_number === 'boolean'
        ? order.show_large_order_number
        : getSettingValue('bill_show_large_order_number') !== 'false';
    const kotOrder = { ...order, show_large_order_number: showLargeOrderNumber };
    let data: Buffer;
    if (rasterCapabilityEnabled(capabilities)) {
      const documentResult = renderKotViaDocument(kotOrder, items, stationName, {
        columns: cols,
        language: normalizePrintLanguage(language ?? biz?.language),
        locale,
        timezone,
        useUnicode,
        arabicShaping: capabilities.shaping.arabic,
        cutMode: profile.cutMode,
        capabilities,
      });
      const nativeResult = renderKotViaDocument(kotOrder, items, stationName, {
        columns: cols,
        language: normalizePrintLanguage(language ?? biz?.language),
        locale,
        timezone,
        useUnicode,
        arabicShaping: nativeCapabilities.shaping.arabic,
        cutMode: profile.cutMode,
        capabilities: nativeCapabilities,
      });
      const rasterized = await rasterizeDocumentLines(
        documentResult.lines,
        documentResult.warnings,
        {
          useUnicode,
          cutMode: profile.cutMode,
          arabicShaping: capabilities.shaping.arabic,
          columns: cols,
          language: normalizePrintLanguage(language ?? biz?.language),
          capabilities,
          requestPrefix: 'kot',
        },
        documentResult.rasterGroups,
      );
      data =
        rasterized.rasterSelected && !rasterized.rasterFailed ? rasterized.data : nativeResult.data;
      if (rasterized.rasterFailed) warnings.push(...nativeResult.warnings);
      warnings.push(...rasterized.warnings);
    } else {
      data = formatKOT(
        kotOrder,
        items,
        stationName,
        cols,
        useUnicode,
        profile.cutMode,
        locale,
        tzOptions,
        warnings,
        capabilities.shaping.arabic,
        normalizePrintLanguage(language ?? biz?.language),
        capabilities,
      );
    }
    if (hasFinancialPrintWarning(warnings)) {
      return {
        ok: false,
        detail: makeFinancialPrintRefusalMessage(warnings),
        failureClass: 'unsupported',
        warnings,
      };
    }
    console.log('[Printer] KOT data length:', data.length, 'bytes');
    const dispatch = await dispatchPrint(printer, data, signal);
    return warnings.length > 0 ? { ...dispatch, warnings } : dispatch;
  } catch (error: any) {
    console.error('[Printer] KOT print error:', error);
    return { ok: false, detail: error?.message };
  }
}

/** Dispatch a rendered delivery slip to the resolved printer. */
export async function printDeliverySlip(
  order: DeliverySlipOrderRow,
  items: readonly DeliverySlipItemRow[],
  contact: {
    name?: string;
    phone?: string;
    address?: string;
    addressSource?: DeliverySlipAddressSource | null;
  },
  useUnicode: boolean = false,
  targetPrinter?: {
    readonly id?: unknown;
    readonly name?: unknown;
    readonly connection_type?: string;
    readonly paper_width?: string;
    readonly profile_id?: string;
  },
  signal?: AbortSignal,
  arabicShapingOverride?: boolean,
  language?: string,
  showCustomerPhone?: boolean,
): Promise<DispatchResult> {
  try {
    if (signal?.aborted) return { ok: false, detail: 'Print cancelled during shutdown' };
    const printer = targetPrinter || getPrinterConfig();
    if (!printer) {
      return { ok: false, detail: 'No printer configured' };
    }

    const {
      profile,
      columns: cols,
      capabilities,
    } = resolvePrinterContext(printer, arabicShapingOverride);
    const db = getDatabase();
    // Key/value table: a `SELECT * LIMIT 1` row has no `country` property, so
    // reading it that way silently pins the slip date to en-US.
    const countryCode = getSettingValue('country') ?? '';
    const storeLanguage = getSettingValue('language') ?? undefined;
    const locale = countryCode ? (getCountryByCode(countryCode)?.locale ?? 'en-US') : 'en-US';
    const timezone = resolveRegionalSnapshot({
      country: getSettingValue('country') ?? undefined,
      currency: getSettingValue('currency') ?? undefined,
      timezone: getSettingValue('timezone') ?? undefined,
    }).timezone;
    const currency = resolveTenantCurrency(getSettingValue('currency') ?? '', countryCode);
    const currencyLocale = getCountryByCode(countryCode)?.locale ?? locale;
    const currencyDisplayValue = getSettingValue('currency_display');
    const currencyDisplay = ['rial', 'toman', 'toman_short'].includes(currencyDisplayValue ?? '')
      ? (currencyDisplayValue as CurrencyDisplay)
      : undefined;
    const digits: DigitMode = getSettingValue('number_digits') === 'latin' ? 'latin' : 'locale';
    const currencySymbol = getCurrencySymbol(currency, currencyLocale);

    const warnings: PrintWarning[] = [];
    const nativeCapabilities = nativeFallbackCapabilities(capabilities);
    const renderWith = (caps: ThermalPrinterCapabilities) =>
      renderDeliverySlipViaDocument(order, items, contact, {
        columns: cols,
        language: normalizePrintLanguage(language ?? storeLanguage),
        locale,
        currency,
        currencySymbol,
        currencyDisplay,
        digits,
        timezone,
        useUnicode,
        arabicShaping: caps.shaping.arabic,
        cutMode: profile.cutMode,
        capabilities: caps,
        showCustomerPhone: showCustomerPhone ?? true,
      });

    let data: Buffer;
    if (rasterCapabilityEnabled(capabilities)) {
      const documentResult = renderWith(capabilities);
      const nativeResult = renderWith(nativeCapabilities);
      const rasterized = await rasterizeDocumentLines(
        documentResult.lines,
        documentResult.warnings,
        {
          useUnicode,
          cutMode: profile.cutMode,
          arabicShaping: capabilities.shaping.arabic,
          columns: cols,
          language: normalizePrintLanguage(language ?? storeLanguage),
          capabilities,
          requestPrefix: 'delivery-slip',
        },
        documentResult.rasterGroups,
      );
      if (rasterized.rasterSelected && !rasterized.rasterFailed) {
        data = rasterized.data;
        warnings.push(...rasterized.warnings);
      } else {
        // The native bytes are going to the printer, so its warnings are the
        // ones staff must see, or an unrepresentable address reports success.
        data = nativeResult.data;
        warnings.push(...nativeResult.warnings, ...rasterized.warnings);
      }
    } else {
      const nativeResult = renderWith(capabilities);
      data = nativeResult.data;
      warnings.push(...nativeResult.warnings);
    }

    if (hasFinancialPrintWarning(warnings)) {
      return {
        ok: false,
        detail: makeFinancialPrintRefusalMessage(warnings),
        failureClass: 'unsupported',
        warnings,
      };
    }
    const dispatch = await dispatchPrint(printer, data, signal);
    return warnings.length > 0 ? { ...dispatch, warnings } : dispatch;
  } catch (error: unknown) {
    console.error('[Printer] Delivery slip print error:', error);
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

export async function printDeliverySlipDetailed(
  ...args: Parameters<typeof printDeliverySlip>
): Promise<PrintResult> {
  const id = correlationId();
  try {
    const dispatch = await printDeliverySlip(...args);
    const result: PrintResult = dispatch.ok
      ? {
          ok: true,
          correlationId: id,
          stage: 'dispatch',
          warnings: dispatch.warnings,
          ...recoveredFacts(dispatch),
        }
      : {
          ok: false,
          code: 'print.delivery_slip.failed',
          correlationId: id,
          stage: 'dispatch',
          detail: dispatch.detail,
          failureClass: dispatch.failureClass || classifyPrintFailure(dispatch.detail),
          platformErrorCode:
            dispatch.platformErrorCode || extractPlatformErrorCode(dispatch.detail),
          jobId: dispatch.jobId,
          driverName: dispatch.driverName,
          queuePort: dispatch.queuePort,
          printerStatus: dispatch.printerStatus,
          warnings: dispatch.warnings,
        };
    if (!result.ok) reportPrintFailure('delivery_slip', result, args[4]);
    else capturePostHogPrintRecovered({ kind: 'delivery_slip', ...result });
    return result;
  } catch (error) {
    const detail = (error as Error).message;
    const result: PrintResult = {
      ok: false,
      code: 'print.delivery_slip.failed',
      correlationId: id,
      stage: 'dispatch',
      detail,
      failureClass: classifyPrintFailure(detail),
      platformErrorCode: extractPlatformErrorCode(detail),
    };
    reportPrintFailure('delivery_slip', result, args[4]);
    return result;
  }
}

export function buildEscPosQrCode(payload: string): Buffer {
  const payloadBytes = Buffer.from(payload, 'utf8');
  const pL = (payloadBytes.length + 3) & 0xff;
  const pH = ((payloadBytes.length + 3) >> 8) & 0xff;

  return Buffer.concat([
    Buffer.from([0x1b, 0x61, 0x01]),
    Buffer.from([0x1d, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00]),
    Buffer.from([0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, 0x06]),
    Buffer.from([0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31]),
    Buffer.from([0x1d, 0x28, 0x6b, pL, pH, 0x31, 0x50, 0x30]),
    payloadBytes,
    Buffer.from([0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30]),
    Buffer.from([0x1b, 0x61, 0x00]),
  ]);
}

export interface PaymentTicketOrder {
  readonly id: number | string;
  readonly order_number: string;
  readonly type: string;
  readonly table_id?: number | string | null;
  readonly table_name?: string | null;
  readonly customer_name?: string | null;
  readonly total: number;
  readonly created_at?: string;
  readonly scheduled_for?: string | null;
}

export interface PaymentTicketItem {
  readonly product_name: string;
  readonly quantity: number;
  readonly unit_price?: number;
  readonly total?: number;
}

export async function printPaymentTicket(
  order: PaymentTicketOrder,
  items: readonly PaymentTicketItem[],
  options: {
    balance?: number;
    useUnicode?: boolean;
    targetPrinter?: any;
    signal?: AbortSignal;
    preview?: boolean;
    settings?: Record<string, string>;
  } = {},
): Promise<DispatchResult> {
  try {
    if (options.signal?.aborted) return { ok: false, detail: 'Print cancelled during shutdown' };
    const printer = options.targetPrinter || getPrinterConfig();
    if (!printer && !options.preview) {
      return { ok: false, detail: 'No printer configured' };
    }

    const {
      profile,
      columns: cols,
      capabilities,
    } = resolvePrinterContext(printer || { paper_width: '80mm' });
    const readSetting = (key: string): string | null =>
      options.settings !== undefined ? (options.settings[key] ?? null) : getSettingValue(key);
    const storeName = readSetting('business_name') || 'FloCafe';
    const snapshot = resolveRegionalSnapshot({
      country: readSetting('country') || undefined,
      currency: readSetting('currency') || undefined,
      timezone: readSetting('timezone') || undefined,
    });
    const currency = snapshot.currency;
    const fractionDigits = snapshot.currencyFractionDigits;
    const locale = snapshot.locale;
    const tz = snapshot.timezone;
    const useUnicode = options.useUnicode ?? false;

    const localTime = (iso: string): string => {
      try {
        const d = parseDbTimestamp(iso);
        if (isNaN(d.getTime())) return iso;
        return d.toLocaleString('en-US-u-nu-latn', { timeZone: tz });
      } catch {
        return iso;
      }
    };

    const balance = options.balance ?? order.total;
    const qrPayload = `FLOCAFE-TICKET:${order.order_number}`;
    const qrBytes = rasterCapabilityEnabled(capabilities) ? buildEscPosQrCode(qrPayload) : null;

    const buildTicketDocument = (
      caps: ThermalPrinterCapabilities,
    ): { lines: string[]; rasterGroups: RasterSemanticLineGroup[] } => {
      const prefix = resolveCurrencyPrefix(
        snapshot.currencySymbol || currency,
        useUnicode,
        caps,
        false,
        currency,
      );
      const formatAmount = (val: number): string =>
        formatCurrency(val, prefix, locale, false, fractionDigits);

      const storeNameLines = wrapText(
        normalizeThermalText(safePrinterText(storeName), caps),
        cols,
      ).map((line) => `{CENTER}{BOLD}${line}{/BOLD}{/CENTER}`);

      const lines: string[] = [
        '{INIT}',
        ...storeNameLines,
        '{CENTER}{BOLD}PAYMENT TICKET{/BOLD}{/CENTER}',
        `{CENTER}Ticket #: ${normalizeThermalText(safePrinterText(String(order.order_number)), caps)}{/CENTER}`,
        '-'.repeat(cols),
        `Type: ${order.type === 'dine_in' ? 'Dine In' : 'Takeaway'}`,
      ];
      const rasterGroups: RasterSemanticLineGroup[] = [];

      if (order.table_name) {
        lines.push(`Table: ${normalizeThermalText(safePrinterText(order.table_name), caps)}`);
      }
      if (order.created_at) {
        lines.push(`Date: ${localTime(order.created_at)}`);
      }
      if (order.scheduled_for) {
        lines.push(`Scheduled For: ${localTime(order.scheduled_for)}`);
      }

      lines.push('-'.repeat(cols));
      for (const [itemIndex, item] of items.entries()) {
        const quantity = `${item.quantity}x `;
        const amount =
          item.total !== undefined
            ? normalizeThermalText(formatAmount(Number(item.total)), caps)
            : '';
        const quantityWidth = displayCellWidth(quantity);
        const amountWidth = displayCellWidth(amount);
        assertFinancialValueFitsColumns(quantity, cols, 'payment ticket item quantity');
        if (amount) assertFinancialValueFitsColumns(amount, cols, 'payment ticket item amount');
        const inlineAmount = !amount || quantityWidth + amountWidth + 1 <= cols;
        const nameWidth = Math.max(
          1,
          cols - quantityWidth - (amount && inlineAmount ? amountWidth + 1 : 0),
        );
        const normalizedProductName = normalizeThermalText(
          safePrinterText(item.product_name),
          caps,
        );
        const nameLines = wrapText(normalizedProductName, nameWidth);
        const firstLine = quantity + (nameLines.shift() || '');
        const financialTag = amount ? '{FINANCIAL}' : '';
        const lineIndex = lines.length;
        const fullItemLabel = `${quantity}${normalizedProductName}`;
        let formattedLine: string;
        if (amount && inlineAmount && nameLines.length === 0) {
          formattedLine = firstLine + rightAlign(amount, cols - displayCellWidth(firstLine));
          lines.push(`${financialTag}${formattedLine}`);
        } else {
          if (amount && inlineAmount) {
            lines.push(
              `${financialTag}${firstLine}${rightAlign(amount, cols - displayCellWidth(firstLine))}`,
            );
          } else {
            lines.push(`${financialTag}${firstLine}`);
          }
          lines.push(
            ...nameLines.map((line) => `${financialTag}${' '.repeat(quantityWidth)}${line}`),
          );
          if (amount && !inlineAmount) {
            lines.push(`${financialTag}${padToDisplayCells(amount, cols, 'right')}`);
          }
          formattedLine = amount ? `${fullItemLabel} ${amount}` : fullItemLabel;
        }
        rasterGroups.push({
          groupId: `payment-ticket-item-${itemIndex}`,
          lineIndex,
          lineCount: lines.length - lineIndex,
          sourceLines: [formattedLine],
          sourceControlLines: [lines[lineIndex]],
          ...(amount
            ? {
                financial: true,
                financialSourceLines: [true],
                sourceLayouts: [
                  {
                    kind: 'financial-summary',
                    columns: [
                      { text: fullItemLabel, align: 'left' },
                      { text: amount, align: 'right' },
                    ],
                  },
                ],
              }
            : {}),
        });
      }

      lines.push('-'.repeat(cols));
      const totalAmount = normalizeThermalText(formatAmount(Number(order.total)), caps);
      const balanceAmount = normalizeThermalText(formatAmount(Number(balance)), caps);
      const pushSummaryAmount = (label: string, amount: string, field: string, groupId: string) => {
        assertFinancialValueFitsColumns(amount, cols, field);
        const labelWidth = displayCellWidth(label);
        const lineIndex = lines.length;
        let formattedLine: string;
        if (labelWidth + 1 + displayCellWidth(amount) <= cols) {
          formattedLine = `${label}${rightAlign(amount, cols - labelWidth)}`;
          lines.push(`{FINANCIAL}${formattedLine}`);
        } else {
          lines.push(
            ...wrapText(label, cols).map((line) => `{FINANCIAL}${padToDisplayCells(line, cols)}`),
          );
          lines.push(`{FINANCIAL}${padToDisplayCells(amount, cols, 'right')}`);
          formattedLine = `${label} ${amount}`;
        }
        rasterGroups.push({
          groupId,
          lineIndex,
          lineCount: lines.length - lineIndex,
          sourceLines: [formattedLine],
          sourceControlLines: [lines[lineIndex]],
          financial: true,
          financialSourceLines: [true],
          sourceLayouts: [
            {
              kind: 'financial-summary',
              columns: [
                { text: label, align: 'left' },
                { text: amount, align: 'right' },
              ],
            },
          ],
        });
      };
      pushSummaryAmount('Total:', totalAmount, 'payment ticket total', 'payment-ticket-total');
      pushSummaryAmount(
        'Balance Due:',
        balanceAmount,
        'payment ticket balance',
        'payment-ticket-balance',
      );
      lines.push('-'.repeat(cols));
      lines.push('{CENTER}Please pay at the payment counter{/CENTER}');
      lines.push('{CENTER}Scan or enter ticket number to pay:{/CENTER}');
      if (qrBytes) {
        lines.push(`{RAW_BYTES:${qrBytes.toString('base64')}}`);
      }
      lines.push(`{CENTER}${qrPayload}{/CENTER}`);
      lines.push('');
      lines.push('{CUT}');
      return { lines, rasterGroups };
    };

    const warnings: PrintWarning[] = [];
    const nativeCapabilities = nativeFallbackCapabilities(capabilities);
    let data: Buffer;
    if (rasterCapabilityEnabled(capabilities)) {
      const documentResult = buildTicketDocument(capabilities);
      const nativeDoc = buildTicketDocument(nativeCapabilities);
      const nativeWarnings: PrintWarning[] = [];
      const nativeData = buildEscPos(
        nativeDoc.lines,
        useUnicode,
        {
          cutMode: profile.cutMode,
          columns: cols,
          capabilities: nativeCapabilities,
        },
        nativeWarnings,
      );
      const rasterized = await rasterizeDocumentLines(
        documentResult.lines,
        [],
        {
          useUnicode,
          cutMode: profile.cutMode,
          arabicShaping: capabilities.shaping.arabic,
          columns: cols,
          language: 'en',
          capabilities,
          requestPrefix: 'payment-ticket',
        },
        documentResult.rasterGroups,
      );
      if (rasterized.rasterSelected && !rasterized.rasterFailed) {
        data = rasterized.data;
        warnings.push(...rasterized.warnings);
      } else {
        data = nativeData;
        warnings.push(...nativeWarnings, ...rasterized.warnings);
      }
    } else {
      const nativeDoc = buildTicketDocument(capabilities);
      data = buildEscPos(
        nativeDoc.lines,
        useUnicode,
        {
          cutMode: profile.cutMode,
          columns: cols,
          capabilities,
        },
        warnings,
      );
    }

    if (hasFinancialPrintWarning(warnings)) {
      return {
        ok: false,
        detail: makeFinancialPrintRefusalMessage(warnings),
        failureClass: 'unsupported',
        warnings,
      };
    }

    if (options.preview) {
      return { ok: true, preview: true, bytes: Array.from(data), warnings };
    }

    if (printer?.connection_type === 'webusb') {
      return {
        ok: true,
        bytes: Array.from(data),
        connection_type: 'webusb',
        warnings,
      };
    }

    const dispatch = await dispatchPrint(printer, data, options.signal);
    return warnings.length > 0 ? { ...dispatch, warnings } : dispatch;
  } catch (error: unknown) {
    console.error('[Printer] Payment ticket print error:', error);
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

export type PaymentTicketPrintResult = PrintResult & {
  bytes?: number[] | Buffer;
  preview?: boolean;
  connection_type?: string;
};

export async function printPaymentTicketDetailed(
  ...args: Parameters<typeof printPaymentTicket>
): Promise<PaymentTicketPrintResult> {
  const id = correlationId();
  try {
    const dispatch = await printPaymentTicket(...args);
    const stage =
      !dispatch.ok && hasFinancialPrintWarning(dispatch.warnings || []) ? 'prepare' : 'dispatch';
    const result: PaymentTicketPrintResult = dispatch.ok
      ? {
          ok: true,
          correlationId: id,
          stage: 'dispatch',
          warnings: dispatch.warnings,
          bytes: dispatch.bytes,
          preview: dispatch.preview,
          connection_type: dispatch.connection_type,
          ...recoveredFacts(dispatch),
        }
      : {
          ok: false,
          code: 'print.payment_ticket.failed',
          correlationId: id,
          stage,
          detail: dispatch.detail,
          failureClass: dispatch.failureClass || classifyPrintFailure(dispatch.detail),
          platformErrorCode:
            dispatch.platformErrorCode || extractPlatformErrorCode(dispatch.detail),
          jobId: dispatch.jobId,
          driverName: dispatch.driverName,
          queuePort: dispatch.queuePort,
          printerStatus: dispatch.printerStatus,
          warnings: dispatch.warnings,
        };
    if (!result.ok) reportPrintFailure('payment_ticket', result, args[2]?.targetPrinter);
    else capturePostHogPrintRecovered({ kind: 'payment_ticket', ...result });
    return result;
  } catch (error) {
    const detail = (error as Error).message;
    const result: PrintResult = {
      ok: false,
      code: 'print.payment_ticket.failed',
      correlationId: id,
      stage: 'dispatch',
      detail,
      failureClass: classifyPrintFailure(detail),
      platformErrorCode: extractPlatformErrorCode(detail),
    };
    reportPrintFailure('payment_ticket', result, args[2]?.targetPrinter);
    return result;
  }
}

/**
 * Report print failure via telemetry tiers (best-effort, non-blocking).
 */
function reportPrintFailure(
  kind: 'receipt' | 'kot' | 'delivery_slip' | 'payment_ticket',
  result: PrintResult,
  printerOverride?: { connection_type?: unknown; name?: unknown } | null,
): void {
  let connectionType = 'unknown';
  let printerName: string | undefined;
  try {
    const config = getPrinterConfig();
    const name = printerOverride?.name ?? config?.name;
    printerName = typeof name === 'string' ? name : undefined;
    const configured = printerOverride?.connection_type ?? config?.connection_type;
    if (configured === 'network' || configured === 'usb' || configured === 'webusb')
      connectionType = configured;
  } catch {
    /* best-effort only */
  }

  const failureClass = result.failureClass || classifyPrintFailure(result.detail);
  const pointStage = failureClass === 'timeout' ? 'timeout' : 'queue';
  const diagnostics = printFailureFacts({
    detail: result.detail,
    connectionType,
    platformErrorCode: result.platformErrorCode,
    driverName: result.driverName,
    queuePort: result.queuePort,
  });
  cloudSync.captureOperationFailure({
    capture_point: `fc.backend.printer.${kind}.${pointStage}`,
    outcome: result.stage === 'prepare' ? 'not_applied' : 'unknown',
    correlation_id: result.correlationId,
    facts: { connection_type: connectionType, failure_class: failureClass, kind, ...diagnostics },
  });
  capturePostHogPrintFailure({
    kind,
    connection_type: connectionType,
    failure_class: failureClass,
    correlation_id: result.correlationId,
    diagnostics,
    detail:
      result.warnings && hasFinancialPrintWarning(result.warnings)
        ? makeFinancialPrintRefusalMessage(result.warnings, false)
        : result.detail,
    printer_name: printerName,
  });
}

/** Typed adapters used by API callers while legacy boolean callers migrate. */
export async function printReceiptDetailed(
  ...args: Parameters<typeof printReceipt>
): Promise<PrintResult> {
  const id = correlationId();
  try {
    const dispatch = await printReceipt(...args);
    const stage =
      !dispatch.ok && hasFinancialPrintWarning(dispatch.warnings || []) ? 'prepare' : 'dispatch';
    const result: PrintResult = dispatch.ok
      ? {
          ok: true,
          correlationId: id,
          stage: 'dispatch',
          warnings: dispatch.warnings,
          ...recoveredFacts(dispatch),
        }
      : {
          ok: false,
          code: 'print.receipt.failed',
          correlationId: id,
          stage,
          detail: dispatch.detail,
          failureClass: dispatch.failureClass || classifyPrintFailure(dispatch.detail),
          platformErrorCode:
            dispatch.platformErrorCode || extractPlatformErrorCode(dispatch.detail),
          jobId: dispatch.jobId,
          driverName: dispatch.driverName,
          queuePort: dispatch.queuePort,
          printerStatus: dispatch.printerStatus,
          warnings: dispatch.warnings,
        };
    if (!result.ok) reportPrintFailure('receipt', result);
    else capturePostHogPrintRecovered({ kind: 'receipt', ...result });
    return result;
  } catch (error) {
    const detail = (error as Error).message;
    const result: PrintResult = {
      ok: false,
      code: 'print.receipt.failed',
      correlationId: id,
      stage: 'dispatch',
      detail,
      failureClass: classifyPrintFailure(detail),
      platformErrorCode: extractPlatformErrorCode(detail),
    };
    reportPrintFailure('receipt', result);
    return result;
  }
}

export async function printKOTDetailed(...args: Parameters<typeof printKOT>): Promise<PrintResult> {
  const id = correlationId();
  try {
    const dispatch = await printKOT(...args);
    const result: PrintResult = dispatch.ok
      ? {
          ok: true,
          correlationId: id,
          stage: 'dispatch',
          warnings: dispatch.warnings,
          ...recoveredFacts(dispatch),
        }
      : {
          ok: false,
          code: 'print.kot.failed',
          correlationId: id,
          stage: 'dispatch',
          detail: dispatch.detail,
          failureClass: dispatch.failureClass || classifyPrintFailure(dispatch.detail),
          platformErrorCode:
            dispatch.platformErrorCode || extractPlatformErrorCode(dispatch.detail),
          jobId: dispatch.jobId,
          driverName: dispatch.driverName,
          queuePort: dispatch.queuePort,
          printerStatus: dispatch.printerStatus,
          warnings: dispatch.warnings,
        };
    if (!result.ok) reportPrintFailure('kot', result, args[4]);
    else capturePostHogPrintRecovered({ kind: 'kot', ...result });
    return result;
  } catch (error) {
    const detail = (error as Error).message;
    const result: PrintResult = {
      ok: false,
      code: 'print.kot.failed',
      correlationId: id,
      stage: 'dispatch',
      detail,
      failureClass: classifyPrintFailure(detail),
      platformErrorCode: extractPlatformErrorCode(detail),
    };
    reportPrintFailure('kot', result, args[4]);
    return result;
  }
}

function getColumnsForPrinter(printer: any, profile: SupportedPrinterProfile): number {
  const paperWidth = printer.paper_width || profile.defaultPaperWidth || '80mm';
  const explicitColumns = columnsForPaperWidth(paperWidth);
  if (explicitColumns) return explicitColumns;
  return profile.fontAColumns || 48;
}

function nativeFallbackCapabilities(
  capabilities: ThermalPrinterCapabilities,
): ThermalPrinterCapabilities {
  return capabilities.raster.enabled
    ? { ...capabilities, raster: { ...capabilities.raster, enabled: false } }
    : capabilities;
}

export function columnsForPaperWidth(paperWidth: string): number | null {
  return columnsForConfiguredPaperWidth(paperWidth);
}

export { dotsForPaperWidth, capabilitiesForPrinter };

export interface PrinterContext {
  profile: SupportedPrinterProfile;
  columns: number;
  capabilities: ThermalPrinterCapabilities;
}

/**
 * Resolves profile, layout column count, and capabilities aligned with printer paper_width and
 * text_size. `columns` is the width document layout must target; extra large text halves it.
 */
export function resolvePrinterContext(
  printer: any,
  arabicShapingOverride?: boolean,
): PrinterContext {
  const profile = resolvePrinterProfile(printer);
  const textSize = normalizePrinterTextSize(printer?.text_size);
  const columns = layoutColumnsForTextSize(getColumnsForPrinter(printer, profile), textSize);
  const baseCapabilities = capabilitiesForPrinter(
    profile,
    printer?.paper_width || profile.defaultPaperWidth,
    arabicShapingOverride,
  );
  const capabilities = textSize === 'normal' ? baseCapabilities : { ...baseCapabilities, textSize };
  return { profile, columns, capabilities };
}

async function dispatchPrint(
  printer: any,
  data: Buffer,
  signal?: AbortSignal,
): Promise<DispatchResult> {
  switch (printer.connection_type) {
    case 'network':
      return await printViaNetwork(printer.ip_address, printer.port || 9100, data, signal);
    case 'usb':
      if (isMasRuntime() && process.platform !== 'darwin') {
        const detail =
          'USB printers are not supported in the App Store build. Use a network printer.';
        console.log(`[Printer] ${detail}`);
        return { ok: false, detail, failureClass: classifyPrintFailure(detail) };
      }
      return await printViaUSB(data, printer.name, signal);
    case 'webusb':
      console.log('[Printer] WebUSB printer — not supported in Electron');
      return {
        ok: false,
        detail: 'WebUSB printers are handled in the browser, not by the desktop app',
      };
    default:
      console.log(`[Printer] Unsupported connection type: ${printer.connection_type}`);
      return { ok: false, detail: `Unsupported connection type: ${printer.connection_type}` };
  }
}

function getPrinterConfig(): any {
  const db = getDatabase();
  return db
    .prepare(
      `SELECT * FROM printers
     WHERE connection_type != 'webusb'
     ORDER BY is_default DESC, name
     LIMIT 1`,
    )
    .get();
}

export async function printMenuDocument(
  document: MenuDocument,
  signal?: AbortSignal,
  targetPrinter?: unknown,
  language = 'en',
): Promise<DispatchResult & { bytes?: Buffer; connection_type?: string }> {
  try {
    if (signal?.aborted) return { ok: false, detail: 'Print cancelled during shutdown' };
    const printer = targetPrinter || getPrinterConfig();
    if (!printer) return { ok: false, detail: 'No printer configured' };

    const { profile, columns, capabilities } = resolvePrinterContext(printer);
    let rendered = renderMenuViaDocument(document, {
      columns,
      language,
      arabicShaping: capabilities.shaping.arabic,
      cutMode: profile.cutMode,
      capabilities,
    });
    if (rasterCapabilityEnabled(capabilities)) {
      const rasterized = await rasterizeDocumentLines(rendered.lines, rendered.warnings, {
        useUnicode: false,
        cutMode: profile.cutMode,
        arabicShaping: capabilities.shaping.arabic,
        columns,
        language,
        capabilities,
        requestPrefix: 'menu',
      });
      if (rasterized.rasterFailed) {
        return { ok: false, detail: 'Menu raster rendering failed', warnings: rasterized.warnings };
      }
      rendered = { ...rendered, data: rasterized.data, warnings: rasterized.warnings };
    }
    if (rendered.warnings.length > 0) {
      return {
        ok: false,
        detail: 'Menu text is not supported by the selected printer',
        warnings: rendered.warnings,
      };
    }

    if (printer.connection_type === 'webusb') {
      return {
        ok: true,
        bytes: rendered.data,
        connection_type: 'webusb',
        ...(rendered.warnings.length > 0 ? { warnings: rendered.warnings } : {}),
      };
    }

    const result = await dispatchPrint(printer, rendered.data, signal);
    return {
      ...result,
      bytes: rendered.data,
      connection_type: printer.connection_type,
      ...(rendered.warnings.length > 0 ? { warnings: rendered.warnings } : {}),
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error('[Printer] Menu print failed:', detail);
    return { ok: false, detail };
  }
}

/** Prints one slip per table: text, a raster QR code centered on the paper, text, then a cut. */
export async function printTableQrDocument(
  slips: readonly TableQrSlip[],
  signal?: AbortSignal,
  targetPrinter?: unknown,
): Promise<DispatchResult & { bytes?: Buffer; connection_type?: string }> {
  try {
    if (signal?.aborted) return { ok: false, detail: 'Print cancelled during shutdown' };
    const printer = targetPrinter || getPrinterConfig();
    if (!printer) return { ok: false, detail: 'No printer configured' };
    const { profile, columns, capabilities } = resolvePrinterContext(printer);
    const dots = dotsForPaperWidth(String(printer.paper_width || profile.defaultPaperWidth)) ?? 384;
    const segment = async (lines: string[], language: string) => {
      const warnings: PrintWarning[] = [];
      const data = buildEscPos(
        lines,
        false,
        {
          cutMode: profile.cutMode,
          arabicShaping: capabilities.shaping.arabic,
          columns,
          language,
          capabilities,
        },
        warnings,
      );
      if (!rasterCapabilityEnabled(capabilities)) return { data, warnings, failed: false };
      const raster = await rasterizeDocumentLines(lines, warnings, {
        useUnicode: false,
        cutMode: profile.cutMode,
        arabicShaping: capabilities.shaping.arabic,
        columns,
        language,
        capabilities,
        requestPrefix: 'table-qr',
      });
      return { data: raster.data, warnings: raster.warnings, failed: raster.rasterFailed };
    };

    const parts: Buffer[] = [];
    const warnings: PrintWarning[] = [];
    for (const slip of slips) {
      const text = slipTextLines(slip, columns, capabilities);
      const before = await segment(text.before, slip.language);
      const after = await segment(text.after, slip.language);
      if (before.failed || after.failed) {
        return {
          ok: false,
          detail: 'Table code raster rendering failed',
          warnings: [...before.warnings, ...after.warnings],
        };
      }
      warnings.push(...before.warnings, ...after.warnings);
      parts.push(
        before.data,
        Buffer.from([0x1b, 0x61, 0x00]),
        Buffer.from(qrRasterBytes(slip, dots).bytes),
        after.data,
      );
    }
    if (warnings.length > 0) {
      return {
        ok: false,
        detail: 'Table code text is not supported by the selected printer',
        warnings,
      };
    }
    const data = Buffer.concat(parts);
    if (printer.connection_type === 'webusb') {
      return { ok: true, bytes: data, connection_type: 'webusb' };
    }
    const result = await dispatchPrint(printer, data, signal);
    return { ...result, bytes: data, connection_type: printer.connection_type };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error('[Printer] Table code print failed:', detail);
    return { ok: false, detail };
  }
}

export function prepareReceipt(
  order: any,
  bill: any,
  business?: any,
  template: string = 'classic',
  useUnicode: boolean = false,
  isReprint: boolean = false,
  arabicShapingOverride?: boolean,
  language?: string,
  additionalLanguage?: string,
): {
  printer: any;
  data: Buffer;
  warnings: PrintWarning[];
  columns: number;
} {
  let printer = getPrinterConfig();
  if (!printer) {
    printer = {
      id: 0,
      name: 'Default 80mm Preview',
      paper_width: '80mm',
    };
  }

  const { profile, columns, capabilities } = resolvePrinterContext(printer, arabicShapingOverride);
  const warnings: PrintWarning[] = [];
  const data = formatReceipt(
    order,
    bill,
    business,
    template,
    columns,
    useUnicode,
    isReprint,
    profile.cutMode,
    warnings,
    capabilities.shaping.arabic,
    language,
    additionalLanguage,
    capabilities,
  );
  return { printer, data, warnings, columns };
}

type RasterDocumentLines = {
  lines: string[];
  warnings: PrintWarning[];
  rasterGroups?: readonly RasterSemanticLineGroup[];
  /** Width the lines were laid out for when it differs from the printer's. */
  columns?: number;
};
type RasterBusinessInput = Record<string, unknown> | null | undefined;

export function receiptDocumentLines(
  order: unknown,
  bill: unknown,
  business: RasterBusinessInput,
  template: string,
  columns: number,
  useUnicode: boolean,
  isReprint: boolean,
  arabicShaping: boolean,
  language: string,
  additionalLanguage: string | undefined,
  cutMode: PrinterCutMode,
  capabilities: ThermalPrinterCapabilities,
): RasterDocumentLines | null {
  // See formatReceipt's identical placeholder below for why country + currency are both required.
  const biz = business || {
    name: 'Store',
    address: '',
    phone: '',
    taxRegistrationNumber: '',
    country: 'US',
    currency: 'USD',
  };
  const rasterBiz = { ...biz };
  const selection = parseBillTemplateSelection(template);
  if (selection?.source === 'merchant') {
    const result = renderMerchantReceiptViaDocument(
      order as Record<string, unknown>,
      bill as Record<string, unknown>,
      rasterBiz,
      selection.id,
      {
        columns,
        language,
        ...(additionalLanguage !== undefined ? { additionalLanguage } : {}),
        isReprint,
        useUnicode,
        arabicShaping,
        cutMode,
        capabilities,
      },
    );
    return { lines: result.lines, warnings: result.warnings, rasterGroups: result.rasterGroups };
  }
  const installedPack =
    selection?.source === 'pack' ? loadInstalledPrintTemplate(selection.id) : null;
  if (installedPack) {
    const warnings: PrintWarning[] = [];
    const result = pluginReceiptLines(
      installedPack,
      order,
      bill,
      rasterBiz,
      columns,
      useUnicode,
      isReprint,
      warnings,
      arabicShaping,
      language,
      capabilities,
    );
    return {
      lines: result.lines,
      warnings,
      rasterGroups: result.rasterGroups,
      columns: result.columns,
    };
  }
  // A missing pack template prints the classic layout without the second language, as natively.
  const normalizedTemplate =
    selection?.source === 'pack'
      ? 'classic'
      : normalizeReceiptTemplate(selection?.source === 'core' ? selection.id : template);
  const rasterLanguage = selection?.source === 'pack' ? undefined : additionalLanguage;
  const result =
    normalizedTemplate === 'compact'
      ? renderCompactReceiptViaDocument(order, bill, rasterBiz, {
          columns,
          language,
          ...(rasterLanguage !== undefined ? { additionalLanguage: rasterLanguage } : {}),
          isReprint,
          useUnicode,
          arabicShaping,
          cutMode,
          capabilities,
          preserveCurrencySymbol: true,
          maskCustomerPhone: false,
        })
      : renderClassicReceiptViaDocument(order, bill, rasterBiz, {
          columns,
          language,
          ...(rasterLanguage !== undefined ? { additionalLanguage: rasterLanguage } : {}),
          isReprint,
          useUnicode,
          arabicShaping,
          cutMode,
          capabilities,
          preserveCurrencySymbol: true,
          maskCustomerPhone: false,
        });
  return result;
}

async function rasterizeDocumentLines(
  lines: string[],
  sourceWarnings: readonly PrintWarning[],
  options: {
    useUnicode: boolean;
    cutMode: PrinterCutMode;
    arabicShaping: boolean;
    columns: number;
    language: string;
    capabilities: ThermalPrinterCapabilities;
    requestPrefix: string;
  },
  rasterGroups?: readonly RasterSemanticLineGroup[],
): Promise<{
  data: Buffer;
  warnings: PrintWarning[];
  rasterSelected: boolean;
  rasterFailed: boolean;
}> {
  let financialRasterText = '';
  const financialRasterContent =
    (rasterGroups ?? []).some((group) => {
      const sourceLines =
        group.sourceLines ?? lines.slice(group.lineIndex, group.lineIndex + group.lineCount);
      return sourceLines.some((line, index) => {
        const financial = group.financialSourceLines?.[index] ?? group.financial === true;
        const unsupported =
          financial && line.length > 0 && !isThermalTextRepresentable(line, options.capabilities);
        if (unsupported) financialRasterText = line;
        return unsupported;
      });
    }) ||
    lines.some((line) => {
      if (!line.includes('{FINANCIAL}')) return false;
      const text = line.replace(
        /\{(?:\/?(?:CENTER|BOLD|DOUBLE_HEIGHT|DOUBLE_WIDTH|FONT_B)|INIT|CUT|FEED|STORE_NAME|FINANCIAL)\}/g,
        '',
      );
      const unsupported =
        text.length > 0 && !isThermalTextRepresentable(text, options.capabilities);
      if (unsupported && !financialRasterText) financialRasterText = text;
      return unsupported;
    });
  let selectedFinancial = financialRasterContent;
  const failureResult = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    const financial = selectedFinancial;
    const warnings = sourceWarnings.filter(
      (warning) => warning.kind !== 'line' && warning.kind !== 'financial',
    );
    warnings.push({
      field: financial ? 'financial row' : 'raster renderer',
      text: financial ? financialRasterText : '',
      message: `Raster rendering failed: ${message}`,
      kind: financial ? 'financial' : 'line',
    });
    return { data: Buffer.alloc(0), warnings, rasterSelected: false, rasterFailed: true };
  };
  let renderer: Pick<import('./raster-renderer').ChromiumRasterRenderer, 'render'> | undefined;
  let result = failureResult(new Error('Raster renderer was not initialized'));
  try {
    const {
      getSharedRasterRenderer,
      renderUnsupportedRasterLines,
      whenRasterRendererReady,
      applyTextSizeToRasterInput,
    } = await import('./raster-renderer');
    const lazyRenderer: Pick<import('./raster-renderer').ChromiumRasterRenderer, 'render'> = {
      render: async (request) => {
        if (!renderer) {
          await whenRasterRendererReady();
          renderer = getSharedRasterRenderer();
        }
        return await renderer.render(request);
      },
    };
    const enlarged = applyTextSizeToRasterInput(
      lines,
      rasterGroups,
      options.capabilities.textSize ?? 'normal',
    );
    const raster = await renderUnsupportedRasterLines(
      lazyRenderer,
      enlarged.lines,
      options.capabilities,
      options.requestPrefix,
      enlarged.groups,
    );
    selectedFinancial =
      raster.units.some((unit) => unit.unit.financial) ||
      raster.failures.some((failure) => failure.financial);
    const warnings = sourceWarnings.filter(
      (warning) => warning.kind !== 'line' && warning.kind !== 'financial',
    );
    const data = buildEscPos(
      lines,
      options.useUnicode,
      {
        cutMode: options.cutMode,
        arabicShaping: options.arabicShaping,
        columns: options.columns,
        language: options.language,
        capabilities: options.capabilities,
        rasterUnits: raster.units,
        rasterFailures: raster.failures,
      },
      warnings,
    );
    for (const failure of raster.failures) {
      warnings.push({
        field: failure.financial ? 'financial row' : 'receipt line',
        text: failure.text,
        message: `Raster rendering failed (${failure.code}): ${failure.detail}`,
        kind: failure.financial ? 'financial' : 'line',
      });
    }
    result = {
      data,
      warnings,
      rasterSelected: raster.units.length > 0,
      rasterFailed:
        raster.failures.length > 0 ||
        warnings.some((warning) => warning.kind === 'line' || warning.kind === 'financial'),
    };
  } catch (error) {
    result = failureResult(error);
  }
  return result;
}

export async function rasterizePrintDocumentForWebUsb(
  document: PrintDocument,
  template: 'classic' | 'compact',
  profileId: string,
  options: {
    columns: number;
    language: string;
    locale: string;
    currency: string;
    currencySymbol: string;
    trimDecimals: boolean;
    useUnicode: boolean;
    arabicShaping: boolean;
    timezone?: string;
    textSize?: PrinterTextSize;
  },
): Promise<
  | {
      ok: true;
      data: Buffer;
      warnings: PrintWarning[];
      rasterSelected: boolean;
      rasterFailed: boolean;
    }
  | { ok: false; error: string }
> {
  const profile = resolvePrinterProfile({ profile_id: profileId });
  const textSize = normalizePrinterTextSize(options.textSize);
  const baseCapabilities = capabilitiesForPrinter(
    profile,
    `cols-${options.columns}`,
    options.arabicShaping,
  );
  const capabilities = textSize === 'normal' ? baseCapabilities : { ...baseCapabilities, textSize };
  const layoutColumns = layoutColumnsForTextSize(options.columns, textSize);
  if (!rasterCapabilityEnabled(capabilities, 'mixed'))
    return { ok: false, error: 'Raster output is not enabled for this printer profile' };
  const rasterGroups: RasterSemanticLineGroup[] = [];
  const lines =
    template === 'compact'
      ? renderBillDocumentToCompactLines(document, {
          ...options,
          columns: layoutColumns,
          preserveCurrencySymbol: true,
          cutMode: profile.cutMode,
          capabilities,
          maskCustomerPhone: false,
          rasterGroups,
        })
      : renderBillDocumentToClassicLines(document, {
          ...options,
          columns: layoutColumns,
          preserveCurrencySymbol: true,
          cutMode: profile.cutMode,
          capabilities,
          maskCustomerPhone: false,
          rasterGroups,
        });
  const result = await rasterizeDocumentLines(
    lines,
    [],
    {
      ...options,
      columns: layoutColumns,
      cutMode: profile.cutMode,
      capabilities,
      requestPrefix: 'webusb-receipt',
    },
    rasterGroups,
  );
  if (hasFinancialPrintWarning(result.warnings)) {
    return { ok: false, error: makeFinancialPrintRefusalMessage(result.warnings) };
  }
  return {
    ok: true,
    data: result.data,
    warnings: result.warnings,
    rasterSelected: result.rasterSelected || lines.some((line) => line.startsWith('{RAW_BYTES:')),
    rasterFailed: result.rasterFailed,
  };
}

export async function rasterizeKotDocumentForWebUsb(
  document: import('../../shared/print/document').KotDocument,
  profileId: string,
  options: {
    columns: number;
    language: string;
    locale: string;
    timezone?: string;
    useUnicode: boolean;
    arabicShaping: boolean;
    textSize?: PrinterTextSize;
  },
): Promise<
  | {
      ok: true;
      data: Buffer;
      warnings: PrintWarning[];
      rasterSelected: boolean;
      rasterFailed: boolean;
    }
  | { ok: false; error: string }
> {
  const profile = resolvePrinterProfile({ profile_id: profileId });
  const textSize = normalizePrinterTextSize(options.textSize);
  const baseCapabilities = capabilitiesForPrinter(
    profile,
    `cols-${options.columns}`,
    options.arabicShaping,
  );
  const capabilities = textSize === 'normal' ? baseCapabilities : { ...baseCapabilities, textSize };
  const layoutColumns = layoutColumnsForTextSize(options.columns, textSize);
  if (!rasterCapabilityEnabled(capabilities, 'mixed'))
    return { ok: false, error: 'Raster output is not enabled for this printer profile' };
  const rasterGroups: RasterSemanticLineGroup[] = [];
  const lines = renderKotDocumentToLines(document, {
    ...options,
    columns: layoutColumns,
    cutMode: profile.cutMode,
    capabilities,
    rasterGroups,
  });
  const result = await rasterizeDocumentLines(
    lines,
    [],
    {
      ...options,
      columns: layoutColumns,
      cutMode: profile.cutMode,
      capabilities,
      requestPrefix: 'webusb-kot',
    },
    rasterGroups,
  );
  if (hasFinancialPrintWarning(result.warnings)) {
    return { ok: false, error: makeFinancialPrintRefusalMessage(result.warnings) };
  }
  return {
    ok: true,
    data: result.data,
    warnings: result.warnings,
    rasterSelected: result.rasterSelected,
    rasterFailed: result.rasterFailed,
  };
}

async function rasterizeReceiptIfEnabled(
  prepared: ReturnType<typeof prepareReceipt>,
  order: unknown,
  bill: unknown,
  business: RasterBusinessInput,
  template: string,
  useUnicode: boolean,
  isReprint: boolean,
  arabicShapingOverride: boolean | undefined,
  language: string | undefined,
  additionalLanguage: string | undefined,
): Promise<ReturnType<typeof prepareReceipt>> {
  const { profile, capabilities } = resolvePrinterContext(prepared.printer, arabicShapingOverride);
  if (!rasterCapabilityEnabled(capabilities)) return prepared;
  const document = receiptDocumentLines(
    order,
    bill,
    business,
    template,
    prepared.columns,
    useUnicode,
    isReprint,
    capabilities.shaping.arabic,
    normalizePrintLanguage(language),
    additionalLanguage === undefined ? undefined : normalizePrintLanguage(additionalLanguage),
    profile.cutMode,
    capabilities,
  );
  if (!document) return prepared;
  const result = await rasterizeDocumentLines(
    document.lines,
    document.warnings,
    {
      useUnicode,
      cutMode: profile.cutMode,
      arabicShaping: capabilities.shaping.arabic,
      columns: document.columns ?? prepared.columns,
      language: normalizePrintLanguage(language),
      capabilities,
      requestPrefix: 'receipt',
    },
    document.rasterGroups,
  );
  if (result.rasterFailed) {
    return { ...prepared, warnings: [...prepared.warnings, ...result.warnings] };
  }
  return result.rasterSelected || document.lines.some((line) => line.startsWith('{RAW_BYTES:'))
    ? { ...prepared, data: result.data, warnings: result.warnings }
    : prepared;
}

export function formatReceipt(
  order: any,
  bill: any,
  business?: any,
  template?: string,
  cols: number = 48,
  useUnicode: boolean = false,
  isReprint: boolean = false,
  cutMode: PrinterCutMode = 'full',
  warnings?: PrintWarning[],
  arabicShaping: boolean = false,
  language?: string,
  additionalLanguage?: string,
  capabilities?: ThermalPrinterCapabilities,
): Buffer {
  console.log('[Printer] formatReceipt - template:', template);
  console.log('[Printer] formatReceipt - order:', order?.order_number, 'bill:', bill?.bill_number);
  console.log('[Printer] formatReceipt - items count:', order?.items?.length || 0, 'cols:', cols);

  const lang = normalizePrintLanguage(language);
  // No business info supplied at all (e.g. a synthetic preview) — a neutral
  // explicit country + currency, never a default country or INR
  // (docs/reference/product-invariants.md). resolveTenantCurrency validates the
  // country before it ever looks at currency, so both must be present.
  const biz = business || {
    name: 'Store',
    address: '',
    phone: '',
    taxRegistrationNumber: '',
    country: 'US',
    currency: 'USD',
  };
  // Merchant templates resolve through document pipeline; pack templates use compliance renderer.
  const selection = parseBillTemplateSelection(template);
  if (selection?.source === 'pack') {
    return renderPluginReceipt(
      loadInstalledPrintTemplate(selection.id),
      order,
      bill,
      biz,
      cols,
      useUnicode,
      isReprint,
      cutMode,
      warnings,
      arabicShaping,
      lang,
      capabilities,
    );
  }
  if (selection?.source === 'merchant') {
    const result = renderMerchantReceiptViaDocument(order, bill, biz, selection.id, {
      columns: cols,
      language: lang,
      ...(additionalLanguage !== undefined
        ? { additionalLanguage: normalizePrintLanguage(additionalLanguage) }
        : {}),
      isReprint,
      useUnicode,
      arabicShaping,
      cutMode,
      capabilities,
    });
    if (warnings && result.warnings.length > 0) warnings.push(...result.warnings);
    return result.data;
  }
  const tpl = normalizeReceiptTemplate(selection?.source === 'core' ? selection.id : template);

  try {
    switch (tpl) {
      case 'classic':
        return formatClassicReceipt(
          order,
          bill,
          biz,
          cols,
          useUnicode,
          isReprint,
          cutMode,
          warnings,
          arabicShaping,
          lang,
          additionalLanguage,
          capabilities,
        );
      default:
        return formatCompactReceipt(
          order,
          bill,
          biz,
          cols,
          useUnicode,
          isReprint,
          cutMode,
          warnings,
          arabicShaping,
          lang,
          additionalLanguage,
          capabilities,
        );
    }
  } catch (err) {
    console.error('[Printer] formatReceipt error:', err);
    throw err;
  }
}

export function normalizeReceiptTemplate(template?: string): 'classic' | 'compact' {
  const normalized = String(template || 'classic')
    .toLowerCase()
    .replace(/[^a-z]/g, '');
  if (normalized.includes('compact') || normalized.includes('minimal')) return 'compact';
  return 'classic';
}

export function renderPluginReceipt(
  template: ReturnType<typeof loadInstalledPrintTemplate>,
  order: any,
  bill: any,
  biz: any,
  cols: number,
  useUnicode: boolean,
  isReprint: boolean,
  cutMode: PrinterCutMode,
  warnings?: PrintWarning[],
  arabicShaping: boolean = false,
  lang: string = 'en',
  capabilities?: ThermalPrinterCapabilities,
): Buffer {
  if (!template)
    return formatClassicReceipt(
      order,
      bill,
      biz,
      cols,
      useUnicode,
      isReprint,
      cutMode,
      warnings,
      arabicShaping,
      lang,
      undefined,
      capabilities,
    );
  const nativeCapabilities = capabilities ? nativeFallbackCapabilities(capabilities) : undefined;
  const rendered = pluginReceiptLines(
    template,
    order,
    bill,
    biz,
    cols,
    useUnicode,
    isReprint,
    warnings,
    arabicShaping,
    lang,
    nativeCapabilities,
  );
  return buildEscPos(
    rendered.lines,
    useUnicode,
    {
      cutMode,
      arabicShaping,
      columns: rendered.columns,
      language: lang,
      capabilities: nativeCapabilities,
      financialLineRanges: rendered.financialLineRanges,
    },
    warnings,
  );
}

type PluginReceiptLines = {
  lines: string[];
  columns: number;
  financialLineRanges: Array<{ lineIndex: number; lineCount: number }>;
  rasterGroups: RasterSemanticLineGroup[];
};

export function pluginReceiptLines(
  template: NonNullable<ReturnType<typeof loadInstalledPrintTemplate>>,
  order: unknown,
  bill: unknown,
  biz: unknown,
  cols: number,
  useUnicode: boolean,
  isReprint: boolean,
  warnings?: PrintWarning[],
  arabicShaping: boolean = false,
  lang: string = 'en',
  capabilities?: ThermalPrinterCapabilities,
): PluginReceiptLines {
  const renderer = parseJson(template.renderer_json, {}) as { id?: string; version?: number };
  const payload = parseJson(template.template_payload_json, {}) as any;
  if (
    renderer.id !== 'flocafe-thermal-receipt-template' ||
    renderer.version !== 1 ||
    payload.format !== 'escpos-line-template-v1'
  ) {
    throw new Error(`Unsupported receipt plugin renderer for template ${template.template_id}`);
  }
  const profile = selectTemplateRenderProfile(
    payload,
    cols,
    capabilities?.textSize ?? 'normal',
    warnings,
  );
  return escposLineTemplateV1Lines(
    payload,
    profile,
    order,
    bill,
    biz,
    useUnicode,
    isReprint,
    arabicShaping,
    lang,
    capabilities,
  );
}

function parseJson(raw: string, fallback: unknown): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/**
 * Picks the pack width profile by physical paper width, then reflows its layout when enlarged text
 * narrows the target column count.
 */
export function selectTemplateRenderProfile(
  payload: any,
  layoutColumns: number,
  textSize: PrinterTextSize,
  warnings?: PrintWarning[],
): { columns: number; layout: any } {
  const selected = selectTemplateWidthProfile(
    payload,
    physicalColumnsForTextSize(layoutColumns, textSize),
    warnings,
  );
  const columns = layoutColumnsForTextSize(selected.columns, textSize);
  if (columns >= selected.columns) {
    return { ...selected, columns };
  }
  return {
    ...selected,
    columns,
    layout: reflowTemplateLayout(selected.layout, columns),
  };
}

function compactPluginColumnFloor(key: string | undefined, width: number): number {
  switch (key) {
    case 'quantity':
      return Math.min(width, 3);
    case 'taxRate':
      return Math.min(width, 4);
    case 'rate':
    case 'amount':
      return Math.min(width, 6);
    default:
      return Math.min(width, 6);
  }
}

function reflowPluginLineItems(
  lineItems: Record<string, unknown>,
  targetColumns: number,
): Record<string, unknown> {
  const configured = lineItems?.columns as PluginLineColumn[] | undefined;
  if (!Array.isArray(configured) || configured.length === 0) return lineItems;
  const validIndices: number[] = [];
  for (let i = 0; i < configured.length; i += 1) {
    const col = configured[i];
    if (col?.key && Number.isInteger(Number(col?.width)) && Number(col?.width) > 0) {
      validIndices.push(i);
    }
  }
  if (validIndices.length === 0) return lineItems;

  const rawGap = Number(lineItems?.gap);
  const configuredGap = Number.isInteger(rawGap) && rawGap >= 0 && rawGap <= 4 ? rawGap : 0;
  const origWidths = validIndices.map((index) => Number(configured[index].width));
  const currentTotal =
    origWidths.reduce((sum, width) => sum + width, 0) +
    configuredGap * Math.max(0, validIndices.length - 1);
  if (currentTotal <= targetColumns) return lineItems;

  const gap =
    validIndices.length <= 1 || configuredGap === 0 || targetColumns < validIndices.length * 2
      ? 0
      : 1;
  const available = Math.max(
    validIndices.length,
    targetColumns - gap * Math.max(0, validIndices.length - 1),
  );
  const widths = validIndices.map((index, pos) =>
    compactPluginColumnFloor(configured[index]?.key, origWidths[pos]),
  );
  const sum = widths.reduce((acc, width) => acc + width, 0);

  if (sum < available) {
    let extra = available - sum;
    const itemPos = validIndices.findIndex((index) => isPluginItemColumn(configured[index]));
    const minItemShare =
      itemPos >= 0 ? Math.min(origWidths[itemPos], Math.ceil(available * 0.45)) : 0;
    if (itemPos >= 0 && widths[itemPos] < minItemShare) {
      const add = Math.min(extra, minItemShare - widths[itemPos]);
      widths[itemPos] += add;
      extra -= add;
    }
    for (const key of ['amount', 'rate', 'quantity', 'taxRate']) {
      if (extra <= 0) break;
      const pos = validIndices.findIndex((index) => configured[index]?.key === key);
      if (pos < 0) continue;
      const cap =
        key === 'amount'
          ? Math.min(origWidths[pos], 9)
          : key === 'rate'
            ? Math.min(origWidths[pos], 7)
            : Math.min(origWidths[pos], 4);
      if (widths[pos] < cap) {
        const add = Math.min(extra, cap - widths[pos]);
        widths[pos] += add;
        extra -= add;
      }
    }
    if (extra > 0) {
      const targetPos = itemPos >= 0 ? itemPos : 0;
      widths[targetPos] += extra;
    }
  } else if (sum > available) {
    let deficit = sum - available;
    const shrinkOrder: Array<{ match: (col: PluginLineColumn) => boolean; minWidth: number }> = [
      { match: (col) => isPluginItemColumn(col), minWidth: 4 },
      { match: (col) => col?.key === 'quantity', minWidth: 2 },
      { match: (col) => col?.key === 'rate' || col?.key === 'taxRate', minWidth: 4 },
      { match: (col) => col?.key !== 'amount', minWidth: 1 },
      { match: () => true, minWidth: 1 },
    ];
    for (const rule of shrinkOrder) {
      for (let pos = 0; pos < validIndices.length && deficit > 0; pos += 1) {
        const col = configured[validIndices[pos]];
        if (!rule.match(col)) continue;
        const reducible = Math.max(0, widths[pos] - rule.minWidth);
        if (reducible > 0) {
          const take = Math.min(deficit, reducible);
          widths[pos] -= take;
          deficit -= take;
        }
      }
    }
  }

  const nextColumns = configured.map((col) => ({ ...col }));
  validIndices.forEach((colIndex, pos) => {
    const col = nextColumns[colIndex];
    const origWidth = origWidths[pos];
    const nextWidth = widths[pos];
    col.width = nextWidth;
    if (
      isPluginItemColumn(col) &&
      col.wrap === true &&
      nextWidth < origWidth &&
      typeof col.maxLines === 'number' &&
      Number.isInteger(col.maxLines) &&
      col.maxLines > 0
    ) {
      col.maxLines = Math.ceil((col.maxLines * origWidth) / nextWidth);
    }
  });

  return {
    ...lineItems,
    ...(Number.isInteger(rawGap) ? { gap } : {}),
    columns: nextColumns,
  };
}

function reflowTemplateLayout(layout: unknown, targetColumns: number): unknown {
  if (!layout || typeof layout !== 'object' || targetColumns <= 0) return layout;
  const layoutRecord = layout as Record<string, unknown>;
  const rawLineItems =
    layoutRecord.lineItems && typeof layoutRecord.lineItems === 'object'
      ? (layoutRecord.lineItems as Record<string, unknown>)
      : undefined;
  const nextLineItems = rawLineItems
    ? reflowPluginLineItems(rawLineItems, targetColumns)
    : layoutRecord.lineItems;

  const rawTaxSummary =
    layoutRecord.taxSummary && typeof layoutRecord.taxSummary === 'object'
      ? (layoutRecord.taxSummary as Record<string, unknown>)
      : undefined;
  let nextTaxSummary: unknown = layoutRecord.taxSummary;
  const labelWidth = Number(rawTaxSummary?.labelWidth);
  const amountWidth = Number(rawTaxSummary?.amountWidth);
  if (
    rawTaxSummary &&
    Number.isInteger(labelWidth) &&
    Number.isInteger(amountWidth) &&
    labelWidth > 0 &&
    amountWidth > 0
  ) {
    const gap = targetColumns >= 3 ? 1 : 0;
    if (labelWidth + amountWidth + gap > targetColumns) {
      const minLabel = Math.min(
        labelWidth,
        Math.min(8, Math.max(1, Math.floor(targetColumns / 2))),
      );
      const nextAmountWidth = Math.max(1, Math.min(amountWidth, targetColumns - gap - minLabel));
      const nextLabelWidth = Math.max(1, targetColumns - gap - nextAmountWidth);
      nextTaxSummary = {
        ...rawTaxSummary,
        labelWidth: nextLabelWidth,
        amountWidth: nextAmountWidth,
      };
    }
  }

  if (nextLineItems === layoutRecord.lineItems && nextTaxSummary === layoutRecord.taxSummary) {
    return layout;
  }
  return {
    ...layoutRecord,
    ...(nextLineItems !== layoutRecord.lineItems ? { lineItems: nextLineItems } : {}),
    ...(nextTaxSummary !== layoutRecord.taxSummary ? { taxSummary: nextTaxSummary } : {}),
  };
}

function selectTemplateWidthProfile(
  payload: any,
  printerColumns: number,
  warnings?: PrintWarning[],
): { columns: number; layout: any } {
  const profiles = collectTemplateWidthProfiles(payload);
  const exact = profiles.find((profile) => profile.columns === printerColumns);
  if (exact) return exact;
  const smaller = profiles
    .filter((profile) => profile.columns < printerColumns)
    .sort((a, b) => b.columns - a.columns)[0];
  if (smaller) return smaller;

  warnings?.push({
    field: 'bill_template_width',
    text: String(printerColumns),
    message: `Template has no ${printerColumns}-column profile; rendered with the printer width instead of squeezing a wider profile.`,
  });
  return { columns: printerColumns, layout: {} };
}

function collectTemplateWidthProfiles(payload: any): Array<{ columns: number; layout: any }> {
  if (!Array.isArray(payload?.widthProfiles)) return [];
  return payload.widthProfiles
    .map((profile: any) => ({
      columns: Number(profile?.columns),
      layout: profile?.layout && typeof profile.layout === 'object' ? profile.layout : {},
    }))
    .filter(
      (profile: { columns: number }) =>
        Number.isInteger(profile.columns) && profile.columns >= 32 && profile.columns <= 48,
    )
    .sort((a: { columns: number }, b: { columns: number }) => a.columns - b.columns);
}

/** Template charge-row ids are camelCase; the engine breakdown stores snake_case ids. */
const TEMPLATE_ROW_TO_CHARGE_ID: Partial<Record<TemplateChargeRowId, string>> = {
  serviceCharge: 'service_charge',
  packagingCharge: 'packaging_charge',
};

function escposLineTemplateV1Lines(
  payload: any,
  profile: { columns: number; layout: any },
  order: any,
  bill: any,
  biz: any,
  useUnicode: boolean,
  isReprint: boolean,
  arabicShaping: boolean = false,
  lang: string = 'en',
  capabilities?: ThermalPrinterCapabilities,
): PluginReceiptLines {
  const lines: string[] = [];
  const financialLineRanges: Array<{ lineIndex: number; lineCount: number }> = [];
  const rasterGroups: RasterSemanticLineGroup[] = [];
  // The layout lets a raster fallback render the full row with its amount right-aligned.
  const pushFinancialLines = (financialLines: string[], layout?: RasterTextLayout): void => {
    if (financialLines.length === 0) return;
    const lineIndex = lines.length;
    financialLineRanges.push({ lineIndex, lineCount: financialLines.length });
    rasterGroups.push({
      groupId: `pack-financial-${lineIndex}`,
      lineIndex,
      lineCount: financialLines.length,
      financial: true,
      ...(layout
        ? {
            sourceLines: [layout.columns.map((column) => column.text).join(' ')],
            sourceControlLines: [financialLines[0]],
            sourceLayouts: [layout],
            financialSourceLines: [true],
          }
        : {}),
    });
    lines.push(...financialLines);
  };
  const summaryLayout = (label: string, value: string): RasterTextLayout => ({
    kind: 'financial-summary',
    columns: [
      { text: label, align: 'left' },
      { text: value.trimStart(), align: 'right' },
    ],
  });
  const pushFinancialRow = (label: string, value: string, bold = false): void => {
    const rows = financialRows(label, value, cols, lang, capabilities);
    pushFinancialLines(
      bold ? rows.map((line) => `{BOLD}${line}{/BOLD}`) : rows,
      summaryLayout(label, value),
    );
  };
  const cols = profile.columns;
  const layout = profile.layout || {};
  const date = parseDbTimestamp(order.created_at);
  const bar = '='.repeat(cols);
  const dash = '-'.repeat(cols);
  const currency = resolveTenantCurrency(biz.currency, biz.country);
  const fractionDigits = getCurrencyFractionDigits(currency);
  const trimDecimals = biz.trim_decimals === true;
  const locale = getCountryByCode(biz.country)?.locale ?? 'en-US';
  // CLDR-derived only — a stored currency_symbol setting is not an input
  // (docs/reference/product-invariants.md: no per-store override of a snapshot value).
  const prefix = resolveCurrencyPrefix(
    getCurrencySymbol(currency, locale) || currency,
    useUnicode,
    capabilities,
    false,
    currency,
  );
  const normalize = (text: string): string => normalizeThermalText(text, capabilities);
  const configuredTaxLabel = normalize(
    sanitizeTemplateLabelText(
      String(
        payload?.fields?.taxRegistrationNumberLabel ||
          getCountryByCode(biz.country)?.taxIdLabel ||
          'Tax ID',
      ),
    ),
  );
  const taxComponents = resolveTaxComponents({ ...bill, items: order.items });
  const hasTax =
    Number(bill.tax_amount) !== 0 || taxComponents.some((component) => component.amount !== 0);
  // Sanitize pack strings against reserved tokens and clamp to selected width profile.
  const title = hasTax
    ? fitTemplateLabel(normalize(String(payload?.header?.taxTitleWhenTaxPresent || '')), cols) ||
      fitTemplateLabel(normalize(resolveTemplateLabel(payload?.labels, 'taxInvoice', lang)), cols)
    : fitTemplateLabel(normalize(String(payload?.header?.titleWhenTaxAbsent || '')), cols) ||
      fitTemplateLabel(normalize(resolveTemplateLabel(payload?.labels, 'invoice', lang)), cols);
  const tzOptions = biz.timezone ? { timeZone: biz.timezone } : undefined;

  lines.push('{INIT}');
  if (isReprint)
    lines.push(
      '{CENTER}{BOLD}{DOUBLE_HEIGHT}{DOUBLE_WIDTH}** ' +
        normalize(printLabel(lang, 'receipt.reprint')) +
        ' **{/DOUBLE_WIDTH}{/DOUBLE_HEIGHT}{/BOLD}{/CENTER}',
    );
  if (biz.show_name !== false && biz.name) {
    const name =
      payload?.header?.businessNameTransform === 'uppercase'
        ? String(biz.name).toUpperCase()
        : String(biz.name);
    lines.push(
      '{STORE_NAME}{CENTER}{BOLD}' +
        truncateShapedLine(name, cols, arabicShaping, lang, capabilities) +
        '{/BOLD}{/CENTER}',
    );
  }
  lines.push(bar);
  lines.push(`{CENTER}${title}{/CENTER}`);
  lines.push(bar);
  lines.push(
    normalize(printLabel(lang, 'print.invoiceNumber')) +
      ' ' +
      (bill.bill_number || order.order_number),
  );
  lines.push(
    normalize(printLabel(lang, 'receipt.date')) +
      ': ' +
      date.toLocaleDateString(locale + '-u-nu-latn', tzOptions),
  );
  lines.push(
    normalize(printLabel(lang, 'print.time')) +
      ': ' +
      date.toLocaleTimeString(locale + '-u-nu-latn', tzOptions),
  );
  if (biz.show_table_number !== false && order.table?.name)
    lines.push(
      truncateShapedLine(
        formatTableLabel(order.table.name, lang),
        cols,
        arabicShaping,
        lang,
        capabilities,
      ),
    );
  // The heading marks these as the customer's details, so a receipt that also
  // prints the store address cannot read as carrying a second business address.
  const deliveryAddress = String(order?.delivery_address ?? '').trim();
  if (deliveryAddress.length > 0) lines.push(normalize(printLabel(lang, 'print.customerDetails')));
  if (biz.show_customer_name !== false && biz.customer_name)
    lines.push(
      truncateShapedLine(
        printLabel(lang, 'pos.customer') + ': ' + biz.customer_name,
        cols,
        arabicShaping,
        lang,
        capabilities,
      ),
    );
  if (biz.show_customer_phone !== false && biz.customer_phone)
    lines.push(normalize(printLabel(lang, 'print.numberShort')) + ': ' + biz.customer_phone);
  if (deliveryAddress.length > 0) {
    // Wrapped, not truncated, so the courier reads the whole address.
    pushWrapped(
      lines,
      normalize(printLabel(lang, 'print.deliverySlip.address')) + ': ' + deliveryAddress,
      cols,
      lang,
      capabilities,
    );
  }
  lines.push(dash);
  lines.push(pluginItemHeader(layout, cols, lang, capabilities));
  lines.push(dash);

  if (order.items) {
    const amtLen = itemAmountWidth(order, prefix, locale, trimDecimals, cols, fractionDigits);
    const itemNameLen = itemNameWidth(cols, amtLen);
    for (const item of order.items) {
      if (isExcludedFromBillReceipt(item.status)) continue;
      pushFinancialLines(
        pluginItemRows(
          item,
          layout,
          cols,
          prefix,
          locale,
          trimDecimals,
          fractionDigits,
          lang,
          capabilities,
        ),
        pluginItemLayout(
          item,
          layout,
          cols,
          prefix,
          locale,
          trimDecimals,
          fractionDigits,
          lang,
          capabilities,
        ),
      );
      if (pluginDetailLines(layout).includes('addons')) {
        const itemQuantity = Number(item.quantity) || 0;
        for (const addon of parseAddons(item.addons)) {
          const addonQuantity =
            typeof addon.quantity === 'number' && addon.quantity > 0 ? addon.quantity : 1;
          const quantitySuffix = addonQuantity > 1 ? ` x${addonQuantity}` : '';
          const addonLabel = '  + ' + addon.name + quantitySuffix;
          const addonLinePrice = (Number(addon.price) || 0) * addonQuantity * itemQuantity;
          if (addonLinePrice) {
            const addonAmount = formatCurrency(
              addonLinePrice,
              prefix,
              locale,
              trimDecimals,
              fractionDigits,
            );
            const addonLines = addonRows(
              { ...addon, price: addonLinePrice },
              itemNameLen,
              amtLen,
              cols,
              prefix,
              locale,
              trimDecimals,
              lang,
              fractionDigits,
              capabilities,
            );
            pushFinancialLines(addonLines, summaryLayout(addonLabel, addonAmount));
          } else {
            pushWrapped(lines, addonLabel, cols, lang, capabilities);
          }
        }
      }
      if (pluginDetailLines(layout).includes('specialInstructions') && item.special_instructions) {
        pushWrapped(
          lines,
          '  ' + normalize(printLabel(lang, 'print.note')) + ': ' + item.special_instructions,
          cols,
          lang,
          capabilities,
        );
      }
    }
  }

  lines.push(dash);
  // Row labels share line with right-aligned amount; clamped with 12-column reserve.
  const rowLabelWidth = Math.max(8, cols - 12);
  if (payload?.totals?.showSubtotal !== false) {
    const label = fitTemplateLabel(
      normalize(resolveTemplateLabel(payload?.labels, 'subtotal', lang)),
      rowLabelWidth,
    );
    pushFinancialRow(
      label,
      formatCurrency(bill.subtotal, prefix, locale, trimDecimals, fractionDigits),
    );
  }
  if (Number(bill.discount_amount) > 0 && payload?.totals?.showDiscount !== false) {
    const label = fitTemplateLabel(
      normalize(resolveTemplateLabel(payload?.labels, 'discount', lang)),
      rowLabelWidth,
    );
    pushFinancialRow(
      label,
      '-' + formatCurrency(bill.discount_amount, prefix, locale, trimDecimals, fractionDigits),
    );
  }
  if (biz.show_tax_breakdown !== false && taxComponents.length > 0) {
    for (const tax of taxComponents) {
      if (tax.amount === 0) continue;
      const hasRate = tax.rate !== null && tax.rate !== undefined && String(tax.rate).trim() !== '';
      const rateToken = hasRate ? `@${String(tax.rate).trim()}%` : '';
      if (hasRate) {
        assertFinancialValueFitsColumns(rateToken, cols, 'tax rate');
      }
      const rawLabel = hasRate ? `${tax.title} ${rateToken}` : tax.title;
      const taxAmount = formatCurrency(tax.amount, prefix, locale, trimDecimals, fractionDigits);
      pushFinancialLines(
        pluginSummaryRow(rawLabel, taxAmount, layout, cols, lang, capabilities),
        summaryLayout(normalize(rawLabel), taxAmount),
      );
    }
  } else if (Number(bill.tax_amount) !== 0) {
    const label = fitTemplateLabel(
      normalize(resolveTemplateLabel(payload?.labels, 'tax', lang)),
      rowLabelWidth,
    );
    pushFinancialRow(
      label,
      formatCurrency(bill.tax_amount, prefix, locale, trimDecimals, fractionDigits),
    );
  }
  // chargeRows capability declaration preserves stable country/legal row order.
  // When the bill carries an engine breakdown it is the itemised source of truth,
  // so the standard rows it already covers are not repeated below.
  const itemisedCharges = receiptChargeLines(bill.charges_breakdown);
  const itemisedIds = new Set(itemisedCharges.map((charge) => charge.id));
  const chargeAmounts: Record<TemplateChargeRowId, number> = {
    serviceCharge: Number(bill.service_charge) || 0,
    deliveryCharge: Number(bill.delivery_charge) || 0,
    packagingCharge: Number(bill.packaging_charge) || 0,
  };
  for (const row of declaredTemplateChargeRows(payload?.totals?.chargeRows)) {
    const amount = chargeAmounts[row];
    if (amount === 0) continue;
    const chargeId = TEMPLATE_ROW_TO_CHARGE_ID[row] ?? row;
    if (itemisedIds.has(chargeId)) continue;
    const label = fitTemplateLabel(
      normalize(resolveTemplateLabel(payload?.labels, row, lang)),
      rowLabelWidth,
    );
    pushFinancialRow(label, formatCurrency(amount, prefix, locale, trimDecimals, fractionDigits));
  }
  // Merchant-named surcharges have no catalog label; the configured name is the
  // label, so only the amount needs formatting.
  for (const charge of itemisedCharges) {
    pushFinancialRow(
      charge.name,
      formatCurrency(charge.amount, prefix, locale, trimDecimals, fractionDigits),
    );
  }
  lines.push(bar);
  // Label precedence: template literal wins, then labels map, then localized catalog.
  const totalLabel =
    fitTemplateLabel(normalize(String(payload?.totals?.grandTotalLabel || '')), rowLabelWidth) ||
    fitTemplateLabel(
      normalize(resolveTemplateLabel(payload?.labels, 'total', lang)),
      rowLabelWidth,
    );
  pushFinancialRow(
    totalLabel,
    formatCurrency(bill.total, prefix, locale, trimDecimals, fractionDigits),
    true,
  );

  if (bill.payment_details) {
    lines.push(dash);
    try {
      const payments =
        typeof bill.payment_details === 'string'
          ? JSON.parse(bill.payment_details)
          : bill.payment_details;
      if (payments && Array.isArray(payments)) {
        for (const payment of payments) {
          if (payment && payment.method) {
            const amount = Number(payment.amount) || 0;
            const methodLabel = truncate(
              resolvePaymentMethodLabel(String(payment.method), lang),
              cols - 12,
              lang,
              capabilities,
            );
            pushFinancialRow(
              methodLabel,
              formatCurrency(amount, prefix, locale, trimDecimals, fractionDigits),
            );
            const tender = projectCashTender({
              method: String(payment.method),
              amount,
              tendered: optionalPaymentAmount(payment.tendered_amount),
              change: optionalPaymentAmount(payment.change_amount),
            });
            if (tender) {
              const tenderedLabel = truncate(
                printLabel(lang, 'receipt.cashReceived'),
                cols - 12,
                lang,
                capabilities,
              );
              pushFinancialRow(
                tenderedLabel,
                formatCurrency(tender.tendered, prefix, locale, trimDecimals, fractionDigits),
              );
              if (tender.change > 0) {
                const changeLabel = truncate(
                  printLabel(lang, 'pos.changeReturned'),
                  cols - 12,
                  lang,
                  capabilities,
                );
                pushFinancialRow(
                  changeLabel,
                  formatCurrency(tender.change, prefix, locale, trimDecimals, fractionDigits),
                );
              }
            }
          }
        }
      }
    } catch (err: any) {
      console.warn('[Printer] Failed to parse payment details JSON:', err.message);
    }
  }

  lines.push(bar);
  if (biz.show_address !== false && biz.address)
    pushWrapped(
      lines,
      normalize(printLabel(lang, 'print.address')) + ': ' + biz.address,
      cols,
      lang,
      capabilities,
    );
  if (biz.show_phone !== false && biz.phone)
    pushWrapped(
      lines,
      normalize(printLabel(lang, 'print.phoneLong')) + ': ' + biz.phone,
      cols,
      lang,
      capabilities,
    );
  const showTaxRegistration =
    payload?.totals?.showTaxRegistrationNumber === 'when_tax_present_or_enabled'
      ? hasTax || biz.show_tax_id === true
      : biz.show_tax_id === true;
  if (showTaxRegistration && biz.taxRegistrationNumber)
    pushWrapped(
      lines,
      configuredTaxLabel + ': ' + biz.taxRegistrationNumber,
      cols,
      lang,
      capabilities,
    );
  if (payload?.footer?.useConfiguredFooterNote !== false && biz.footer_note)
    pushCenteredWrapped(lines, biz.footer_note, cols, lang, capabilities);
  else
    lines.push(
      '{CENTER}' +
        (fitTemplateLabel(normalize(String(payload?.footer?.defaultMessage || '')), cols) ||
          fitTemplateLabel(
            normalize(resolveTemplateLabel(payload?.labels, 'footerThanks', lang)),
            cols,
          )) +
        '{/CENTER}',
    );
  if (payload?.footer?.includePoweredByFloPOS !== false) appendPoweredByFooter(lines, cols);
  lines.push('{CUT}');

  return { lines, columns: cols, financialLineRanges, rasterGroups };
}

/** Compact thermal receipt: builds PrintDocument and renders via document-compact pipeline. */
export function formatCompactReceipt(
  order: any,
  bill: any,
  biz: any,
  cols: number = 48,
  useUnicode: boolean = false,
  isReprint: boolean = false,
  cutMode: PrinterCutMode = 'full',
  warnings?: PrintWarning[],
  arabicShaping: boolean = false,
  lang: string = 'en',
  additionalLanguage?: string,
  capabilities?: ThermalPrinterCapabilities,
): Buffer {
  const result = renderCompactReceiptViaDocument(order, bill, biz, {
    columns: cols,
    language: lang,
    ...(additionalLanguage !== undefined ? { additionalLanguage } : {}),
    isReprint,
    useUnicode,
    arabicShaping,
    cutMode,
    capabilities,
  });
  if (warnings && result.warnings.length > 0) warnings.push(...result.warnings);
  return result.data;
}

/** Classic thermal receipt: builds PrintDocument and renders via document-classic pipeline. */
export function formatClassicReceipt(
  order: any,
  bill: any,
  biz: any,
  cols: number = 48,
  useUnicode: boolean = false,
  isReprint: boolean = false,
  cutMode: PrinterCutMode = 'full',
  warnings?: PrintWarning[],
  arabicShaping: boolean = false,
  lang: string = 'en',
  additionalLanguage?: string,
  capabilities?: ThermalPrinterCapabilities,
): Buffer {
  const result = renderClassicReceiptViaDocument(order, bill, biz, {
    columns: cols,
    language: lang,
    ...(additionalLanguage !== undefined ? { additionalLanguage } : {}),
    isReprint,
    useUnicode,
    arabicShaping,
    cutMode,
    capabilities,
  });
  if (warnings && result.warnings.length > 0) warnings.push(...result.warnings);
  return result.data;
}

type PluginColumnAlign = 'left' | 'right' | 'center';
type PluginLineColumn = {
  key?: string;
  label?: string;
  width?: number;
  align?: PluginColumnAlign;
  wrap?: boolean;
  maxLines?: number;
  ellipsis?: boolean;
};

const PLUGIN_FINANCIAL_COLUMN_KEYS = new Set(['quantity', 'rate', 'taxRate', 'amount']);

function isPluginFinancialColumn(column: PluginLineColumn | undefined): boolean {
  return Boolean(column?.key && PLUGIN_FINANCIAL_COLUMN_KEYS.has(column.key));
}

function pluginLineItemColumns(
  layout: any,
  cols: number,
  lang: string = 'en',
  capabilities?: ThermalPrinterCapabilities,
): PluginLineColumn[] {
  const configured = layout?.lineItems?.columns;
  if (Array.isArray(configured) && configured.length > 0) {
    const columns = configured
      .map((column: any) => {
        const key = typeof column?.key === 'string' ? column.key : undefined;
        const financial = Boolean(key && PLUGIN_FINANCIAL_COLUMN_KEYS.has(key));
        return {
          key,
          label:
            typeof column?.label === 'string'
              ? normalizeThermalText(column.label, capabilities)
              : undefined,
          width: Number(column?.width),
          align: (column?.align === 'right' || column?.align === 'center'
            ? column.align
            : 'left') as PluginColumnAlign,
          wrap: !financial && column?.wrap === true,
          maxLines:
            Number.isInteger(column?.maxLines) && column.maxLines > 0 ? column.maxLines : undefined,
          ellipsis: financial ? false : column?.ellipsis !== false,
        };
      })
      .filter(
        (column: PluginLineColumn) =>
          column.key && Number.isInteger(column.width) && Number(column.width) > 0,
      );
    if (columns.length > 0) return columns;
  }
  const gap = pluginLineGap(layout);
  return [
    {
      key: 'item',
      label: normalizeThermalText(printLabel(lang, 'receipt.item'), capabilities),
      width: Math.max(1, itemNameWidth(cols, 10) - gap * 2),
      align: 'left',
      wrap: true,
      maxLines: 2,
      ellipsis: true,
    },
    {
      key: 'quantity',
      label: normalizeThermalText(printLabel(lang, 'receipt.qty'), capabilities),
      width: 4,
      align: 'left',
    },
    {
      key: 'amount',
      label: normalizeThermalText(printLabel(lang, 'receipt.amount'), capabilities),
      width: 10,
      align: 'right',
    },
  ];
}

function pluginLineGap(layout: any): number {
  const configured = layout?.lineItems?.columns;
  if (!Array.isArray(configured) || configured.length === 0) return 1;
  const gap = Number(layout?.lineItems?.gap);
  return Number.isInteger(gap) && gap >= 0 && gap <= 4 ? gap : 0;
}

function pluginDetailLines(layout: any): string[] {
  const detailLines = layout?.lineItems?.detailLines;
  if (!Array.isArray(detailLines)) return ['addons', 'specialInstructions'];
  return detailLines.filter((line: unknown) => typeof line === 'string');
}

function pluginItemHeader(
  layout: any,
  cols: number,
  lang: string = 'en',
  capabilities?: ThermalPrinterCapabilities,
): string {
  return composePluginColumns(
    pluginLineItemColumns(layout, cols, lang, capabilities).map((column) => ({
      ...column,
      value: column.label || column.key || '',
    })),
    pluginLineGap(layout),
    cols,
  );
}

function isPluginItemColumn(column: PluginLineColumn | undefined): boolean {
  if (!column || isPluginFinancialColumn(column)) return false;
  return column.wrap === true || column.key === 'item';
}

function fitPluginRowColumns<T extends PluginLineColumn & { value: string }>(
  columns: T[],
  gap: number = 1,
): T[] {
  const widths = columns.map((column) => Number(column.width));
  for (let i = columns.length - 1; i >= 0; i -= 1) {
    if (isPluginItemColumn(columns[i])) continue;
    const minSep = gap === 0 && i > 0 ? 1 : 0;
    const needed = displayCellWidth(columns[i].value) + minSep;
    if (needed <= widths[i]) continue;
    let deficit = needed - widths[i];
    for (let j = 0; j < columns.length && deficit > 0; j += 1) {
      if (j === i || isPluginItemColumn(columns[j])) continue;
      const minFloor = Math.max(
        1,
        displayCellWidth(columns[j].value) + (gap === 0 && j > 0 ? 1 : 0),
      );
      const spare = Math.max(0, widths[j] - minFloor);
      if (spare > 0) {
        const take = Math.min(deficit, spare);
        widths[j] -= take;
        widths[i] += take;
        deficit -= take;
      }
    }
    for (let j = 0; j < columns.length && deficit > 0; j += 1) {
      if (j === i || !isPluginItemColumn(columns[j])) continue;
      const spare = Math.max(0, widths[j] - 4);
      if (spare > 0) {
        const take = Math.min(deficit, spare);
        widths[j] -= take;
        widths[i] += take;
        deficit -= take;
      }
    }
  }
  return columns.map((column, index) =>
    widths[index] === column.width ? column : { ...column, width: widths[index] },
  );
}

function wrapPluginItemColumn(
  column: PluginLineColumn & { value: string },
  width: number,
): string[] {
  const targetWidth = Math.max(1, width);
  const maxLines = column.wrap ? column.maxLines || 2 : column.maxLines || 1;
  const wrapped = column.wrap ? wrapText(column.value, targetWidth) : [column.value];
  const limited = wrapped.slice(0, maxLines);
  if (
    (wrapped.length > maxLines ||
      displayCellWidth(limited[limited.length - 1] || '') > targetWidth) &&
    limited.length > 0
  ) {
    limited[limited.length - 1] = truncateCell(
      limited[limited.length - 1],
      targetWidth,
      column.ellipsis !== false,
    );
  }
  return limited.length > 0 ? limited : [''];
}

function pluginItemRows(
  item: any,
  layout: any,
  cols: number,
  prefix: string,
  locale: string,
  trimDecimals: boolean,
  fractionDigits: number,
  lang: string = 'en',
  capabilities?: ThermalPrinterCapabilities,
): string[] {
  const columns = pluginLineItemColumns(layout, cols, lang, capabilities);
  const gap = pluginLineGap(layout);
  const preparedColumns = columns.map((column) => {
    const rawValue = normalizeThermalText(
      pluginItemColumnValue(column.key || '', item, prefix, locale, trimDecimals, fractionDigits),
      capabilities,
    );
    const value = isPluginItemColumn(column)
      ? column.align === 'right'
        ? rawValue.trimStart()
        : rawValue
      : rawValue.trim();
    if (!isPluginItemColumn(column)) {
      assertFinancialValueFitsColumns(value, cols, `item ${column.key || 'financial'} column`);
    }
    return {
      ...column,
      value,
    };
  });
  const values = fitPluginRowColumns(preparedColumns, gap);
  const totalSingleLineWidth =
    values.reduce((sum, column) => sum + Number(column.width), 0) +
    gap * Math.max(0, values.length - 1);
  const wrappedValues = values.map((column, columnIndex) => {
    if (!isPluginItemColumn(column)) return [column.value];
    const reserveTrailingSpace =
      gap === 0 && columnIndex < values.length - 1 && values[columnIndex + 1]?.align !== 'right';
    const itemTextWidth = Math.max(1, Number(column.width) - (reserveTrailingSpace ? 1 : 0));
    return wrapPluginItemColumn(column, itemTextWidth);
  });
  const firstLineCells = values.map((column, columnIndex) =>
    alignCell(
      truncateCell(
        wrappedValues[columnIndex][0] || '',
        Number(column.width),
        isPluginItemColumn(column) ? column.ellipsis !== false : false,
      ),
      Number(column.width),
      column.align || 'left',
      isPluginItemColumn(column) ? column.ellipsis !== false : false,
    ),
  );
  const hasColumnSeparation =
    gap >= 1 ||
    firstLineCells.every(
      (cell, idx) =>
        idx === 0 ||
        (wrappedValues[idx - 1][0] || '').length === 0 ||
        (wrappedValues[idx][0] || '').length === 0 ||
        firstLineCells[idx - 1].endsWith(' ') ||
        cell.startsWith(' '),
    );
  const allFinancialColumnsFit =
    totalSingleLineWidth <= cols &&
    hasColumnSeparation &&
    values.every((column) =>
      isPluginItemColumn(column)
        ? Number(column.width) >= 4
        : displayCellWidth(column.value) <= Number(column.width),
    );
  if (allFinancialColumnsFit) {
    const lineCount = Math.max(1, ...wrappedValues.map((value) => value.length));
    const rows: string[] = [];
    for (let index = 0; index < lineCount; index++) {
      rows.push(
        composePluginColumns(
          values.map((column, columnIndex) => ({
            ...column,
            ellipsis: isPluginItemColumn(column) ? column.ellipsis : false,
            value: wrappedValues[columnIndex][index] || '',
          })),
          gap,
          cols,
        ),
      );
    }
    return rows;
  }

  const rows: string[] = [];
  for (const column of preparedColumns) {
    if (!isPluginItemColumn(column)) continue;
    for (const line of wrapPluginItemColumn(column, cols)) {
      rows.push(padToDisplayCells(line, cols, column.align || 'left'));
    }
  }
  const financialValues = preparedColumns
    .filter((column) => !isPluginItemColumn(column) && column.value.length > 0)
    .map((column) => column.value);
  const gapSpace = Math.max(1, gap);
  const separator = ' '.repeat(gapSpace);
  let currentGroup: string[] = [];
  let currentWidth = 0;
  for (const val of financialValues) {
    const valWidth = displayCellWidth(val);
    const nextWidth = currentGroup.length === 0 ? valWidth : currentWidth + gapSpace + valWidth;
    if (currentGroup.length > 0 && nextWidth > cols) {
      rows.push(padToDisplayCells(currentGroup.join(separator), cols, 'right'));
      currentGroup = [val];
      currentWidth = valWidth;
    } else {
      currentGroup.push(val);
      currentWidth = nextWidth;
    }
  }
  if (currentGroup.length > 0) {
    rows.push(padToDisplayCells(currentGroup.join(separator), cols, 'right'));
  }
  return rows;
}

function pluginItemLayout(
  item: unknown,
  layout: unknown,
  cols: number,
  prefix: string,
  locale: string,
  trimDecimals: boolean,
  fractionDigits: number,
  lang: string = 'en',
  capabilities?: ThermalPrinterCapabilities,
): RasterTextLayout | undefined {
  const configured = fitPluginRowColumns(
    pluginLineItemColumns(layout, cols, lang, capabilities).map((column) => ({
      ...column,
      value: normalizeThermalText(
        pluginItemColumnValue(column.key || '', item, prefix, locale, trimDecimals, fractionDigits),
        capabilities,
      ).trim(),
    })),
    pluginLineGap(layout),
  ).map((column) => ({
    text: column.value,
    align: (column.align === 'right' ? 'right' : 'left') as 'left' | 'right',
    width: Math.max(1, Number(column.width) || 1),
  }));
  if (configured.length < 2) return undefined;
  const columns =
    configured.length <= 4
      ? configured
      : [
          configured[0],
          {
            text: configured
              .slice(1, -2)
              .map((column) => column.text)
              .filter(Boolean)
              .join(' '),
            align: configured[1].align,
            width: configured.slice(1, -2).reduce((sum, column) => sum + column.width, 0),
          },
          configured[configured.length - 2],
          configured[configured.length - 1],
        ];
  const totalWidth = Math.max(
    cols,
    columns.reduce((sum, column) => sum + column.width, 0),
  );
  return {
    kind: 'financial-item',
    columns: columns.map((column) => ({
      text: column.text,
      align: column.align,
      widthRatio: column.width / totalWidth,
    })),
  };
}

function pluginItemColumnValue(
  key: string,
  item: any,
  prefix: string,
  locale: string,
  trimDecimals: boolean,
  fractionDigits: number,
): string {
  switch (key) {
    case 'item':
      return String(item.product_name || '');
    case 'quantity':
      return String(item.quantity ?? '');
    case 'rate': {
      const quantity = Number(item.quantity) || 0;
      const rate = Number(
        item.unit_price ?? item.price ?? (quantity ? Number(item.total) / quantity : 0),
      );
      return formatCurrency(rate, prefix, locale, trimDecimals, fractionDigits);
    }
    case 'taxRate':
      return pluginItemTaxRate(item);
    case 'amount':
      return formatCurrency(item.total, prefix, locale, trimDecimals, fractionDigits);
    default:
      return '';
  }
}

function pluginItemTaxRate(item: any): string {
  const rates = new Set<string>();
  const breakdown = Array.isArray(item.tax_breakdown) ? item.tax_breakdown : [];
  for (const component of breakdown) {
    if (component?.rate !== null && component?.rate !== undefined)
      rates.add(String(component.rate));
  }
  return [...rates].join('+');
}

function pluginSummaryRow(
  label: string,
  amount: string,
  layout: any,
  cols: number,
  _lang: string = 'en',
  capabilities?: ThermalPrinterCapabilities,
): string[] {
  const normalizedLabel = normalizeThermalText(label, capabilities);
  const trimmedAmount = String(amount ?? '').trimStart();
  const rateMatch = normalizedLabel.match(/(?:^|\s)(@\S+%)$/);
  if (rateMatch) {
    assertFinancialValueFitsColumns(rateMatch[1], cols, 'tax rate');
  }
  assertFinancialValueFitsColumns(trimmedAmount, cols, 'tax summary amount');
  const labelWidth = Number(layout?.taxSummary?.labelWidth);
  const amountWidth = Number(layout?.taxSummary?.amountWidth);
  const gap = cols >= 3 ? 1 : 0;
  const labelCells = displayCellWidth(normalizedLabel);
  const amountCells = displayCellWidth(trimmedAmount);
  if (labelCells + gap + amountCells > cols) {
    return [
      ...wrapText(normalizedLabel, cols).map((line) => padToDisplayCells(line, cols)),
      padToDisplayCells(trimmedAmount, cols, 'right'),
    ];
  }
  if (
    Number.isInteger(labelWidth) &&
    Number.isInteger(amountWidth) &&
    labelWidth > 0 &&
    amountWidth > 0
  ) {
    const effectiveAmountWidth = Math.min(
      Math.max(1, cols - gap - Math.max(1, labelCells)),
      Math.max(amountWidth, amountCells),
    );
    const effectiveLabelWidth =
      labelWidth + effectiveAmountWidth <= cols && labelWidth >= labelCells
        ? labelWidth
        : Math.max(labelCells, cols - gap - effectiveAmountWidth);
    return [
      composePluginColumns(
        [
          { value: normalizedLabel, width: effectiveLabelWidth, align: 'left', ellipsis: true },
          { value: trimmedAmount, width: effectiveAmountWidth, align: 'right', ellipsis: false },
        ],
        Math.max(0, cols - effectiveLabelWidth - effectiveAmountWidth),
        cols,
      ),
    ];
  }
  return [normalizedLabel + rightAlign(trimmedAmount, cols - labelCells)];
}

function composePluginColumns(
  columns: Array<PluginLineColumn & { value: string }>,
  gap: number,
  cols: number,
): string {
  const separator = ' '.repeat(gap);
  const line = columns
    .map((column) =>
      alignCell(
        truncateCell(column.value, Number(column.width), column.ellipsis !== false),
        Number(column.width),
        column.align || 'left',
        column.ellipsis !== false,
      ),
    )
    .join(separator);
  return padToDisplayCells(truncateCell(line, cols, false), cols);
}

function alignCell(
  value: string,
  width: number,
  align: PluginColumnAlign,
  ellipsis: boolean = true,
): string {
  return padToDisplayCells(truncateCell(value, width, ellipsis), width, align);
}

function truncateCell(text: string, length: number, ellipsis: boolean): string {
  const value = String(text || '');
  if (length <= 0) return '';
  if (displayCellWidth(value) <= length) return value;
  if (!ellipsis || length <= 2) return truncateToDisplayCells(value, length);
  return truncateToDisplayCells(value, length - 2) + '..';
}

const PAYMENT_METHOD_CONCEPTS: Record<string, PrintConceptId> = {
  cash: 'pos.methodCash',
  card: 'pos.methodCard',
  wallet: 'pos.methodWallet',
};

/** Ported from web-print.ts (#440): known methods localize; unknown keep the capitalize fallback. */
export function resolvePaymentMethodLabel(method: string, lang: string): string {
  const concept = PAYMENT_METHOD_CONCEPTS[String(method || '').toLowerCase()];
  if (concept) return printLabel(lang, concept);
  return capitalize(String(method || ''));
}

/** pos.tableLabel carries an ICU {name} placeholder; backend rendering swaps it inline. */
export function formatTableLabel(tableName: string, lang: string): string {
  return printLabel(lang, 'pos.tableLabel').replace('{name}', tableName);
}

function capitalize(text: string): string {
  return text.length > 0 ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/** Kitchen order ticket: builds KotDocument and renders via document-kot pipeline. */
export function formatKOT(
  order: any,
  items: any[],
  stationName: string,
  cols: number = 48,
  useUnicode: boolean = false,
  cutMode: PrinterCutMode = 'full',
  locale: string = 'en-US',
  tzOptions?: any,
  warnings?: PrintWarning[],
  arabicShaping: boolean = false,
  language?: string,
  capabilities?: ThermalPrinterCapabilities,
): Buffer {
  const lang = normalizePrintLanguage(language);
  const result = renderKotViaDocument(order, items, stationName, {
    columns: cols,
    language: lang,
    ...(locale ? { locale } : {}),
    ...(tzOptions?.timeZone ? { timezone: String(tzOptions.timeZone) } : {}),
    useUnicode,
    arabicShaping,
    cutMode,
    capabilities,
  });
  if (warnings && result.warnings.length > 0) warnings.push(...result.warnings);
  return result.data;
}

function buildTestPageLines(
  paperWidth: string = '80mm',
  language?: string,
  timezone?: string,
  capabilities?: ThermalPrinterCapabilities,
): { width: number; lang: string; lines: string[] } {
  const width = columnsForPaperWidth(paperWidth) || 48;
  const lang = normalizePrintLanguage(language);
  const label = (concept: PrintConceptId): string =>
    normalizeThermalText(printLabel(lang, concept), capabilities);
  const bar = '='.repeat(width);
  const ruler = Array.from({ length: width }, (_, i) => String((i + 1) % 10)).join('');
  const edgeProbe = 'X'.repeat(width);
  const lines = [
    '{INIT}',
    '{CENTER}{BOLD}' + label('print.test.title') + '{/BOLD}{/CENTER}',
    '',
    bar,
    '{CENTER}' + label('print.test.networkUsb') + '{/CENTER}',
    bar,
    '',
    `${label('print.test.columns')}: ${width}`,
    ...wrapText(label('print.test.wrapHint'), width),
    ruler,
    edgeProbe,
    bar,
    `${label('print.time')}: ${new Date().toLocaleString('en-US-u-nu-latn', timezone ? { timeZone: timezone } : undefined)}`,
    '',
    bar,
    '{CENTER}' + label('print.test.success') + '{/CENTER}',
    bar,
    '{CUT}',
  ];
  return { width, lang, lines };
}

export function buildTestPage(
  paperWidth: string = '80mm',
  cutMode: PrinterCutMode = 'full',
  language?: string,
  timezone?: string,
  capabilities?: ThermalPrinterCapabilities,
): Buffer {
  const { width, lang, lines } = buildTestPageLines(
    paperWidth,
    language,
    timezone,
    capabilities ? nativeFallbackCapabilities(capabilities) : undefined,
  );
  if (!capabilities || !rasterCapabilityEnabled(capabilities))
    return buildEscPos(lines, false, { cutMode, language: lang, columns: width });
  // Explicit shaping capability prevents raster profile passing unshaped Arabic to text.
  const textData = buildEscPos(lines.slice(0, -1), false, {
    cutMode,
    language: lang,
    capabilities,
    arabicShaping: capabilities.shaping.arabic,
    columns: width,
  });
  const rasterData = encodeRasterUnits(
    [
      {
        unitId: 'diagnostic-test-page',
        financial: false,
        complete: true,
        bands: buildRasterDiagnosticBands(
          capabilities.raster.widthDots,
          capabilities.raster.maxBandHeight,
        ),
      },
    ],
    capabilities,
  );
  return Buffer.concat([
    textData,
    Buffer.from(rasterData),
    Buffer.from(encodeRasterFeedAndCut(cutMode)),
  ]);
}

export async function renderTestPage(
  paperWidth: string = '80mm',
  cutMode: PrinterCutMode = 'full',
  language?: string,
  timezone?: string,
  capabilities?: ThermalPrinterCapabilities,
  options?: { rasterProbe?: boolean },
): Promise<Buffer> {
  const fallback = buildTestPage(
    paperWidth,
    cutMode,
    language,
    timezone,
    options?.rasterProbe ? capabilities : undefined,
  );
  if (!capabilities || !rasterCapabilityEnabled(capabilities)) return fallback;
  const { width, lang, lines } = buildTestPageLines(paperWidth, language, timezone, capabilities);
  const targetLines = options?.rasterProbe ? lines.slice(0, -1) : lines;
  const rasterized = await rasterizeDocumentLines(targetLines, [], {
    useUnicode: false,
    cutMode,
    arabicShaping: capabilities.shaping.arabic,
    columns: width,
    language: lang,
    capabilities,
    requestPrefix: 'test-page',
  });
  if (!rasterized.rasterSelected || rasterized.rasterFailed) return fallback;
  if (!options?.rasterProbe) return rasterized.data;
  const rasterData = encodeRasterUnits(
    [
      {
        unitId: 'diagnostic-test-page',
        financial: false,
        complete: true,
        bands: buildRasterDiagnosticBands(
          capabilities.raster.widthDots,
          capabilities.raster.maxBandHeight,
        ),
      },
    ],
    capabilities,
  );
  return Buffer.concat([
    rasterized.data,
    Buffer.from(rasterData),
    Buffer.from(encodeRasterFeedAndCut(cutMode)),
  ]);
}

function buildZReportDocumentLines(
  z: any,
  language?: string,
  printer?: {
    columns?: number;
    cutMode?: PrinterCutMode;
    capabilities?: ThermalPrinterCapabilities;
    settings?: Record<string, string>;
  },
): {
  lines: string[];
  rasterGroups: RasterSemanticLineGroup[];
  language: string;
  columns: number;
  cutMode: PrinterCutMode;
} {
  const cols = printer?.columns || columnsForPaperWidth('80mm') || 48;
  const cutMode = printer?.cutMode ?? 'full';
  const lang = normalizePrintLanguage(language ?? z?.__language);
  const additionalLanguage = z?.__additionalLanguage
    ? normalizePrintLanguage(z.__additionalLanguage)
    : undefined;
  const settings: Record<string, string> =
    printer?.settings ??
    Object.fromEntries(
      (
        getDatabase().prepare('SELECT key, value FROM settings').all() as {
          key: string;
          value: string;
        }[]
      ).map((r) => [r.key, r.value]),
    );
  // Single resolution for currency/locale/timezone — resolves the stored
  // timezone through the country profile when missing or invalid, instead of
  // leaving it undefined (which would use the server's own host timezone,
  // not the tenant's, for the printed period timestamps).
  const snapshot = resolveRegionalSnapshot(settings);
  const currency = snapshot.currency;
  const fractionDigits = getCurrencyFractionDigits(currency);
  const factor = 10 ** fractionDigits;
  const locale = snapshot.locale;
  const tz = snapshot.timezone;
  const prefix = resolveCurrencyPrefix(
    getCurrencySymbol(currency, locale),
    false,
    printer?.capabilities,
    false,
    currency,
  );
  const trimDecimals = false;
  const centsToAmount = (cents: number): number => (Number(cents) || 0) / factor;
  const formatAmount = (cents: number): string =>
    formatCurrency(centsToAmount(cents), prefix, locale, trimDecimals, fractionDigits);
  const localTime = (iso: string): string => {
    try {
      const d = parseDbTimestamp(iso);
      if (isNaN(d.getTime())) return iso;
      return d.toLocaleString('en-US-u-nu-latn', { timeZone: tz });
    } catch {
      return iso;
    }
  };
  const languages =
    additionalLanguage && additionalLanguage !== lang
      ? ([lang, additionalLanguage] as const)
      : ([lang] as const);
  const documentData: ZReportPrintData = {
    zNumber: z?.z_number ?? 0,
    businessDate: String(z?.business_date || ''),
    periodStart: localTime(z?.period_start),
    periodEnd: localTime(z?.period_end),
    openingFloatCents: Number(z?.opening_float_cents) || 0,
    payInCents: Number(z?.pay_in_cents) || 0,
    payOutCents: Number(z?.pay_out_cents) || 0,
    safeDropCents: Number(z?.safe_drop_cents) || 0,
    paymentMethods: (Array.isArray(z?.payment_methods) ? z.payment_methods : []).map(
      (row: any) => ({
        method: String(row?.method || ''),
        count: Number(row?.count) || 0,
        totalCents: Number(row?.total_cents ?? row?.total) || 0,
      }),
    ),
    refundCount: Number(z?.refund_count) || 0,
    refundedCents: Number(z?.refunded_cents) || 0,
    taxComponents: (Array.isArray(z?.tax_components) ? z.tax_components : []).map((row: any) => ({
      title: String(row?.title || row?.label || ''),
      amount: Number(row?.amount) || 0,
    })),
    staffSales: (Array.isArray(z?.staff_sales) ? z.staff_sales : []).map((row: any) => ({
      name: String(row?.name || row?.user_id || ''),
      orderCount: Number(row?.orderCount ?? row?.orders) || 0,
      revenueCents: Number(row?.revenue_cents ?? row?.revenue) || 0,
    })),
    expectedCashCents: Number(z?.expected_cash_cents) || 0,
    countedCashCents: Number(z?.counted_cash_cents) || 0,
    varianceCents: Number(z?.variance_cents) || 0,
    closedByName: String(z?.closed_by_name || z?.closed_by || ''),
    businessName: String(settings.business_name || ''),
    businessAddress: String(settings.business_address || ''),
    taxRegistrationNumber: String(settings.tax_registration_number || ''),
    isReprint: !!z?.__isReprint,
  };
  const zDocument = buildZReportDocument(documentData, {
    languages,
    baseDirection: containsRtlScript(printLabel(lang, 'print.zReport.title')) ? 'rtl' : 'ltr',
    resolveLabel: (conceptId, languageCode) =>
      printLabel(languageCode, conceptId as PrintConceptId),
  });
  const zContext = zLayoutContext(cols, zDocument, printer?.capabilities);
  const bar = '='.repeat(cols);
  const dash = '-'.repeat(cols);
  const sections: string[] = [];
  const rasterGroups: RasterSemanticLineGroup[] = [];
  sections.push('{INIT}');
  if (zDocument.header.businessName)
    pushCenteredWrapped(
      sections,
      zDocument.header.businessName.text,
      cols,
      lang,
      printer?.capabilities,
    );
  if (zDocument.header.businessAddress)
    pushCenteredWrapped(
      sections,
      zDocument.header.businessAddress.text,
      cols,
      lang,
      printer?.capabilities,
    );
  if (zDocument.header.taxRegistrationNumber)
    pushCenteredWrapped(
      sections,
      zDocument.header.taxRegistrationNumber.text,
      cols,
      lang,
      printer?.capabilities,
    );
  sections.push('');

  const titleLabel: SemanticLabel = {
    primary: `${zDocument.header.title.primary} #${zDocument.header.zNumber.text}${zDocument.header.reprintMarker ? ` (${zDocument.header.reprintMarker.primary})` : ''}`,
    ...(zDocument.header.title.secondary
      ? {
          secondary: `${zDocument.header.title.secondary} #${zDocument.header.zNumber.text}${zDocument.header.reprintMarker?.secondary ? ` (${zDocument.header.reprintMarker.secondary})` : ''}`,
        }
      : {}),
  };
  for (const line of layoutStyledUnit({ label: titleLabel, field: 'Z report title' }, zContext)
    .lines) {
    sections.push(
      '{CENTER}{BOLD}' + normalizeThermalText(line, printer?.capabilities) + '{/BOLD}{/CENTER}',
    );
  }
  sections.push('');

  sections.push(bar);
  for (const row of zDocument.period)
    pushZReportLabelValue(sections, row.label, row.value.text, zContext, false, rasterGroups);
  sections.push(bar);
  sections.push('');

  pushZReportHeading(sections, zDocument.openingFloat.label, zContext, true);
  sections.push('{FINANCIAL}' + rightAlign(formatAmount(zDocument.openingFloat.cents), cols));
  sections.push('');

  pushZReportSectionHeading(sections, zDocument.cashMovements.heading, zContext);
  pushZReportLabelValue(
    sections,
    zDocument.cashMovements.payIn.label,
    formatAmount(zDocument.cashMovements.payIn.cents),
    zContext,
    true,
    rasterGroups,
  );
  pushZReportLabelValue(
    sections,
    zDocument.cashMovements.payOut.label,
    formatAmount(zDocument.cashMovements.payOut.cents),
    zContext,
    true,
    rasterGroups,
  );
  pushZReportLabelValue(
    sections,
    zDocument.cashMovements.safeDrop.label,
    formatAmount(zDocument.cashMovements.safeDrop.cents),
    zContext,
    true,
    rasterGroups,
  );
  sections.push('');

  pushZReportSectionHeading(sections, zDocument.payments.heading, zContext);
  if (zDocument.payments.rows.length === 0)
    pushZReportEmpty(sections, zDocument.payments.none, zContext);
  for (const row of zDocument.payments.rows) {
    pushZReportRow(
      sections,
      {
        primary: `${row.label.primary} ${row.countLabel.primary.replace('{count}', String(row.count))}`,
        ...(row.label.secondary && row.countLabel.secondary
          ? {
              secondary: `${row.label.secondary} ${row.countLabel.secondary.replace('{count}', String(row.count))}`,
            }
          : {}),
      },
      formatAmount(row.totalCents),
      zContext,
      rasterGroups,
    );
  }
  sections.push('');

  pushZReportSectionHeading(sections, zDocument.refunds.heading, zContext);
  pushZReportLabelValue(
    sections,
    zDocument.refunds.countLabel,
    String(zDocument.refunds.count),
    zContext,
    false,
    rasterGroups,
  );
  pushZReportLabelValue(
    sections,
    zDocument.refunds.totalLabel,
    formatAmount(zDocument.refunds.totalCents),
    zContext,
    true,
    rasterGroups,
  );
  sections.push('');

  pushZReportSectionHeading(sections, zDocument.tax.heading, zContext);
  if (zDocument.tax.rows.length === 0) pushZReportEmpty(sections, zDocument.tax.none, zContext);
  for (const row of zDocument.tax.rows)
    pushZReportRow(
      sections,
      row.label,
      formatCurrency(row.amount, prefix, locale, trimDecimals, fractionDigits),
      zContext,
      rasterGroups,
    );
  sections.push('');

  pushZReportSectionHeading(sections, zDocument.staff.heading, zContext);
  if (zDocument.staff.rows.length === 0) pushZReportEmpty(sections, zDocument.staff.none, zContext);
  for (const row of zDocument.staff.rows) {
    pushZReportRow(
      sections,
      {
        primary: `${row.label.primary} ${row.countLabel.primary.replace('{count}', String(row.count))}`,
        ...(row.label.secondary && row.countLabel.secondary
          ? {
              secondary: `${row.label.secondary} ${row.countLabel.secondary.replace('{count}', String(row.count))}`,
            }
          : {}),
      },
      formatAmount(row.totalCents),
      zContext,
      rasterGroups,
    );
  }
  sections.push('');

  sections.push(bar);
  pushZReportHeading(sections, zDocument.cash.expected.label, zContext, true);
  sections.push('{FINANCIAL}' + rightAlign(formatAmount(zDocument.cash.expected.cents), cols));
  pushZReportHeading(sections, zDocument.cash.counted.label, zContext, true);
  sections.push('{FINANCIAL}' + rightAlign(formatAmount(zDocument.cash.counted.cents), cols));
  sections.push(bar);
  const varianceLabel: SemanticLabel = {
    primary: `${zDocument.cash.variance.label.primary}  ${formatAmount(zDocument.cash.variance.cents)}`,
    ...(zDocument.cash.variance.label.secondary
      ? {
          secondary: `${zDocument.cash.variance.label.secondary}  ${formatAmount(zDocument.cash.variance.cents)}`,
        }
      : {}),
  };
  for (const line of zLaidOutLabel(varianceLabel, zContext)) {
    sections.push(
      '{CENTER}{FINANCIAL}{BOLD}' +
        normalizeThermalText(line, printer?.capabilities) +
        '{/BOLD}{/CENTER}',
    );
  }
  sections.push(dash);
  sections.push('');

  if (zDocument.operator.name)
    pushZReportTextValue(
      sections,
      zDocument.operator.label,
      zDocument.operator.name.text,
      zContext,
    );
  const signatureLines = zLaidOutLabel(zDocument.operator.signatureLabel, zContext);
  const inlineSignature =
    signatureLines.length === 1
      ? normalizeThermalText(signatureLines[0], printer?.capabilities)
      : null;
  const remainingSigCols =
    inlineSignature === null ? 0 : cols - thermalDisplayWidth(inlineSignature) - 1;
  if (inlineSignature !== null && remainingSigCols >= 8) {
    sections.push(inlineSignature + ' ' + '_'.repeat(remainingSigCols));
  } else {
    for (const line of signatureLines)
      sections.push(normalizeThermalText(line, printer?.capabilities));
    sections.push('_'.repeat(cols));
  }
  sections.push('');

  for (const line of bilingualLabelLines(
    zDocument.footer,
    selectBilingualFit(zDocument.footer, cols),
  )) {
    sections.push('{CENTER}' + normalizeThermalText(line, printer?.capabilities) + '{/CENTER}');
  }
  sections.push(
    '{CENTER}Z#' +
      zDocument.header.zNumber.text +
      ' - ' +
      normalizeThermalText(documentData.businessDate, printer?.capabilities) +
      '{/CENTER}',
  );
  sections.push('{CUT}');

  return {
    lines: sections,
    rasterGroups,
    language: lang,
    columns: cols,
    cutMode,
  };
}

/**
 * Build the ESC/POS bytes for a Z-report (cierre de caja) from a stored
 * `cash_closures` row. Day-close, no bill — sections in spec print order:
 * header → Z number + business date + period → opening float → cash
 * movements → sales by payment method → refunds → tax breakdown → staff
 * sales → expected / counted / variance (variance emphasized) → operator +
 * signature → footer.
 * The byte builder never touches the drawer pulse; that is appended by
 * `printZReport` (the route layer) so the byte form is reusable for the
 * WebUSB `bytes: number[]` branch where the renderer dispatches.
 */
export function buildZReportBody(
  z: any,
  language?: string,
  printer?: {
    columns?: number;
    cutMode?: PrinterCutMode;
    capabilities?: ThermalPrinterCapabilities;
    settings?: Record<string, string>;
  },
  warnings?: PrintWarning[],
): Buffer {
  const doc = buildZReportDocumentLines(z, language, printer);
  return buildEscPos(
    doc.lines,
    false,
    {
      cutMode: doc.cutMode,
      language: doc.language,
      columns: doc.columns,
      capabilities: printer?.capabilities,
    },
    warnings,
  );
}

function zLayoutContext(
  columns: number,
  document: ZReportDocument,
  capabilities?: ThermalPrinterCapabilities,
): ThermalLayoutContext {
  return {
    logicalColumns: columns,
    direction: document.direction.base,
    languages: document.languages,
    capabilities,
  };
}

function zLabelVariants(label: SemanticLabel, columns: number): string[] {
  return [...bilingualLabelLines(label, selectBilingualFit(label, columns))];
}

function zLaidOutLabel(label: SemanticLabel, context: ThermalLayoutContext): string[] {
  return [...layoutStyledUnit({ label, field: 'Z report label' }, context).lines];
}

function pushZReportHeading(
  lines: string[],
  label: SemanticLabel,
  context: ThermalLayoutContext,
  financial = false,
): void {
  const layout = layoutStyledUnit({ label, field: 'Z report section' }, context);
  for (const line of layout.lines)
    lines.push(
      (financial ? '{FINANCIAL}' : '') +
        '{BOLD}' +
        normalizeThermalText(line, context.capabilities) +
        '{/BOLD}',
    );
}

function pushZReportSectionHeading(
  lines: string[],
  label: SemanticLabel,
  context: ThermalLayoutContext,
): void {
  pushZReportHeading(lines, label, context);
}

function pushZReportEmpty(
  lines: string[],
  label: SemanticLabel,
  context: ThermalLayoutContext,
): void {
  const indentedContext = { ...context, logicalColumns: Math.max(1, context.logicalColumns - 2) };
  for (const line of zLaidOutLabel(label, indentedContext)) {
    lines.push('  ' + normalizeThermalText(line, context.capabilities));
  }
}

function pushZReportLabelValue(
  lines: string[],
  label: SemanticLabel,
  value: string,
  context: ThermalLayoutContext,
  financial = false,
  rasterGroups?: RasterSemanticLineGroup[],
): void {
  const columns = context.logicalColumns;
  const normalizedValue = normalizeThermalText(value, context.capabilities);
  const labelLines = zLaidOutLabel(label, context);
  const normalizedFirstLabel =
    labelLines.length === 1 ? normalizeThermalText(labelLines[0], context.capabilities) : '';
  const lineIndex = lines.length;
  const leftText =
    labelLines.length === 1
      ? normalizedFirstLabel
      : zLabelVariants(label, columns)
          .map((variant) => normalizeThermalText(variant, context.capabilities))
          .join('  ');
  let formattedLine: string;
  if (
    labelLines.length === 1 &&
    thermalDisplayWidth(normalizedFirstLabel) + 1 + thermalDisplayWidth(normalizedValue) <= columns
  ) {
    formattedLine =
      normalizedFirstLabel +
      rightAlign(normalizedValue, columns - thermalDisplayWidth(normalizedFirstLabel));
    lines.push((financial ? '{FINANCIAL}' : '') + formattedLine);
  } else {
    for (const line of labelLines)
      lines.push(
        (financial ? '{FINANCIAL}' : '') + normalizeThermalText(line, context.capabilities),
      );
    for (const line of wrapText(normalizedValue, columns))
      lines.push((financial ? '{FINANCIAL}' : '') + rightAlign(line, columns));
    formattedLine = `${leftText} ${normalizedValue}`;
  }
  if (rasterGroups && lines.length > lineIndex) {
    rasterGroups.push({
      groupId: `z-label-value-${lineIndex}`,
      lineIndex,
      lineCount: lines.length - lineIndex,
      sourceLines: [formattedLine],
      sourceControlLines: [lines[lineIndex]],
      sourceLayouts: [
        {
          kind: 'financial-summary',
          columns: [
            { text: leftText, align: 'left' },
            { text: normalizedValue, align: 'right' },
          ],
        },
      ],
      ...(financial
        ? {
            financial: true,
            financialSourceLines: [true],
          }
        : {}),
    });
  }
}

function pushZReportTextValue(
  lines: string[],
  label: SemanticLabel,
  value: string,
  context: ThermalLayoutContext,
): void {
  const labelWithValue: SemanticLabel = {
    primary: `${label.primary} ${value}`,
    ...(label.secondary ? { secondary: `${label.secondary} ${value}` } : {}),
  };
  for (const line of zLaidOutLabel(labelWithValue, context)) {
    lines.push(normalizeThermalText(line, context.capabilities));
  }
}

function pushZReportRow(
  lines: string[],
  label: SemanticLabel,
  value: string,
  context: ThermalLayoutContext,
  rasterGroups?: RasterSemanticLineGroup[],
): void {
  const prefix = '  ';
  const columns = context.logicalColumns;
  const normalizedValue = normalizeThermalText(value, context.capabilities);
  const labelContext = { ...context, logicalColumns: Math.max(1, columns - prefix.length) };
  const labelLines = zLaidOutLabel(label, labelContext);
  const normalizedFirstLabel =
    labelLines.length === 1 ? normalizeThermalText(labelLines[0], context.capabilities) : '';
  const lineIndex = lines.length;
  const leftText =
    prefix +
    (labelLines.length === 1
      ? normalizedFirstLabel
      : zLabelVariants(label, labelContext.logicalColumns)
          .map((variant) => normalizeThermalText(variant, context.capabilities))
          .join('  '));
  let formattedLine: string;
  if (
    labelLines.length === 1 &&
    prefix.length +
      thermalDisplayWidth(normalizedFirstLabel) +
      1 +
      thermalDisplayWidth(normalizedValue) <=
      columns
  ) {
    formattedLine =
      leftText +
      rightAlign(
        normalizedValue,
        columns - prefix.length - thermalDisplayWidth(normalizedFirstLabel),
      );
    lines.push('{FINANCIAL}' + formattedLine);
  } else {
    for (const line of labelLines)
      lines.push('{FINANCIAL}' + prefix + normalizeThermalText(line, context.capabilities));
    for (const line of wrapText(normalizedValue, columns))
      lines.push('{FINANCIAL}' + rightAlign(line, columns));
    formattedLine = `${leftText} ${normalizedValue}`;
  }
  if (rasterGroups && lines.length > lineIndex) {
    rasterGroups.push({
      groupId: `z-row-${lineIndex}`,
      lineIndex,
      lineCount: lines.length - lineIndex,
      sourceLines: [formattedLine],
      sourceControlLines: [lines[lineIndex]],
      financial: true,
      financialSourceLines: [true],
      sourceLayouts: [
        {
          kind: 'financial-summary',
          columns: [
            { text: leftText, align: 'left' },
            { text: normalizedValue, align: 'right' },
          ],
        },
      ],
    });
  }
}

/**
 * Dispatch the Z report to the configured printer. The pulse is forced on Z
 * print (bypassing bill-bound `shouldPulseForPayment` and the
 * `cash_drawer_pulse_methods` filter): the Z is the document the merchant
 * prints while counting the drawer.
 */
export async function printZReport(
  z: any,
  signal?: AbortSignal,
  targetPrinter?: any,
  settings?: Record<string, string>,
): Promise<DispatchResult & { bytes?: Buffer; connection_type?: string }> {
  try {
    if (signal?.aborted) return { ok: false, detail: 'Print cancelled during shutdown' };
    // The route resolves the default receipt printer so it can pick the
    // WebUSB branch server-side (`main/routes/printers.ts:329-331`). The
    // helper's own fallback uses getPrinterConfig() (which excludes webusb,
    // so default lookups never see a WebUSB printer).
    const printer = targetPrinter || getPrinterConfig();
    if (!printer) return { ok: false, detail: 'No printer configured' };
    // F3: resolve the printer's profile so `buildZReportBody` can use the
    // right columns and capabilities (58mm/36/42 cols, profile-specific
    // code pages, etc.). Same pattern as `prepareReceipt` (`:1043-1056`).
    const { profile, columns, capabilities } = resolvePrinterContext(printer);
    const zWithMarker = { ...z, __isReprint: !!z?.__isReprint };
    // The route carries the resolved Z-report language policy in the snapshot;
    // direct callers retain the English store-language default.
    const warnings: PrintWarning[] = [];
    const nativeCapabilities = nativeFallbackCapabilities(capabilities);
    let baseBody: Buffer;
    if (rasterCapabilityEnabled(capabilities)) {
      const documentResult = buildZReportDocumentLines(zWithMarker, undefined, {
        columns,
        cutMode: profile.cutMode,
        capabilities,
        settings,
      });
      const nativeWarnings: PrintWarning[] = [];
      const nativeBody = buildZReportBody(
        zWithMarker,
        undefined,
        { columns, cutMode: profile.cutMode, capabilities: nativeCapabilities, settings },
        nativeWarnings,
      );
      const rasterized = await rasterizeDocumentLines(
        documentResult.lines,
        [],
        {
          useUnicode: false,
          cutMode: profile.cutMode,
          arabicShaping: capabilities.shaping.arabic,
          columns,
          language: documentResult.language,
          capabilities,
          requestPrefix: 'z-report',
        },
        documentResult.rasterGroups,
      );
      if (rasterized.rasterSelected && !rasterized.rasterFailed) {
        baseBody = rasterized.data;
        warnings.push(...rasterized.warnings);
      } else {
        baseBody = nativeBody;
        warnings.push(...nativeWarnings, ...rasterized.warnings);
      }
    } else {
      baseBody = buildZReportBody(
        zWithMarker,
        undefined,
        { columns, cutMode: profile.cutMode, capabilities, settings },
        warnings,
      );
    }
    if (hasFinancialPrintWarning(warnings)) {
      return { ok: false, detail: makeFinancialPrintRefusalMessage(warnings), warnings };
    }
    const data = appendCashDrawerPulse(baseBody);
    let result: DispatchResult;
    switch (printer.connection_type) {
      case 'network':
        result = await printViaNetwork(printer.ip_address, printer.port || 9100, data, signal);
        break;
      case 'usb':
        result = await printViaUSB(data, printer.name, signal);
        break;
      case 'webusb':
        // Backend never dispatches WebUSB; return the FULL bytes (including
        // the appended drawer pulse) for the renderer. The route maps this to
        // `bytes: number[]` per the test-page endpoint contract.
        return {
          ok: true,
          bytes: data,
          connection_type: 'webusb',
          ...(warnings.length > 0 ? { warnings } : {}),
        };
      default:
        result = { ok: false, detail: `Unsupported connection type: ${printer.connection_type}` };
    }
    return {
      ...result,
      bytes: data,
      connection_type: printer.connection_type,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  } catch (error: any) {
    console.error('[Printer] Z-report dispatch failed:', error);
    return { ok: false, detail: error?.message };
  }
}

/** Convert the command subset emitted by buildEscPos() into a paperless text preview. */
export function escPosToText(data: Buffer | Uint8Array): string {
  const bytes = Buffer.from(data);
  const text: string[] = [];
  const lineBytes: number[] = [];
  let activeCodePage: ThermalCodePage | 'utf8' = 'utf8';

  const flushLine = (): void => {
    if (lineBytes.length === 0) return;
    text.push(decodeThermalPreviewBytes(lineBytes, activeCodePage));
    lineBytes.length = 0;
  };

  for (let i = 0; i < bytes.length;) {
    const byte = bytes[i];
    if (byte === 0x1b) {
      const command = bytes[i + 1];
      if (command === 0x40) {
        flushLine();
        activeCodePage = 'utf8';
        i += 2;
      } else if (command === 0x74) {
        flushLine();
        activeCodePage = THERMAL_CODE_PAGE_BY_ID[bytes[i + 2]] ?? 'utf8';
        i += 3;
      } else if (command === 0x21 || command === 0x45 || command === 0x61) {
        i += 3;
      } else if (command === 0x64) {
        flushLine();
        const feedLines = bytes[i + 2] || 0;
        for (let line = 0; line < feedLines; line++) text.push('\n');
        i += 3;
      } else {
        i += Math.min(2, bytes.length - i);
      }
      continue;
    }
    if (byte === 0x1d && bytes[i + 1] === 0x21) {
      i += 3;
      continue;
    }
    if (byte === 0x1d && bytes[i + 1] === 0x56) {
      flushLine();
      const mode = bytes[i + 2];
      i += mode === 0x41 || mode === 0x42 ? 4 : 3;
      continue;
    }
    if (byte === 0x1d && bytes[i + 1] === 0x76 && bytes[i + 2] === 0x30) {
      flushLine();
      const widthBytes = bytes[i + 4] | (bytes[i + 5] << 8);
      const heightDots = bytes[i + 6] | (bytes[i + 7] << 8);
      i += 8 + widthBytes * heightDots;
      continue;
    }
    if (byte === 0x0a) {
      flushLine();
      text.push('\n');
      i += 1;
      continue;
    }
    if (byte === 0x0d) {
      i += 1;
      continue;
    }
    lineBytes.push(byte);
    i += 1;
  }

  flushLine();
  return text.join('').replace(/\n+$/, '');
}

const THERMAL_CODE_PAGE_HIGH_HALVES: Record<Exclude<ThermalCodePage, 'ascii'>, string> = {
  cp437:
    'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ',
  cp850:
    'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´­±‗¾¶§÷¸°¨·¹³²■ ',
  cp858:
    'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈ€ÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´­±‗¾¶§÷¸°¨·¹³²■ ',
  windows1252:
    '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜š›œžŸÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖØÙÚÛÜÝÞßàáâãäåæçèéêëìíîïðñòóôõöøùúûüýþÿ',
};
const THERMAL_CODE_PAGE_BY_ID: Record<number, ThermalCodePage> = {
  0: 'cp437',
  2: 'cp850',
  16: 'windows1252',
  19: 'cp858',
};

function decodeThermalPreviewBytes(bytes: number[], codePage: ThermalCodePage | 'utf8'): string {
  if (codePage === 'utf8') return Buffer.from(bytes).toString('utf8');
  if (codePage === 'ascii') return bytes.map((byte) => String.fromCharCode(byte)).join('');
  const highHalf = THERMAL_CODE_PAGE_HIGH_HALVES[codePage];
  return bytes
    .map((byte) => (byte < 0x80 ? String.fromCharCode(byte) : (highHalf[byte - 0x80] ?? '\uFFFD')))
    .join('');
}

async function printVirtually(data: Buffer, target: string): Promise<DispatchResult> {
  // Loaded on demand: the virtual printer reads this module's preview decoder.
  const { recordVirtualPrint } = await import('../demo/virtual-printer');
  recordVirtualPrint(data, target);
  return { ok: true };
}

export const NETWORK_PRINT_CHUNK_SIZE = 4096;
export const NETWORK_PRINT_CHUNK_DELAY_MS = 10;
export const NETWORK_PRINT_DRAIN_TIMEOUT_MS = 600;

function expandPrinterIpv6Groups(ip: string): number[] | null {
  let text = ip.toLowerCase();
  const lastColon = text.lastIndexOf(':');
  if (lastColon !== -1 && text.includes('.', lastColon + 1)) {
    const octets = text.slice(lastColon + 1).split('.');
    if (octets.length !== 4 || octets.some((part) => !/^\d{1,3}$/.test(part))) return null;
    const nums = octets.map(Number);
    if (nums.some((n) => n > 255)) return null;
    const hi = ((nums[0] << 8) | nums[1]).toString(16);
    const lo = ((nums[2] << 8) | nums[3]).toString(16);
    text = `${text.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const parseSide = (side: string): number[] | null => {
    if (side === '') return [];
    const groups: number[] = [];
    for (const piece of side.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(piece)) return null;
      groups.push(parseInt(piece, 16));
    }
    return groups;
  };
  const left = parseSide(halves[0]);
  const right = parseSide(halves[1] ?? '');
  if (left === null || right === null) return null;
  const explicit = left.length + right.length;
  if (explicit > 8) return null;
  if (halves.length === 1) return explicit === 8 ? left : null;
  return [...left, ...Array(8 - explicit).fill(0), ...right];
}

function isLocalInterfaceIp(canonicalIp: string, targetGroups: number[] | null): boolean {
  try {
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
      for (const alias of interfaces[name] ?? []) {
        const addr = String(alias.address || '')
          .split('%')[0]
          .trim()
          .toLowerCase();
        if (!addr) continue;
        if (addr === canonicalIp) return true;
        if (targetGroups && net.isIP(addr) === 6) {
          const aliasGroups = expandPrinterIpv6Groups(addr);
          if (aliasGroups && aliasGroups.every((g, idx) => g === targetGroups[idx])) {
            return true;
          }
        }
      }
    }
  } catch {
    // Ignore interface enumeration failures
  }
  return false;
}

export function validateNetworkPrinterTarget(rawHost: string, port: number): string | null {
  if (typeof rawHost !== 'string') return 'ip_address is required for network printers';
  const trimmed = rawHost.trim();
  if (!trimmed) return 'ip_address is required for network printers';

  const unbracketed =
    trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1).trim() : trimmed;
  if (!unbracketed || /[\s\x00-\x1f\x7f]/.test(unbracketed)) {
    return 'Invalid printer host or IP address';
  }

  const lowerHost = unbracketed.toLowerCase();
  let hostEnd = lowerHost.length;
  while (hostEnd > 0 && lowerHost.charCodeAt(hostEnd - 1) === 46) {
    hostEnd -= 1;
  }
  const host = lowerHost.slice(0, hostEnd);
  if (!host) {
    return 'Invalid printer host or IP address';
  }
  if (host === 'metadata.google.internal' || host === 'metadata' || host === 'instance-data') {
    return 'Printer address cannot target a cloud metadata service';
  }

  const ipCandidate = host.split('%')[0];
  let effectiveIpv4: string | null = net.isIP(ipCandidate) === 4 ? ipCandidate : null;
  const ipv6Groups: number[] | null =
    net.isIP(ipCandidate) === 6 ? expandPrinterIpv6Groups(ipCandidate) : null;
  if (effectiveIpv4 === null && ipv6Groups === null && !ipCandidate.includes(':')) {
    try {
      const parsedHost = new URL(`http://${ipCandidate}`).hostname;
      if (net.isIP(parsedHost) === 4) {
        effectiveIpv4 = parsedHost;
      }
    } catch {
      // Non-URL host candidates fall through to hostname checks.
    }
  }

  if (ipv6Groups) {
    const isZeros = (from: number, to: number) => ipv6Groups.slice(from, to).every((g) => g === 0);
    if (isZeros(0, 8)) {
      return 'Printer address cannot be an unspecified or broadcast address';
    }
    if (
      ipv6Groups[0] === 0xfd00 &&
      ipv6Groups[1] === 0x0ec2 &&
      isZeros(2, 7) &&
      ipv6Groups[7] === 0x0254
    ) {
      return 'Printer address cannot target a cloud metadata service';
    }
    const ipv4Mapped = isZeros(0, 5) && ipv6Groups[5] === 0xffff;
    const ipv4Compatible = isZeros(0, 6) && (ipv6Groups[6] !== 0 || ipv6Groups[7] > 1);
    const nat64 = ipv6Groups[0] === 0x64 && ipv6Groups[1] === 0xff9b && isZeros(2, 6);
    if (ipv4Mapped || ipv4Compatible || nat64) {
      effectiveIpv4 = `${ipv6Groups[6] >> 8}.${ipv6Groups[6] & 0xff}.${ipv6Groups[7] >> 8}.${ipv6Groups[7] & 0xff}`;
    }
  }

  if (effectiveIpv4) {
    if (effectiveIpv4 === '169.254.169.254') {
      return 'Printer address cannot target a cloud metadata service';
    }
    if (effectiveIpv4 === '0.0.0.0' || effectiveIpv4 === '255.255.255.255') {
      return 'Printer address cannot be an unspecified or broadcast address';
    }
  }

  const isLoopback =
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    (effectiveIpv4 !== null && effectiveIpv4.startsWith('127.')) ||
    (ipv6Groups !== null && ipv6Groups.slice(0, 7).every((g) => g === 0) && ipv6Groups[7] === 1);

  const isLocalHost =
    isLoopback ||
    (effectiveIpv4 !== null && isLocalInterfaceIp(effectiveIpv4, null)) ||
    (ipv6Groups !== null && isLocalInterfaceIp(ipCandidate, ipv6Groups));

  if (isLocalHost) {
    const ownPorts = new Set<number>([getServerPort(), getKdsPort(), getServerAppPort()]);
    if (ownPorts.has(port)) {
      return 'Printer address cannot target a local FloCafe server port';
    }
  }

  return null;
}

export async function printViaNetwork(
  ip: string,
  port: number,
  data: Buffer,
  signal?: AbortSignal,
): Promise<DispatchResult> {
  if (isDemoMode()) return printVirtually(data, `${ip}:${port}`);
  const targetError = validateNetworkPrinterTarget(ip, port);
  if (targetError) {
    return {
      ok: false,
      detail: targetError,
      failureClass: classifyPrintFailure(targetError),
    };
  }
  const trimmedIp = ip.trim();
  const connectHost =
    trimmedIp.startsWith('[') && trimmedIp.endsWith(']')
      ? trimmedIp.slice(1, -1).trim()
      : trimmedIp;

  try {
    return await withNetworkPortLock(
      connectHost,
      port,
      () =>
        new Promise<DispatchResult>((resolve) => {
          const client = new net.Socket();
          let settled = false;
          let connected = false;
          let draining = false;
          let ending = false;
          let peerEnded = false;
          let socketClosed = false;
          let timer: NodeJS.Timeout | null = null;
          let drainTimer: NodeJS.Timeout | null = null;
          let closeTimer: NodeJS.Timeout | null = null;
          let cleanupDrainListeners: (() => void) | null = null;

          client.on('end', () => {
            peerEnded = true;
          });
          client.on('close', () => {
            socketClosed = true;
          });

          const onAbort = (): void => {
            if (timer) clearTimeout(timer);
            if (drainTimer) clearTimeout(drainTimer);
            if (closeTimer) clearTimeout(closeTimer);
            cleanupDrainListeners?.();
            client.destroy();
            finish({ ok: false, detail: 'Print cancelled during shutdown' });
          };
          const finish = (result: DispatchResult): void => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            if (drainTimer) clearTimeout(drainTimer);
            if (closeTimer) clearTimeout(closeTimer);
            cleanupDrainListeners?.();
            signal?.removeEventListener('abort', onAbort);
            resolve(result);
          };
          const endAndWaitForClose = (): void => {
            if (settled || ending) return;
            ending = true;
            client.setTimeout(0);
            if (socketClosed || client.destroyed) {
              finish({ ok: true });
              return;
            }
            client.once('close', () => {
              finish({ ok: true });
            });
            closeTimer = setTimeout(() => {
              client.destroy();
              finish({ ok: true });
            }, 500);
            closeTimer.unref?.();
            client.end();
          };
          const drainAndClose = (): void => {
            if (settled || draining || ending) return;
            draining = true;

            if (socketClosed || client.destroyed || client.writableEnded || peerEnded) {
              endAndWaitForClose();
              return;
            }

            let drainSettled = false;
            const proceedToClose = (): void => {
              if (drainSettled || settled || ending) return;
              drainSettled = true;
              if (drainTimer) {
                clearTimeout(drainTimer);
                drainTimer = null;
              }
              cleanupDrainListeners?.();
              endAndWaitForClose();
            };
            const onDrainData = (chunk: Buffer): void => {
              if (chunk.length > 0) proceedToClose();
            };
            const onDrainEnd = (): void => {
              peerEnded = true;
              proceedToClose();
            };
            const onDrainClose = (): void => {
              socketClosed = true;
              proceedToClose();
            };
            cleanupDrainListeners = () => {
              client.removeListener('data', onDrainData);
              client.removeListener('end', onDrainEnd);
              client.removeListener('close', onDrainClose);
              cleanupDrainListeners = null;
            };

            client.on('data', onDrainData);
            client.once('end', onDrainEnd);
            client.once('close', onDrainClose);

            drainTimer = setTimeout(() => {
              proceedToClose();
            }, NETWORK_PRINT_DRAIN_TIMEOUT_MS);
            drainTimer.unref?.();

            // ESC/POS real-time status inquiry keeps slow printer MCUs draining trailing commands
            // before FIN; silent printers fall through after NETWORK_PRINT_DRAIN_TIMEOUT_MS without failing.
            client.write(DLE_EOT[1]);
          };

          client.connect(port, connectHost, () => {
            connected = true;
            // For small payloads (typical text receipts <4KB), write directly in a single pass.
            if (data.length <= NETWORK_PRINT_CHUNK_SIZE) {
              client.write(data, (err) => {
                if (err) {
                  client.destroy();
                  finish({ ok: false, detail: `Network error: ${err.message}` });
                  return;
                }
                drainAndClose();
              });
              return;
            }

            // For large payloads (e.g. raster graphics, multi-language bitmaps), chunk to avoid overrunning
            // small microcontroller receive buffers on budget thermal printers.
            let offset = 0;
            const sendNextChunk = (): void => {
              if (settled) return;
              if (offset >= data.length) {
                drainAndClose();
                return;
              }
              if (socketClosed || client.destroyed || client.writableEnded || peerEnded) {
                client.destroy();
                finish({
                  ok: false,
                  detail: `Network error: Connection closed while writing to ${ip}:${port}`,
                });
                return;
              }

              const chunk = data.subarray(offset, offset + NETWORK_PRINT_CHUNK_SIZE);
              offset += chunk.length;

              const scheduleNext = (): void => {
                if (settled) return;
                if (offset < data.length) {
                  timer = setTimeout(sendNextChunk, NETWORK_PRINT_CHUNK_DELAY_MS);
                } else {
                  drainAndClose();
                }
              };

              const canContinue = client.write(chunk, (err) => {
                if (err) {
                  client.destroy();
                  finish({ ok: false, detail: `Network error: ${err.message}` });
                  return;
                }
                if (canContinue) {
                  scheduleNext();
                }
              });

              if (!canContinue) {
                client.once('drain', scheduleNext);
              }
            };

            sendNextChunk();
          });

          client.on('error', (err) => {
            if (ending && peerEnded) {
              client.destroy();
              finish({ ok: true });
              return;
            }
            console.error(`[Printer] Network error: ${err.message}`);
            client.destroy();
            finish({ ok: false, detail: `Network error: ${err.message}` });
          });

          client.setTimeout(5000, () => {
            client.destroy();
            finish({
              ok: false,
              detail: connected
                ? `Timed out writing to ${ip}:${port}`
                : `Timed out connecting to ${ip}:${port}`,
            });
          });
          signal?.addEventListener('abort', onAbort, { once: true });
          if (signal?.aborted) onAbort();
        }),
      signal,
    );
  } catch {
    return { ok: false, detail: 'Print cancelled during shutdown' };
  }
}

export async function printViaUSB(
  data: Buffer,
  printerName?: string,
  signal?: AbortSignal,
): Promise<DispatchResult> {
  if (isDemoMode()) return printVirtually(data, printerName || 'USB printer');
  console.log('[Printer] printViaUSB called, platform:', process.platform, 'printer:', printerName);

  if (process.platform === 'darwin' && isMasRuntime()) {
    return await printViaLocalIpp(data, printerName, signal);
  }

  if (process.platform === 'darwin' || process.platform === 'linux') {
    const result = await printViaCups(data, printerName, signal);
    if (result.ok) return result;
    return { ...result, queuePort: await cupsQueuePort(printerName, { signal }) };
  }

  if (process.platform === 'win32') {
    return await printViaUSBWindows(data, printerName, signal);
  }

  console.warn('[Printer] Unsupported platform:', process.platform);
  const detail = `Unsupported platform: ${process.platform}`;
  return { ok: false, detail, failureClass: classifyPrintFailure(detail) };
}

// MAS-build counterpart to printViaCups: submits raw bytes to CUPS via local IPP.
async function printViaLocalIpp(
  data: Buffer,
  printerName?: string,
  signal?: AbortSignal,
): Promise<DispatchResult> {
  if (!printerName) {
    const detail = 'No printer configured';
    return { ok: false, detail, failureClass: classifyPrintFailure(detail) };
  }

  try {
    const attrs = await ippGetPrinterAttributes(printerName, signal);
    if (!attrs.exists && attrs.detail) {
      return {
        ok: false,
        detail: attrs.detail,
        failureClass: classifyPrintFailure(attrs.detail),
      };
    }
    if (attrs.state === 5) {
      const detail = 'print queue is disabled';
      return { ok: false, detail, failureClass: classifyPrintFailure(detail) };
    }
    if (attrs.isAcceptingJobs === false) {
      const detail = 'print queue is not accepting jobs';
      return { ok: false, detail, failureClass: classifyPrintFailure(detail) };
    }
  } catch (err) {
    if (signal?.aborted) {
      const detail = 'Print cancelled during shutdown';
      return { ok: false, detail, failureClass: classifyPrintFailure(detail) };
    }
    // Mirrors describeCupsQueueProblem: unreachable queue check does not block print.
    console.log(`[Printer] IPP pre-flight check failed for "${printerName}":`, err);
  }

  try {
    const result = await ippPrintRaw(printerName, data, signal);
    if (!result.ok) {
      const detail = result.detail || `IPP print failed for "${printerName}"`;
      console.error(`[Printer] IPP print failed for "${printerName}": ${detail}`);
      return { ok: false, detail, failureClass: classifyPrintFailure(detail) };
    }
    console.log(
      `[Printer] IPP print queued for "${printerName}" (job ${result.jobId ?? 'unknown'})`,
    );
    return { ok: true, jobId: result.jobId };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : err;
    const detail = String(message || '').trim() || `IPP print failed for "${printerName}"`;
    console.error(`[Printer] IPP print failed for "${printerName}": ${detail}`);
    return { ok: false, detail, failureClass: classifyPrintFailure(detail) };
  }
}

// Pre-flight check whether CUPS queue is disabled; returns problem description or null.
async function describeCupsQueueProblem(
  printerName?: string,
  signal?: AbortSignal,
): Promise<string | null> {
  if (!printerName) return null;

  // LC_ALL=C — the state words below are matched in English, and lpstat is localised.
  const opts = {
    encoding: 'utf8' as const,
    timeout: 5000,
    signal,
    env: { ...process.env, LC_ALL: 'C' },
  };

  try {
    const { stdout } = await execFileAsync('lpstat', ['-p', printerName], opts);
    if (/\bdisabled\b/i.test(stdout)) {
      const since = stdout.match(/disabled since [^\n]*/i);
      return since ? since[0].trim().replace(/\s+-\s*$/, '') : 'print queue is disabled';
    }
  } catch {
    return null;
  }

  try {
    const { stdout } = await execFileAsync('lpstat', ['-a', printerName], opts);
    if (/not accepting/i.test(stdout)) return 'print queue is not accepting jobs';
  } catch {
    return null;
  }

  return null;
}

async function printViaCups(
  data: Buffer,
  printerName?: string,
  signal?: AbortSignal,
): Promise<DispatchResult> {
  const label = printerName || 'default';

  const problem = await describeCupsQueueProblem(printerName, signal);
  if (signal?.aborted) return { ok: false, detail: 'Print cancelled during shutdown' };
  if (problem) {
    console.error(`[Printer] CUPS print aborted for "${label}": ${problem}`);
    return { ok: false, detail: problem };
  }

  const tmpFile = path.join(
    os.tmpdir(),
    `flo_print_${process.pid}_${Date.now()}_${crypto.randomUUID()}.bin`,
  );
  let tmpFileCreated = false;

  try {
    const fd = fs.openSync(tmpFile, 'wx', 0o600);
    tmpFileCreated = true;
    try {
      fs.writeFileSync(fd, data);
    } finally {
      try {
        fs.closeSync(fd);
      } catch {}
    }

    const args = printerName ? ['-d', printerName, '-o', 'raw', tmpFile] : ['-o', 'raw', tmpFile];
    const { stdout } = await execFileAsync('lp', args, {
      encoding: 'utf8',
      timeout: 20000,
      signal,
    });

    console.log(`[Printer] CUPS print queued for "${label}" (${stdout.trim()})`);
    return { ok: true };
  } catch (err: any) {
    const detail = String(err.stderr || err.message || '').trim();
    console.error(`[Printer] CUPS print failed for "${label}": ${detail}`);
    return { ok: false, detail: detail || `CUPS print failed for "${label}"` };
  } finally {
    if (tmpFileCreated) {
      try {
        fs.unlinkSync(tmpFile);
      } catch {}
    }
  }
}

// Write raw ESC/POS directly to Windows spooler via runtime-compiled C# (Add-Type).
// NOTE: no backslash escapes, backticks, or template expressions allowed in source.
export const WINSPOOL_HELPER_SOURCE = `
using System;
using System.Runtime.InteropServices;

public static class FloRawPrinter {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private class DOCINFO {
        [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
        [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
        [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PRINTER_INFO_2 {
        public IntPtr pServerName;
        public IntPtr pPrinterName;
        public IntPtr pShareName;
        public IntPtr pPortName;
        public IntPtr pDriverName;
        public IntPtr pComment;
        public IntPtr pLocation;
        public IntPtr pDevMode;
        public IntPtr pSepFile;
        public IntPtr pPrintProcessor;
        public IntPtr pDatatype;
        public IntPtr pParameters;
        public IntPtr pSecurityDescriptor;
        public uint Attributes;
        public uint Priority;
        public uint DefaultPriority;
        public uint StartTime;
        public uint UntilTime;
        public uint Status;
        public uint cJobs;
        public uint AveragePPM;
    }

    [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool OpenPrinter(string pPrinterName, out IntPtr phPrinter, IntPtr pDefault);

    [DllImport("winspool.drv", EntryPoint = "ClosePrinter", SetLastError = true, ExactSpelling = true)]
    private static extern bool ClosePrinter(IntPtr hPrinter);

    [DllImport("winspool.drv", EntryPoint = "GetPrinterW", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool GetPrinter(IntPtr hPrinter, int Level, IntPtr pPrinter, uint cbBuf, out uint pcbNeeded);

    [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern uint StartDocPrinter(IntPtr hPrinter, int Level, [In] DOCINFO pDocInfo);

    [DllImport("winspool.drv", EntryPoint = "EndDocPrinter", SetLastError = true, ExactSpelling = true)]
    private static extern bool EndDocPrinter(IntPtr hPrinter);

    [DllImport("winspool.drv", EntryPoint = "StartPagePrinter", SetLastError = true, ExactSpelling = true)]
    private static extern bool StartPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.drv", EntryPoint = "EndPagePrinter", SetLastError = true, ExactSpelling = true)]
    private static extern bool EndPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.drv", EntryPoint = "WritePrinter", SetLastError = true, ExactSpelling = true)]
    private static extern bool WritePrinter(IntPtr hPrinter, byte[] pBytes, int dwCount, out int dwWritten);

    private const uint PRINTER_ATTRIBUTE_WORK_OFFLINE = 0x00000400;

    private static string DescribeBlockingState(uint status, uint attributes) {
        // Physical faults first: an offline flag set with them must not let the TCP bypass print to a printer that cannot.
        if ((status & 0x00000010) != 0) return "printer is out of paper";
        if ((status & 0x00000008) != 0) return "printer has a paper jam";
        if ((status & 0x00400000) != 0) return "printer cover is open";
        if ((attributes & PRINTER_ATTRIBUTE_WORK_OFFLINE) != 0) return "printer is set to 'Use Printer Offline' in Windows";
        if ((status & 0x00000080) != 0) return "printer is offline";
        if ((status & 0x00001000) != 0) return "printer is not available";
        if ((status & 0x00100000) != 0) return "printer needs attention";
        // The generic error flag (0x2) is not checked: Windows still prints with it set.
        return null;
    }

    // OpenPrinter succeeds against the queue even when the device is unplugged, so refuse
    // on offline or fault flags rather than spool silently and report success.
    private static void EnsureReady(IntPtr hPrinter) {
        uint needed = 0;
        GetPrinter(hPrinter, 2, IntPtr.Zero, 0, out needed);
        if (needed == 0) return;

        IntPtr buf = Marshal.AllocHGlobal((int)needed);
        try {
            uint unused = 0;
            if (!GetPrinter(hPrinter, 2, buf, needed, out unused)) return;
            PRINTER_INFO_2 info = (PRINTER_INFO_2)Marshal.PtrToStructure(buf, typeof(PRINTER_INFO_2));
            string problem = DescribeBlockingState(info.Status, info.Attributes);
            if (problem != null) throw new Exception(problem);
        } finally {
            Marshal.FreeHGlobal(buf);
        }
    }

    public static uint SendRaw(string printerName, byte[] bytes) {
        IntPtr hPrinter = IntPtr.Zero;
        if (!OpenPrinter(printerName, out hPrinter, IntPtr.Zero))
            throw new Exception("cannot open printer '" + printerName + "' (Win32 error " + Marshal.GetLastWin32Error() + ")");

        try {
            EnsureReady(hPrinter);

            DOCINFO docInfo = new DOCINFO();
            docInfo.pDocName = "FloCafe Receipt";
            docInfo.pDataType = "RAW";

            uint jobId = StartDocPrinter(hPrinter, 1, docInfo);
            if (jobId == 0)
                throw new Exception("StartDocPrinter failed (Win32 error " + Marshal.GetLastWin32Error() + ")");

            try {
                if (!StartPagePrinter(hPrinter))
                    throw new Exception("StartPagePrinter failed (Win32 error " + Marshal.GetLastWin32Error() + ")");

                int written = 0;
                if (!WritePrinter(hPrinter, bytes, bytes.Length, out written))
                    throw new Exception("WritePrinter failed (Win32 error " + Marshal.GetLastWin32Error() + ")");
                if (written != bytes.Length)
                    throw new Exception("WritePrinter accepted " + written + " of " + bytes.Length + " bytes");

                EndPagePrinter(hPrinter);
            } finally {
                EndDocPrinter(hPrinter);
            }

            return jobId;
        } finally {
            ClosePrinter(hPrinter);
        }
    }
}
`;

// Executed as -EncodedCommand to bypass ExecutionPolicy restrictions on script files.
// Arguments passed via environment variables to avoid script parsing issues.
const WINSPOOL_HELPER_SCRIPT = `
$ErrorActionPreference = 'Stop'
try {
  $name = $env:FLO_PRINTER_NAME
  $file = $env:FLO_PRINT_FILE
  if ([string]::IsNullOrEmpty($name)) { throw 'no printer name supplied' }
  if ([string]::IsNullOrEmpty($file)) { throw 'no payload file supplied' }

  # Best-effort metadata for Tier-2 diagnostics. This is never included in the
  # anonymous telemetry payload and must not prevent the raw print attempt.
  try {
    $printerInfo = Get-CimInstance -ClassName Win32_Printer -Property Name,PrinterStatus,DriverName,PortName |
      Where-Object { $_.Name -eq $name } |
      Select-Object -First 1 Name,PrinterStatus,DriverName,PortName
    if ($printerInfo) {
      Write-Output ('FLO_PRINTER_INFO=' + ($printerInfo | ConvertTo-Json -Compress))
      # Lets a pre-spool refusal print straight to the queue's TCP/IP port.
      try {
        $portName = $printerInfo.PortName
        $tcpPort = Get-CimInstance -ClassName Win32_TCPIPPrinterPort -Property Name,HostAddress,PortNumber,Protocol,SNMPEnabled |
          Where-Object { $_.Name -eq $portName } |
          Select-Object -First 1 HostAddress,PortNumber,Protocol,SNMPEnabled
        if ($tcpPort) {
          Write-Output ('FLO_PRINTER_PORT=' + ($tcpPort | ConvertTo-Json -Compress))
        }
      } catch { }
    }
  } catch { }

  Add-Type -TypeDefinition @'
${WINSPOOL_HELPER_SOURCE}
'@

  $bytes = [System.IO.File]::ReadAllBytes($file)
  $jobId = [FloRawPrinter]::SendRaw($name, $bytes)
  Write-Output ('FLO_JOB_ID=' + $jobId)
  exit 0
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  [Console]::Error.Flush()
  exit 1
}
`;

const execFileAsync = promisify(execFile);

function parseWindowsPrintOutput(
  output: unknown,
): Pick<DispatchResult, 'jobId' | 'driverName' | 'printerStatus'> {
  const outputLines = String(output || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const jobLine = outputLines.find((line) => line.startsWith('FLO_JOB_ID='));
  const infoLine = outputLines.find((line) => line.startsWith('FLO_PRINTER_INFO='));
  const parsed: Pick<DispatchResult, 'jobId' | 'driverName' | 'printerStatus'> = {};

  if (jobLine) {
    const jobId = Number(jobLine.slice('FLO_JOB_ID='.length));
    if (Number.isSafeInteger(jobId) && jobId > 0) parsed.jobId = jobId;
  }
  if (infoLine) {
    try {
      const info = JSON.parse(infoLine.slice('FLO_PRINTER_INFO='.length)) as {
        DriverName?: unknown;
        PrinterStatus?: unknown;
      };
      if (typeof info.DriverName === 'string' && info.DriverName.trim())
        parsed.driverName = info.DriverName.trim();
      if (typeof info.PrinterStatus === 'number') parsed.printerStatus = info.PrinterStatus;
    } catch {
      /* diagnostics metadata is best-effort */
    }
  }
  return parsed;
}

// Node's execFile error message embeds the complete command line, which for the
// raw-print helper is `powershell ... -EncodedCommand <base64>`. Process-level
// failures (timeout, kill, launch failure) report an empty stderr, so that
// message must never become the printer detail.
const WINDOWS_PRINT_DETAIL_MAX_LENGTH = 400;
const WINDOWS_PRINT_COMMAND_EVIDENCE = /Command failed:|-EncodedCommand/i;

/** Stable classification of a failed Windows PowerShell subprocess. */
export function describeWindowsPrintProcessFailure(error: unknown): string {
  const failure = (error || {}) as {
    name?: unknown;
    code?: unknown;
    killed?: unknown;
    signal?: unknown;
  };
  if (failure.name === 'AbortError' || failure.code === 'ABORT_ERR')
    return 'Windows print command was cancelled';
  if (failure.killed === true || failure.code === 'ETIMEDOUT')
    return 'Windows print command timed out';
  // Spawn-level failures report an errno string instead of an exit status.
  if (typeof failure.code === 'string') return 'Could not start the Windows print helper';
  if (typeof failure.signal === 'string' && failure.signal)
    return `Windows print helper was terminated (${failure.signal})`;
  if (typeof failure.code === 'number')
    return `Windows print helper exited with code ${failure.code}`;
  return 'Windows raw print failed';
}

function redactWindowsPrintPayloadPath(detail: string, payloadPath: string): string {
  if (!detail || !payloadPath) return detail;
  return detail
    .split(payloadPath)
    .join('<payload file>')
    .split(path.dirname(payloadPath))
    .join('<temp directory>');
}

const WINDOWS_PRINT_TRUNCATION_SUFFIX = ' [truncated]';

function capWindowsPrintDetail(detail: string): string {
  if (detail.length <= WINDOWS_PRINT_DETAIL_MAX_LENGTH) return detail;
  const maxContentLength = Math.max(
    0,
    WINDOWS_PRINT_DETAIL_MAX_LENGTH - WINDOWS_PRINT_TRUNCATION_SUFFIX.length,
  );
  return `${detail.slice(0, maxContentLength).trimEnd()}${WINDOWS_PRINT_TRUNCATION_SUFFIX}`;
}

/** Bounded, leak-free diagnostic for a failed Windows raw-print subprocess. */
function describeWindowsRawPrintFailure(
  error: unknown,
  options: { payloadPath: string; printerName?: string },
): string {
  const cleanStderr = sanitizePowerShellStderr(
    String((error as { stderr?: unknown })?.stderr || '').trim(),
  );
  const detail =
    cleanStderr && !WINDOWS_PRINT_COMMAND_EVIDENCE.test(cleanStderr)
      ? cleanStderr
      : describeWindowsPrintProcessFailure(error);
  const redacted = redactWindowsPrintPayloadPath(detail, options.payloadPath).trim();
  return (
    capWindowsPrintDetail(redacted) ||
    `Windows raw print failed for "${options.printerName || 'printer'}"`
  );
}

async function printViaUSBWindows(
  data: Buffer,
  printerName?: string,
  signal?: AbortSignal,
): Promise<DispatchResult> {
  if (!printerName) {
    const detail = 'No Windows printer configured; refusing to guess a target';
    console.error(`[Printer] ${detail}`);
    return { ok: false, detail };
  }

  // %TEMP%, not C:\Windows\Temp — the latter is not writable by a standard user.
  const tmpFile = path.join(
    os.tmpdir(),
    `flo_print_${process.pid}_${Date.now()}_${crypto.randomUUID()}.bin`,
  );
  let tmpFileCreated = false;

  try {
    const fd = fs.openSync(tmpFile, 'wx', 0o600);
    tmpFileCreated = true;
    try {
      fs.writeFileSync(fd, data);
    } finally {
      try {
        fs.closeSync(fd);
      } catch {}
    }

    const { stdout } = await execFileAsync(
      'powershell',
      windowsPowerShellCommandArgs(WINSPOOL_HELPER_SCRIPT),
      {
        encoding: 'utf8',
        timeout: 20000,
        signal,
        windowsHide: true,
        env: { ...process.env, FLO_PRINTER_NAME: printerName, FLO_PRINT_FILE: tmpFile },
      },
    );

    const metadata = parseWindowsPrintOutput(stdout);
    console.log(
      `[Printer] Windows raw print accepted for "${printerName}" (${String(stdout).trim()})`,
    );
    return { ok: true, ...metadata, queuePort: windowsQueuePort(stdout) };
  } catch (err: any) {
    const detail = describeWindowsRawPrintFailure(err, { payloadPath: tmpFile, printerName });
    console.error(`[Printer] Windows raw print failed for "${printerName}": ${detail}`);
    return withWindowsQueueBypass(
      {
        ok: false,
        detail,
        failureClass: classifyPrintFailure(detail),
        platformErrorCode: extractPlatformErrorCode(detail),
        ...parseWindowsPrintOutput(err.stdout),
        queuePort: windowsQueuePort(err.stdout),
      },
      err.stdout,
      data,
      { printerName, signal, printViaNetwork },
    );
  } finally {
    if (tmpFileCreated) {
      try {
        fs.unlinkSync(tmpFile);
      } catch {}
    }
  }
}

export function getPrinterStatus(): { connected: boolean; printer: any } {
  const printer = getPrinterConfig();
  return { connected: !!printer, printer };
}
