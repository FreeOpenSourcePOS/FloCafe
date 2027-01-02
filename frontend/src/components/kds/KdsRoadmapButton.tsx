'use client';

import { useState } from 'react';
import { Map as MapIcon } from 'lucide-react';
import type { AxiosInstance } from 'axios';
import { useTranslations } from 'use-intl';
import { RoadmapSheet } from '@/components/roadmap/RoadmapSheet';
import { SheetTrigger } from '@/components/ui/sheet';
import type { KdsUser } from '@/hooks/useKdsConnection';
import { tenantCan } from '@/lib/permissions';
import type { Tenant } from '@/lib/types';

/** A kitchen screen is shared, so a forgotten panel must get out of the way by itself. */
const IDLE_CLOSE_MS = 60_000;

export function KdsRoadmapButton({
  client,
  prefix,
  user,
}: {
  client: AxiosInstance;
  prefix: string;
  user: KdsUser;
}) {
  const t = useTranslations('roadmap');
  const [open, setOpen] = useState(false);

  return (
    <RoadmapSheet
      open={open}
      onOpenChange={setOpen}
      idleCloseMs={IDLE_CLOSE_MS}
      client={client}
      prefix={prefix}
      canManageCloud={tenantCan(user as unknown as Tenant, 'cloud.manage')}
      // The standalone display serves `/api` itself and has no settings page.
      offerSettings={prefix === ''}
    >
      <SheetTrigger asChild>
        <button
          type="button"
          data-testid="roadmap-button"
          className="min-w-11 min-h-11 p-2 hover:bg-muted rounded-lg text-slate-700 dark:text-slate-300 hover:text-foreground ms-1 flex items-center justify-center"
          title={t('title')}
          aria-label={t('title')}
        >
          <MapIcon size={20} aria-hidden="true" />
        </button>
      </SheetTrigger>
    </RoadmapSheet>
  );
}
