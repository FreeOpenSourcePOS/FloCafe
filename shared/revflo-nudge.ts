/** RevFlo activation nudge: thresholds, persisted state, and the pure eligibility decision. */

export type RevfloNudgeAction = 'shown' | 'accepted' | 'snoozed' | 'declined';

export const REVFLO_NUDGE_DEFAULTS = {
  enabled: true, // maintainer kill switch, not a user setting
  minInstallDays: 3,
  minCompletedOrders: 20,
  cooldownDays: 14, // between any two asks
  snoozeDays: 14,
  maxLifetimeAsks: 4,
  postProblemQuietDays: 7,
} as const;

export type RevfloNudgeConfig = {
  readonly [
    K in keyof typeof REVFLO_NUDGE_DEFAULTS
  ]: (typeof REVFLO_NUDGE_DEFAULTS)[K] extends boolean ? boolean : number;
};

export type RevfloNudgeState = {
  asks: number;
  lastAskedAt: number | null;
  snoozedUntil: number | null;
  declined: boolean;
};

export const EMPTY_REVFLO_NUDGE_STATE: RevfloNudgeState = {
  asks: 0,
  lastAskedAt: null,
  snoozedUntil: null,
  declined: false,
};

const DAY_MS = 24 * 60 * 60 * 1000;

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Corrupt or foreign JSON falls back to defaults and never throws. */
export function parseRevfloNudgeState(raw: string | null | undefined): RevfloNudgeState {
  try {
    const parsed: unknown = JSON.parse(raw || 'null');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...EMPTY_REVFLO_NUDGE_STATE };
    }
    const s = parsed as Record<string, unknown>;
    return {
      asks: typeof s.asks === 'number' && Number.isInteger(s.asks) && s.asks > 0 ? s.asks : 0,
      lastAskedAt: finiteOrNull(s.lastAskedAt),
      snoozedUntil: finiteOrNull(s.snoozedUntil),
      declined: s.declined === true,
    };
  } catch {
    return { ...EMPTY_REVFLO_NUDGE_STATE };
  }
}

/** `accepted` only snoozes: the owner may not finish pairing. */
export function applyRevfloNudgeAction(
  state: RevfloNudgeState,
  action: RevfloNudgeAction,
  nowMs: number,
  config: RevfloNudgeConfig = REVFLO_NUDGE_DEFAULTS,
): RevfloNudgeState {
  switch (action) {
    case 'shown':
      return { ...state, asks: state.asks + 1, lastAskedAt: nowMs };
    case 'accepted':
    case 'snoozed':
      return { ...state, snoozedUntil: nowMs + config.snoozeDays * DAY_MS };
    case 'declined':
      return { ...state, declined: true };
  }
}

export type RevfloNudgeEnv = {
  demo: boolean;
  offline: boolean;
  onboardingComplete: boolean;
  /** A phone has been paired at least once. */
  activated: boolean;
  /** This person can finish: pair a phone, and turn RevFlo on if it is off. */
  canFinish: boolean;
  /** RevFlo can run on this computer. */
  available: boolean;
};

export type RevfloNudgeSignals = {
  installStartedAtMs: number | null;
  completedOrders: number;
  lastProblemAtMs: number | null;
};

/** Why the title-bar button is hidden, or null. Asking history never enters here. */
export function revfloButtonBlocker(env: RevfloNudgeEnv): string | null {
  if (env.demo) return 'demo_mode';
  if (env.offline) return 'offline';
  if (!env.onboardingComplete) return 'onboarding_incomplete';
  if (env.activated) return 'activated';
  if (!env.canFinish) return 'no_permission';
  if (!env.available) return 'unavailable';
  return null;
}

export type RevfloNudgeDecision = { show: false; reason: string } | { show: true };

export function evaluateRevfloNudge(input: {
  config?: RevfloNudgeConfig;
  state: RevfloNudgeState;
  signals: RevfloNudgeSignals;
  env: RevfloNudgeEnv;
  nowMs: number;
}): RevfloNudgeDecision {
  const { state, signals, env, nowMs } = input;
  const config = input.config ?? REVFLO_NUDGE_DEFAULTS;
  const no = (reason: string): RevfloNudgeDecision => ({ show: false, reason });

  if (!config.enabled) return no('kill_switch');
  const blocker = revfloButtonBlocker(env);
  if (blocker) return no(blocker);
  if (state.declined) return no('declined');
  if (state.asks >= config.maxLifetimeAsks) return no('lifetime_cap');
  if (state.lastAskedAt !== null && nowMs - state.lastAskedAt < config.cooldownDays * DAY_MS) {
    return no('cooldown');
  }
  if (state.snoozedUntil !== null && nowMs < state.snoozedUntil) return no('snoozed');
  if (
    signals.lastProblemAtMs !== null &&
    nowMs - signals.lastProblemAtMs < config.postProblemQuietDays * DAY_MS
  ) {
    return no('post_problem_quiet');
  }
  if (signals.installStartedAtMs === null) return no('install_age_unknown');
  if (nowMs - signals.installStartedAtMs < config.minInstallDays * DAY_MS) {
    return no('below_install_days');
  }
  if (signals.completedOrders < config.minCompletedOrders) return no('below_orders');
  return { show: true };
}
