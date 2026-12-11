'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import api from '@/lib/api';
import { useAuthStore } from '@/store/auth';

/** Owner-only: multiplier applied to loyalty points earned on a customer's birthday (1 = off). */
export default function BirthdayPerkSetting() {
  const t = useTranslations('pos');
  const tCustomer = useTranslations('customer');
  const isOwner = useAuthStore((s) => s.currentTenant?.role === 'owner');
  const [value, setValue] = useState('1');

  useEffect(() => {
    if (!isOwner) return;
    let alive = true;
    api
      .get('/customers/birthday-perk')
      .then(({ data }) => alive && setValue(String(data.perk.multiplier)))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [isOwner]);

  if (!isOwner) return null;

  const save = async () => {
    try {
      const { data } = await api.put('/customers/birthday-perk', { multiplier: Number(value) });
      setValue(String(data.perk.multiplier));
      toast.success(tCustomer('updated'));
    } catch {
      toast.error(t('customerUpdateFailed'));
    }
  };

  return (
    <div className="mb-4 flex shrink-0 flex-wrap items-center gap-2 text-sm">
      <label htmlFor="birthday-perk" className="font-medium text-foreground">
        {t('bdPerkLabel')}
      </label>
      <input
        id="birthday-perk"
        type="number"
        min={1}
        max={5}
        step={0.5}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={save}
        className="w-20 rounded-lg border px-2 py-1 outline-none focus:ring-2 focus:ring-brand"
      />
      <span className="text-xs text-muted-foreground">{t('bdPerkHelp')}</span>
    </div>
  );
}
