'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  copyTextToClipboard,
  createDiagnosticReferenceId,
  getCachedGlobalErrorLocale,
  loadGlobalErrorLocale,
  resolveGlobalErrorTheme,
  resolvePreferredErrorLanguage,
  type SafeLocaleResolution,
} from '@/lib/error-boundary';
import type { Language } from '@/lib/i18n/languages';
import { reportRendererError } from '@/lib/report-renderer-error';

const COPY_FEEDBACK_DURATION_MS = 2000;

const emptySubscribe = () => () => {};
const getServerLanguage = (): Language => 'en';
const getServerTheme = (): 'light' | 'dark' => 'light';

function subscribeColorScheme(onStoreChange: () => void): () => void {
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
      mediaQuery.addEventListener?.('change', onStoreChange);
      return () => {
        mediaQuery.removeEventListener?.('change', onStoreChange);
      };
    }
  } catch {
    /* matchMedia may be unavailable during crash recovery */
  }
  return () => {};
}

const GLOBAL_ERROR_STYLES = `
:root {
  color-scheme: light dark;
  --ge-bg: #f5f5f4;
  --ge-card-bg: #ffffff;
  --ge-card-border: #e7e5e4;
  --ge-fg: #1c1917;
  --ge-muted: #57534e;
  --ge-surface: #f5f5f4;
  --ge-primary-bg: #3248ff;
  --ge-primary-fg: #ffffff;
  --ge-secondary-bg: #e7e5e4;
  --ge-secondary-fg: #1c1917;
  --ge-outline-border: #d6d3d1;
  --ge-outline-bg: transparent;
  --ge-accent-ok: #047857;
}
@media (prefers-color-scheme: dark) {
  :root {
    --ge-bg: #0c0a09;
    --ge-card-bg: #1c1917;
    --ge-card-border: #292524;
    --ge-fg: #fafaf9;
    --ge-muted: #a8a29e;
    --ge-surface: #292524;
    --ge-primary-bg: #5b6dff;
    --ge-primary-fg: #ffffff;
    --ge-secondary-bg: #292524;
    --ge-secondary-fg: #fafaf9;
    --ge-outline-border: #44403c;
    --ge-outline-bg: transparent;
    --ge-accent-ok: #34d399;
  }
}
html[data-theme="light"] {
  color-scheme: light;
  --ge-bg: #f5f5f4;
  --ge-card-bg: #ffffff;
  --ge-card-border: #e7e5e4;
  --ge-fg: #1c1917;
  --ge-muted: #57534e;
  --ge-surface: #f5f5f4;
  --ge-primary-bg: #3248ff;
  --ge-primary-fg: #ffffff;
  --ge-secondary-bg: #e7e5e4;
  --ge-secondary-fg: #1c1917;
  --ge-outline-border: #d6d3d1;
  --ge-outline-bg: transparent;
  --ge-accent-ok: #047857;
}
html[data-theme="dark"] {
  color-scheme: dark;
  --ge-bg: #0c0a09;
  --ge-card-bg: #1c1917;
  --ge-card-border: #292524;
  --ge-fg: #fafaf9;
  --ge-muted: #a8a29e;
  --ge-surface: #292524;
  --ge-primary-bg: #5b6dff;
  --ge-primary-fg: #ffffff;
  --ge-secondary-bg: #292524;
  --ge-secondary-fg: #fafaf9;
  --ge-outline-border: #44403c;
  --ge-outline-bg: transparent;
  --ge-accent-ok: #34d399;
}
*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0;
  min-height: 100%;
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  background: var(--ge-bg);
  color: var(--ge-fg);
}
.ge-shell {
  display: flex;
  min-height: 100vh;
  align-items: center;
  justify-content: center;
  padding: 16px;
}
.ge-card {
  width: 100%;
  max-width: 448px;
  border-radius: 12px;
  border: 1px solid var(--ge-card-border);
  background: var(--ge-card-bg);
  padding: 24px;
  text-align: start;
}
.ge-title {
  margin: 0 0 8px;
  font-size: 18px;
  font-weight: 600;
  line-height: 1.3;
}
.ge-desc {
  margin: 0 0 16px;
  font-size: 14px;
  line-height: 1.5;
  color: var(--ge-muted);
}
.ge-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-block-end: 16px;
}
.ge-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: 36px;
  padding: 8px 14px;
  border-radius: 8px;
  font-size: 14px;
  font-weight: 500;
  text-decoration: none;
  cursor: pointer;
  border: 1px solid transparent;
}
.ge-btn-primary {
  background: var(--ge-primary-bg);
  color: var(--ge-primary-fg);
}
.ge-btn-secondary {
  background: var(--ge-secondary-bg);
  color: var(--ge-secondary-fg);
}
.ge-btn-outline {
  background: var(--ge-outline-bg);
  color: var(--ge-fg);
  border-color: var(--ge-outline-border);
}
.ge-ref {
  border-radius: 8px;
  border: 1px solid var(--ge-card-border);
  background: var(--ge-surface);
  padding: 10px 12px;
  margin-block-end: 12px;
}
.ge-ref-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-block-end: 6px;
  font-size: 12px;
  color: var(--ge-muted);
}
.ge-ref-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.ge-ref-code {
  flex: 1;
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  user-select: all;
}
.ge-copy-btn {
  min-inline-size: 28px;
  min-block-size: 28px;
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid var(--ge-outline-border);
  background: var(--ge-card-bg);
  color: var(--ge-fg);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  flex-shrink: 0;
}
.ge-copy-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.ge-status {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ge-muted);
}
`;

/** Root error boundary catching layout-level exceptions;
 * renders dedicated html/body wrapper with safe English fallback if i18n threw. */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const reportedDigest = useRef<string | undefined>(undefined);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [reportStatus, setReportStatus] = useState<'pending' | 'sent' | 'failed'>('pending');
  const [referenceId, setReferenceId] = useState<string>('');
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [announcementCount, setAnnouncementCount] = useState(0);
  const preferredLanguage = useSyncExternalStore(
    emptySubscribe,
    resolvePreferredErrorLanguage,
    getServerLanguage,
  );
  const theme = useSyncExternalStore(subscribeColorScheme, resolveGlobalErrorTheme, getServerTheme);
  const [loadedLocale, setLoadedLocale] = useState<{
    requested: Language;
    resolution: SafeLocaleResolution;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (preferredLanguage !== 'en') {
      void loadGlobalErrorLocale(preferredLanguage).then((resolution) => {
        if (!cancelled) setLoadedLocale({ requested: preferredLanguage, resolution });
      });
    }
    return () => {
      cancelled = true;
    };
  }, [preferredLanguage]);

  const localeState =
    loadedLocale && loadedLocale.requested === preferredLanguage
      ? loadedLocale.resolution
      : getCachedGlobalErrorLocale(preferredLanguage);

  useEffect(() => {
    const digest = error?.digest ?? error?.message ?? 'unknown';
    if (reportedDigest.current !== digest) {
      reportedDigest.current = digest;
      void reportRendererError(error).then((result) => {
        // Avoid overwriting status if a newer error occurred while in flight.
        if (reportedDigest.current !== digest) return;
        setReferenceId(result.correlationId || createDiagnosticReferenceId());
        setReportStatus(result.sent ? 'sent' : 'failed');
      });
    }
  }, [error]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopyReferenceId = async () => {
    if (!referenceId) return;
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    const copied = await copyTextToClipboard(referenceId);
    setCopyStatus(copied ? 'copied' : 'failed');
    setAnnouncementCount((count) => count + 1);
    copyTimerRef.current = setTimeout(() => {
      copyTimerRef.current = null;
      setCopyStatus('idle');
    }, COPY_FEEDBACK_DURATION_MS);
  };

  const { strings } = localeState;
  const liveAnnouncement =
    copyStatus === 'copied'
      ? `${strings.copied}${announcementCount % 2 === 1 ? '\u00A0' : ''}`
      : copyStatus === 'failed'
        ? `${strings.copyFailed}${announcementCount % 2 === 1 ? '\u00A0' : ''}`
        : '';

  return (
    <html lang={localeState.locale} dir={localeState.direction} data-theme={theme}>
      <head>
        <meta name="color-scheme" content="light dark" />
        <style>{GLOBAL_ERROR_STYLES}</style>
      </head>
      <body>
        <div className="ge-shell">
          <div className="ge-card">
            <h1 className="ge-title">{strings.globalTitle}</h1>
            <p className="ge-desc">{strings.globalDescription}</p>
            <div className="ge-actions">
              <button type="button" className="ge-btn ge-btn-primary" onClick={() => reset()}>
                {strings.tryAgain}
              </button>
              <button
                type="button"
                className="ge-btn ge-btn-secondary"
                data-testid="global-error-go-pos"
                onClick={() => window.location.assign('/pos')}
              >
                {strings.goToPos}
              </button>
              <button
                type="button"
                className="ge-btn ge-btn-outline"
                onClick={() => window.location.reload()}
              >
                {strings.reloadFlo}
              </button>
            </div>
            <div className="ge-ref">
              <div className="ge-ref-header">
                <span>{strings.referenceIdLabel}</span>
                <span role="status" aria-live="polite">
                  {liveAnnouncement}
                </span>
              </div>
              <div className="ge-ref-row">
                <code dir="ltr" data-testid="global-error-reference-id" className="ge-ref-code">
                  {referenceId || '-'}
                </code>
                <button
                  type="button"
                  className="ge-copy-btn"
                  disabled={!referenceId}
                  onClick={() => void handleCopyReferenceId()}
                >
                  {strings.copyReferenceId}
                </button>
              </div>
            </div>
            <p className="ge-status">
              {reportStatus === 'pending' && strings.globalReportPending}
              {reportStatus === 'sent' && strings.globalReportSent}
              {reportStatus === 'failed' && strings.globalReportFailed}
            </p>
          </div>
        </div>
      </body>
    </html>
  );
}
