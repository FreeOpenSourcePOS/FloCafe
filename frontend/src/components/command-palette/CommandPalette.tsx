'use client';

import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { usePathname, useRouter } from 'next/navigation';
import {
  Bot,
  Boxes,
  ChefHat,
  ClipboardList,
  Clock,
  CornerDownLeft,
  Grid3X3,
  HelpCircle,
  LayoutDashboard,
  LifeBuoy,
  Lock,
  LockOpen,
  MessageCircle,
  Monitor,
  Moon,
  Package,
  Printer,
  Receipt,
  ScrollText,
  Search,
  Settings,
  ShoppingCart,
  Sun,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useThemeModeToggle } from '@/hooks/useThemeModeToggle';
import api from '@/lib/api';
import { isDemoMode, subscribeDemoMode } from '@/lib/demo';
import { getServerDemoMode } from '@/lib/onboarding';
import { printerService } from '@/lib/printer/PrinterService';
import { startTour } from '@/lib/tour/engine';
import { tourForRoute } from '@/lib/tour/tours';
import { cn, normalizePathname } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import { usePosSettingsStore } from '@/store/pos-settings';
import { searchCommandPalette } from './catalog';
import {
  COMMAND_PALETTE_CMD_K_EVENT,
  captureFocusTarget,
  formatCommandPaletteShortcutBadge,
  matchCommandPaletteShortcut,
  resolveCommandPaletteActionError,
  resolveOpenPaletteKeyDisposition,
  resolveShortcutContext,
  restoreFocusTarget,
  shouldPreventContainedKeyDefault,
  type FocusableElementLike,
} from './shortcuts';
import type {
  CommandPaletteCategory,
  CommandPaletteIconName,
  CommandPaletteItem,
  CommandPaletteItemKind,
} from './types';

interface PrinterActionResponse {
  webusb?: boolean;
  bytes?: number[];
  printerName?: string;
}

const subscribeNoop = () => () => {};
const getElectronCap = () =>
  typeof window !== 'undefined' && Boolean(window.electronAPI?.openKdsWindow);
const getServerFalse = () => false;
const getIsMacPlatform = () =>
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

function subscribeSystemColorScheme(onStoreChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {};
  }
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  media.addEventListener('change', onStoreChange);
  return () => media.removeEventListener('change', onStoreChange);
}

function getSystemPrefersDark(): boolean {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  return typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
}

function buildSessionKey(
  tenantId: number | string | null | undefined,
  userId: number | string | null | undefined,
): string {
  return `${tenantId ?? 'none'}:${userId ?? 'none'}`;
}

function getLivePathname(fallback: string): string {
  return typeof window !== 'undefined' ? normalizePathname(window.location.pathname) : fallback;
}

async function printWebUsbAction(response: PrinterActionResponse): Promise<void> {
  if (!response.webusb) return;
  if (!Array.isArray(response.bytes) || !response.printerName) {
    throw new Error('WebUSB printer action is missing its configured printer.');
  }
  await printerService.printToConfiguredDevice(
    Uint8Array.from(response.bytes),
    response.printerName,
  );
}

const CATEGORY_ORDER: readonly CommandPaletteCategory[] = ['all', 'pages', 'settings', 'actions'];

function ItemIcon({
  name,
  isDarkTheme,
  className,
}: {
  name: CommandPaletteIconName;
  isDarkTheme: boolean;
  className?: string;
}) {
  const iconProps = { className: cn('size-4 shrink-0', className), 'aria-hidden': true as const };
  switch (name) {
    case 'pos':
      return <ShoppingCart {...iconProps} />;
    case 'dashboard':
      return <LayoutDashboard {...iconProps} />;
    case 'channel-orders':
      return <ScrollText {...iconProps} />;
    case 'orders':
      return <ClipboardList {...iconProps} />;
    case 'whatsapp':
      return <MessageCircle {...iconProps} />;
    case 'products':
      return <Package {...iconProps} />;
    case 'inventory':
      return <Boxes {...iconProps} />;
    case 'expenses':
      return <Receipt {...iconProps} />;
    case 'tables':
      return <Grid3X3 {...iconProps} />;
    case 'kds':
      return <ChefHat {...iconProps} />;
    case 'customers':
      return <Users {...iconProps} />;
    case 'staff':
      return <UserCog {...iconProps} />;
    case 'audit':
      return <ScrollText {...iconProps} />;
    case 'support':
      return <LifeBuoy {...iconProps} />;
    case 'settings':
      return <Settings {...iconProps} />;
    case 'printer':
      return <Printer {...iconProps} />;
    case 'cash-drawer':
      return <LockOpen {...iconProps} />;
    case 'theme':
      return isDarkTheme ? <Sun {...iconProps} /> : <Moon {...iconProps} />;
    case 'lock':
      return <Lock {...iconProps} />;
    case 'ai':
      return <Bot {...iconProps} />;
    case 'tour':
      return <HelpCircle {...iconProps} />;
    case 'shift':
      return <Clock {...iconProps} />;
    case 'kds-window':
      return <Monitor {...iconProps} />;
  }
}

export default function CommandPalette() {
  const router = useRouter();
  const pathname = normalizePathname(usePathname());
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const user = useAuthStore((s) => s.user);
  const lock = useAuthStore((s) => s.lock);
  const tablesRequired = usePosSettingsStore((s) => s.tablesRequired);
  const kdsEnabled = usePosSettingsStore((s) => s.kdsEnabled);
  const whatsappEnabled = usePosSettingsStore((s) => s.whatsappEnabled);
  const demoMode = useSyncExternalStore(subscribeDemoMode, isDemoMode, getServerDemoMode);
  const isElectron = useSyncExternalStore(subscribeNoop, getElectronCap, getServerFalse);
  const isMac = useSyncExternalStore(subscribeNoop, getIsMacPlatform, getServerFalse);
  const systemPrefersDark = useSyncExternalStore(
    subscribeSystemColorScheme,
    getSystemPrefersDark,
    getServerFalse,
  );
  const { mode: themeMode, save: saveThemeMode } = useThemeModeToggle();

  const tPalette = useTranslations('commandPalette');
  const tNav = useTranslations('nav');
  const tSettings = useTranslations('settings');
  const tPos = useTranslations('pos');
  const tTour = useTranslations('tour');
  const tCommon = useTranslations('common');
  const tCustomerDisplay = useTranslations('customerDisplay');
  const tSecureNetwork = useTranslations('secureNetwork');
  const tConnect = useTranslations('connect');
  const tTax = useTranslations('tax');
  const tQrMenu = useTranslations('qrMenu');
  const tUpdate = useTranslations('update');
  const tAnalytics = useTranslations('productAnalytics');
  const tAi = useTranslations('ai');
  const tOnboarding = useTranslations('onboarding');

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<CommandPaletteCategory>('all');
  const [selectedIndex, setSelectedIndex] = useState(0);

  const isAuthenticated = Boolean(currentTenant);
  const sessionKey = buildSessionKey(currentTenant?.id, user?.id);
  const [syncedSessionKey, setSyncedSessionKey] = useState(sessionKey);
  if (sessionKey !== syncedSessionKey) {
    setSyncedSessionKey(sessionKey);
    if (open) {
      setOpen(false);
      setQuery('');
      setCategory('all');
      setSelectedIndex(0);
    }
  }

  const [syncedPathname, setSyncedPathname] = useState(pathname);
  if (pathname !== syncedPathname) {
    setSyncedPathname(pathname);
    if (open) {
      setOpen(false);
      setQuery('');
      setCategory('all');
      setSelectedIndex(0);
    }
  }

  const inputRef = useRef<HTMLInputElement | null>(null);
  const listboxRef = useRef<HTMLDivElement | null>(null);
  const chipRefs = useRef<Record<CommandPaletteCategory, HTMLButtonElement | null>>({
    all: null,
    pages: null,
    settings: null,
    actions: null,
  });
  const previousFocusRef = useRef<FocusableElementLike | null>(null);
  const shouldRestoreFocusRef = useRef(true);
  const openedPathnameRef = useRef<string | null>(null);
  const openedSessionKeyRef = useRef<string | null>(null);
  const latestPathnameRef = useRef(pathname);
  const actionInFlightRef = useRef(false);
  const pendingPostCloseActionRef = useRef<(() => void) | null>(null);
  const postCloseTimerRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    latestPathnameRef.current = pathname;
  }, [pathname]);

  useEffect(() => {
    return () => {
      pendingPostCloseActionRef.current = null;
      if (postCloseTimerRef.current !== null) {
        window.clearTimeout(postCloseTimerRef.current);
        postCloseTimerRef.current = null;
      }
    };
  }, []);

  const inputId = useId();
  const listboxId = useId();

  const closePalette = useCallback((restoreFocus: boolean) => {
    shouldRestoreFocusRef.current = restoreFocus;
    setOpen(false);
  }, []);

  const schedulePostCloseAction = useCallback(
    (action: () => void) => {
      pendingPostCloseActionRef.current = action;
      closePalette(false);
    },
    [closePalette],
  );

  const openPalette = useCallback(() => {
    const liveAuth = useAuthStore.getState();
    previousFocusRef.current = captureFocusTarget(
      typeof document !== 'undefined' ? document : null,
    );
    openedPathnameRef.current = getLivePathname(latestPathnameRef.current);
    openedSessionKeyRef.current = buildSessionKey(liveAuth.currentTenant?.id, liveAuth.user?.id);
    pendingPostCloseActionRef.current = null;
    shouldRestoreFocusRef.current = true;
    setQuery('');
    setCategory('all');
    setSelectedIndex(0);
    setOpen(true);
  }, []);

  useEffect(() => {
    if (!isAuthenticated) return;

    const handleDesktopCmdK = () => {
      const ctx = resolveShortcutContext(
        pathname,
        open,
        typeof document !== 'undefined' ? document : null,
      );
      const match = matchCommandPaletteShortcut({ key: 'k', metaKey: true }, ctx);
      if (!match) return;
      if (open) {
        closePalette(true);
      } else {
        openPalette();
      }
    };

    window.addEventListener(COMMAND_PALETTE_CMD_K_EVENT, handleDesktopCmdK);
    return () => window.removeEventListener(COMMAND_PALETTE_CMD_K_EVENT, handleDesktopCmdK);
  }, [isAuthenticated, pathname, open, openPalette, closePalette]);

  useEffect(() => {
    if (!isAuthenticated) return;

    if (open) {
      const handleOpenKeyDown = (event: KeyboardEvent) => {
        const ctx = resolveShortcutContext(
          pathname,
          true,
          typeof document !== 'undefined' ? document : null,
        );
        const disposition = resolveOpenPaletteKeyDisposition(event, ctx);
        if (disposition === 'passthrough') return;

        if (disposition === 'close') {
          event.preventDefault();
          event.stopPropagation();
          closePalette(true);
          return;
        }

        if (shouldPreventContainedKeyDefault(event)) {
          event.preventDefault();
        }
        event.stopPropagation();
      };

      document.addEventListener('keydown', handleOpenKeyDown);
      return () => document.removeEventListener('keydown', handleOpenKeyDown);
    }

    const handleClosedKeyDown = (event: KeyboardEvent) => {
      const ctx = resolveShortcutContext(
        pathname,
        false,
        typeof document !== 'undefined' ? document : null,
      );
      const match = matchCommandPaletteShortcut(event, ctx);
      if (!match) return;

      event.preventDefault();
      event.stopPropagation();
      openPalette();
    };

    window.addEventListener('keydown', handleClosedKeyDown);
    return () => window.removeEventListener('keydown', handleClosedKeyDown);
  }, [isAuthenticated, pathname, open, openPalette, closePalette]);

  const translators = useMemo(
    () => ({
      commandPalette: tPalette,
      nav: tNav,
      settings: tSettings,
      pos: tPos,
      tour: tTour,
      common: tCommon,
      settingsMap: {
        settings: tSettings,
        pos: tPos,
        customerDisplay: tCustomerDisplay,
        secureNetwork: tSecureNetwork,
        connect: tConnect,
        tax: tTax,
        qrMenu: tQrMenu,
        update: tUpdate,
        productAnalytics: tAnalytics,
        ai: tAi,
        onboarding: tOnboarding,
      },
    }),
    [
      tPalette,
      tNav,
      tSettings,
      tPos,
      tTour,
      tCommon,
      tCustomerDisplay,
      tSecureNetwork,
      tConnect,
      tTax,
      tQrMenu,
      tUpdate,
      tAnalytics,
      tAi,
      tOnboarding,
    ],
  );

  const searchOutput = useMemo(() => {
    if (!open) {
      return { items: [], counts: { all: 0, pages: 0, settings: 0, actions: 0 } };
    }
    return searchCommandPalette(
      query,
      category,
      {
        tenant: currentTenant,
        pathname,
        tablesRequired,
        kdsEnabled,
        whatsappEnabled,
        demoMode,
        isElectron,
      },
      translators,
    );
  }, [
    open,
    query,
    category,
    currentTenant,
    pathname,
    tablesRequired,
    kdsEnabled,
    whatsappEnabled,
    demoMode,
    isElectron,
    translators,
  ]);

  const { items, counts } = searchOutput;
  const activeIndex = items.length > 0 ? Math.min(selectedIndex, items.length - 1) : -1;
  const activeItem = activeIndex >= 0 ? items[activeIndex] : null;
  const activeOptionId = activeItem ? `${listboxId}-option-${activeItem.id}` : undefined;

  useEffect(() => {
    if (!open || !activeOptionId) return;
    const listbox = listboxRef.current;
    const option = typeof document !== 'undefined' ? document.getElementById(activeOptionId) : null;
    if (!listbox || !option || !listbox.contains(option)) return;
    const listboxRect = listbox.getBoundingClientRect();
    const optionRect = option.getBoundingClientRect();
    if (optionRect.bottom > listboxRect.bottom) {
      listbox.scrollTop += optionRect.bottom - listboxRect.bottom;
    } else if (optionRect.top < listboxRect.top) {
      listbox.scrollTop -= listboxRect.top - optionRect.top;
    }
  }, [open, activeOptionId]);

  const isDarkTheme = themeMode === 'dark' || (themeMode === 'system' && systemPrefersDark);

  const executeItem = useCallback(
    async (item: CommandPaletteItem) => {
      if (item.href) {
        closePalette(false);
        router.push(item.href);
        return;
      }

      if (!item.actionId) return;

      switch (item.actionId) {
        case 'toggle-theme': {
          const liveEffectiveDark =
            themeMode === 'dark' || (themeMode === 'system' && getSystemPrefersDark());
          const nextMode = liveEffectiveDark ? 'light' : 'dark';
          closePalette(true);
          await saveThemeMode(nextMode);
          return;
        }
        case 'lock-terminal': {
          schedulePostCloseAction(() => {
            void lock();
          });
          return;
        }
        case 'open-ai-assistant': {
          schedulePostCloseAction(() => {
            window.dispatchEvent(new Event('flo:open-ai-assistant'));
          });
          return;
        }
        case 'start-page-tour': {
          const tour = tourForRoute(pathname);
          if (tour) {
            schedulePostCloseAction(() => startTour(tour.id));
          } else {
            closePalette(false);
          }
          return;
        }
        case 'open-day-close': {
          closePalette(false);
          router.push('/dashboard?action=cash-close');
          return;
        }
        case 'open-kds-window': {
          closePalette(true);
          try {
            const result = await window.electronAPI?.openKdsWindow?.();
            if (result && typeof result === 'object' && 'error' in result && result.error) {
              toast.error(
                resolveCommandPaletteActionError(result.error, tCommon('somethingWrong')),
              );
            }
          } catch {
            toast.error(tCommon('somethingWrong'));
          }
          return;
        }
        case 'test-print': {
          if (actionInFlightRef.current) return;
          actionInFlightRef.current = true;
          closePalette(true);
          try {
            const res = await api.post<PrinterActionResponse>('/printers/test-active');
            await printWebUsbAction(res.data);
            toast.success(tSettings('testPrintSent'));
          } catch (err: unknown) {
            toast.error(resolveCommandPaletteActionError(err, tSettings('testPrintFailed')));
          } finally {
            actionInFlightRef.current = false;
          }
          return;
        }
        case 'kick-drawer': {
          if (actionInFlightRef.current) return;
          actionInFlightRef.current = true;
          closePalette(true);
          try {
            const res = await api.post<PrinterActionResponse>('/printers/kick-drawer');
            await printWebUsbAction(res.data);
            toast.success(tSettings('cashDrawerPulseSent'));
          } catch (err: unknown) {
            toast.error(
              resolveCommandPaletteActionError(err, tSettings('cashDrawerPulseFailed'), {
                open_cash_shift_required: tPos('validationShiftRequiredGuidance'),
              }),
            );
          } finally {
            actionInFlightRef.current = false;
          }
          return;
        }
      }
    },
    [
      closePalette,
      lock,
      pathname,
      router,
      saveThemeMode,
      schedulePostCloseAction,
      tCommon,
      tPos,
      tSettings,
      themeMode,
    ],
  );

  const moveSelection = useCallback(
    (delta: number) => {
      if (items.length === 0) return;
      setSelectedIndex((prev) => {
        const clamped = Math.min(prev, items.length - 1);
        return (clamped + delta + items.length) % items.length;
      });
    },
    [items.length],
  );

  const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveSelection(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveSelection(-1);
    } else if (event.key === 'Enter' && activeItem) {
      event.preventDefault();
      void executeItem(activeItem);
    }
  };

  const handleChipKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    chip: CommandPaletteCategory,
  ) => {
    const idx = CATEGORY_ORDER.indexOf(chip);
    const isRtl =
      typeof document !== 'undefined' && document.documentElement.dir.toLowerCase() === 'rtl';

    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const forward = isRtl ? event.key === 'ArrowLeft' : event.key === 'ArrowRight';
      const nextIdx = (idx + (forward ? 1 : -1) + CATEGORY_ORDER.length) % CATEGORY_ORDER.length;
      const nextChip = CATEGORY_ORDER[nextIdx];
      chipRefs.current[nextChip]?.focus();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      inputRef.current?.focus();
      moveSelection(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      inputRef.current?.focus();
      moveSelection(-1);
    }
  };

  const categoryLabels: Record<CommandPaletteCategory, string> = {
    all: tPalette('filterAll'),
    pages: tPalette('filterPages'),
    settings: tPalette('filterSettings'),
    actions: tPalette('filterActions'),
  };

  const badgeLabels: Record<CommandPaletteItemKind, string> = {
    pages: tPalette('badgePage'),
    settings: tPalette('badgeSetting'),
    actions: tPalette('badgeAction'),
  };

  const sectionLabels: Record<CommandPaletteItemKind, string> = {
    pages: tPalette('filterPages'),
    settings: tPalette('filterSettings'),
    actions: tPalette('filterActions'),
  };

  const showSectionHeaders = category === 'all' && query.trim().length === 0;
  const hasSettingsSearchInput =
    open &&
    pathname === '/settings' &&
    Boolean(
      resolveShortcutContext(pathname, true, typeof document !== 'undefined' ? document : null)
        .hasSettingsSearchInput,
    );
  const shortcutBadge = formatCommandPaletteShortcutBadge(pathname, isMac, hasSettingsSearchInput);

  if (!isAuthenticated) {
    return null;
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          closePalette(shouldRestoreFocusRef.current);
        }
      }}
    >
      <DialogContent
        data-testid="command-palette-dialog"
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          inputRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target = previousFocusRef.current;
          const openedPath = openedPathnameRef.current;
          const openedSession = openedSessionKeyRef.current;
          const pendingAction = pendingPostCloseActionRef.current;
          previousFocusRef.current = null;
          openedPathnameRef.current = null;
          openedSessionKeyRef.current = null;
          pendingPostCloseActionRef.current = null;

          const liveAuth = useAuthStore.getState();
          const currentSession = buildSessionKey(liveAuth.currentTenant?.id, liveAuth.user?.id);
          const currentPath = getLivePathname(latestPathnameRef.current);

          if (pendingAction) {
            if (openedPath === currentPath && openedSession === currentSession) {
              if (postCloseTimerRef.current !== null) {
                window.clearTimeout(postCloseTimerRef.current);
              }
              postCloseTimerRef.current = window.setTimeout(() => {
                postCloseTimerRef.current = null;
                pendingAction();
              }, 0);
            }
            return;
          }

          if (
            shouldRestoreFocusRef.current &&
            openedPath === currentPath &&
            openedSession === currentSession
          ) {
            restoreFocusTarget(target);
          }
        }}
        onEscapeKeyDown={(event) => {
          shouldRestoreFocusRef.current = true;
          event.stopPropagation();
        }}
        onPointerDownOutside={() => {
          shouldRestoreFocusRef.current = true;
        }}
        className="top-[12vh] translate-y-0 sm:max-w-[620px] gap-0 overflow-hidden rounded-xl border-border bg-popover p-0 text-popover-foreground shadow-2xl duration-100"
      >
        <DialogTitle className="sr-only">{tPalette('dialogTitle')}</DialogTitle>
        <DialogDescription className="sr-only">{tPalette('dialogDescription')}</DialogDescription>

        {/* Search Input Header */}
        <div className="flex items-center gap-3 border-b border-border px-4 py-3">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <label htmlFor={inputId} className="sr-only">
            {tPalette('searchLabel')}
          </label>
          <input
            ref={inputRef}
            id={inputId}
            data-testid="command-palette-input"
            type="text"
            role="combobox"
            aria-expanded={items.length > 0}
            aria-autocomplete="list"
            aria-controls={items.length > 0 ? listboxId : undefined}
            aria-activedescendant={activeOptionId}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={handleInputKeyDown}
            placeholder={tPalette('searchPlaceholder')}
            autoComplete="off"
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground outline-none"
          />
          {query.length > 0 && (
            <button
              type="button"
              data-testid="command-palette-clear"
              onClick={() => {
                setQuery('');
                setSelectedIndex(0);
                inputRef.current?.focus();
              }}
              aria-label={tPalette('clearSearch')}
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            data-testid="command-palette-close"
            onClick={() => closePalette(true)}
            aria-label={tCommon('close')}
            className="ltr-island inline-flex h-7 shrink-0 items-center rounded-md border border-border bg-muted/60 px-2 font-mono text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            Esc
          </button>
        </div>

        {/* Category Filter Chips */}
        <div
          role="group"
          aria-label={tPalette('filterGroupLabel')}
          className="flex items-center gap-1.5 overflow-x-auto border-b border-border/70 bg-muted/30 px-4 py-2.5"
        >
          {CATEGORY_ORDER.map((chip) => {
            const isSelected = category === chip;
            const chipCount = counts[chip];
            return (
              <button
                key={chip}
                ref={(node) => {
                  chipRefs.current[chip] = node;
                }}
                type="button"
                data-testid={`command-palette-chip-${chip}`}
                aria-pressed={isSelected}
                onClick={() => {
                  setCategory(chip);
                  setSelectedIndex(0);
                }}
                onKeyDown={(event) => handleChipKeyDown(event, chip)}
                className={cn(
                  'inline-flex min-h-7 shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                  isSelected
                    ? 'bg-primary text-primary-foreground shadow-xs'
                    : 'border border-border/80 bg-background/80 text-muted-foreground hover:bg-accent hover:text-accent-foreground',
                )}
              >
                <span>{categoryLabels[chip]}</span>
                <span
                  className={cn(
                    'rounded-full px-1.5 py-0.5 text-[10px] leading-none tabular-nums',
                    isSelected
                      ? 'bg-primary-foreground/15 text-primary-foreground'
                      : 'bg-muted text-muted-foreground',
                  )}
                >
                  {chipCount}
                </span>
              </button>
            );
          })}
        </div>

        {/* Results Listbox */}
        {items.length === 0 ? (
          <div className="max-h-[min(56vh,400px)] overflow-y-auto overscroll-contain p-2">
            <div
              data-testid="command-palette-empty"
              className="flex flex-col items-center justify-center gap-1.5 px-4 py-10 text-center"
            >
              <Search className="size-6 text-muted-foreground/60" aria-hidden="true" />
              <p className="text-sm font-medium text-foreground">{tPalette('emptyTitle')}</p>
              <p className="text-xs text-muted-foreground">{tPalette('emptyHint')}</p>
            </div>
          </div>
        ) : (
          <div
            ref={listboxRef}
            id={listboxId}
            role="listbox"
            aria-label={tPalette('resultsLabel')}
            data-testid="command-palette-listbox"
            className="max-h-[min(56vh,400px)] overflow-y-auto overscroll-contain p-2"
          >
            {(() => {
              const renderOption = (item: CommandPaletteItem, index: number) => {
                const isSelected = index === activeIndex;
                const optionId = `${listboxId}-option-${item.id}`;
                return (
                  <div
                    key={item.id}
                    id={optionId}
                    role="option"
                    aria-selected={isSelected}
                    data-testid={`command-palette-item-${item.id}`}
                    data-active={isSelected ? 'true' : 'false'}
                    onPointerMove={() => {
                      if (selectedIndex !== index) {
                        setSelectedIndex(index);
                      }
                    }}
                    onClick={() => void executeItem(item)}
                    className={cn(
                      'flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 text-start transition-colors',
                      isSelected
                        ? 'bg-selected-row text-foreground ring-1 ring-inset ring-brand/25 dark:ring-indigo-400/30'
                        : 'text-foreground hover:bg-accent/60',
                    )}
                  >
                    <span
                      className={cn(
                        'flex size-8 shrink-0 items-center justify-center rounded-lg border transition-colors',
                        isSelected
                          ? 'border-border bg-background text-foreground shadow-2xs'
                          : 'border-border/60 bg-muted/60 text-muted-foreground',
                      )}
                    >
                      <ItemIcon name={item.icon} isDarkTheme={isDarkTheme} />
                    </span>

                    <div className="min-w-0 flex-1 text-start">
                      <div className="truncate text-sm font-medium text-foreground">
                        {item.title}
                      </div>
                      <div className="truncate text-xs text-muted-foreground">
                        {item.kind === 'pages' ? (
                          <span className="ltr-island inline-block">{item.subtitle}</span>
                        ) : (
                          item.subtitle
                        )}
                      </div>
                    </div>

                    <div className="ms-auto flex shrink-0 items-center gap-2">
                      {category === 'all' && (
                        <span className="rounded-md border border-border/70 bg-background/80 px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                          {badgeLabels[item.kind]}
                        </span>
                      )}
                      {isSelected && (
                        <CornerDownLeft
                          className="rtl-flip size-3.5 shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                      )}
                    </div>
                  </div>
                );
              };

              if (!showSectionHeaders) {
                return items.map((item, index) => (
                  <Fragment key={item.id}>{renderOption(item, index)}</Fragment>
                ));
              }

              const groups: Array<{
                kind: CommandPaletteItemKind;
                entries: Array<{ item: CommandPaletteItem; index: number }>;
              }> = [];
              for (let index = 0; index < items.length; index += 1) {
                const item = items[index];
                const last = groups[groups.length - 1];
                if (!last || last.kind !== item.kind) {
                  groups.push({ kind: item.kind, entries: [{ item, index }] });
                } else {
                  last.entries.push({ item, index });
                }
              }

              return groups.map((group, groupIndex) => {
                const headingId = `${listboxId}-group-${group.kind}`;
                return (
                  <div key={group.kind} role="group" aria-labelledby={headingId}>
                    <div
                      id={headingId}
                      role="presentation"
                      aria-hidden="true"
                      className={cn(
                        'px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground text-start',
                        groupIndex > 0 ? 'pt-3' : 'pt-1',
                      )}
                    >
                      {sectionLabels[group.kind]}
                    </div>
                    {group.entries.map(({ item, index }) => renderOption(item, index))}
                  </div>
                );
              });
            })()}
          </div>
        )}

        {/* Footer Hints & Live Result Count */}
        <div className="flex items-center justify-between gap-3 border-t border-border/70 bg-muted/30 px-4 py-2 text-[11px] text-muted-foreground">
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <kbd className="ltr-island rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-foreground">
                ↑↓
              </kbd>
              <span>{tPalette('hintNavigate')}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="ltr-island rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-foreground">
                ↵
              </kbd>
              <span>{tPalette('hintSelect')}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="ltr-island rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-foreground">
                Esc
              </kbd>
              <span>{tPalette('hintClose')}</span>
            </span>
          </div>

          <div className="ms-auto flex items-center gap-2.5 shrink-0">
            <span
              data-testid="command-palette-count"
              aria-live="polite"
              aria-atomic="true"
              className="tabular-nums"
            >
              {tPalette('resultsCount', { count: items.length })}
            </span>
            <kbd
              data-testid="command-palette-shortcut-badge"
              className="ltr-island hidden sm:inline-flex rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
            >
              {shortcutBadge}
            </kbd>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
