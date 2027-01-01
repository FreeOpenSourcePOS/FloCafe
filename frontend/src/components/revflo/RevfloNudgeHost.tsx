'use client';

/** Keeps RevFlo eligibility current for the button, and decides when its card appears. */

import { useCallback, useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Smartphone } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { NudgeCard } from '@/components/nudge/NudgeCard';
import { useProactiveOffer } from '@/components/nudge/useProactiveOffer';
import { useAuthStore } from '@/store/auth';
import { useConnectStore } from '@/store/connect';
import { useStoreHealthStore } from '@/store/store-health';
import { useRevfloNudgeStore } from '@/store/revflo-nudge';
import { tenantCan } from '@/lib/permissions';
import { REVFLO_SETUP_EVENT, startRevfloSetup } from '@/lib/revflo-setup';
import { normalizePathname } from '@/lib/utils';

/** The card would only repeat the screen it points to. */
function onMobileAccessTab(): boolean {
  return (
    normalizePathname(window.location.pathname) === '/settings' &&
    new URLSearchParams(window.location.search).get('tab') === 'mobile-access'
  );
}

async function prepareRevfloOffer(): Promise<true | null> {
  const { userId, refresh } = useRevfloNudgeStore.getState();
  if (!userId) return null;
  return (await refresh(userId))?.show ? true : null;
}

export default function RevfloNudgeHost() {
  const t = useTranslations('revfloNudge');
  const router = useRouter();
  const pathname = usePathname();
  const token = useAuthStore((s) => s.token);
  const userId = useAuthStore((s) => (s.user ? String(s.user.id) : null));
  const allowed = useAuthStore((s) => tenantCan(s.currentTenant, 'mobile-access.manage'));
  const activated = useRevfloNudgeStore((s) => s.eligibility?.activated === true);
  const refresh = useRevfloNudgeStore((s) => s.refresh);
  // Changes whenever pairing does, which is how a newly paired phone is noticed without a reload.
  const connectStatus = useConnectStore((s) => s.status);
  const offlineMode = useStoreHealthStore((s) => s.summary?.attention?.offlineMode);
  const enabled = Boolean(token && userId && allowed);

  useEffect(() => {
    if (!enabled || !userId) return;
    const { eligibility, userId: known } = useRevfloNudgeStore.getState();
    if (known === userId && eligibility?.activated) return; // permanent
    const run = () => void refresh(userId);
    run();
    window.addEventListener('focus', run);
    return () => window.removeEventListener('focus', run);
  }, [enabled, userId, pathname, connectStatus, offlineMode, refresh]);

  // Declared after the refresh above, so the store knows the user before the offer is prepared.
  const { offer, close, record, decline } = useProactiveOffer<true>({
    surface: 'revflo',
    apiPath: '/revflo-nudge',
    enabled,
    prepare: prepareRevfloOffer,
    isExtraBlocked: onMobileAccessTab,
  });

  useEffect(() => {
    if (activated) close();
  }, [activated, close]);

  useEffect(() => {
    window.addEventListener(REVFLO_SETUP_EVENT, close);
    return () => window.removeEventListener(REVFLO_SETUP_EVENT, close);
  }, [close]);

  const onLater = useCallback(() => {
    close();
    void record('snoozed');
  }, [close, record]);

  if (!offer || activated) return null;
  return (
    <NudgeCard
      id="revflo-nudge"
      icon={<Smartphone size={16} className="mt-0.5 shrink-0 text-brand" aria-hidden="true" />}
      title={t('title')}
      body={t('body')}
      closeLabel={t('closeAria')}
      primary={{
        label: t('setUp'),
        testId: 'revflo-nudge-setup',
        onClick: () => startRevfloSetup((href) => router.push(href)),
      }}
      laterLabel={t('later')}
      neverLabel={t('never')}
      onLater={onLater}
      onNever={() => void decline()}
    />
  );
}
