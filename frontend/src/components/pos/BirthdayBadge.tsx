'use client';

import { useEffect, useState } from 'react';
import { Cake } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { fetchWeekBirthdays } from '@/lib/birthdays';

/** Small badge on an attached customer whose birthday is today or within the week. */
export default function BirthdayBadge({ customerId }: { customerId: string | number }) {
  const t = useTranslations('pos');
  const [inDays, setInDays] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    fetchWeekBirthdays()
      .then((rows) => {
        if (!alive) return;
        const hit = rows.find((r) => String(r.id) === String(customerId));
        setInDays(hit ? hit.in_days : null);
      })
      .catch(() => alive && setInDays(null));
    return () => {
      alive = false;
    };
  }, [customerId]);

  if (inDays === null) return null;
  return (
    <span
      data-testid="pos-birthday-badge"
      className="inline-flex items-center gap-1 text-xs font-medium rounded-full px-2 py-0.5 bg-pink-50 text-pink-700 dark:bg-pink-950/40 dark:text-pink-300"
    >
      <Cake size={12} />
      {inDays === 0 ? t('bdToday') : t('bdSoon', { days: inDays })}
    </span>
  );
}
