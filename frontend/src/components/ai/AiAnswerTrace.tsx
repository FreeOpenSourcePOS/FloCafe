'use client';

import { AlertTriangle } from 'lucide-react';
import { useLocale, useTranslations } from 'use-intl';
import type { AiAnswerTrace, AiTraceCall } from '@shared/ai-trace';
import { Ltr } from '@/components/layout/Ltr';
import { cn } from '@/lib/utils';
import { toolLabelKey } from './AiToolChips';

const dayText = (locale: string, day: string): string => {
  const at = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(at)) return day;
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(at);
};

const instantText = (locale: string, iso: string, timeZone: string): string => {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return iso;
  const options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' };
  try {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone }).format(at);
  } catch {
    return new Intl.DateTimeFormat(locale, options).format(at);
  }
};

const paramText = (params: Record<string, unknown>): string =>
  Object.entries(params)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join('/') : String(v)}`)
    .join(', ');

function TraceCall({
  call,
  timezone,
  index,
}: {
  call: AiTraceCall;
  timezone: string;
  index: number;
}) {
  const t = useTranslations('ai');
  const locale = useLocale();
  const labelKey = toolLabelKey(call.tool);
  const params = paramText(call.params);
  return (
    <li data-testid="ai-trace-call" data-basis={call.basis} className="space-y-0.5">
      <span className="font-medium text-foreground">
        {labelKey ? t(labelKey) : t('toolGeneric')}
      </span>
      {call.basis && (
        <span
          data-testid={`ai-trace-basis-${index}`}
          className={cn(
            'ms-1.5 rounded-full border px-1.5 py-px',
            call.basis === 'estimate' ? 'border-amber-600/50' : 'border-border',
          )}
        >
          {t(call.basis === 'estimate' ? 'traceEstimate' : 'traceActual')}
        </span>
      )}
      {call.basis === 'estimate' && call.basisNote && <span> {call.basisNote}</span>}
      {params && (
        <span className="block">
          {t('traceParams')} <Ltr>{params}</Ltr>
        </span>
      )}
      {call.period && (
        <span className="block tabular-nums">
          {t('tracePeriod', {
            from: dayText(locale, call.period.from),
            to: dayText(locale, call.period.to),
            timezone: call.period.timezone ?? timezone,
          })}
        </span>
      )}
      {call.asOf && (
        <span className="block tabular-nums">
          {t('traceAsOf', { time: instantText(locale, call.asOf, timezone) })}
        </span>
      )}
    </li>
  );
}

/** Tools, parameters, dates and as-of time of an analytical answer, plus any unverified figures. */
export function AiAnswerTraceView({ trace }: { trace: AiAnswerTrace }) {
  const t = useTranslations('ai');
  if (trace.calls.length === 0) return null;
  return (
    <div data-testid="ai-trace" className="space-y-1.5 border-t border-border pt-2 text-xs">
      {trace.unverified.length > 0 && (
        <p
          role="note"
          data-testid="ai-unverified-figures"
          className="flex items-start gap-1.5 rounded-md border border-amber-600/50 p-2 text-foreground"
        >
          <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>
            <span className="font-medium tabular-nums">
              {t('traceUnverified')} <Ltr>{trace.unverified.join(', ')}</Ltr>
            </span>
            <span className="block text-muted-foreground">{t('traceUnverifiedHint')}</span>
          </span>
        </p>
      )}
      <p className="font-medium text-muted-foreground">{t('traceHeading')}</p>
      <ul className="space-y-1.5 text-muted-foreground">
        {trace.calls.map((call, i) => (
          <TraceCall key={i} call={call} timezone={trace.timezone} index={i} />
        ))}
      </ul>
    </div>
  );
}
