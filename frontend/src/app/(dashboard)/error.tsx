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
  isPosPathname,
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
  const reportedDigest = useRef<string | undefined>(undefined);
  const hasAutoRetried = useRef(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [autoRetrying, setAutoRetrying] = useState(false);
  const [reportStatus, setReportStatus] = useState<'pending' | 'sent' | 'failed'>('pending');
  const [referenceId, setReferenceId] = useState<string>(() => createDiagnosticReferenceId());
  const referenceIdRef = useRef(referenceId);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [announcementCount, setAnnouncementCount] = useState(0);

  useEffect(() => {
    // Deduplicate error reporting across resets using error digest.
    const digest = error.digest ?? error.message;
    if (reportedDigest.current !== digest) {
      const nextReferenceId =
        reportedDigest.current === undefined
          ? referenceIdRef.current
          : createDiagnosticReferenceId();
      if (nextReferenceId !== referenceIdRef.current) {
        referenceIdRef.current = nextReferenceId;
        setReferenceId(nextReferenceId);
      }
      reportedDigest.current = digest;
      setReportStatus('pending');
      void reportRendererError(error, undefined, nextReferenceId).then((result) => {
        // Avoid overwriting status if a newer error occurred while in flight.
        if (reportedDigest.current !== digest) return;
        if (result.correlationId && result.correlationId !== referenceIdRef.current) {
          referenceIdRef.current = result.correlationId;
          setReferenceId(result.correlationId);
        }
        setReportStatus(result.sent ? 'sent' : 'failed');
      });
    }

    // Perform a single automatic retry on transient render exceptions before showing manual actions.
    if (!hasAutoRetried.current) {
      hasAutoRetried.current = true;
      setAutoRetrying(true);
      const timer = setTimeout(() => {
        setAutoRetrying(false);
        reset();
      }, AUTO_RETRY_DELAY_MS);
      return () => clearTimeout(timer);
    }
  }, [error, reset]);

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
