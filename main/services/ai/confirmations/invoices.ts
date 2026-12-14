import type { AiConfirmationPreview } from '../../../../shared/ai-confirmations';
import { AiError } from '../../ai-error';
import {
  buildDailyInvoicesExportDataset,
  DAILY_INVOICES_EXPORT_MAX_RANGE_DAYS,
} from '../../daily-invoices-export';
import {
  DailySalesExportValidationError,
  resolveDailySalesExportRange,
} from '../../daily-sales-export';
import { getDatabase } from '../../../db';
import { storeTime } from '../reads/common';
import type { ConfirmedOperation } from '../tools/types';

type Args = { start_date: string; end_date?: string };

function invoiceSummary(args: Args) {
  const db = getDatabase();
  try {
    const range = resolveDailySalesExportRange(
      { from: args.start_date, to: args.end_date ?? args.start_date },
      storeTime(db).today,
      DAILY_INVOICES_EXPORT_MAX_RANGE_DAYS,
    );
    const dataset = buildDailyInvoicesExportDataset({ from: range.fromDate, to: range.toDate }, db);
    return {
      fromDate: range.fromDate,
      toDate: range.toDate,
      invoiceCount: dataset.total_invoices_count,
      grossSales: dataset.total_gross_sales,
      currency: dataset.currency,
    };
  } catch (err) {
    if (err instanceof DailySalesExportValidationError) throw new AiError(400, err.message);
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 400 || status === 409) throw new AiError(status, (err as Error).message);
    throw err;
  }
}

/**
 * Prepares the compiled daily invoices export. The file is the report the Reports screen builds
 * (`buildDailyInvoicesExportDataset`); confirming records the person's go-ahead and the panel then
 * fetches it from the existing export route with their own session and permission.
 */
export const invoicesExport: ConfirmedOperation<Args> = {
  prepare(args) {
    const summary = invoiceSummary(args);
    if (summary.invoiceCount === 0) throw new AiError(409, 'There are no invoices in that range');
    return { preview: { kind: 'invoices.export', ...summary } as AiConfirmationPreview };
  },
  async execute(_ctx, _args, preview) {
    const p = preview as Extract<AiConfirmationPreview, { kind: 'invoices.export' }>;
    return { fromDate: p.fromDate, toDate: p.toDate, invoiceCount: p.invoiceCount };
  },
};
