'use client';

import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Ticket } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { CouponCodesDialog } from '@/components/settings/coupons/CouponCodesDialog';
import { CouponFormDialog } from '@/components/settings/coupons/CouponFormDialog';
import { CouponReportSection } from '@/components/settings/coupons/CouponReportSection';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/hooks/use-confirm';
import { useCouponOffer } from '@/hooks/useCouponOffer';
import api from '@/lib/api';
import { copyTextToClipboard } from '@/lib/error-boundary';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';
import type { Coupon } from '@shared/coupons';

/** Creating coupons, handing out their codes, and seeing what they cost. */
export function CouponsCard() {
  const canManage = useAuthStore((s) => tenantCan(s.currentTenant, 'coupons.manage'));
  return canManage ? <CouponManager /> : null;
}

function CouponManager() {
  const t = useTranslations('coupons');
  const tCommon = useTranslations('common');
  const { confirm, ConfirmDialog } = useConfirm();
  const { offer, conditions, day } = useCouponOffer();
  const [coupons, setCoupons] = useState<Coupon[] | null>(null);
  const [editing, setEditing] = useState<Coupon | 'new' | null>(null);
  const [codesFor, setCodesFor] = useState<Coupon | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get<{ coupons: Coupon[] }>('/coupons');
      setCoupons(data.coupons ?? []);
    } catch {
      toast.error(tCommon('somethingWrong'));
    }
  }, [tCommon]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads the list on open
    void load();
  }, [load]);

  const run = async (coupon: Coupon, action: () => Promise<unknown>) => {
    setBusyId(coupon.id);
    try {
      await action();
      await load();
    } catch {
      toast.error(tCommon('failedToSave'));
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (coupon: Coupon) => {
    const confirmed = await confirm(t('deleteConfirm', { name: coupon.name }), {
      destructive: true,
      confirmLabel: tCommon('delete'),
    });
    if (confirmed) await run(coupon, () => api.delete(`/coupons/${coupon.id}`));
  };

  const copyCode = async (code: string) => {
    if (await copyTextToClipboard(code)) toast.success(t('copied'));
  };

  return (
    <SettingsSectionCard data-setting-section="coupons">
      <SettingsSectionHeader
        icon={<Ticket size={20} />}
        title={t('title')}
        description={t('description')}
        className="mb-4"
        actions={
          <Button type="button" size="sm" onClick={() => setEditing('new')}>
            {t('new')}
          </Button>
        }
      />
      {coupons?.length === 0 && <p className="text-sm text-muted-foreground">{t('empty')}</p>}
      <ul className="divide-y divide-border">
        {coupons?.map((coupon) => (
          <li key={coupon.id} className="flex flex-wrap items-start gap-3 py-3 first:pt-0">
            <div className="min-w-48 flex-1">
              <p className="flex flex-wrap items-center gap-2 font-medium text-foreground">
                {coupon.name}
                <Badge variant={coupon.is_active ? 'default' : 'secondary'}>
                  {coupon.is_active ? tCommon('active') : tCommon('inactive')}
                </Badge>
                {coupon.shared_code && (
                  <button
                    type="button"
                    onClick={() => void copyCode(coupon.shared_code!)}
                    aria-label={`${t('copyCode')} ${coupon.shared_code}`}
                    className="rounded border border-dashed border-border px-2 py-0.5 font-mono text-xs hover:bg-muted"
                  >
                    {coupon.shared_code}
                  </button>
                )}
              </p>
              <p className="text-sm text-muted-foreground">
                {[
                  offer(coupon),
                  ...conditions(coupon),
                  ...(coupon.starts_on ? [t('validFrom', { date: day(coupon.starts_on) })] : []),
                ].join(' · ')}
              </p>
              <p className="text-sm text-muted-foreground">
                {coupon.total_limit === null
                  ? t('usedCount', { count: coupon.uses })
                  : t('usedOf', { count: coupon.uses, limit: coupon.total_limit })}
                {coupon.issued > 0 ? ` · ${t('issuedCount', { count: coupon.issued })}` : ''}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setCodesFor(coupon)}>
                {t('codes')}
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setEditing(coupon)}>
                {tCommon('edit')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busyId === coupon.id}
                onClick={() =>
                  void run(coupon, () =>
                    api.put(`/coupons/${coupon.id}`, { is_active: !coupon.is_active }),
                  )
                }
              >
                {coupon.is_active ? t('turnOff') : t('turnOn')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busyId === coupon.id}
                onClick={() => void remove(coupon)}
              >
                {tCommon('delete')}
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <CouponReportSection />
      {editing && (
        <CouponFormDialog
          coupon={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(saved, openCodes) => {
            setEditing(null);
            if (openCodes) setCodesFor(saved);
            void load();
          }}
        />
      )}
      {codesFor && (
        <CouponCodesDialog
          coupon={codesFor}
          onClose={() => {
            setCodesFor(null);
            void load();
          }}
        />
      )}
      {ConfirmDialog}
    </SettingsSectionCard>
  );
}
