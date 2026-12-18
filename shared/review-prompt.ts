/**
 * Store-review prompt: destinations per install channel, thresholds, persisted state, and the pure
 * eligibility decision shared by the main process, the renderer, and tests.
 */

export type DistributionChannel = 'mas' | 'msstore' | 'snap' | 'flatpak' | 'appimage' | 'direct';
export type ReviewDestinationId = 'mas' | 'msstore' | 'github';
export type ReviewMoment = 'dayClose' | 'milestone';
export type ReviewVariant = ReviewMoment | 'lastAsk';
export type ReviewAction = 'shown' | 'accepted' | 'snoozed' | 'declined';

export const REVIEW_PROMPT_DEFAULTS = {
  enabled: true, // maintainer kill switch, not a user setting
  minInstallDays: 14,
  minActiveDays: 5, // distinct store-timezone business days with >= 1 completed order
  minCompletedOrders: 100,
  minLaunches: 4, // floor only, never the trigger
  minClosedShifts: 1,
  cooldownDays: 45, // between any two asks
  snoozeDays: 30,
  maxLifetimeAsks: 3,
  postUpdateQuietDays: 3,
  postProblemQuietDays: 7,
  momentWindowMinutes: 120,
  orderMilestones: [100, 500, 1000, 5000, 10000],
} as const;

export type ReviewPromptConfig = {
  readonly [
    K in keyof typeof REVIEW_PROMPT_DEFAULTS
  ]: (typeof REVIEW_PROMPT_DEFAULTS)[K] extends boolean
    ? boolean
    : (typeof REVIEW_PROMPT_DEFAULTS)[K] extends readonly number[]
      ? readonly number[]
      : number;
};

export type ReviewDestination = {
  /** Opened first. */
  url: string;
  /** Opened only if `url` could not be launched. */
  fallbackUrl?: string;
  kind: 'store-review' | 'star';
};

/** Exact-match allowlist. The renderer only ever names an id. */
export const REVIEW_DESTINATIONS: Readonly<Record<ReviewDestinationId, ReviewDestination>> = {
  mas: { url: 'https://apps.apple.com/app/id6763136018?action=write-review', kind: 'store-review' },
  msstore: {
    url: 'ms-windows-store://review/?ProductId=9N1MD6585P4Q',
    fallbackUrl: 'https://apps.microsoft.com/detail/9n1md6585p4q',
    kind: 'store-review',
  },
  github: { url: 'https://github.com/FreeOpenSourcePOS/FloCafe', kind: 'star' },
};

export type ChannelReviewPolicy = {
  destination: ReviewDestinationId;
  /** Proactive card allowed. */
  proactive: boolean;
  /** Always-visible "Leave a review" button. */
  persistentButton: boolean;
};

/** Maintainers can flip the flags here. Store reviews need a store download, so only the two store builds are on. */
export const REVIEW_CHANNEL_POLICY: Readonly<Record<DistributionChannel, ChannelReviewPolicy>> = {
  mas: { destination: 'mas', proactive: false, persistentButton: true }, // Guideline 5.6.1
  msstore: { destination: 'msstore', proactive: true, persistentButton: true },
  snap: { destination: 'github', proactive: false, persistentButton: false },
  flatpak: { destination: 'github', proactive: false, persistentButton: false },
  appimage: { destination: 'github', proactive: false, persistentButton: false },
  direct: { destination: 'github', proactive: false, persistentButton: false },
};

export const REVIEW_SUPPRESSED_PATHS = [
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

export function isReviewDestinationId(value: unknown): value is ReviewDestinationId {
  return typeof value === 'string' && Object.hasOwn(REVIEW_DESTINATIONS, value);
}

export function isDistributionChannel(value: unknown): value is DistributionChannel {
  return typeof value === 'string' && Object.hasOwn(REVIEW_CHANNEL_POLICY, value);
}

/** True only for the exact allowlisted URLs. */
export function isAllowedReviewUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== 'string') return false;
  return Object.values(REVIEW_DESTINATIONS).some(
    (d) => d.url === rawUrl || d.fallbackUrl === rawUrl,
  );
}

export type ReviewPromptState = {
  asks: number;
  lastAskedAt: number | null;
  snoozedUntil: number | null;
  lastVersionAsked: string | null;
  lastAction: ReviewAction | null;
  completed: boolean;
  declined: boolean;
  ordersAtLastAsk: number;
  lastMoment: ReviewMoment | null;
};

export const EMPTY_REVIEW_PROMPT_STATE: ReviewPromptState = {
  asks: 0,
  lastAskedAt: null,
  snoozedUntil: null,
  lastVersionAsked: null,
  lastAction: null,
  completed: false,
  declined: false,
  ordersAtLastAsk: 0,
  lastMoment: null,
};

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Corrupt or foreign JSON falls back to defaults and never throws. */
export function parseReviewPromptState(raw: string | null | undefined): ReviewPromptState {
  if (!raw) return { ...EMPTY_REVIEW_PROMPT_STATE };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...EMPTY_REVIEW_PROMPT_STATE };
    }
    const s = parsed as Record<string, unknown>;
    const asks = typeof s.asks === 'number' && Number.isInteger(s.asks) && s.asks > 0 ? s.asks : 0;
    const orders =
      typeof s.ordersAtLastAsk === 'number' && Number.isFinite(s.ordersAtLastAsk)
        ? Math.max(0, Math.floor(s.ordersAtLastAsk))
        : 0;
    const actions: readonly unknown[] = ['shown', 'accepted', 'snoozed', 'declined'];
    return {
      asks,
      lastAskedAt: finiteOrNull(s.lastAskedAt),
      snoozedUntil: finiteOrNull(s.snoozedUntil),
      lastVersionAsked: typeof s.lastVersionAsked === 'string' ? s.lastVersionAsked : null,
      lastAction: actions.includes(s.lastAction) ? (s.lastAction as ReviewAction) : null,
      completed: s.completed === true,
      declined: s.declined === true,
      ordersAtLastAsk: orders,
      lastMoment: s.lastMoment === 'dayClose' || s.lastMoment === 'milestone' ? s.lastMoment : null,
    };
  } catch {
    return { ...EMPTY_REVIEW_PROMPT_STATE };
  }
}

/** Applies an owner action to the state. `moment`/`orders` are recorded only for `shown`. */
export function applyReviewAction(
  state: ReviewPromptState,
  action: ReviewAction,
  ctx: {
    nowMs: number;
    config?: ReviewPromptConfig;
    appVersion?: string | null;
    moment?: ReviewMoment | null;
    completedOrders?: number;
  },
): ReviewPromptState {
  const config = ctx.config ?? REVIEW_PROMPT_DEFAULTS;
  const next: ReviewPromptState = { ...state, lastAction: action };
  switch (action) {
    case 'shown':
      next.asks = state.asks + 1;
      next.lastAskedAt = ctx.nowMs;
      next.lastVersionAsked = ctx.appVersion ?? state.lastVersionAsked;
      next.ordersAtLastAsk = ctx.completedOrders ?? state.ordersAtLastAsk;
      next.lastMoment = ctx.moment ?? state.lastMoment;
      break;
    case 'accepted':
      next.completed = true;
      break;
    case 'snoozed':
      next.snoozedUntil = ctx.nowMs + config.snoozeDays * DAY_MS;
      break;
    case 'declined':
      next.declined = true;
      break;
  }
  return next;
}

export type ReviewPromptSignals = {
  installStartedAtMs: number | null;
  /** Distinct store-timezone business days with at least one completed order. */
  activeDays: number;
  completedOrders: number;
  launches: number;
  closedShifts: number;
  lastShiftClosedAtMs: number | null;
  versionChangedAtMs: number | null;
  lastProblemAtMs: number | null;
};

/** Facts only the renderer knows; the server evaluation skips them. */
export type ReviewClientEnv = {
  isMainWindow: boolean;
  onboardingComplete: boolean;
  tourActive: boolean;
  blockingDialogOpen: boolean;
  cartItemCount: number;
  pathname: string | null;
  storeHealthNeedsAttention: boolean;
  otherProactiveSurfaceShown: boolean;
};

export type ReviewPromptEnv = {
  channel: DistributionChannel;
  demo: boolean;
  offline: boolean;
  canManageSettings: boolean;
  appVersion: string;
  client?: ReviewClientEnv;
};

export type ReviewPromptDecision =
  | { show: false; reason: string }
  | { show: true; moment: ReviewMoment; variant: ReviewVariant };

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

function normalizePath(pathname: string | null): string {
  const path = (pathname ?? '').replace(/\/+$/, '');
  return path === '' ? '/' : path;
}

export function isReviewSuppressedPath(pathname: string | null): boolean {
  const path = normalizePath(pathname);
  return REVIEW_SUPPRESSED_PATHS.some((route) => path === route || path.startsWith(`${route}/`));
}

/** Renderer-side vetoes, re-checked right before the card is shown. */
export function reviewClientBlocker(client: ReviewClientEnv): string | null {
  if (!client.isMainWindow) return 'not_main_window';
  if (!client.onboardingComplete) return 'onboarding_incomplete';
  if (client.tourActive) return 'tour_active';
  if (client.blockingDialogOpen) return 'blocking_dialog';
  if (client.cartItemCount > 0) return 'cart_has_items';
  if (isReviewSuppressedPath(client.pathname)) return 'suppressed_route';
  if (client.storeHealthNeedsAttention) return 'store_health';
  if (client.otherProactiveSurfaceShown) return 'other_surface';
  return null;
}

/** Order-count milestone crossed since the last ask, or null. */
export function crossedMilestone(
  config: ReviewPromptConfig,
  completedOrders: number,
  ordersAtLastAsk: number,
): number | null {
  const crossed = config.orderMilestones.filter((m) => m <= completedOrders && m > ordersAtLastAsk);
  return crossed.length > 0 ? Math.max(...crossed) : null;
}

/** Ask 1 uses the moment's own copy, ask 2 the other one, ask 3 and later the last note. */
export function pickReviewVariant(
  state: ReviewPromptState,
  moment: ReviewMoment,
  config: ReviewPromptConfig = REVIEW_PROMPT_DEFAULTS,
): ReviewVariant {
  const askNumber = state.asks + 1;
  if (askNumber >= config.maxLifetimeAsks) return 'lastAsk';
  if (askNumber === 1) return moment;
  const first = state.lastMoment ?? moment;
  return first === 'dayClose' ? 'milestone' : 'dayClose';
}

export function evaluateReviewPrompt(input: {
  config?: ReviewPromptConfig;
  state: ReviewPromptState;
  signals: ReviewPromptSignals;
  env: ReviewPromptEnv;
  nowMs: number;
}): ReviewPromptDecision {
  const { state, signals, env, nowMs } = input;
  const config = input.config ?? REVIEW_PROMPT_DEFAULTS;
  const no = (reason: string): ReviewPromptDecision => ({ show: false, reason });
  const policy = REVIEW_CHANNEL_POLICY[env.channel];

  if (!config.enabled) return no('kill_switch');
  if (env.demo) return no('demo_mode');
  if (env.offline) return no('offline');
  if (!env.canManageSettings) return no('no_permission');
  if (!policy || !policy.proactive) return no('channel_not_proactive');
  if (state.declined) return no('declined');
  if (state.completed) return no('already_reviewed');
  if (state.asks >= config.maxLifetimeAsks) return no('lifetime_cap');
  if (state.lastAskedAt !== null && nowMs - state.lastAskedAt < config.cooldownDays * DAY_MS) {
    return no('cooldown');
  }
  if (state.snoozedUntil !== null && nowMs < state.snoozedUntil) return no('snoozed');
  if (state.lastVersionAsked !== null && state.lastVersionAsked === env.appVersion) {
    return no('asked_this_version');
  }
  if (
    signals.versionChangedAtMs !== null &&
    nowMs - signals.versionChangedAtMs < config.postUpdateQuietDays * DAY_MS
  ) {
    return no('post_update_quiet');
  }
  if (
    signals.lastProblemAtMs !== null &&
    nowMs - signals.lastProblemAtMs < config.postProblemQuietDays * DAY_MS
  ) {
    return no('post_problem_quiet');
  }
  if (env.client) {
    const blocker = reviewClientBlocker(env.client);
    if (blocker) return no(blocker);
  }

  if (signals.installStartedAtMs === null) return no('install_age_unknown');
  if (nowMs - signals.installStartedAtMs < config.minInstallDays * DAY_MS) {
    return no('below_install_days');
  }
  if (signals.activeDays < config.minActiveDays) return no('below_active_days');
  if (signals.completedOrders < config.minCompletedOrders) return no('below_orders');
  if (signals.launches < config.minLaunches) return no('below_launches');
  if (signals.closedShifts < config.minClosedShifts) return no('below_closed_shifts');

  const dayClosed =
    signals.lastShiftClosedAtMs !== null &&
    signals.lastShiftClosedAtMs <= nowMs &&
    nowMs - signals.lastShiftClosedAtMs <= config.momentWindowMinutes * MINUTE_MS;
  const milestone =
    crossedMilestone(config, signals.completedOrders, state.ordersAtLastAsk) !== null;
  const moment: ReviewMoment | null = dayClosed ? 'dayClose' : milestone ? 'milestone' : null;
  if (!moment) return no('no_moment');

  return { show: true, moment, variant: pickReviewVariant(state, moment, config) };
}

/** Button visibility is independent of prompt state; this is the channel half. */
export function reviewButtonDestination(channel: DistributionChannel): ReviewDestinationId | null {
  const policy = REVIEW_CHANNEL_POLICY[channel];
  return policy?.persistentButton ? policy.destination : null;
}
