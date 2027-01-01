/** RevFlo nudge rules: state parsing, blockers, thresholds and actions. Usage: npm run test:revflo-nudge */
import assert from 'node:assert/strict';
import {
  EMPTY_REVFLO_NUDGE_STATE,
  REVFLO_NUDGE_DEFAULTS,
  applyRevfloNudgeAction,
  evaluateRevfloNudge,
  parseRevfloNudgeState,
  revfloButtonBlocker,
  type RevfloNudgeEnv,
  type RevfloNudgeSignals,
  type RevfloNudgeState,
} from '../shared/revflo-nudge';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-15T12:00:00Z');

const env: RevfloNudgeEnv = {
  demo: false,
  offline: false,
  onboardingComplete: true,
  activated: false,
  canFinish: true,
  available: true,
};
const signals: RevfloNudgeSignals = {
  installStartedAtMs: NOW - 3 * DAY,
  completedOrders: 20,
  lastProblemAtMs: null,
};

function reason(
  over: {
    env?: Partial<RevfloNudgeEnv>;
    signals?: Partial<RevfloNudgeSignals>;
    state?: Partial<RevfloNudgeState>;
  } = {},
): string | null {
  const decision = evaluateRevfloNudge({
    env: { ...env, ...over.env },
    signals: { ...signals, ...over.signals },
    state: { ...EMPTY_REVFLO_NUDGE_STATE, ...over.state },
    nowMs: NOW,
  });
  return decision.show ? null : decision.reason;
}

assert.equal(reason(), null, 'the exact thresholds are enough');

for (const [over, expected] of [
  [{ demo: true }, 'demo_mode'],
  [{ offline: true }, 'offline'],
  [{ onboardingComplete: false }, 'onboarding_incomplete'],
  [{ activated: true }, 'activated'],
  [{ canFinish: false }, 'no_permission'],
  [{ available: false }, 'unavailable'],
] as const) {
  assert.equal(reason({ env: over }), expected);
  assert.equal(revfloButtonBlocker({ ...env, ...over }), expected, 'the button hides too');
}

assert.equal(reason({ signals: { installStartedAtMs: NOW - 3 * DAY + 1 } }), 'below_install_days');
assert.equal(reason({ signals: { installStartedAtMs: null } }), 'install_age_unknown');
assert.equal(reason({ signals: { completedOrders: 19 } }), 'below_orders');
assert.equal(reason({ signals: { lastProblemAtMs: NOW - 6 * DAY } }), 'post_problem_quiet');
assert.equal(reason({ signals: { lastProblemAtMs: NOW - 7 * DAY } }), null);
assert.equal(reason({ state: { declined: true } }), 'declined');
assert.equal(reason({ state: { asks: 4 } }), 'lifetime_cap');
assert.equal(reason({ state: { asks: 3 } }), null);
assert.equal(reason({ state: { asks: 1, lastAskedAt: NOW - 13 * DAY } }), 'cooldown');
assert.equal(reason({ state: { asks: 1, lastAskedAt: NOW - 14 * DAY } }), null);
assert.equal(reason({ state: { snoozedUntil: NOW + 1 } }), 'snoozed');
assert.equal(
  evaluateRevfloNudge({
    env,
    signals,
    state: EMPTY_REVFLO_NUDGE_STATE,
    nowMs: NOW,
    config: { ...REVFLO_NUDGE_DEFAULTS, enabled: false },
  }).show,
  false,
  'the kill switch wins',
);

for (const raw of [null, '', '{bad', 'null', '[1]', '{"asks":"2","declined":"yes"}']) {
  assert.deepEqual(parseRevfloNudgeState(raw), EMPTY_REVFLO_NUDGE_STATE, `state ${raw}`);
}

const shown = applyRevfloNudgeAction(EMPTY_REVFLO_NUDGE_STATE, 'shown', NOW);
assert.deepEqual([shown.asks, shown.lastAskedAt], [1, NOW]);
for (const action of ['accepted', 'snoozed'] as const) {
  const next = applyRevfloNudgeAction(shown, action, NOW);
  assert.equal(next.snoozedUntil, NOW + 14 * DAY, `${action} snoozes`);
  assert.equal(next.declined, false, `${action} is not permanent`);
}
assert.equal(applyRevfloNudgeAction(shown, 'declined', NOW).declined, true);

console.log('revflo-nudge: all checks passed');
