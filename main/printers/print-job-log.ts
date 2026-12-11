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
    `outcome=${result.ok ? 'printed' : 'failed'}`,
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
