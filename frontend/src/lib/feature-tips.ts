import type { PermissionId } from '@shared/permissions';
import type { Tenant, User } from '@/lib/types';
import { tenantCan } from '@/lib/permissions';
import {
  canUseOnboardingForTenant,
  getChecklistSteps,
  hasOpenBlockingDialog,
  isGuidedTourActive,
  readOnboardingState,
  type StorageLike,
} from '@/lib/onboarding';
import { normalizePathname } from '@/lib/utils';

export type FeatureTipId = 'command-palette' | 'store-doctor' | 'ai-slash-recipes';
export type FeatureTipIcon = 'command-palette' | 'store-doctor' | 'ai-slash-recipes';
export type FeatureTipAction = 'open-command-palette' | 'open-store-doctor' | 'open-ai-assistant';

export type FeatureTipTitleKey =
  | 'tipCommandPaletteTitle'
  | 'tipStoreDoctorTitle'
  | 'tipAiRecipesTitle';

export type FeatureTipDescriptionKey =
  | 'tipCommandPaletteDesc'
  | 'tipStoreDoctorDesc'
  | 'tipAiRecipesDesc';

export interface FeatureTipDefinition {
  id: FeatureTipId | (string & {});
  icon: FeatureTipIcon;
  titleKey: FeatureTipTitleKey;
  descriptionKey: FeatureTipDescriptionKey;
  action: FeatureTipAction;
  requiredPermission?: PermissionId;
}

export interface FeatureTipRelease {
  /** Release line (`major.minor`) that introduced this set of feature tips. */
  version: string;
  tips: readonly FeatureTipDefinition[];
}

export interface ReleaseLine {
  major: number;
  minor: number;
  label: string;
}

export const CURRENT_FEATURE_TIPS_RELEASE = '3.17';
export const FEATURE_TIPS_OPEN_EVENT = 'flo:whats-new-open';
export const FEATURE_TIPS_STORAGE_PREFIX = 'flo:feature-tips-dismissed:v1';

export const SUPPRESSED_FEATURE_TIPS_PATHS = [
  '/pos',
  '/kds',
  '/kds-standalone',
  '/customer-display',
  '/server-app',
  '/server-standalone',
  '/auth',
  '/setup',
  '/trust',
] as const;

export const FEATURE_TIP_RELEASES: readonly FeatureTipRelease[] = [
  {
    version: CURRENT_FEATURE_TIPS_RELEASE,
    tips: [
      {
        id: 'command-palette',
        icon: 'command-palette',
        titleKey: 'tipCommandPaletteTitle',
        descriptionKey: 'tipCommandPaletteDesc',
        action: 'open-command-palette',
      },
      {
        id: 'store-doctor',
        icon: 'store-doctor',
        titleKey: 'tipStoreDoctorTitle',
        descriptionKey: 'tipStoreDoctorDesc',
        action: 'open-store-doctor',
        requiredPermission: 'support.use',
      },
      {
        id: 'ai-slash-recipes',
        icon: 'ai-slash-recipes',
        titleKey: 'tipAiRecipesTitle',
        descriptionKey: 'tipAiRecipesDesc',
        action: 'open-ai-assistant',
        requiredPermission: 'ai.use',
      },
    ],
  },
];

function resolveStorage(explicit?: StorageLike | null): StorageLike | null {
  if (explicit !== undefined) return explicit;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function getDefaultAppVersion(): string {
  try {
    const raw = process.env.NEXT_PUBLIC_APP_VERSION;
    const fromEnv = typeof raw === 'string' ? raw.trim() : '';
    if (fromEnv) return fromEnv;
  } catch {
    return CURRENT_FEATURE_TIPS_RELEASE;
  }
  return CURRENT_FEATURE_TIPS_RELEASE;
}

export function parseReleaseLine(version: string | null | undefined): ReleaseLine | null {
  if (typeof version !== 'string') return null;
  const match = version.trim().match(/^v?(\d+)\.(\d+)(?:\.\d+)?(?:[-+].*)?$/);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor)) return null;
  return { major, minor, label: `${major}.${minor}` };
}

export function compareReleaseLines(a: ReleaseLine, b: ReleaseLine): number {
  if (a.major !== b.major) return a.major - b.major;
  return a.minor - b.minor;
}

/** Selects the newest tip release whose `version` does not exceed the running app's release line. */
export function resolveActiveFeatureTipRelease(
  appVersion: string | null | undefined = getDefaultAppVersion(),
  releases: readonly FeatureTipRelease[] = FEATURE_TIP_RELEASES,
): FeatureTipRelease | null {
  const running = parseReleaseLine(appVersion);
  if (!running) return null;

  let best: { release: FeatureTipRelease; line: ReleaseLine } | null = null;
  for (const release of releases) {
    const line = parseReleaseLine(release.version);
    if (!line || compareReleaseLines(line, running) > 0) continue;
    if (!best || compareReleaseLines(line, best.line) > 0) {
      best = { release, line };
    }
  }
  return best?.release ?? null;
}

export function isSuppressedFeatureTipsPath(pathname: string | null | undefined): boolean {
  const normalized = normalizePathname(pathname);
  if (!normalized) return true;
  return SUPPRESSED_FEATURE_TIPS_PATHS.some(
    (blocked) => normalized === blocked || normalized.startsWith(`${blocked}/`),
  );
}

export function filterEligibleFeatureTips(
  tips: readonly FeatureTipDefinition[],
  tenant: Tenant | null | undefined,
): FeatureTipDefinition[] {
  if (!tenant) return [];
  return tips.filter((tip) =>
    tip.requiredPermission ? tenantCan(tenant, tip.requiredPermission) : true,
  );
}

export function featureTipDismissStorageKey(
  userId: string | number,
  releaseVersion: string,
): string {
  return `${FEATURE_TIPS_STORAGE_PREFIX}:${encodeURIComponent(String(userId))}:${releaseVersion}`;
}

export function isFeatureTipReleaseDismissed(
  userId: string | number | null | undefined,
  releaseVersion: string,
  storage?: StorageLike | null,
): boolean {
  if (userId === null || userId === undefined || String(userId).trim() === '') return true;
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    return store.getItem(featureTipDismissStorageKey(userId, releaseVersion)) === '1';
  } catch {
    return false;
  }
}

export function dismissFeatureTipRelease(
  userId: string | number | null | undefined,
  releaseVersion: string,
  storage?: StorageLike | null,
): boolean {
  if (userId === null || userId === undefined || String(userId).trim() === '') return false;
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    store.setItem(featureTipDismissStorageKey(userId, releaseVersion), '1');
    return true;
  } catch {
    return false;
  }
}

/** Detects active dialogs, guided tours, onboarding cards, tour offers, or corner prompts. */
export function hasSuppressingFeatureTipsOverlay(doc: Document | null | undefined): boolean {
  if (!doc || typeof doc.querySelector !== 'function') return false;
  if (hasOpenBlockingDialog(doc)) return true;
  if (isGuidedTourActive(doc)) return true;
  return Boolean(
    doc.querySelector(
      '[data-onboarding-ui="card"], [data-tour="tour-offer"], [data-testid="diagnostics-prompt"]',
    ),
  );
}

/**
 * Returns true when this user/tenant still has an incomplete, non-dismissed onboarding checklist
 * (brand-new store or Demo Mode walkthrough), so What's New waits for post-onboarding sessions.
 */
export function isInitialOnboardingActive(params: {
  currentTenant: Tenant | null | undefined;
  demoMode: boolean;
  storage?: StorageLike | null;
}): boolean {
  if (!params.currentTenant) return true;
  if (!canUseOnboardingForTenant(params.currentTenant, params.demoMode)) {
    return false;
  }
  const mode = params.demoMode ? 'demo' : 'live';
  const onboardingState = readOnboardingState(mode, params.storage);
  if (onboardingState.dismissed) return false;
  const steps = getChecklistSteps(params.demoMode, params.currentTenant);
  if (steps.length > 0 && steps.every((step) => onboardingState.completedSteps.includes(step.id))) {
    return false;
  }
  return true;
}

export interface FeatureTipsEligibilityInput {
  pathname: string | null | undefined;
  user: Pick<User, 'id'> | null | undefined;
  currentTenant: Tenant | null | undefined;
  demoMode: boolean;
  appVersion?: string | null;
  manualOpen?: boolean;
  doc?: Document | null;
  storage?: StorageLike | null;
  releases?: readonly FeatureTipRelease[];
}

export type FeatureTipsSuppressedReason =
  | 'unauthenticated'
  | 'suppressed-path'
  | 'no-release'
  | 'no-eligible-tips'
  | 'blocking-overlay'
  | 'initial-onboarding'
  | 'dismissed';

export interface FeatureTipsResolution {
  visible: boolean;
  releaseVersion: string | null;
  tips: FeatureTipDefinition[];
  suppressedReason?: FeatureTipsSuppressedReason;
}

export function resolveFeatureTipsVisibility(
  input: FeatureTipsEligibilityInput,
): FeatureTipsResolution {
  if (!input.user || !input.currentTenant) {
    return { visible: false, releaseVersion: null, tips: [], suppressedReason: 'unauthenticated' };
  }
  if (isSuppressedFeatureTipsPath(input.pathname)) {
    return { visible: false, releaseVersion: null, tips: [], suppressedReason: 'suppressed-path' };
  }
  const release = resolveActiveFeatureTipRelease(
    input.appVersion ?? getDefaultAppVersion(),
    input.releases ?? FEATURE_TIP_RELEASES,
  );
  if (!release) {
    return { visible: false, releaseVersion: null, tips: [], suppressedReason: 'no-release' };
  }
  const tips = filterEligibleFeatureTips(release.tips, input.currentTenant);
  if (tips.length === 0) {
    return {
      visible: false,
      releaseVersion: release.version,
      tips: [],
      suppressedReason: 'no-eligible-tips',
    };
  }
  if (hasSuppressingFeatureTipsOverlay(input.doc)) {
    return {
      visible: false,
      releaseVersion: release.version,
      tips,
      suppressedReason: 'blocking-overlay',
    };
  }
  if (!input.manualOpen) {
    if (
      isInitialOnboardingActive({
        currentTenant: input.currentTenant,
        demoMode: input.demoMode,
        storage: input.storage,
      })
    ) {
      return {
        visible: false,
        releaseVersion: release.version,
        tips,
        suppressedReason: 'initial-onboarding',
      };
    }
    if (isFeatureTipReleaseDismissed(input.user.id, release.version, input.storage)) {
      return {
        visible: false,
        releaseVersion: release.version,
        tips,
        suppressedReason: 'dismissed',
      };
    }
  }
  return {
    visible: true,
    releaseVersion: release.version,
    tips,
  };
}

export function dispatchOpenWhatsNew(): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  try {
    const event =
      typeof CustomEvent === 'function'
        ? new CustomEvent(FEATURE_TIPS_OPEN_EVENT)
        : ({ type: FEATURE_TIPS_OPEN_EVENT } as unknown as Event);
    window.dispatchEvent(event);
  } catch {
    // Ignore dispatch failures in restricted environments.
  }
}
