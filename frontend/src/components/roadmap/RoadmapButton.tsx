'use client';

import { useState } from 'react';
import { Map as MapIcon } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { isNudgeHiddenRoute } from '@/lib/review-visibility';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import { RoadmapPanel } from './RoadmapPanel';

function RoadmapSheet({ compact }: { compact: boolean }) {
  const t = useTranslations('roadmap');
  const [open, setOpen] = useState(false);

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <SheetTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              data-testid="roadmap-button"
              className={cn(
                'rounded-full text-muted-foreground',
                // Touch floor on the mobile bar; the negative margin keeps the bar from growing.
                compact ? 'size-7' : '-my-1.5 size-11',
              )}
              aria-label={t('title')}
            >
              <MapIcon size={16} aria-hidden="true" />
            </Button>
          </SheetTrigger>
        </TooltipTrigger>
        <TooltipContent>{t('title')}</TooltipContent>
      </Tooltip>
      <SheetContent
        data-testid="roadmap-panel"
        className="w-full gap-0 sm:max-w-md"
        showCloseButton={false}
        aria-describedby={undefined}
        tabIndex={-1}
        // Focus the panel itself: no phone keyboard pops up and a stray scan presses nothing.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
      >
        <RoadmapPanel onClose={() => setOpen(false)} />
      </SheetContent>
    </Sheet>
  );
}

export function RoadmapButton({ compact = false }: { compact?: boolean }) {
  const pathname = usePathname();
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const tenantId = useAuthStore((s) => s.currentTenant?.id ?? null);
  if (userId === null || isNudgeHiddenRoute(pathname)) return null;
  // Keyed so another person never sees the previous one's votes.
  return <RoadmapSheet key={`${tenantId}:${userId}`} compact={compact} />;
}
