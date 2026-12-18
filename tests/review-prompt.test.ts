/**
 * Store-review prompt: eligibility rules, destinations, channel detection, button visibility,
 * and the once-per-session nudge. Pure logic, no database.
 *
 * Usage: npm run test:review-prompt
 */
import assert from 'node:assert/strict';
import {
  EMPTY_REVIEW_PROMPT_STATE,
  REVIEW_CHANNEL_POLICY,
  REVIEW_DESTINATIONS,
  REVIEW_PROMPT_DEFAULTS,
  REVIEW_SUPPRESSED_PATHS,
  applyReviewAction,
  evaluateReviewPrompt,
  isAllowedReviewUrl,
  isReviewDestinationId,
  parseReviewPromptState,
  reviewButtonDestination,
  type DistributionChannel,
  type ReviewClientEnv,
  type ReviewPromptEnv,
  type ReviewPromptSignals,
  type ReviewPromptState,
} from '../shared/review-prompt';
import { isStoreBuild, resolveDistributionChannel } from '../main/build-flavor';
import { isReviewSurfaceVisible } from '../frontend/src/lib/review-visibility';
import {
  claimReviewNudge,
  resetReviewNudgeForTests,
  reviewNudgeMode,
} from '../frontend/src/lib/review-nudge';
import { SUPPRESSED_FEATURE_TIPS_PATHS } from '../frontend/src/lib/feature-tips';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-01T12:00:00.000Z');

const signals: ReviewPromptSignals = {
  installStartedAtMs: NOW - 60 * DAY,
  activeDays: 20,
  completedOrders: 340,
  launches: 12,
  closedShifts: 9,
  lastShiftClosedAtMs: NOW - 10 * 60 * 1000,
  versionChangedAtMs: NOW - 30 * DAY,
  lastProblemAtMs: null,
};
const client: ReviewClientEnv = {
  isMainWindow: true,
  onboardingComplete: true,
  tourActive: false,
  blockingDialogOpen: false,
  cartItemCount: 0,
  pathname: '/dashboard/',
  storeHealthNeedsAttention: false,
  otherProactiveSurfaceShown: false,
};
const env: ReviewPromptEnv = {
  channel: 'msstore',
  demo: false,
  offline: false,
  canManageSettings: true,
  appVersion: '3.19.0',
  client,
};
const state: ReviewPromptState = { ...EMPTY_REVIEW_PROMPT_STATE };

function decide(
  over: {
    state?: Partial<ReviewPromptState>;
    signals?: Partial<ReviewPromptSignals>;
    env?: Partial<ReviewPromptEnv>;
    client?: Partial<ReviewClientEnv>;
    config?: Partial<typeof REVIEW_PROMPT_DEFAULTS>;
  } = {},
) {
  return evaluateReviewPrompt({
    config: {
      ...REVIEW_PROMPT_DEFAULTS,
      ...over.config,
    } as typeof REVIEW_PROMPT_DEFAULTS,
    state: { ...state, ...over.state },
    signals: { ...signals, ...over.signals },
    env: { ...env, ...over.env, client: { ...client, ...over.client } },
    nowMs: NOW,
  });
}

function reasonOf(result: ReturnType<typeof decide>): string {
  assert.equal(result.show, false, 'expected a refusal');
  return result.show ? '' : result.reason;
}

function run(): void {
  // 1. The happy path and its moment.
  const ok = decide();
  assert.deepEqual(ok, { show: true, moment: 'dayClose', variant: 'dayClose' });

  // 2. Every hard blocker, one at a time.
  const blockers: Array<[string, Parameters<typeof decide>[0], string]> = [
    ['kill switch', { config: { enabled: false } }, 'kill_switch'],
    ['demo', { env: { demo: true } }, 'demo_mode'],
    ['offline', { env: { offline: true } }, 'offline'],
    ['no settings.manage', { env: { canManageSettings: false } }, 'no_permission'],
    ['not main window', { client: { isMainWindow: false } }, 'not_main_window'],
    ['channel mas', { env: { channel: 'mas' } }, 'channel_not_proactive'],
    ['channel direct', { env: { channel: 'direct' } }, 'channel_not_proactive'],
    ['declined', { state: { declined: true } }, 'declined'],
    ['already reviewed', { state: { completed: true } }, 'already_reviewed'],
    ['lifetime cap', { state: { asks: 3 } }, 'lifetime_cap'],
    ['cooldown', { state: { asks: 1, lastAskedAt: NOW - 10 * DAY } }, 'cooldown'],
    [
      'snooze',
      {
        state: {
          asks: 1,
          lastAskedAt: NOW - 60 * DAY,
          snoozedUntil: NOW + DAY,
        },
      },
      'snoozed',
    ],
    [
      'asked this version',
      {
        state: {
          asks: 1,
          lastAskedAt: NOW - 60 * DAY,
          lastVersionAsked: '3.19.0',
        },
      },
      'asked_this_version',
    ],
    ['post update quiet', { signals: { versionChangedAtMs: NOW - DAY } }, 'post_update_quiet'],
    ['post problem quiet', { signals: { lastProblemAtMs: NOW - 2 * DAY } }, 'post_problem_quiet'],
    ['onboarding incomplete', { client: { onboardingComplete: false } }, 'onboarding_incomplete'],
    ['guided tour', { client: { tourActive: true } }, 'tour_active'],
    ['blocking dialog', { client: { blockingDialogOpen: true } }, 'blocking_dialog'],
    ['cart has items', { client: { cartItemCount: 2 } }, 'cart_has_items'],
    ['store health', { client: { storeHealthNeedsAttention: true } }, 'store_health'],
    ['other surface', { client: { otherProactiveSurfaceShown: true } }, 'other_surface'],
  ];
  for (const [name, over, reason] of blockers) {
    assert.equal(reasonOf(decide(over)), reason, name);
  }
  for (const route of REVIEW_SUPPRESSED_PATHS) {
    assert.equal(reasonOf(decide({ client: { pathname: route } })), 'suppressed_route', route);
    assert.equal(reasonOf(decide({ client: { pathname: `${route}/` } })), 'suppressed_route');
  }
  // The server-side evaluation has no renderer facts and skips those vetoes.
  assert.equal(
    evaluateReviewPrompt({
      state,
      signals,
      env: { ...env, client: undefined },
      nowMs: NOW,
    }).show,
    true,
  );

  // 3. Thresholds are floors.
  const floors: Array<[Partial<ReviewPromptSignals>, string]> = [
    [{ installStartedAtMs: NOW - 3 * DAY }, 'below_install_days'],
    [{ installStartedAtMs: null }, 'install_age_unknown'],
    [{ activeDays: 2 }, 'below_active_days'],
    [{ completedOrders: 40 }, 'below_orders'],
    [{ launches: 1 }, 'below_launches'],
    [{ closedShifts: 0 }, 'below_closed_shifts'],
  ];
  for (const [over, reason] of floors) assert.equal(reasonOf(decide({ signals: over })), reason);

  // 4. Moments: day close, order milestone, neither.
  const stale = { lastShiftClosedAtMs: NOW - 5 * 60 * 60 * 1000 };
  assert.equal(
    reasonOf(
      decide({
        signals: { ...stale, completedOrders: 340 },
        state: { ordersAtLastAsk: 100 },
      }),
    ),
    'no_moment',
    'a stale close with no new milestone is not a moment',
  );
  assert.deepEqual(
    decide({
      signals: { ...stale, completedOrders: 520 },
      state: { ordersAtLastAsk: 340 },
    }),
    {
      show: true,
      moment: 'milestone',
      variant: 'milestone',
    },
  );
  assert.equal(
    reasonOf(
      decide({
        signals: { ...stale, lastShiftClosedAtMs: null, completedOrders: 340 },
        state: { ordersAtLastAsk: 340 },
      }),
    ),
    'no_moment',
    'a launch alone is never a moment',
  );
  assert.equal(
    reasonOf(
      decide({
        signals: { lastShiftClosedAtMs: NOW + 60_000 },
        state: { ordersAtLastAsk: 340 },
      }),
    ),
    'no_moment',
    'a close time in the future is not a moment',
  );

  // 5. Variants rotate: moment, the other one, then the last note.
  const second = decide({
    state: {
      asks: 1,
      lastAskedAt: NOW - 60 * DAY,
      lastVersionAsked: '3.18.0',
      lastMoment: 'dayClose',
    },
  });
  assert.deepEqual(second, {
    show: true,
    moment: 'dayClose',
    variant: 'milestone',
  });
  const third = decide({
    state: {
      asks: 2,
      lastAskedAt: NOW - 60 * DAY,
      lastVersionAsked: '3.18.0',
      lastMoment: 'milestone',
    },
  });
  assert.deepEqual(third, {
    show: true,
    moment: 'dayClose',
    variant: 'lastAsk',
  });

  // 6. State: actions are terminal where they should be; corrupt JSON never throws.
  const shown = applyReviewAction(state, 'shown', {
    nowMs: NOW,
    appVersion: '3.19.0',
    moment: 'dayClose',
    completedOrders: 340,
  });
  assert.equal(shown.asks, 1);
  assert.equal(shown.ordersAtLastAsk, 340);
  assert.equal(decide({ state: shown }).show, false, 'right after an ask nothing more is shown');
  const snoozed = applyReviewAction(shown, 'snoozed', { nowMs: NOW });
  assert.equal(snoozed.snoozedUntil, NOW + 30 * DAY);
  assert.equal(applyReviewAction(shown, 'declined', { nowMs: NOW }).declined, true);
  assert.equal(applyReviewAction(shown, 'accepted', { nowMs: NOW }).completed, true);
  for (const raw of [null, '', '{', 'null', '[]', '"x"', '{"asks":"many","lastAction":"boom"}']) {
    const parsed = parseReviewPromptState(raw);
    assert.equal(parsed.asks, 0, `corrupt state ${String(raw)} falls back`);
    assert.equal(parsed.lastAction, null);
  }
  assert.deepEqual(parseReviewPromptState(JSON.stringify(shown)), shown, 'state round-trips');

  // 7. Channel table and destinations.
  const channels: DistributionChannel[] = [
    'mas',
    'msstore',
    'snap',
    'flatpak',
    'appimage',
    'direct',
  ];
  assert.deepEqual(Object.keys(REVIEW_CHANNEL_POLICY).sort(), [...channels].sort());
  assert.equal(
    REVIEW_CHANNEL_POLICY.mas.proactive,
    false,
    'Guideline 5.6.1: no proactive card on MAS',
  );
  assert.equal(REVIEW_CHANNEL_POLICY.mas.persistentButton, true);
  assert.equal(REVIEW_CHANNEL_POLICY.msstore.proactive, true);
  assert.equal(REVIEW_CHANNEL_POLICY.msstore.persistentButton, true);
  for (const c of ['snap', 'flatpak', 'appimage', 'direct'] as const) {
    assert.equal(REVIEW_CHANNEL_POLICY[c].proactive, false, c);
    assert.equal(REVIEW_CHANNEL_POLICY[c].persistentButton, false, c);
    assert.equal(REVIEW_CHANNEL_POLICY[c].destination, 'github', c);
    assert.equal(reviewButtonDestination(c), null, c);
  }
  assert.equal(reviewButtonDestination('mas'), 'mas');
  assert.equal(reviewButtonDestination('msstore'), 'msstore');
  assert.equal(
    REVIEW_DESTINATIONS.mas.url,
    'https://apps.apple.com/app/id6763136018?action=write-review',
  );
  assert.equal(
    REVIEW_DESTINATIONS.msstore.url,
    'ms-windows-store://review/?ProductId=9N1MD6585P4Q',
  );

  // 8. Allowlist: exact URLs only; renderer names an id, never a URL.
  for (const url of [
    REVIEW_DESTINATIONS.mas.url,
    REVIEW_DESTINATIONS.msstore.url,
    REVIEW_DESTINATIONS.msstore.fallbackUrl,
    REVIEW_DESTINATIONS.github.url,
  ]) {
    assert.equal(isAllowedReviewUrl(url), true, String(url));
  }
  for (const url of [
    'https://apps.apple.com/app/id6763136018?action=write-review&x=1',
    'https://apps.apple.com.evil.test/app/id6763136018?action=write-review',
    'http://apps.apple.com/app/id6763136018?action=write-review',
    'ms-windows-store://review/?ProductId=OTHER',
    'ms-windows-store://pdp/?ProductId=9N1MD6585P4Q',
    'ms-settings:',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://github.com/FreeOpenSourcePOS/FloCafe/',
    'https://github.com/FreeOpenSourcePOS/FloCafe.evil.test',
    '',
    null,
    undefined,
    42,
    { url: REVIEW_DESTINATIONS.github.url },
  ]) {
    assert.equal(isAllowedReviewUrl(url), false, String(url));
  }
  for (const id of ['mas', 'msstore', 'github']) assert.equal(isReviewDestinationId(id), true);
  for (const id of ['https://github.com', 'MAS', '__proto__', 'constructor', '', null, 7]) {
    assert.equal(isReviewDestinationId(id), false, String(id));
  }

  // 9. Channel detection from the environment; isStoreBuild() keeps its behaviour.
  const saved = {
    env: { ...process.env },
    platform: process.platform,
    execPath: process.execPath,
    mas: (process as NodeJS.Process & { mas?: boolean }).mas,
  };
  const setPlatform = (platform: string, execPath = saved.execPath) => {
    Object.defineProperty(process, 'platform', {
      value: platform,
      configurable: true,
    });
    Object.defineProperty(process, 'execPath', {
      value: execPath,
      configurable: true,
    });
  };
  const clear = () => {
    for (const key of ['MAS_BUILD', 'SNAP', 'FLATPAK_ID', 'APPIMAGE']) delete process.env[key];
    (process as NodeJS.Process & { mas?: boolean }).mas = undefined;
    setPlatform('darwin');
  };
  try {
    clear();
    assert.equal(resolveDistributionChannel(), 'direct');
    assert.equal(isStoreBuild(), false);
    process.env.MAS_BUILD = '1';
    assert.equal(resolveDistributionChannel(), 'mas');
    assert.equal(isStoreBuild(), true, 'isStoreBuild stays true for MAS');
    clear();
    (process as NodeJS.Process & { mas?: boolean }).mas = true;
    assert.equal(resolveDistributionChannel(), 'mas');
    clear();
    setPlatform('win32', 'C:\\Program Files\\WindowsApps\\Flo\\Flo.exe');
    assert.equal(resolveDistributionChannel(), 'msstore');
    assert.equal(isStoreBuild(), true, 'isStoreBuild stays true for MSIX');
    setPlatform('win32', 'C:\\Users\\a\\AppData\\Local\\Programs\\Flo\\Flo.exe');
    assert.equal(resolveDistributionChannel(), 'direct');
    assert.equal(isStoreBuild(), false);
    clear();
    setPlatform('linux');
    assert.equal(resolveDistributionChannel(), 'direct');
    process.env.APPIMAGE = '/tmp/Flo.AppImage';
    assert.equal(resolveDistributionChannel(), 'appimage');
    process.env.FLATPAK_ID = 'org.flo.Cafe';
    assert.equal(resolveDistributionChannel(), 'flatpak');
    process.env.SNAP = '/snap/flocafe/1';
    assert.equal(resolveDistributionChannel(), 'snap');
    assert.equal(isStoreBuild(), false, 'Linux packages are not store builds');
    clear();
    process.env.SNAP = '/snap/flocafe/1';
    assert.equal(resolveDistributionChannel(), 'direct', 'SNAP is ignored off Linux');
  } finally {
    for (const key of ['MAS_BUILD', 'SNAP', 'FLATPAK_ID', 'APPIMAGE']) {
      if (saved.env[key] === undefined) delete process.env[key];
      else process.env[key] = saved.env[key];
    }
    (process as NodeJS.Process & { mas?: boolean }).mas = saved.mas;
    setPlatform(saved.platform, saved.execPath);
  }

  // 10. Button visibility mirrors the Support surface, plus the channel flag and demo.
  const visible = {
    channelButton: true,
    canManageSettings: true,
    cartItemCount: 0,
    pathname: '/dashboard/',
    demo: false,
  };
  assert.equal(isReviewSurfaceVisible(visible), true, 'owner sees it on idle pages');
  assert.equal(isReviewSurfaceVisible({ ...visible, channelButton: false }), false, 'channel flag');
  assert.equal(isReviewSurfaceVisible({ ...visible, canManageSettings: false }), false, 'staff');
  assert.equal(isReviewSurfaceVisible({ ...visible, cartItemCount: 1 }), false, 'cart has items');
  assert.equal(isReviewSurfaceVisible({ ...visible, demo: true }), false, 'demo');
  for (const route of [
    '/kds',
    '/kds/',
    '/kds-standalone/',
    '/server-standalone/',
    '/customer-display/',
  ]) {
    assert.equal(isReviewSurfaceVisible({ ...visible, pathname: route }), false, route);
  }
  // Prompt state has no input here: the button outlives every answer the owner gives.
  assert.equal(Object.keys(visible).includes('declined'), false);
  assert.equal(
    isReviewSurfaceVisible({ ...visible, pathname: '/pos' }),
    true,
    '/pos is not hidden by the button rules',
  );

  // 11. The nudge plays once per session and swaps rotation for a highlight under reduced motion.
  resetReviewNudgeForTests();
  assert.equal(claimReviewNudge(), true, 'first request plays');
  assert.equal(claimReviewNudge(), false, 'a re-render, route change or refocus does not replay');
  assert.equal(claimReviewNudge(), false);
  assert.equal(reviewNudgeMode(false), 'wiggle');
  assert.equal(reviewNudgeMode(true), 'highlight');
  resetReviewNudgeForTests();

  // 12. The suppressed-route list cannot drift from the feature-tips list.
  assert.deepEqual([...REVIEW_SUPPRESSED_PATHS].sort(), [...SUPPRESSED_FEATURE_TIPS_PATHS].sort());

  console.log('review-prompt: all checks passed');
}

run();
