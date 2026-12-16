'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import { BarChart3 } from 'lucide-react';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import type { AiModelPrice, AiUsageGroup, AiUsageReport } from '@shared/ai-usage';
import { SettingsSectionCard, SettingsSectionHeader } from './SettingsSectionCard';
import { formatCredits } from '@/lib/ai-credits';
import { AiPriceEditor } from './AiPriceEditor';

type GroupBy = 'byProvider' | 'byModel' | 'byCapability' | 'byUser' | 'byDay';
const GROUPS: GroupBy[] = ['byProvider', 'byModel', 'byCapability', 'byUser', 'byDay'];
const PERIODS = [7, 30, 90];

/** Costs are whole millionths of a US dollar; small amounts keep their precision. */
export function formatUsd(micros: number): string {
  const dollars = micros / 1e6;
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: dollars !== 0 && Math.abs(dollars) < 1 ? 4 : 2,
  }).format(dollars);
}

const fmt = (n: number) => new Intl.NumberFormat().format(n);

export function AiUsageCard({ isActive }: { isActive: boolean }) {
  const t = useTranslations('ai');
  const locale = useLocale();
  const tCommon = useTranslations('common');
  const [days, setDays] = useState(30);
  const [group, setGroup] = useState<GroupBy>('byModel');
  const [report, setReport] = useState<AiUsageReport | null>(null);
  const [prices, setPrices] = useState<AiModelPrice[]>([]);

  const fetchAll = useCallback(
    () =>
      Promise.all([api.get('/ai/usage', { params: { days } }), api.get('/ai/pricing')]).then(
        ([usage, price]) => ({
          report: usage.data as AiUsageReport,
          prices: (price.data?.prices ?? []) as AiModelPrice[],
        }),
      ),
    [days],
  );

  useEffect(() => {
    if (!isActive) return;
    let cancelled = false;
    fetchAll()
      .then((data) => {
        if (cancelled) return;
        setReport(data.report);
        setPrices(data.prices);
      })
      .catch(() => {
        if (!cancelled) toast.error(tCommon('saveFailed'));
      });
    return () => {
      cancelled = true;
    };
  }, [isActive, fetchAll, tCommon]);

  const reload = useCallback(async () => {
    try {
      const data = await fetchAll();
      setReport(data.report);
      setPrices(data.prices);
    } catch {
      toast.error(tCommon('saveFailed'));
    }
  }, [fetchAll, tCommon]);

  const rows: AiUsageGroup[] = report ? report[group] : [];
  const totals = report?.totals;
  const unknown = t('usageUnknown');
  const groupLabel = (key: GroupBy) =>
    t(
      key === 'byProvider'
        ? 'usageByProvider'
        : key === 'byModel'
          ? 'usageByModel'
          : key === 'byCapability'
            ? 'usageByCapability'
            : key === 'byUser'
              ? 'usageByUser'
              : 'usageByDay',
    );

  const tile = (label: string, value: string) => (
    <div className="rounded-xl border border-border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-lg font-semibold tabular-nums text-foreground">{value}</p>
    </div>
  );

  return (
    <SettingsSectionCard
      as="section"
      id="settings-section-ai-usage"
      data-setting-section="ai-usage"
      className="space-y-4"
    >
      <SettingsSectionHeader
        title={t('usageTitle')}
        description={t('usageHint')}
        icon={<BarChart3 className="h-5 w-5 text-brand" />}
        actions={
          <select
            data-testid="ai-usage-period"
            aria-label={t('usagePeriod')}
            className="min-h-11 rounded-lg border border-border bg-background px-3 text-sm"
            value={days}
            onChange={(event) => setDays(Number(event.target.value))}
          >
            {PERIODS.map((value) => (
              <option key={value} value={value}>
                {t('usageDays', { count: value })}
              </option>
            ))}
          </select>
        }
      />
      {totals && report && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="ai-usage-totals">
            {tile(t('usageRequests'), fmt(totals.requests))}
            {tile(t('usageFailed'), fmt(totals.failed))}
            {tile(t('usageTokensIn'), fmt(totals.inputTokens))}
            {tile(t('usageTokensOut'), fmt(totals.outputTokens))}
            {tile(
              t('usageEstimated'),
              totals.estimatedCostMicros > 0 ? formatUsd(totals.estimatedCostMicros) : unknown,
            )}
            {tile(
              t('usageReported'),
              totals.reportedCostMicros > 0 ? formatUsd(totals.reportedCostMicros) : unknown,
            )}
            {tile(
              t('usageMonth'),
              report.monthlyBudgetMicros > 0
                ? `${formatUsd(report.monthSpentMicros)} / ${formatUsd(report.monthlyBudgetMicros)}`
                : `${formatUsd(report.monthSpentMicros)} · ${t('usageNoBudget')}`,
            )}
            {(report.monthCreditsSpentMicro > 0 || report.monthlyCreditsBudgetMicro > 0) &&
              tile(
                t('creditsMonth'),
                report.monthlyCreditsBudgetMicro > 0
                  ? `${formatCredits(report.monthCreditsSpentMicro, locale)} / ${formatCredits(report.monthlyCreditsBudgetMicro, locale)}`
                  : `${formatCredits(report.monthCreditsSpentMicro, locale)} · ${t('usageNoBudget')}`,
              )}
          </div>
          {totals.requestsWithoutTokens > 0 && (
            <p className="text-xs text-muted-foreground">
              {t('usageNoTokens', { count: totals.requestsWithoutTokens })}
            </p>
          )}
          <div role="tablist" className="flex flex-wrap gap-2">
            {GROUPS.map((key) => (
              <Button
                key={key}
                type="button"
                role="tab"
                aria-selected={group === key}
                data-testid={`ai-usage-group-${key}`}
                variant={group === key ? 'default' : 'outline'}
                className="min-h-11"
                onClick={() => setGroup(key)}
              >
                {groupLabel(key)}
              </Button>
            ))}
          </div>
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('usageNone')}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="ai-usage-table">
                <thead>
                  <tr className="border-b border-border text-start text-xs text-muted-foreground">
                    <th className="py-2 pe-3 text-start font-medium">{groupLabel(group)}</th>
                    <th className="px-3 text-end font-medium">{t('usageRequests')}</th>
                    <th className="px-3 text-end font-medium">{t('usageTokensIn')}</th>
                    <th className="px-3 text-end font-medium">{t('usageTokensOut')}</th>
                    <th className="px-3 text-end font-medium">{t('usageEstimated')}</th>
                    <th className="ps-3 text-end font-medium">{t('usageReported')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.key} className="border-b border-border/60">
                      <td className="py-2 pe-3 text-foreground">{row.label ?? row.key}</td>
                      <td className="px-3 text-end tabular-nums">{fmt(row.requests)}</td>
                      <td className="px-3 text-end tabular-nums">{fmt(row.inputTokens)}</td>
                      <td className="px-3 text-end tabular-nums">{fmt(row.outputTokens)}</td>
                      <td className="px-3 text-end tabular-nums">
                        {row.estimatedCostMicros > 0 ? formatUsd(row.estimatedCostMicros) : unknown}
                      </td>
                      <td className="ps-3 text-end tabular-nums">
                        {row.reportedCostMicros > 0 ? formatUsd(row.reportedCostMicros) : unknown}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="space-y-2 border-t border-border pt-4">
            <p className="text-sm font-medium text-foreground">{t('usageFailuresTitle')}</p>
            {report.failures.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('usageNone')}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm" data-testid="ai-usage-failures">
                  <thead>
                    <tr className="border-b border-border text-xs text-muted-foreground">
                      <th className="py-2 pe-3 text-start font-medium">{t('usageWhen')}</th>
                      <th className="px-3 text-start font-medium">{t('usageByModel')}</th>
                      <th className="px-3 text-start font-medium">{t('usageByCapability')}</th>
                      <th className="px-3 text-start font-medium">{t('usageError')}</th>
                      <th className="ps-3 text-start font-medium">{t('usageByUser')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.failures.map((row) => (
                      <tr key={row.id} className="border-b border-border/60">
                        <td className="py-2 pe-3 tabular-nums">
                          {new Date(row.createdAt).toLocaleString()}
                        </td>
                        <td className="px-3">{`${row.provider} / ${row.model}`}</td>
                        <td className="px-3">{row.capability ?? unknown}</td>
                        <td className="px-3 font-mono text-xs">{row.errorCode ?? unknown}</td>
                        <td className="ps-3">{row.userName ?? unknown}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="space-y-2 border-t border-border pt-4">
            <p className="text-sm font-medium text-foreground">{t('usageFallbacksTitle')}</p>
            {report.fallbacks.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('usageNone')}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm" data-testid="ai-usage-fallbacks">
                  <thead>
                    <tr className="border-b border-border text-xs text-muted-foreground">
                      <th className="py-2 pe-3 text-start font-medium">{t('usageWhen')}</th>
                      <th className="px-3 text-start font-medium">{t('usageByModel')}</th>
                      <th className="px-3 text-start font-medium">{t('usageFallbackAssigned')}</th>
                      <th className="px-3 text-start font-medium">{t('usageStatus')}</th>
                      <th className="ps-3 text-start font-medium">{t('usageByUser')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.fallbacks.map((row) => (
                      <tr key={row.id} className="border-b border-border/60">
                        <td className="py-2 pe-3 tabular-nums">
                          {new Date(row.createdAt).toLocaleString()}
                        </td>
                        <td className="px-3">{`${row.provider} / ${row.model}`}</td>
                        <td className="px-3">{row.assignedModel}</td>
                        <td className="px-3">{row.failed ? t('usageFailed') : '✓'}</td>
                        <td className="ps-3">{row.userName ?? unknown}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="space-y-2 border-t border-border pt-4">
            <p className="text-sm font-medium text-foreground">{t('usageToolsTitle')}</p>
            {report.tools.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('usageNone')}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm" data-testid="ai-usage-tools">
                  <thead>
                    <tr className="border-b border-border text-xs text-muted-foreground">
                      <th className="py-2 pe-3 text-start font-medium">{t('usageWhen')}</th>
                      <th className="px-3 text-start font-medium">{t('usageTool')}</th>
                      <th className="px-3 text-start font-medium">{t('usageStatus')}</th>
                      <th className="px-3 text-end font-medium">{t('usageDuration')}</th>
                      <th className="ps-3 text-start font-medium">{t('usageByUser')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.tools.map((row) => (
                      <tr key={row.id} className="border-b border-border/60">
                        <td className="py-2 pe-3 tabular-nums">
                          {new Date(row.createdAt).toLocaleString()}
                        </td>
                        <td className="px-3 font-mono text-xs">{row.toolId}</td>
                        <td className="px-3">
                          {row.errorCode ? `${row.status} (${row.errorCode})` : row.status}
                        </td>
                        <td className="px-3 text-end tabular-nums">{`${fmt(row.durationMs)} ms`}</td>
                        <td className="ps-3">{row.userName ?? unknown}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
      <AiPriceEditor prices={prices} onChanged={reload} />
    </SettingsSectionCard>
  );
}
