/** Gathers the facts behind the RevFlo activation nudge and stores the owner's answers. */

import { getDatabase, getSettingValue, parseDbTimestamp, upsertSettings } from '../db';
import {
  applyRevfloNudgeAction,
  evaluateRevfloNudge,
  parseRevfloNudgeState,
  revfloButtonBlocker,
  type RevfloNudgeAction,
  type RevfloNudgeDecision,
  type RevfloNudgeEnv,
  type RevfloNudgeState,
} from '../../shared/revflo-nudge';
import { isDemoMode } from '../demo/runtime';
import { hasPermission } from './authorization';
import { isRevfloActivated } from './connect/activation';
import { secureStorageAvailable } from './connect/credential';
import { readConnectSettings } from './connect/settings';
import { installStartedAt } from './install-age';
import { isOfflineMode } from './offline-mode';

export const REVFLO_STATE_SETTING = 'revflo_nudge_state';

export type RevfloViewer = { userId: string; role: string };

export function readRevfloNudgeState(): RevfloNudgeState {
  return parseRevfloNudgeState(getSettingValue(REVFLO_STATE_SETTING));
}

function timestampMs(value: string | null | undefined): number | null {
  const ms = parseDbTimestamp(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/** Turning RevFlo on is an owner action, so only the owner is asked while it is off. */
function canFinish(viewer: RevfloViewer): boolean {
  if (!hasPermission(viewer.userId, 'mobile-access.manage')) return false;
  if (readConnectSettings().enabled) return true;
  return viewer.role === 'owner' && hasPermission(viewer.userId, 'cloud.manage');
}

function readEnv(viewer: RevfloViewer): RevfloNudgeEnv {
  return {
    demo: isDemoMode(),
    offline: isOfflineMode(),
    onboardingComplete: getSettingValue('onboarding_completed') === 'true',
    activated: isRevfloActivated(),
    canFinish: canFinish(viewer),
    available: secureStorageAvailable(),
  };
}

function decide(env: RevfloNudgeEnv, nowMs: number): RevfloNudgeDecision {
  const db = getDatabase();
  const orders = db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE status = 'completed'`).get() as
    | { n?: number }
    | undefined;
  const problem = db.prepare('SELECT MAX(created_at) AS at FROM local_diagnostics').get() as
    | { at?: string | null }
    | undefined;
  return evaluateRevfloNudge({
    state: readRevfloNudgeState(),
    signals: {
      installStartedAtMs: timestampMs(installStartedAt()),
      completedOrders: Number(orders?.n ?? 0),
      lastProblemAtMs: timestampMs(problem?.at),
    },
    env,
    nowMs,
  });
}

export type RevfloNudgeEligibility = {
  activated: boolean;
  show: boolean;
  buttonVisible: boolean;
  reason: string | null;
};

export function evaluateRevfloEligibility(
  viewer: RevfloViewer,
  nowMs: number = Date.now(),
): RevfloNudgeEligibility {
  const env = readEnv(viewer);
  const decision = decide(env, nowMs);
  return {
    activated: env.activated,
    show: decision.show,
    buttonVisible: revfloButtonBlocker(env) === null,
    reason: decision.show ? null : decision.reason,
  };
}

/** `shown` is re-evaluated so a client cannot raise the ask count. Returns false when refused. */
export function recordRevfloAction(
  action: RevfloNudgeAction,
  viewer: RevfloViewer,
  nowMs: number = Date.now(),
): boolean {
  if (action === 'shown' && !evaluateRevfloEligibility(viewer, nowMs).show) return false;
  // The answer is store-wide, so it only counts from someone who could finish setup.
  if (!canFinish(viewer)) return false;
  const next = applyRevfloNudgeAction(readRevfloNudgeState(), action, nowMs);
  upsertSettings({ [REVFLO_STATE_SETTING]: JSON.stringify(next) });
  return true;
}
