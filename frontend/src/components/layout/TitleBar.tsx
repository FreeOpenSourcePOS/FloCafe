'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { usePathname } from 'next/navigation';
import { Bot } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { useAuthStore } from '@/store/auth';
import { tenantCan } from '@/lib/permissions';
import { normalizePathname } from '@/lib/utils';
import { SidebarTrigger } from '@/components/ui/sidebar';
import ApplicationMenuRow from './ApplicationMenuRow';
import UpdateBadge from './UpdateBadge';
import { SupportFloCafeButton } from '@/components/support/SupportFloCafe';
import { ReviewFloCafeButton } from '@/components/review/ReviewFloCafe';
import { RevfloNudgeButton } from '@/components/revflo/RevfloNudgeButton';
import { RoadmapButton } from '@/components/roadmap/RoadmapButton';
import { useDesktopTitleBarSync } from './titlebar-sync';

const subscribeToElectronCapability = () => () => {};
const getElectronCapability = () =>
  typeof window !== 'undefined' && Boolean(window.electronAPI?.getStatus);
const getServerElectronCapability = () => false;

export default function TitleBar() {
  const pathname = normalizePathname(usePathname());
  const { currentTenant } = useAuthStore();
  const tCommon = useTranslations('common');
  const tNav = useTranslations('nav');
  const isElectron = useSyncExternalStore(
    subscribeToElectronCapability,
    getElectronCapability,
    getServerElectronCapability,
  );

  useDesktopTitleBarSync(isElectron);

  useEffect(() => {
    const handleFocus = () => {
      document.documentElement.dataset.floWindowFocused = 'true';
    };
    const handleBlur = () => {
      document.documentElement.dataset.floWindowFocused = 'false';
    };
    document.documentElement.dataset.floWindowFocused =
      typeof document !== 'undefined' && document.hasFocus() ? 'true' : 'false';
    window.addEventListener('focus', handleFocus);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('blur', handleBlur);
      delete document.documentElement.dataset.floWindowFocused;
    };
  }, []);

  if (!isElectron) return null;

  const businessName = currentTenant?.business_name || tCommon('brandName');

  return (
    <header
      data-testid="desktop-title-bar"
      className="flo-title-bar flex shrink-0"
      aria-label={businessName}
    >
      <div className="flo-title-bar__safe-area pointer-events-none flex w-full items-center justify-between">
        {/* Leading edge: Sidebar toggle button (placed after traffic lights on macOS, top-left on Windows/Linux) */}
        <div className="flo-title-bar__interactive pointer-events-auto flex items-center translate-y-[1.5px]">
          <SidebarTrigger
            aria-label={tNav('toggleSidebar')}
            className="size-7 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent/60 transition-colors"
          />
        </div>

        {/* Windows/Linux: the frameless window has no native menu bar, so the
            top-level application menu is restored here (macOS keeps the native one). */}
        <ApplicationMenuRow />

        {/* Trailing edge: Update badge */}
        <div className="flo-title-bar__interactive pointer-events-auto ms-auto flex items-center gap-1">
          {pathname !== '/kds' && tenantCan(currentTenant, 'ai.use') && (
            <button
              type="button"
              className="me-1 rounded p-1 text-muted-foreground hover:bg-accent"
              aria-label={tCommon('aiAssistant')}
              onClick={() => window.dispatchEvent(new Event('flo:open-ai-assistant'))}
            >
              <Bot size={16} />
            </button>
          )}
          <RevfloNudgeButton compact />
          <ReviewFloCafeButton compact />
          <SupportFloCafeButton compact />
          <RoadmapButton compact />
          <UpdateBadge />
        </div>
      </div>

      {/* Centered business name */}
      <div className="flo-title-bar__identity pointer-events-none">
        <span
          className="truncate text-xs font-semibold leading-tight text-foreground max-w-full"
          title={businessName}
        >
          {businessName}
        </span>
      </div>
    </header>
  );
}
