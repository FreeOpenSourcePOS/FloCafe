'use client';

/** UpdateBadge: subtle in-app indicator shown while an update awaits
 * download approval, is downloading, or awaits restart. */

import { Download, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useUpdateStatus } from '@/hooks/useUpdateStatus';
import { UpdateInstallGuardDialog } from '@/components/updates/UpdateInstallGuardDialog';
import { SupportFloCafeCard } from '@/components/support/SupportFloCafe';

export default function UpdateBadge() {
  const { updateStatus, appVersion, downloadUpdate, restartAndInstall } = useUpdateStatus();
  // #463: restart-to-install always goes through the PIN-guarded confirmation
  // dialog; the dropdown item only opens it and can never restart directly.
  const [guardOpen, setGuardOpen] = useState(false);
  const t = useTranslations('update');

  const status = updateStatus?.status;
  if (
    !status ||
    (status !== 'available' && status !== 'downloading' && status !== 'ready-to-install')
  ) {
    return null;
  }

  const isReady = status === 'ready-to-install';
  const isAvailable = status === 'available';

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className={`flex items-center gap-1.5 h-7 px-2 ${isReady ? 'text-brand border-brand/30' : 'text-gray-500 border-current/30'}`}
        >
          {isReady ? (
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-brand opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-brand" />
            </span>
          ) : (
            <Download size={12} />
          )}
          <span className="text-xs font-medium">
            {isReady
              ? t('readyBadge')
              : isAvailable
                ? t('availableTitle')
                : t('downloadingBadge', { percent: Math.round(updateStatus?.percent || 0) })}
          </span>
        </Button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="text-xs text-gray-500 dark:text-muted-foreground">
          {t('sectionLabel')}
        </DropdownMenuLabel>

        <div className="px-2 py-1.5 text-xs text-gray-500 dark:text-muted-foreground">
          {isReady ? (
            <p className="flex items-center gap-1.5 text-gray-700 dark:text-popover-foreground">
              <Sparkles size={13} className="text-brand" />
              {t('versionReady', { version: updateStatus?.version || '' })}
            </p>
          ) : isAvailable ? (
            <p className="text-gray-700 dark:text-popover-foreground">
              {t('versionAvailable', { version: updateStatus?.version || '' })}
            </p>
          ) : (
            <div>
              <p className="text-gray-700 dark:text-popover-foreground">
                {t('downloadingDetail', { version: updateStatus?.version || '' })}
              </p>
              <div className="w-full bg-muted rounded-full h-1.5 mt-2">
                <div
                  className="bg-brand h-1.5 rounded-full transition-all"
                  style={{ width: `${updateStatus?.percent || 0}%` }}
                />
              </div>
            </div>
          )}
          <p className="mt-1.5 text-gray-400 dark:text-muted-foreground">
            {t('currentVersion', { version: appVersion })}
          </p>
        </div>

        <div className="px-2 pb-1">
          <SupportFloCafeCard />
        </div>

        {isAvailable && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => void downloadUpdate()}
              className="text-sm cursor-pointer"
            >
              {t('downloadNow')}
            </DropdownMenuItem>
          </>
        )}

        {isReady && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => setGuardOpen(true)} className="text-sm cursor-pointer">
              {t('restartNow')}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>

      <UpdateInstallGuardDialog
        open={guardOpen}
        onCancel={() => setGuardOpen(false)}
        onRequestRestart={(pin) => restartAndInstall(pin)}
      />
    </DropdownMenu>
  );
}
