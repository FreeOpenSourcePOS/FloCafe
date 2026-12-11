'use client';

import { useEffect, useState } from 'react';
import { Cake } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { fetchWeekBirthdays, type UpcomingBirthday } from '@/lib/birthdays';

/** Owner and manager list of customers with a birthday in the next 7 days. */
export default function BirthdaysThisWeek() {
  const t = useTranslations('pos');
  const [rows, setRows] = useState<UpcomingBirthday[] | null>(null);

  useEffect(() => {
    let alive = true;
    fetchWeekBirthdays(true)
      .then((r) => alive && setRows(r))
      .catch(() => alive && setRows([]));
    return () => {
      alive = false;
    };
  }, []);

  if (rows === null || rows.length === 0) return null;
  return (
    <section
      className="mb-4 shrink-0 rounded-xl border border-border bg-card p-3"
      data-testid="birthdays-this-week"
    >
      <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground mb-2">
        <Cake size={14} />
        {t('bdListTitle')}
      </h2>
      <ul className="flex flex-wrap gap-2">
        {rows.map((r) => (
          <li key={r.id} className="rounded-full bg-muted px-3 py-1 text-xs" dir="auto">
            {r.nickname || r.name}
            {' · '}
            {r.in_days === 0 ? t('bdToday') : t('bdSoon', { days: r.in_days })}
          </li>
        ))}
      </ul>
    </section>
  );
}
