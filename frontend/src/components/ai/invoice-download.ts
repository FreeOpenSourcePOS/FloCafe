import type { AiConfirmationView } from '@shared/ai-confirmations';
import { exportReportAsPdf } from '@/lib/export-pdf';

/** The confirmed `invoices.export` range, or null for any other card. */
export function invoiceExportRange(view: AiConfirmationView): { from: string; to: string } | null {
  if (view.toolId !== 'invoices.export' || view.status !== 'executed' || !view.result) return null;
  const { fromDate, toDate } = view.result;
  return typeof fromDate === 'string' && typeof toDate === 'string'
    ? { from: fromDate, to: toDate }
    : null;
}

/** Fetches the existing daily invoices export with the person's own session and saves it as a PDF. */
export function downloadInvoiceExport(range: { from: string; to: string }): Promise<void> {
  return exportReportAsPdf({
    endpoint: '/reports/daily-invoices/export',
    params: { from: range.from, to: range.to },
    filename: `invoices-${range.from === range.to ? range.from : `${range.from}_to_${range.to}`}.pdf`,
    pageSize: 'A4',
  });
}
