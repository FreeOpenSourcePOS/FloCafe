import { createOperationReference } from './api';
import { getBrowserLanguage } from './i18n/browser-language';
import {
  getLanguageDirection,
  getLanguageLocale,
  LANGUAGES,
  type Language,
  type LanguageDirection,
} from './i18n/languages';
import { getCachedMessages, loadLocaleMessages } from './i18n/loader';

export interface ErrorBoundaryStrings {
  readonly title: string;
  readonly autoRetrying: string;
  readonly description: string;
  readonly globalTitle: string;
  readonly globalDescription: string;
  readonly tryAgain: string;
  readonly goToPos: string;
  readonly reloadFlo: string;
  readonly referenceIdLabel: string;
  readonly copyReferenceId: string;
  readonly copied: string;
  readonly copyFailed: string;
  readonly reportPending: string;
  readonly reportSent: string;
  readonly reportFailed: string;
  readonly globalReportPending: string;
  readonly globalReportSent: string;
  readonly globalReportFailed: string;
}

export const ERROR_BOUNDARY_FALLBACK_STRINGS: ErrorBoundaryStrings = {
  title: 'Something went wrong',
  autoRetrying: 'This screen hit a snag. Recovering automatically...',
  description:
    'This screen ran into a problem. Your data is safe; this only affects the current page.',
  globalTitle: 'Flo needs to restart',
  globalDescription: 'Something went wrong loading Flo. Your data is safe.',
  tryAgain: 'Try Again',
  goToPos: 'Go to POS',
  reloadFlo: 'Reload Flo',
  referenceIdLabel: 'Reference ID',
  copyReferenceId: 'Copy reference ID',
  copied: 'Copied',
  copyFailed: 'Copy failed',
  reportPending: 'Sending a diagnostic report to help us fix this...',
  reportSent: 'A diagnostic report was sent automatically to help us fix this.',
  reportFailed:
    "Couldn't send a diagnostic report automatically. Diagnostics may be off in Settings > Privacy, or there's no connection.",
  globalReportPending: 'Sending a diagnostic report...',
  globalReportSent: 'A diagnostic report was sent automatically.',
  globalReportFailed: "Couldn't send a diagnostic report automatically.",
};

/** Generates a UUIDv4 correlation ID matching the backend's operation reference format,
 * with a non-crypto UUIDv4 fallback if Web Crypto is unavailable. */
export function createDiagnosticReferenceId(): string {
  try {
    const uuid = createOperationReference();
    if (uuid) return uuid;
  } catch {
    /* non-crypto fallback */
  }
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function isPosPathname(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  return normalized === '/pos';
}

export const DASHBOARD_AUTO_RETRY_WINDOW_MS = 15_000;

export interface DashboardErrorReportResult {
  readonly sent: boolean;
  readonly correlationId?: string;
}

export interface DashboardErrorIncident {
  readonly key: string;
  referenceId: string;
  recordedAt: number;
  autoRetried: boolean;
  reportPromise: Promise<DashboardErrorReportResult> | null;
}

let recentDashboardIncident: DashboardErrorIncident | null = null;

/** Computes a route-scoped incident key so single auto-retry and report deduplication
 * survive Next.js App Router unmount/remount cycles when `reset()` re-hits a persistent error. */
export function getDashboardErrorIncidentKey(
  error: Error & { digest?: string },
  pathname?: string,
): string {
  const digest = error.digest ?? error.message ?? 'unknown';
  const rawPath = pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '');
  const normalizedPath = rawPath.replace(/\/+$/, '') || '/';
  return `${normalizedPath}::${digest}`;
}

export function getRecentDashboardIncident(
  key: string,
  nowMs = Date.now(),
): DashboardErrorIncident | null {
  if (!recentDashboardIncident) return null;
  if (
    recentDashboardIncident.key !== key ||
    nowMs - recentDashboardIncident.recordedAt > DASHBOARD_AUTO_RETRY_WINDOW_MS
  ) {
    return null;
  }
  return recentDashboardIncident;
}

export function setRecentDashboardIncident(
  incident: DashboardErrorIncident | null,
): DashboardErrorIncident | null {
  recentDashboardIncident = incident;
  return recentDashboardIncident;
}

function legacyCopyToClipboard(text: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false;
  const previousFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0;pointer-events:none';
  document.body.append(field);
  field.select();
  try {
    return typeof document.execCommand === 'function' && document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    try {
      previousFocus?.focus({ preventScroll: true });
    } catch {
      // Ignore focus restoration errors during crash recovery.
    }
  }
}

/** Copies text via Async Clipboard API with a synchronous fallback for non-HTTPS LAN origins. */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to legacy copy when clipboard permissions or secure context fail.
  }
  return legacyCopyToClipboard(text);
}

/** Extracts `errorBoundary` strings from a loaded locale bundle, filling any gap with English. */
export function extractErrorBoundaryStrings(messages: unknown): ErrorBoundaryStrings {
  if (!messages || typeof messages !== 'object') return ERROR_BOUNDARY_FALLBACK_STRINGS;
  const section = (messages as Record<string, unknown>).errorBoundary;
  if (!section || typeof section !== 'object') return ERROR_BOUNDARY_FALLBACK_STRINGS;
  const record = section as Record<string, unknown>;
  const pick = (key: keyof ErrorBoundaryStrings): string => {
    const value = record[key];
    return typeof value === 'string' && value.trim().length > 0
      ? value
      : ERROR_BOUNDARY_FALLBACK_STRINGS[key];
  };
  return {
    title: pick('title'),
    autoRetrying: pick('autoRetrying'),
    description: pick('description'),
    globalTitle: pick('globalTitle'),
    globalDescription: pick('globalDescription'),
    tryAgain: pick('tryAgain'),
    goToPos: pick('goToPos'),
    reloadFlo: pick('reloadFlo'),
    referenceIdLabel: pick('referenceIdLabel'),
    copyReferenceId: pick('copyReferenceId'),
    copied: pick('copied'),
    copyFailed: pick('copyFailed'),
    reportPending: pick('reportPending'),
    reportSent: pick('reportSent'),
    reportFailed: pick('reportFailed'),
    globalReportPending: pick('globalReportPending'),
    globalReportSent: pick('globalReportSent'),
    globalReportFailed: pick('globalReportFailed'),
  };
}

export interface SafeLocaleResolution {
  readonly language: Language;
  readonly locale: string;
  readonly direction: LanguageDirection;
  readonly strings: ErrorBoundaryStrings;
}

/** Resolves preferred language without assuming I18nProvider is mounted or healthy. */
export function resolvePreferredErrorLanguage(): Language {
  try {
    if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem('pos-settings');
      if (raw) {
        const parsed = JSON.parse(raw) as { state?: { language?: unknown } };
        const candidate = parsed?.state?.language;
        if (typeof candidate === 'string' && candidate in LANGUAGES) {
          return candidate as Language;
        }
      }
    }
  } catch {
    /* storage may be unavailable during crash recovery */
  }
  try {
    const browser = getBrowserLanguage();
    if (browser in LANGUAGES) return browser;
  } catch {
    /* navigator may be unavailable in restricted contexts */
  }
  return 'en';
}

export function getCachedGlobalErrorLocale(language: Language): SafeLocaleResolution {
  try {
    const cached = getCachedMessages(language);
    return {
      language,
      locale: getLanguageLocale(language),
      direction: getLanguageDirection(language),
      strings: extractErrorBoundaryStrings(cached),
    };
  } catch {
    return {
      language: 'en',
      locale: 'en',
      direction: 'ltr',
      strings: ERROR_BOUNDARY_FALLBACK_STRINGS,
    };
  }
}

export function getInitialGlobalErrorLocale(): SafeLocaleResolution {
  try {
    return getCachedGlobalErrorLocale(resolvePreferredErrorLanguage());
  } catch {
    return {
      language: 'en',
      locale: 'en',
      direction: 'ltr',
      strings: ERROR_BOUNDARY_FALLBACK_STRINGS,
    };
  }
}

export async function loadGlobalErrorLocale(language: Language): Promise<SafeLocaleResolution> {
  try {
    const messages = await loadLocaleMessages(language);
    return {
      language,
      locale: getLanguageLocale(language),
      direction: getLanguageDirection(language),
      strings: extractErrorBoundaryStrings(messages),
    };
  } catch {
    return {
      language: 'en',
      locale: 'en',
      direction: 'ltr',
      strings: ERROR_BOUNDARY_FALLBACK_STRINGS,
    };
  }
}

/** Resolves the last known Light/Dark theme for global-error without throwing. */
export function resolveGlobalErrorTheme(): 'light' | 'dark' {
  if (typeof window === 'undefined') return 'light';
  try {
    const param = new URLSearchParams(window.location.search).get('theme');
    if (param === 'dark' || param === 'light') return param;
  } catch {
    /* ignore malformed location state */
  }
  try {
    const stored = window.localStorage.getItem('flo-theme-resolved');
    if (stored === 'dark' || stored === 'light') return stored;
  } catch {
    /* blocked storage must not prevent system theme detection */
  }
  try {
    if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) return 'dark';
  } catch {
    /* matchMedia may be unavailable in restricted contexts */
  }
  return 'light';
}
