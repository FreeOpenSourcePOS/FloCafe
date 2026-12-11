import log from 'electron-log/main';

/**
 * One support-readable line per print job. Enum-like facts and numbers only: printer names are
 * trimmed and capped, and no receipt content, free-form OS detail, or customer data is included.
 */

export type PrintJobLogResult = {
  ok: boolean;
  correlationId: string;
  stage: 'prepare' | 'dispatch';
  failureClass?: string;
  platformErrorCode?: number;
};

export type PrintJobLogInput = {
  kind: 'receipt' | 'kot' | 'delivery_slip' | 'payment_ticket';
  result: PrintJobLogResult;
  transport: 'network' | 'usb' | 'webusb' | 'unknown';
  printerName?: string;
  host?: string;
  port?: number;
  durationMs: number;
  /** False when the job produced bytes for a preview or the browser, without server dispatch. */
  dispatched?: boolean;
};

const MAX_PRINTER_NAME_LENGTH = 80;

function safePrinterName(name: string): string {
  // eslint-disable-next-line no-control-regex
  return name
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, MAX_PRINTER_NAME_LENGTH);
}

export function formatPrintJobLogLine(input: PrintJobLogInput): string {
  const { result } = input;
  const parts = [
    `[Print] job=${input.kind}`,
    `outcome=${!result.ok ? 'failed' : input.dispatched === false ? 'prepared' : 'printed'}`,
    `stage=${result.stage}`,
    `transport=${input.transport}`,
  ];
  const name = input.printerName ? safePrinterName(input.printerName) : '';
  if (name) parts.push(`printer=${JSON.stringify(name)}`);
  if (input.host) parts.push(`target=${input.host}${input.port ? `:${input.port}` : ''}`);
  parts.push(`duration_ms=${Math.max(0, Math.round(input.durationMs))}`);
  parts.push(`correlation_id=${result.correlationId}`);
  if (!result.ok) {
    parts.push(`failure_class=${result.failureClass ?? 'unknown'}`);
    if (Number.isInteger(result.platformErrorCode))
      parts.push(`os_error=${result.platformErrorCode}`);
  }
  return parts.join(' ');
}

type PrinterRecord = Record<string, unknown>;

/** Writes the job's line to app.log. Logging must never fail a print, so errors are swallowed. */
/** Captured before dispatch, so the logged printer is the one the job was sent to. */
export type PrintJobStart = { startedAt: number; config: PrinterRecord | null };

export function startPrintJob(getConfig: () => unknown): PrintJobStart {
  let config: PrinterRecord | null = null;
  try {
    config = getConfig() as PrinterRecord | null;
  } catch {
    /* best-effort only */
  }
  return { startedAt: Date.now(), config };
}

export function logPrintJobLine(input: {
  kind: PrintJobLogInput['kind'];
  result: PrintJobLogResult;
  start: PrintJobStart;
  printerOverride?: PrinterRecord | null;
  dispatched: boolean;
}): void {
  try {
    const config = input.start.config;
    const pick = (key: string): unknown => input.printerOverride?.[key] ?? config?.[key];
    const configured = pick('connection_type');
    const transport: PrintJobLogInput['transport'] =
      configured === 'network' || configured === 'usb' || configured === 'webusb'
        ? configured
        : 'unknown';
    const name = pick('name');
    const ip = pick('ip_address');
    const line = formatPrintJobLogLine({
      kind: input.kind,
      result: input.result,
      transport,
      printerName: typeof name === 'string' ? name : undefined,
      host: transport === 'network' ? String(ip ?? '') || undefined : undefined,
      port: transport === 'network' ? Number(pick('port')) || 9100 : undefined,
      durationMs: Date.now() - input.start.startedAt,
      dispatched: input.dispatched,
    });
    if (input.result.ok) log.info(line);
    else log.warn(line);
  } catch {
    /* logging must never fail a print */
  }
}

/** One support log line per print job; the printer is the snapshot taken before dispatch. */
export function logPrintJob(
  kind: PrintJobLogInput['kind'],
  result: PrintJobLogResult,
  started: PrintJobStart,
  printerOverride?: PrinterRecord | null,
  dispatched = true,
): void {
  logPrintJobLine({ kind, result, start: started, printerOverride, dispatched });
}
