'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { DatePickerInput } from '@/components/ui/date-picker-input';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import { useFormatNumber } from '@/hooks/useFormatNumber';
import api from '@/lib/api';
import type { CouponReport } from '@shared/coupons';

/** Uses and discount given on paid bills, by coupon and by who applied it. */
export function CouponReportSection() {
  const t = useTranslations('coupons');
  const tCommon = useTranslations('common');
  const money = useFormatCurrency();
  const number = useFormatNumber();
  const [range, setRange] = useState({ from: '', to: '' });
  const [report, setReport] = useState<CouponReport | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .get<CouponReport>('/coupons/report', {
        params: { from: range.from || undefined, to: range.to || undefined },
      })
      .then(({ data }) => {
        if (!cancelled) setReport(data);
      })
      .catch(() => {
        if (!cancelled) toast.error(tCommon('somethingWrong'));
      });
    return () => {
      cancelled = true;
    };
  }, [range, tCommon]);

  if (!report) return null;
  const cell = 'py-1.5 text-end tabular-nums';
  return (
    <section className="mt-5 border-t border-border pt-5" aria-labelledby="coupon-report-title">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h3 id="coupon-report-title" className="flex-1 font-medium text-foreground">
          {t('report')}
        </h3>
        <DatePickerInput
          value={range.from || report.from}
          max={range.to || report.to}
          aria-label={t('fromDate')}
          onChange={(e) => setRange({ from: e.target.value, to: range.to || report.to })}
        />
        <DatePickerInput
          value={range.to || report.to}
          min={range.from || report.from}
          aria-label={t('toDate')}
          onChange={(e) => setRange({ from: range.from || report.from, to: e.target.value })}
        />
      </div>
      {report.coupons.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('noUses')}</p>
      ) : (
        <div className="space-y-4 overflow-x-auto text-sm">
          <table className="w-full">
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th className="py-1.5 text-start font-medium">{t('coupon')}</th>
                <th className={cell}>{t('uses')}</th>
                <th className={cell}>{t('discountGiven')}</th>
                <th className={cell}>{t('sales')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {report.coupons.map((row) => (
                <tr key={row.coupon_id}>
                  <td className="py-1.5">{row.name}</td>
                  <td className={cell}>{number(row.uses)}</td>
                  <td className={cell}>{money(row.discount_total)}</td>
                  <td className={cell}>{money(row.sales_total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <table className="w-full">
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th className="py-1.5 text-start font-medium">{t('appliedBy')}</th>
                <th className={cell}>{t('uses')}</th>
                <th className={cell}>{t('discountGiven')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {report.staff.map((row) => (
                <tr key={row.staff_id}>
                  <td className="py-1.5">{row.name}</td>
                  <td className={cell}>{number(row.uses)}</td>
                  <td className={cell}>{money(row.discount_total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
