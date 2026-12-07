'use client';

import { type MouseEvent, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, Check, Copy } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  copyTextToClipboard,
  createDiagnosticReferenceId,
  getDashboardErrorIncidentKey,
  getRecentDashboardIncident,
  isPosPathname,
  setRecentDashboardIncident,
} from '@/lib/error-boundary';
import { reportRendererError } from '@/lib/report-renderer-error';

const AUTO_RETRY_DELAY_MS = 2000;
const COPY_FEEDBACK_DURATION_MS = 2000;

export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations('errorBoundary');
  const incidentKey = getDashboardErrorIncidentKey(error);
  const existingIncident =
    typeof window !== 'undefined' ? getRecentDashboardIncident(incidentKey) : null;
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [autoRetrying, setAutoRetrying] = useState(
    () => typeof window !== 'undefined' && !existingIncident?.autoRetried,
  );
  const [reportStatus, setReportStatus] = useState<'pending' | 'sent' | 'failed'>('pending');
  const [referenceId, setReferenceId] = useState<string>(
    () => existingIncident?.referenceId ?? createDiagnosticReferenceId(),
  );
  const referenceIdRef = useRef(referenceId);
  const lastIncidentKeyRef = useRef<string | undefined>(undefined);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [announcementCount, setAnnouncementCount] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const now = Date.now();
    let incident = getRecentDashboardIncident(incidentKey, now);

    if (!incident) {
      const nextReferenceId =
        lastIncidentKeyRef.current === undefined
          ? referenceIdRef.current
          : createDiagnosticReferenceId();
      if (nextReferenceId !== referenceIdRef.current) {
        referenceIdRef.current = nextReferenceId;
        setReferenceId(nextReferenceId);
      }
      const reportPromise = reportRendererError(error, undefined, nextReferenceId);
      incident = setRecentDashboardIncident({
        key: incidentKey,
        referenceId: nextReferenceId,
        recordedAt: now,
        autoRetried: false,
        reportPromise,
      });
    } else {
      incident.recordedAt = now;
      if (incident.referenceId !== referenceIdRef.current) {
        referenceIdRef.current = incident.referenceId;
        setReferenceId(incident.referenceId);
      }
    }
    lastIncidentKeyRef.current = incidentKey;

    const pendingReport = incident?.reportPromise;
    if (incident && pendingReport) {
      const activeIncident = incident;
      setReportStatus('pending');
      void pendingReport.then((result) => {
        if (result.correlationId) {
          activeIncident.referenceId = result.correlationId;
        }
        if (cancelled) return;
        if (result.correlationId && result.correlationId !== referenceIdRef.current) {
          referenceIdRef.current = result.correlationId;
          setReferenceId(result.correlationId);
        }
        setReportStatus(result.sent ? 'sent' : 'failed');
      });
    }

    // Perform a single automatic retry per incident even across Next.js reset() remounts.
    if (incident && !incident.autoRetried) {
      const activeIncident = incident;
      setAutoRetrying(true);
      const timer = setTimeout(() => {
        activeIncident.autoRetried = true;
        activeIncident.recordedAt = Date.now();
        setAutoRetrying(false);
        reset();
      }, AUTO_RETRY_DELAY_MS);
      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    }

    setAutoRetrying(false);
    return () => {
      cancelled = true;
    };
  }, [error, incidentKey, reset]);

  const handleGoToPos = (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      typeof window === 'undefined' ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.button !== 0
    ) {
      return;
    }
    if (isPosPathname(window.location.pathname)) {
      event.preventDefault();
      window.location.assign('/pos');
    }
  };

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopyReferenceId = async () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    const copied = await copyTextToClipboard(referenceId);
    setCopyStatus(copied ? 'copied' : 'failed');
    setAnnouncementCount((count) => count + 1);
    copyTimerRef.current = setTimeout(() => {
      copyTimerRef.current = null;
      setCopyStatus('idle');
    }, COPY_FEEDBACK_DURATION_MS);
  };

  const liveAnnouncement =
    copyStatus === 'copied'
      ? `${t('copied')}${announcementCount % 2 === 1 ? '\u00A0' : ''}`
      : copyStatus === 'failed'
        ? `${t('copyFailed')}${announcementCount % 2 === 1 ? '\u00A0' : ''}`
        : '';

  return (
    <div className="flex h-full min-h-[60vh] items-center justify-center p-4">
      <Card className="w-full max-w-md text-start">
        <CardHeader>
          <div className="flex items-center gap-2">
            <AlertTriangle className="size-5 shrink-0 text-destructive" aria-hidden="true" />
            <CardTitle>{t('title')}</CardTitle>
          </div>
          <CardDescription>{autoRetrying ? t('autoRetrying') : t('description')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {!autoRetrying && (
            <>
              <div className="flex flex-wrap gap-2">
                <Button type="button" onClick={() => reset()}>
                  {t('tryAgain')}
                </Button>
                <Button variant="secondary" asChild>
                  <Link href="/pos" onClick={handleGoToPos}>
                    {t('goToPos')}
                  </Link>
                </Button>
                <Button type="button" variant="outline" onClick={() => window.location.reload()}>
                  {t('reloadFlo')}
                </Button>
              </div>
              <div className="rounded-md border border-border bg-muted/50 px-3 py-2">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted-foreground">
                    {t('referenceIdLabel')}
                  </span>
                  <span
                    role="status"
                    aria-live="polite"
                    className="text-xs font-medium text-muted-foreground"
                  >
                    {liveAnnouncement}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <code
                    dir="ltr"
                    data-testid="error-reference-id"
                    className="min-w-0 flex-1 truncate font-mono text-xs text-foreground select-all"
                  >
                    {referenceId}
                  </code>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleCopyReferenceId()}
                    aria-label={t('copyReferenceId')}
                    className="min-h-7 min-w-7 shrink-0 px-2"
                  >
                    {copyStatus === 'copied' ? (
                      <Check
                        className="size-3.5 text-emerald-600 dark:text-emerald-400"
                        aria-hidden="true"
                      />
                    ) : (
                      <Copy className="size-3.5" aria-hidden="true" />
                    )}
                  </Button>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                {reportStatus === 'pending' && t('reportPending')}
                {reportStatus === 'sent' && t('reportSent')}
                {reportStatus === 'failed' && t('reportFailed')}
              </p>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
