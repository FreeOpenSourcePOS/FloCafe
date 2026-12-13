import axios from 'axios';
import { csvImportErrorText } from '@/lib/csv-import-error';
import type { MenuImportReview } from '@shared/menu-import';

type ProductsTranslate = (key: 'menuImportCountryRequired' | 'menuImportUnexpectedError') => string;
type CommonTranslate = (key: 'importFailed') => string;

/** The reviewed import that a changed-menu conflict (409) carries, if this error is one. */
export function menuImportChangedReview(error: unknown): MenuImportReview | undefined {
  if (!axios.isAxiosError<{ error?: string; review?: MenuImportReview }>(error)) return undefined;
  return error.response?.data?.error === 'menu_import_changed'
    ? error.response.data.review
    : undefined;
}

/**
 * Picks the owner-facing message for a failed menu CSV import. 400 carries the specific CSV problem
 * (English, like the row errors); 409 needs the store country; 500 is a FloCafe-side failure, so
 * the owner gets plain next steps rather than server text.
 */
export function menuImportFailureMessage(
  error: unknown,
  t: ProductsTranslate,
  tCommon: CommonTranslate,
): string {
  if (!axios.isAxiosError<{ error?: unknown }>(error) || !error.response) {
    return tCommon('importFailed');
  }
  const { status, data } = error.response;
  const apiError = typeof data?.error === 'string' ? data.error.trim() : '';
  if (status === 409 && apiError === 'regional_not_configured') {
    return t('menuImportCountryRequired');
  }
  if (status === 400 && apiError) {
    return csvImportErrorText(error, tCommon('importFailed'));
  }
  if (status === 500) {
    return t('menuImportUnexpectedError');
  }
  return tCommon('importFailed');
}
