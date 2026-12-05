import type { Tenant, User } from '@/lib/types';
import { tenantCan } from '@/lib/permissions';
import { DEMO_MODE_CHANGED_EVENT, DEMO_ONBOARDING_KEY, isDemoMode } from '@/lib/demo';
import { normalizePathname } from '@/lib/utils';

export type OnboardingMode = 'live' | 'demo';

export type LiveStepId = 'explore_pos' | 'customize_menu' | 'connect_printer' | 'try_demo';
export type DemoStepId =
  | 'demo_add_item'
  | 'demo_complete_payment'
  | 'demo_view_receipt'
  | 'demo_explore_settings';
export type OnboardingStepId = LiveStepId | DemoStepId;

export interface OnboardingModeState {
  dismissed: boolean;
  collapsed: boolean;
  completedSteps: string[];
  tourCompleted: boolean;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const ONBOARDING_LIVE_STORAGE_KEY = 'flo-onboarding-live-v1';
export const ONBOARDING_DEMO_STORAGE_KEY = DEMO_ONBOARDING_KEY;

export const ONBOARDING_EVENT_OPEN = 'flo:onboarding-open';
export const ONBOARDING_EVENT_START_TOUR = 'flo:onboarding-start-tour';
export const ONBOARDING_EVENT_DEMO_SIGNAL = 'flo:onboarding-demo-signal';
export const ONBOARDING_EVENT_DEMO_MODE_CHANGED = DEMO_MODE_CHANGED_EVENT;
export const ONBOARDING_EVENT_DEMO_OPEN_PRINTS = 'flo:demo-open-prints';

export const BLOCKED_ONBOARDING_PATHS = [
  '/kds',
  '/kds-standalone',
  '/customer-display',
  '/server-standalone',
  '/auth',
  '/setup',
  '/trust',
] as const;

export const DEFAULT_ONBOARDING_STATE: OnboardingModeState = {
  dismissed: false,
  collapsed: false,
  completedSteps: [],
  tourCompleted: false,
};

export interface ChecklistStepDefinition<TId extends OnboardingStepId = OnboardingStepId> {
  id: TId;
  titleKey: string;
  descriptionKey: string;
  href?: string;
  action?: 'open-virtual-printer';
}

export const LIVE_CHECKLIST_STEPS: readonly ChecklistStepDefinition<LiveStepId>[] = [
  {
    id: 'explore_pos',
    titleKey: 'liveStepPosTitle',
    descriptionKey: 'liveStepPosDesc',
    href: '/pos',
  },
  {
    id: 'customize_menu',
    titleKey: 'liveStepMenuTitle',
    descriptionKey: 'liveStepMenuDesc',
    href: '/products',
  },
  {
    id: 'connect_printer',
    titleKey: 'liveStepPrinterTitle',
    descriptionKey: 'liveStepPrinterDesc',
    href: '/settings?tab=receipts-printers',
  },
  {
    id: 'try_demo',
    titleKey: 'liveStepDemoTitle',
    descriptionKey: 'liveStepDemoDesc',
    href: '/settings?tab=demo',
  },
];

export const DEMO_CHECKLIST_STEPS: readonly ChecklistStepDefinition<DemoStepId>[] = [
  {
    id: 'demo_add_item',
    titleKey: 'demoStepAddItemTitle',
    descriptionKey: 'demoStepAddItemDesc',
    href: '/pos',
  },
  {
    id: 'demo_complete_payment',
    titleKey: 'demoStepPayTitle',
    descriptionKey: 'demoStepPayDesc',
    href: '/pos',
  },
  {
    id: 'demo_view_receipt',
    titleKey: 'demoStepReceiptTitle',
    descriptionKey: 'demoStepReceiptDesc',
    action: 'open-virtual-printer',
  },
  {
    id: 'demo_explore_settings',
    titleKey: 'demoStepExploreTitle',
    descriptionKey: 'demoStepExploreDesc',
    href: '/products',
  },
];

export function getChecklistSteps(
  demoMode: boolean,
  tenant?: Tenant | null,
): readonly ChecklistStepDefinition[] {
  if (!demoMode) return LIVE_CHECKLIST_STEPS;
  if (tenant === undefined) return DEMO_CHECKLIST_STEPS;
  const canCompletePayment =
    tenantCan(tenant, 'orders.create') &&
    tenantCan(tenant, 'bills.generate') &&
    tenantCan(tenant, 'payments.take');
  const canInspectReceipt = tenantCan(tenant, 'printing.execute');
  const exploreStep = tenantCan(tenant, 'catalog.manage')
    ? {
        href: '/products',
        titleKey: 'demoStepExploreTitle',
        descriptionKey: 'demoStepExploreDesc',
      }
    : tenantCan(tenant, 'orders.read')
      ? {
          href: '/orders',
          titleKey: 'demoStepExploreOrdersTitle',
          descriptionKey: 'demoStepExploreOrdersDesc',
        }
      : tenantCan(tenant, 'settings.view')
        ? {
            href: '/settings',
            titleKey: 'demoStepExploreSettingsTitle',
            descriptionKey: 'demoStepExploreSettingsDesc',
          }
        : null;

  const steps: ChecklistStepDefinition[] = [];
  for (const step of DEMO_CHECKLIST_STEPS) {
    if (step.id === 'demo_complete_payment' && !canCompletePayment) continue;
    if (step.id === 'demo_view_receipt' && !canInspectReceipt) continue;
    if (step.id === 'demo_explore_settings') {
      if (!exploreStep) continue;
      steps.push({ ...step, ...exploreStep });
      continue;
    }
    steps.push(step);
  }
  return steps;
}

export type TourTargetId =
  | 'sidebar-nav'
  | 'sidebar-trigger'
  | 'pos-workspace'
  | 'settings-nav'
  | 'demo-banner'
  | 'help-status';

export type TourPreferredSide = 'inline-end' | 'inline-start' | 'bottom' | 'top';

export interface TourStopDefinition {
  id: string;
  target: TourTargetId;
  preferredSide: TourPreferredSide;
  titleKey: string;
  bodyKey: string;
}

export function getTourStops(
  demoMode: boolean,
  tenant?: Tenant | null,
): readonly TourStopDefinition[] {
  const includeSettingsStop = tenant === undefined || tenantCan(tenant, 'settings.view');
  return [
    {
      id: 'sidebar',
      target: 'sidebar-nav',
      preferredSide: 'inline-end',
      titleKey: 'tourStepSidebarTitle',
      bodyKey: 'tourStepSidebarBody',
    },
    {
      id: 'workspace',
      target: 'pos-workspace',
      preferredSide: 'bottom',
      titleKey: 'tourStepWorkspaceTitle',
      bodyKey: 'tourStepWorkspaceBody',
    },
    ...(includeSettingsStop
      ? [
          {
            id: 'settings',
            target: 'settings-nav' as const,
            preferredSide: 'inline-end' as const,
            titleKey: 'tourStepSettingsTitle',
            bodyKey: 'tourStepSettingsBody',
          },
        ]
      : []),
    demoMode
      ? {
          id: 'demo-banner',
          target: 'demo-banner',
          preferredSide: 'bottom',
          titleKey: 'tourStepDemoBannerTitle',
          bodyKey: 'tourStepDemoBannerBody',
        }
      : {
          id: 'help-status',
          target: 'help-status',
          preferredSide: 'top',
          titleKey: 'tourStepStatusTitle',
          bodyKey: 'tourStepStatusBody',
        },
  ];
}

export function isBlockedOnboardingPath(pathname: string | null | undefined): boolean {
  const normalized = normalizePathname(pathname);
  if (!normalized) return true;
  return BLOCKED_ONBOARDING_PATHS.some(
    (blocked) => normalized === blocked || normalized.startsWith(`${blocked}/`),
  );
}

export function isOwnerOrAdminTenant(tenant: Tenant | null | undefined): boolean {
  if (!tenant) return false;
  return tenant.role === 'owner' && tenantCan(tenant, 'demo-mode.manage');
}

export function canUseOnboardingForTenant(
  tenant: Tenant | null | undefined,
  demoMode: boolean,
): boolean {
  if (!tenant) return false;
  return demoMode ? tenantCan(tenant, 'pos.use') : isOwnerOrAdminTenant(tenant);
}

export function subscribeDemoMode(listener: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {};
  }
  window.addEventListener(ONBOARDING_EVENT_DEMO_MODE_CHANGED, listener);
  return () => window.removeEventListener(ONBOARDING_EVENT_DEMO_MODE_CHANGED, listener);
}

export function getServerDemoMode(): boolean {
  return false;
}

export function isOnboardingEligible(params: {
  pathname: string | null | undefined;
  user: Pick<User, 'id'> | null | undefined;
  currentTenant: Tenant | null | undefined;
  demoMode: boolean;
}): boolean {
  if (!params.user || !params.currentTenant) return false;
  if (isBlockedOnboardingPath(params.pathname)) return false;
  return canUseOnboardingForTenant(params.currentTenant, params.demoMode);
}

export function storageKeyForMode(mode: OnboardingMode): string {
  return mode === 'demo' ? ONBOARDING_DEMO_STORAGE_KEY : ONBOARDING_LIVE_STORAGE_KEY;
}

function resolveStorage(explicit?: StorageLike | null): StorageLike | null {
  if (explicit !== undefined) return explicit;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readOnboardingState(
  mode: OnboardingMode,
  storage?: StorageLike | null,
): OnboardingModeState {
  const store = resolveStorage(storage);
  if (!store) return { ...DEFAULT_ONBOARDING_STATE, completedSteps: [] };
  try {
    const raw = store.getItem(storageKeyForMode(mode));
    if (!raw) return { ...DEFAULT_ONBOARDING_STATE, completedSteps: [] };
    const parsed = JSON.parse(raw) as Partial<OnboardingModeState> | null;
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_ONBOARDING_STATE, completedSteps: [] };
    }
    const completedSteps = Array.isArray(parsed.completedSteps)
      ? Array.from(new Set(parsed.completedSteps.filter((v): v is string => typeof v === 'string')))
      : [];
    return {
      dismissed: Boolean(parsed.dismissed),
      collapsed: Boolean(parsed.collapsed),
      completedSteps,
      tourCompleted: Boolean(parsed.tourCompleted),
    };
  } catch {
    return { ...DEFAULT_ONBOARDING_STATE, completedSteps: [] };
  }
}

export function writeOnboardingState(
  mode: OnboardingMode,
  state: OnboardingModeState,
  storage?: StorageLike | null,
): boolean {
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    store.setItem(
      storageKeyForMode(mode),
      JSON.stringify({
        dismissed: Boolean(state.dismissed),
        collapsed: Boolean(state.collapsed),
        completedSteps: Array.from(new Set(state.completedSteps)),
        tourCompleted: Boolean(state.tourCompleted),
      }),
    );
    return true;
  } catch {
    return false;
  }
}

export function reopenOnboardingGuide(
  mode: OnboardingMode,
  storage?: StorageLike | null,
): OnboardingModeState {
  const current = readOnboardingState(mode, storage);
  const next: OnboardingModeState = {
    ...current,
    dismissed: false,
    collapsed: false,
  };
  writeOnboardingState(mode, next, storage);
  return next;
}

export function markOnboardingStepDone(
  mode: OnboardingMode,
  stepId: OnboardingStepId,
  storage?: StorageLike | null,
  currentState?: OnboardingModeState,
): OnboardingModeState {
  const current = currentState ?? readOnboardingState(mode, storage);
  if (current.completedSteps.includes(stepId)) return current;
  const next: OnboardingModeState = {
    ...current,
    completedSteps: [...current.completedSteps, stepId],
  };
  writeOnboardingState(mode, next, storage);
  return next;
}

export function clearDemoOnboardingState(storage?: StorageLike | null): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    store.removeItem(ONBOARDING_DEMO_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors in restricted browser contexts.
  }
}

function safeDispatchEvent(name: string, detail?: unknown): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  try {
    const event =
      typeof CustomEvent === 'function'
        ? new CustomEvent(name, { detail })
        : ({ type: name, detail } as unknown as Event);
    window.dispatchEvent(event);
  } catch {
    // Ignore dispatch failures in restricted environments.
  }
}

/** Dispatches a Demo Mode walkthrough progress signal; no-op outside Demo Mode. */
export function dispatchDemoOnboardingSignal(step: DemoStepId): void {
  if (!isDemoMode()) return;
  safeDispatchEvent(ONBOARDING_EVENT_DEMO_SIGNAL, { step });
}

export function dispatchOnboardingOpen(mode?: OnboardingMode): void {
  const targetMode: OnboardingMode = mode ?? (isDemoMode() ? 'demo' : 'live');
  const state = reopenOnboardingGuide(targetMode);
  safeDispatchEvent(ONBOARDING_EVENT_OPEN, { mode: targetMode, state });
}

export function dispatchOnboardingStartTour(mode?: OnboardingMode): void {
  const targetMode: OnboardingMode = mode ?? (isDemoMode() ? 'demo' : 'live');
  const state = reopenOnboardingGuide(targetMode);
  safeDispatchEvent(ONBOARDING_EVENT_START_TOUR, { mode: targetMode, state });
}

export function dispatchDemoOpenPrints(): void {
  if (!isDemoMode()) return;
  safeDispatchEvent(ONBOARDING_EVENT_DEMO_OPEN_PRINTS);
}

export interface RectLike {
  top: number;
  left: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

export type ComputedPlacement = 'left' | 'right' | 'top' | 'bottom' | 'center';

export interface TourPopoverPosition {
  top: number;
  left: number;
  placement: ComputedPlacement;
  isFallback: boolean;
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

export function computeTourPopoverPosition(params: {
  targetRect: RectLike | null;
  popoverWidth: number;
  popoverHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  dir: 'ltr' | 'rtl';
  preferredSide?: TourPreferredSide;
  margin?: number;
  gap?: number;
  bottomOffset?: number;
}): TourPopoverPosition {
  const margin = params.margin ?? 12;
  const gap = params.gap ?? 12;
  const bottomOffset = params.bottomOffset ?? 36;
  const vw = Math.max(1, params.viewportWidth);
  const vh = Math.max(1, params.viewportHeight);
  const pw = Math.min(params.popoverWidth, Math.max(1, vw - margin * 2));
  const ph = Math.min(params.popoverHeight, Math.max(1, vh - margin * 2));

  const maxLeft = Math.max(margin, vw - pw - margin);
  const maxTop = Math.max(margin, vh - ph - margin);

  const centered: TourPopoverPosition = {
    top: clamp(Math.round((vh - ph) / 2), margin, maxTop),
    left: clamp(Math.round((vw - pw) / 2), margin, maxLeft),
    placement: 'center',
    isFallback: true,
  };

  const target = params.targetRect;
  if (
    !target ||
    target.width <= 0 ||
    target.height <= 0 ||
    target.right <= 0 ||
    target.bottom <= 0 ||
    target.left >= vw ||
    target.top >= vh
  ) {
    return centered;
  }

  // If the target fills most of the viewport (e.g. full POS workspace), dock cleanly near
  // the bottom center inside the viewport rather than pushing off-screen.
  const coversViewport = target.width > vw * 0.72 && target.height > vh * 0.68;
  if (coversViewport) {
    return {
      top: clamp(Math.round(vh - ph - margin - bottomOffset), margin, maxTop),
      left: clamp(Math.round((vw - pw) / 2), margin, maxLeft),
      placement: 'center',
      isFallback: false,
    };
  }

  const inlineEnd: 'right' | 'left' = params.dir === 'rtl' ? 'left' : 'right';
  const inlineStart: 'left' | 'right' = params.dir === 'rtl' ? 'right' : 'left';
  const preferred = params.preferredSide ?? 'inline-end';

  const orderMap: Record<TourPreferredSide, readonly ('left' | 'right' | 'bottom' | 'top')[]> = {
    'inline-end': [inlineEnd, inlineStart, 'bottom', 'top'],
    'inline-start': [inlineStart, inlineEnd, 'bottom', 'top'],
    bottom: ['bottom', 'top', inlineEnd, inlineStart],
    top: ['top', 'bottom', inlineEnd, inlineStart],
  };

  const candidateFor = (side: 'left' | 'right' | 'bottom' | 'top') => {
    const centerX = target.left + target.width / 2 - pw / 2;
    const centerY = target.top + target.height / 2 - ph / 2;
    if (side === 'right') {
      return {
        rawLeft: target.right + gap,
        rawTop: clamp(centerY, margin, maxTop),
        fitsAxis: target.right + gap + pw <= vw - margin,
      };
    }
    if (side === 'left') {
      return {
        rawLeft: target.left - gap - pw,
        rawTop: clamp(centerY, margin, maxTop),
        fitsAxis: target.left - gap - pw >= margin,
      };
    }
    if (side === 'bottom') {
      return {
        rawLeft: clamp(centerX, margin, maxLeft),
        rawTop: target.bottom + gap,
        fitsAxis: target.bottom + gap + ph <= vh - margin,
      };
    }
    return {
      rawLeft: clamp(centerX, margin, maxLeft),
      rawTop: target.top - gap - ph,
      fitsAxis: target.top - gap - ph >= margin,
    };
  };

  for (const side of orderMap[preferred]) {
    const candidate = candidateFor(side);
    if (candidate.fitsAxis) {
      return {
        left: clamp(Math.round(candidate.rawLeft), margin, maxLeft),
        top: clamp(Math.round(candidate.rawTop), margin, maxTop),
        placement: side,
        isFallback: false,
      };
    }
  }

  // No side had unobstructed room (e.g. narrow mobile viewport): clamp on preferred vertical side.
  const fallbackSide = target.top > vh - target.bottom ? 'top' : 'bottom';
  const fallback = candidateFor(fallbackSide);
  return {
    left: clamp(Math.round(fallback.rawLeft), margin, maxLeft),
    top: clamp(Math.round(fallback.rawTop), margin, maxTop),
    placement: fallbackSide,
    isFallback: false,
  };
}

/** Detects whether any external modal/dialog/drawer is open so onboarding yields instead of stacking. */
export function hasOpenBlockingDialog(doc: Document | null | undefined): boolean {
  if (!doc || typeof doc.querySelectorAll !== 'function') return false;
  const dialogs = doc.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]');
  for (const node of Array.from(dialogs)) {
    const el = node as HTMLElement;
    if (el.hasAttribute('data-onboarding-ui')) continue;
    if (el.getAttribute('aria-hidden') === 'true') continue;
    if (el.hasAttribute('inert')) continue;
    if (el.getAttribute('data-state') === 'closed') continue;
    if (el.hasAttribute('hidden')) continue;
    return true;
  }
  return false;
}
