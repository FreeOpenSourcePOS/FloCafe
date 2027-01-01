'use client';

/** Decides when the review card appears; the shared offer hook owns timing and screen vetoes. */

import { useCallback, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import api from '@/lib/api';
import { useAuthStore } from '@/store/auth';
import { tenantCan } from '@/lib/permissions';
import { fetchIsDemoMode } from '@/lib/server-health';
import { requestReviewNudge } from '@/lib/review-nudge';
import {
  REVIEW_ACCEPTED_EVENT,
  REVIEW_MENU_EVENT,
  leaveReview,
  loadDistributionChannel,
  openReviewDestination,
  postReviewEvent,
  reviewStoreName,
} from '@/lib/review-client';
import { useProactiveOffer } from '@/components/nudge/useProactiveOffer';
import {
  REVIEW_CHANNEL_POLICY,
  isReviewDestinationId,
  type ReviewDestinationId,
  type ReviewVariant,
} from '../../../../shared/review-prompt';
import { ReviewPromptCard } from './ReviewPromptCard';

type Eligibility = {
  decision: { show: boolean; variant?: ReviewVariant };
  destination: string;
  orders: number;
  days: number;
};

type Offer = {
  variant: ReviewVariant;
  destination: ReviewDestinationId;
  orders: number;
  days: number;
};

async function prepareReviewOffer(): Promise<Offer | null> {
  const channel = await loadDistributionChannel();
  if (!channel || !REVIEW_CHANNEL_POLICY[channel].proactive) return null;
  if (await fetchIsDemoMode().catch(() => true)) return null;
  const { data } = await api.get<Eligibility>('/review-prompt/eligibility');
  if (!data?.decision?.show || !data.decision.variant) return null;
  if (!isReviewDestinationId(data.destination)) return null;
  return {
    variant: data.decision.variant,
    destination: data.destination,
    orders: data.orders,
    days: data.days,
  };
}

export default function ReviewPromptHost() {
  const t = useTranslations('reviewPrompt');
  const router = useRouter();
  const token = useAuthStore((s) => s.token);
  const canManage = useAuthStore((s) => tenantCan(s.currentTenant, 'settings.manage'));
  const canSupport = useAuthStore((s) => tenantCan(s.currentTenant, 'support.use'));
  const { offer, close, decline } = useProactiveOffer<Offer>({
    surface: 'review',
    apiPath: '/review-prompt',
    enabled: Boolean(token && canManage),
    prepare: prepareReviewOffer,
  });

  useEffect(() => {
    if (!token || !canManage) return;
    const open = async () => {
      if (await fetchIsDemoMode().catch(() => true)) return;
      const result = await leaveReview();
      if (!result.ok && result.store) toast.error(t('openFailed', { store: result.store }));
    };
    const listener = () => void open();
    window.addEventListener(REVIEW_MENU_EVENT, listener);
    return () => window.removeEventListener(REVIEW_MENU_EVENT, listener);
  }, [token, canManage, t]);

  useEffect(() => {
    window.addEventListener(REVIEW_ACCEPTED_EVENT, close);
    return () => window.removeEventListener(REVIEW_ACCEPTED_EVENT, close);
  }, [close]);

  const findLater = useCallback(() => {
    toast(t('findLater'));
    requestReviewNudge();
  }, [t]);

  const onLater = useCallback(() => {
    close();
    void postReviewEvent('snoozed');
    findLater();
  }, [close, findLater]);

  const onNever = useCallback(async () => {
    if (await decline()) findLater();
  }, [decline, findLater]);

  if (!offer) return null;
  const store = reviewStoreName(offer.destination);

  return (
    <ReviewPromptCard
      {...offer}
      canContactSupport={canSupport}
      onLater={onLater}
      onNever={() => void onNever()}
      onTellUs={() => router.push('/support')}
      onWrite={() => {
        void openReviewDestination(offer.destination).then((opened) => {
          if (!opened) {
            toast.error(t('openFailed', { store }));
            return;
          }
          close();
          toast.success(t('thanks'));
          void postReviewEvent('accepted'); // best effort; the card is already gone
        });
      }}
    />
  );
}
