'use client';

/** "RevFlo" pill, shown until a phone has been paired. */

import { Smartphone } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { useAuthStore } from '@/store/auth';
import { useCartStore } from '@/store/cart';
import { useRevfloNudgeStore } from '@/store/revflo-nudge';
import { tenantCan } from '@/lib/permissions';
import { isNudgeHiddenRoute } from '@/lib/review-visibility';
import { startRevfloSetup } from '@/lib/revflo-setup';
import { cn } from '@/lib/utils';

const BRAND = 'RevFlo';

export function RevfloNudgeButton({ compact = false }: { compact?: boolean }) {
  const t = useTranslations('revfloNudge');
  const router = useRouter();
  const pathname = usePathname();
  const allowed = useAuthStore((s) => tenantCan(s.currentTenant, 'mobile-access.manage'));
  const cartHasItems = useCartStore((s) => s.items.length > 0);
  const offered = useRevfloNudgeStore((s) => s.eligibility?.buttonVisible === true);
  if (!offered || !allowed || cartHasItems || isNudgeHiddenRoute(pathname)) return null;

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      data-testid="revflo-nudge-button"
      onClick={() => startRevfloSetup((href) => router.push(href))}
      className={cn(
        'h-7 gap-1.5 rounded-full border-brand/40 px-2 text-brand hover:bg-brand/10 hover:text-brand',
        !compact && 'min-h-11 min-w-11', // touch floor on the mobile bar
      )}
      aria-label={t('buttonAria')}
    >
      <Smartphone size={13} aria-hidden="true" />
      {/* Icon only below xl in the title bar, so a long business name keeps its room. */}
      <span className={compact ? 'sr-only xl:not-sr-only' : 'hidden sm:inline'}>{BRAND}</span>
    </Button>
  );
}
