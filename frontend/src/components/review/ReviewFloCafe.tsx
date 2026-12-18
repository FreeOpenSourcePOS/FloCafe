'use client';

/** Always-visible "Leave a review" button. Quiet by design: no badge, no loop, no counter. */

import { useEffect, useRef, useState } from 'react';
import { Star } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import { Button } from '@/components/ui/button';
import { useAuthStore } from '@/store/auth';
import { useCartStore } from '@/store/cart';
import { tenantCan } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import { fetchIsDemoMode } from '@/lib/server-health';
import { isReviewSurfaceVisible } from '@/lib/review-visibility';
import { claimReviewNudge, REVIEW_NUDGE_EVENT } from '@/lib/review-nudge';
import {
  loadDistributionChannel,
  leaveReview,
  reviewDestinationFor,
  reviewStoreName,
} from '@/lib/review-client';
import { REVIEW_CHANNEL_POLICY, type DistributionChannel } from '../../../../shared/review-prompt';

function useReviewButtonState() {
  const currentTenant = useAuthStore((state) => state.currentTenant);
  const itemCount = useCartStore((state) => state.items.length);
  const pathname = usePathname();
  const [channel, setChannel] = useState<DistributionChannel | null>(null);
  const [demo, setDemo] = useState(true);

  useEffect(() => {
    let active = true;
    void loadDistributionChannel().then((value) => active && setChannel(value));
    fetchIsDemoMode()
      .then((value) => active && setDemo(value))
      .catch(() => undefined); // unreadable health keeps the button hidden
    return () => {
      active = false;
    };
  }, []);

  const visible =
    channel !== null &&
    isReviewSurfaceVisible({
      channelButton: REVIEW_CHANNEL_POLICY[channel].persistentButton,
      canManageSettings: Boolean(currentTenant && tenantCan(currentTenant, 'settings.manage')),
      cartItemCount: itemCount,
      pathname,
      demo,
    });
  return { visible, channel };
}

export function ReviewFloCafeButton({ compact = false }: { compact?: boolean }) {
  const { visible, channel } = useReviewButtonState();
  const t = useTranslations('reviewPrompt');
  const ref = useRef<HTMLButtonElement>(null);
  const [nudging, setNudging] = useState(false);

  useEffect(() => {
    if (!visible) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const play = () => {
      // Only the copy that is actually on screen may use up the once-per-session nudge.
      if (!ref.current || ref.current.getClientRects().length === 0) return;
      if (!claimReviewNudge()) return;
      setNudging(true);
      timer = setTimeout(() => setNudging(false), 1000);
    };
    window.addEventListener(REVIEW_NUDGE_EVENT, play);
    return () => {
      window.removeEventListener(REVIEW_NUDGE_EVENT, play);
      if (timer) clearTimeout(timer);
    };
  }, [visible]);

  if (!visible || !channel) return null;
  const destination = reviewDestinationFor(channel);
  const store = reviewStoreName(destination);

  const onClick = async () => {
    const result = await leaveReview();
    if (!result.ok) toast.error(t('openFailed', { store }));
  };

  return (
    <Button
      ref={ref}
      type="button"
      variant="outline"
      size="sm"
      data-tour="review-flo-cafe"
      data-testid="review-flo-cafe-button"
      onClick={() => void onClick()}
      className={cn(
        'h-7 gap-1.5 rounded-full border-amber-300/60 px-2 text-amber-600 hover:bg-amber-50 hover:text-amber-700 dark:text-amber-300 dark:hover:bg-amber-950/30',
        nudging && 'animate-review-nudge',
      )}
      aria-label={t('buttonAria', { store })}
    >
      <Star size={13} aria-hidden="true" />
      <span className={compact ? 'sr-only lg:not-sr-only' : 'hidden sm:inline'}>{t('button')}</span>
    </Button>
  );
}
