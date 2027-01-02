'use client';

import { useRef, useState } from 'react';
import type { AxiosInstance } from 'axios';
import { EllipsisVertical, KeyRound, Map as MapIcon } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { RoadmapSheet } from '@/components/roadmap/RoadmapSheet';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

/** The Server App's header menu; its phone header has no room for more buttons. */
export function ServerAppMenu({
  client,
  canManageCloud,
  credentialsDisabled,
  onChangeCredentials,
}: {
  client: AxiosInstance;
  canManageCloud: boolean;
  credentialsDisabled: boolean;
  onChangeCredentials: () => void;
}) {
  const t = useTranslations('roadmap');
  const tAuth = useTranslations('auth');
  const tCommon = useTranslations('common');
  const [roadmapOpen, setRoadmapOpen] = useState(false);
  const openingDialog = useRef(false);

  const openDialog = (open: () => void) => {
    openingDialog.current = true;
    open();
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-testid="server-app-menu-button"
            aria-label={tCommon('menu')}
            title={tCommon('menu')}
            className="flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-border p-2 text-muted-foreground"
          >
            <EllipsisVertical size={17} />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(event) => {
            // Focus belongs to the dialog being opened, not back on the menu button.
            if (openingDialog.current) event.preventDefault();
            openingDialog.current = false;
          }}
        >
          <DropdownMenuItem
            data-testid="server-app-roadmap-item"
            className="min-h-11"
            onSelect={() => openDialog(() => setRoadmapOpen(true))}
          >
            <MapIcon aria-hidden="true" />
            {t('title')}
          </DropdownMenuItem>
          <DropdownMenuItem
            data-testid="server-app-change-credentials-button"
            className="min-h-11"
            disabled={credentialsDisabled}
            onSelect={() => openDialog(onChangeCredentials)}
          >
            <KeyRound aria-hidden="true" />
            {tAuth('changePasswordAndPin')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <RoadmapSheet
        open={roadmapOpen}
        onOpenChange={setRoadmapOpen}
        client={client}
        prefix="/api"
        canManageCloud={canManageCloud}
        offerSettings={false}
        swallowKeys={false}
      />
    </>
  );
}
