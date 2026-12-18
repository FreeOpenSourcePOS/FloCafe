/** Gathers the facts behind the store-review prompt and stores the owner's answers. */

import { getDatabase, getSettingValue, parseDbTimestamp, upsertSettings } from '../db';
import { tenantBusinessDayStartTime } from '../db';
import { businessDateForInstant } from '../../shared/business-date';
import {
  REVIEW_CHANNEL_POLICY,
  applyReviewAction,
  evaluateReviewPrompt,
  parseReviewPromptState,
  type DistributionChannel,
  type ReviewAction,
  type ReviewPromptDecision,
  type ReviewPromptSignals,
  type ReviewPromptState,
} from '../../shared/review-prompt';
import { resolveDistributionChannel } from '../build-flavor';
import { isDemoMode } from '../demo/runtime';
import { installStartedAt } from './install-age';
import { isOfflineMode } from './offline-mode';
import { resolveStoreTimezone } from './scheduled-orders';

export const REVIEW_STATE_SETTING = 'review_prompt_state';
export const REVIEW_LAUNCH_COUNT_SETTING = 'review_launch_count';
export const REVIEW_LAST_SEEN_VERSION_SETTING = 'review_last_seen_version';
export const REVIEW_VERSION_CHANGED_AT_SETTING = 'review_version_changed_at';

export function readReviewPromptState(): ReviewPromptState {
  return parseReviewPromptState(getSettingValue(REVIEW_STATE_SETTING));
}

function writeReviewPromptState(state: ReviewPromptState): void {
  upsertSettings({ [REVIEW_STATE_SETTING]: JSON.stringify(state) });
}

function readInt(key: string): number {
  const n = Number.parseInt(getSettingValue(key) ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function timestampMs(value: string | null | undefined): number | null {
  const ms = parseDbTimestamp(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/** Once per process, after the DB is ready and setup is done. Also stamps an app-version change. */
let launchCounted = false;
export function recordReviewLaunch(appVersion: string, nowMs: number = Date.now()): void {
  if (launchCounted || isDemoMode()) return;
  if (getSettingValue('onboarding_completed') !== 'true') return;
  launchCounted = true;
  const entries: Record<string, string> = {
    [REVIEW_LAUNCH_COUNT_SETTING]: String(readInt(REVIEW_LAUNCH_COUNT_SETTING) + 1),
  };
  const previous = getSettingValue(REVIEW_LAST_SEEN_VERSION_SETTING);
  if (previous !== appVersion) {
    entries[REVIEW_LAST_SEEN_VERSION_SETTING] = appVersion;
    // A first-ever stamp is not an update.
    if (previous) entries[REVIEW_VERSION_CHANGED_AT_SETTING] = new Date(nowMs).toISOString();
  }
  upsertSettings(entries);
}

/** Distinct store-timezone business days that had a completed order. */
export function countActiveBusinessDays(): number {
  const db = getDatabase();
  const timezone = resolveStoreTimezone();
  const startTime = tenantBusinessDayStartTime();
  const rows = db
    .prepare(
      `SELECT substr(completed_at, 1, 16) AS minute FROM orders
       WHERE status = 'completed' AND completed_at IS NOT NULL GROUP BY minute`,
    )
    .all() as Array<{ minute: string }>;
  const days = new Set<string>();
  for (const { minute } of rows) {
    const instant = parseDbTimestamp(`${minute}:00`);
    if (Number.isNaN(instant.getTime())) continue;
    days.add(businessDateForInstant({ instant, timezone, startTime }));
  }
  return days.size;
}

export function gatherReviewSignals(): ReviewPromptSignals {
  const db = getDatabase();
  const orders = db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE status = 'completed'`).get() as
    | { n?: number }
    | undefined;
  const closures = db
    .prepare('SELECT COUNT(*) AS n, MAX(created_at) AS at FROM cash_closures')
    .get() as { n?: number; at?: string | null } | undefined;
  const session = db
    .prepare(`SELECT MAX(closed_at) AS at FROM cash_sessions WHERE status = 'closed'`)
    .get() as { at?: string | null } | undefined;
  const problem = db.prepare('SELECT MAX(created_at) AS at FROM local_diagnostics').get() as
    | { at?: string | null }
    | undefined;
  const closedAt = [timestampMs(closures?.at), timestampMs(session?.at)].filter(
    (v): v is number => v !== null,
  );
  return {
    installStartedAtMs: timestampMs(installStartedAt()),
    activeDays: countActiveBusinessDays(),
    completedOrders: Number(orders?.n ?? 0),
    launches: readInt(REVIEW_LAUNCH_COUNT_SETTING),
    closedShifts: Number(closures?.n ?? 0),
    lastShiftClosedAtMs: closedAt.length > 0 ? Math.max(...closedAt) : null,
    versionChangedAtMs: timestampMs(getSettingValue(REVIEW_VERSION_CHANGED_AT_SETTING)),
    lastProblemAtMs: timestampMs(problem?.at),
  };
}

export type ReviewEligibility = {
  channel: DistributionChannel;
  decision: ReviewPromptDecision;
  destination: string;
  /** Local numbers the card shows. */
  orders: number;
  days: number;
};

export function evaluateReviewEligibility(
  appVersion: string,
  nowMs: number = Date.now(),
): ReviewEligibility {
  const channel = resolveDistributionChannel();
  const signals = gatherReviewSignals();
  const state = readReviewPromptState();
  const decision = evaluateReviewPrompt({
    state,
    signals,
    nowMs,
    env: {
      channel,
      demo: isDemoMode(),
      offline: isOfflineMode(),
      canManageSettings: true, // the route is gated by settings.manage
      appVersion,
    },
  });
  const installMs = signals.installStartedAtMs;
  return {
    channel,
    decision,
    destination: REVIEW_CHANNEL_POLICY[channel].destination,
    orders: signals.completedOrders,
    days: installMs === null ? 0 : Math.max(0, Math.floor((nowMs - installMs) / 86_400_000)),
  };
}

/**
 * Records an owner action. `shown` is re-evaluated here so a client cannot raise the ask count
 * past what the rules allow. Returns false when a `shown` was refused.
 */
export function recordReviewAction(
  action: ReviewAction,
  appVersion: string,
  nowMs: number = Date.now(),
): boolean {
  const state = readReviewPromptState();
  if (action === 'shown') {
    const eligibility = evaluateReviewEligibility(appVersion, nowMs);
    if (!eligibility.decision.show) return false;
    writeReviewPromptState(
      applyReviewAction(state, 'shown', {
        nowMs,
        appVersion,
        moment: eligibility.decision.moment,
        completedOrders: eligibility.orders,
      }),
    );
    return true;
  }
  writeReviewPromptState(applyReviewAction(state, action, { nowMs }));
  return true;
}
