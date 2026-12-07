import axios from 'axios';
import toast from 'react-hot-toast';

type Translate = (key: string, params?: Record<string, string | number>) => string;

interface ApiErrorBody {
  error?: string;
  detail?: string;
  reason?: string;
  code?: string;
}

/** True when a request was cancelled via Axios or AbortController. */
export function isRequestCanceled(err: unknown): boolean {
  return (
    axios.isCancel(err) ||
    (err instanceof Error && (err.name === 'CanceledError' || err.name === 'AbortError'))
  );
}

/** Extracts an API/network error message from an unknown rejection, falling back to `fallback`. */
export function extractApiErrorMessage(
  err: unknown,
  fallback: string,
  options: { includeDetail?: boolean; includeErrorMessage?: boolean } = {},
): string {
  const { includeDetail = false, includeErrorMessage = true } = options;
  if (axios.isAxiosError(err)) {
    const data = err.response?.data as ApiErrorBody | undefined;
    return data?.error || (includeDetail ? data?.detail : undefined) || err.message;
  }
  if (includeErrorMessage && err instanceof Error) {
    return err.message;
  }
  return fallback;
}

// Resolves backend error into a localized user message via reason/code before fallback.
export function apiErrorText(
  err: unknown,
  fallback: string,
  t: Translate,
  namespace = 'apiError',
): string {
  const data = (err as { response?: { data?: ApiErrorBody } })?.response?.data;
  const code = data?.reason || data?.code;
  if (code) {
    const key = `${namespace}.${code}`;
    const translated = t(key);
    // t() falls back to the key itself when missing — only use a real translation.
    if (translated !== key) return translated;
  }
  return fallback;
}

/** Shows a backend error as a localized toast (never the raw English string). */
export function toastApiError(
  err: unknown,
  fallback: string,
  t: Translate,
  namespace = 'apiError',
): void {
  toast.error(apiErrorText(err, fallback, t, namespace));
}
