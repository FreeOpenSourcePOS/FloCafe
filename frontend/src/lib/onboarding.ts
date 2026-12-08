import type { Tenant, User } from '@/lib/types';
import { tenantCan } from '@/lib/permissions';
import { DEMO_ONBOARDING_KEY, isDemoMode } from '@/lib/demo';
import {
  OFFER_KEY,
  clearDemoProgress,
  resolveSteps,
  startTour,
  writeProgress,
  type TourContext,
} from '@/lib/tour/engine';
import { FULL_TOUR_ID, getTour } from '@/lib/tour/tours';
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
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  length?: number;
  key?(index: number): string | null;
}

export const ONBOARDING_LIVE_STORAGE_KEY = 'flo-onboarding-live-v1';
export const ONBOARDING_DEMO_STORAGE_KEY = DEMO_ONBOARDING_KEY;
export const ONBOARDING_GUIDED_TOUR_ID = 'pos';

export const ONBOARDING_EVENT_OPEN = 'flo:onboarding-open';
export const ONBOARDING_EVENT_STATE_CHANGED = 'flo:onboarding-state-changed';
export const ONBOARDING_EVENT_DEMO_SIGNAL = 'flo:onboarding-demo-signal';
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

/** Whether the full training tour has any Practice step this role may see. */
export function hasTrainingTourSteps(
  tenant: Tenant | null | undefined,
  runtime: Pick<TourContext, 'features' | 'touch'>,
): boolean {
  const tour = getTour(FULL_TOUR_ID);
  if (!tour || !tenant) return false;
  const steps = resolveSteps(
    tour,
    {
      can: (permission) => tenantCan(tenant, permission),
      features: runtime.features,
      touch: runtime.touch,
      demo: true,
    },
    'practice',
  );
  return steps.length > 0;
}

/** Demo roles without POS access never get the Getting Started card, so they get this one. */
export function isTrainingTourCardEligible(params: {
  pathname: string | null | undefined;
  user: Pick<User, 'id'> | null | undefined;
  currentTenant: Tenant | null | undefined;
  demoMode: boolean;
  features: TourContext['features'];
  touch: boolean;
}): boolean {
  if (!params.demoMode || !params.user || !params.currentTenant) return false;
  if (isBlockedOnboardingPath(params.pathname)) return false;
  if (canUseOnboardingForTenant(params.currentTenant, true)) return false;
  return hasTrainingTourSteps(params.currentTenant, params);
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
      }),
    );
    safeDispatchEvent(ONBOARDING_EVENT_STATE_CHANGED, { mode });
    return true;
  } catch {
    return false;
  }
}

export function reopenOnboardingGuide(
  mode: OnboardingMode,
  storage?: StorageLike | null,
  activeStepIds?: readonly string[],
): OnboardingModeState {
  const current = readOnboardingState(mode, storage);
  const expectedIds =
    activeStepIds ??
    (mode === 'demo' ? DEMO_CHECKLIST_STEPS : LIVE_CHECKLIST_STEPS).map((step) => step.id);
  const allCompleted =
    expectedIds.length > 0 && expectedIds.every((id) => current.completedSteps.includes(id));
  const next: OnboardingModeState = {
    ...current,
    dismissed: false,
    collapsed: false,
    completedSteps: allCompleted ? [] : current.completedSteps,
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
  clearDemoProgress(store);
  safeDispatchEvent(ONBOARDING_EVENT_STATE_CHANGED, { mode: 'demo' });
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

export function dispatchOnboardingOpen(
  mode?: OnboardingMode,
  activeStepIds?: readonly string[],
): void {
  const targetMode: OnboardingMode = mode ?? (isDemoMode() ? 'demo' : 'live');
  const state = reopenOnboardingGuide(targetMode, undefined, activeStepIds);
  safeDispatchEvent(ONBOARDING_EVENT_OPEN, { mode: targetMode, state });
}

/** Launches the shared guided tour engine (practice in Demo Mode, explain in live mode). */
export function launchOnboardingTour(params: {
  demoMode: boolean;
  userId?: string | number | null;
  restart?: boolean;
}): void {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(OFFER_KEY, 'true');
    } catch {
      // Ignore storage errors in restricted browser contexts.
    }
    if (params.restart) {
      writeProgress(String(params.userId ?? ''), ONBOARDING_GUIDED_TOUR_ID, null, params.demoMode);
    }
    startTour(ONBOARDING_GUIDED_TOUR_ID, params.demoMode ? 'practice' : 'explain');
  }
}

export function dispatchDemoOpenPrints(): void {
  if (!isDemoMode()) return;
  safeDispatchEvent(ONBOARDING_EVENT_DEMO_OPEN_PRINTS);
}

/** Detects whether the shared guided tour overlay is currently active. */
export function isGuidedTourActive(doc: Document | null | undefined): boolean {
  if (!doc || typeof doc.querySelector !== 'function') return false;
  return Boolean(doc.querySelector('[data-tour="tour-spotlight"], [data-tour="tour-popover"]'));
}

/** Detects whether any external modal/dialog/drawer is open so onboarding yields instead of stacking. */
export function hasOpenBlockingDialog(doc: Document | null | undefined): boolean {
  if (!doc || typeof doc.querySelectorAll !== 'function') return false;
  const dialogs = doc.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]');
  for (const node of Array.from(dialogs)) {
    const el = node as HTMLElement;
    if (el.hasAttribute('data-onboarding-ui')) continue;
    if (el.getAttribute('data-tour') === 'tour-popover') continue;
    if (el.getAttribute('aria-hidden') === 'true') continue;
    if (el.hasAttribute('inert')) continue;
    if (el.getAttribute('data-state') === 'closed') continue;
    if (el.hasAttribute('hidden')) continue;
    return true;
  }
  return false;
}
