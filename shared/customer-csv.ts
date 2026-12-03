export const CUSTOMER_CSV_MAX_BYTES = 2 * 1024 * 1024;

export interface CustomerCsvImportResult {
  created: number;
  skipped: number;
  invalid: number;
}
