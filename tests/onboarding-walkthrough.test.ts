import assert from 'node:assert/strict';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const FRONTEND_SRC = path.resolve(ROOT, 'frontend/src');
const Module = require('node:module') as {
  _resolveFilename: (...args: unknown[]) => string;
};
const originalResolveFilename = Module._resolveFilename;

Module._resolveFilename = function (
  request: string,
  parent: unknown,
  isMain: boolean,
  options?: unknown,
) {
  let resolved = request;
  if (request.startsWith('@/')) {
    resolved = path.resolve(FRONTEND_SRC, request.slice(2));
  } else if (request.startsWith('@shared/')) {
    resolved = path.resolve(ROOT, 'shared', request.slice('@shared/'.length));
  }
  return originalResolveFilename.call(this, resolved, parent, isMain, options);
};

// Minimal fake window/storage so demo.ts + onboarding.ts run cleanly in Node.
const backingStore = new Map<string, string>();
const dispatchedEvents: { type: string; detail?: unknown }[] = [];
const fakeStorage = {
  getItem: (key: string) => backingStore.get(key) ?? null,
  setItem: (key: string, value: string) => {
    backingStore.set(key, value);
  },
  removeItem: (key: string) => {
    backingStore.delete(key);
  },
};
Object.assign(globalThis, {
  window: {
    localStorage: fakeStorage,
    dispatchEvent: (evt: { type: string; detail?: unknown }) => {
      dispatchedEvents.push({ type: evt.type, detail: evt.detail });
      return true;
    },
  },
  localStorage: fakeStorage,
});

const demo = require('../frontend/src/lib/demo') as typeof import('../frontend/src/lib/demo');
const onboarding =
  require('../frontend/src/lib/onboarding') as typeof import('../frontend/src/lib/onboarding');

function makeTenant(role: string, permissionIds?: string[]) {
  return {
    id: 1,
    business_name: 'Test Cafe',
    role,
    plan: 'free',
    status: 'active',
    ...(permissionIds ? { permission_ids: permissionIds } : {}),
  } as unknown as import('../frontend/src/lib/types').Tenant;
}

const fakeUser = { id: 'u-1' };

function run(): void {
  // 1. Role, surface, and Demo Mode gating
  assert.equal(
    onboarding.isOnboardingEligible({
      pathname: '/pos',
      user: fakeUser,
      currentTenant: makeTenant('owner'),
      demoMode: false,
    }),
    true,
    'owner on /pos is eligible',
  );
  assert.equal(
    onboarding.isOnboardingEligible({
      pathname: '/pos/',
      user: fakeUser,
      currentTenant: makeTenant('owner'),
      demoMode: false,
    }),
    true,
    'trailing-slash desktop path /pos/ is eligible',
  );
  assert.equal(
    onboarding.isOnboardingEligible({
      pathname: '/pos//',
      user: fakeUser,
      currentTenant: makeTenant('owner'),
      demoMode: false,
    }),
    true,
    'multiple trailing slashes on /pos// normalize cleanly via normalizePathname',
  );
  assert.equal(
    onboarding.isOnboardingEligible({
      pathname: '/settings',
      user: fakeUser,
      currentTenant: makeTenant('manager', ['settings.manage']),
      demoMode: false,
    }),
    false,
    'manager with settings.manage is NOT eligible on live store (owner-only)',
  );
  assert.equal(
    onboarding.isOnboardingEligible({
      pathname: '/pos',
      user: fakeUser,
      currentTenant: makeTenant('owner', []),
      demoMode: false,
    }),
    false,
    'owner lacking demo-mode.manage is NOT eligible on live store',
  );
  for (const role of ['manager', 'cashier', 'server', 'chef']) {
    assert.equal(
      onboarding.isOnboardingEligible({
        pathname: '/pos',
        user: fakeUser,
        currentTenant: makeTenant(role),
        demoMode: false,
      }),
      false,
      `${role} on live store is NOT eligible`,
    );
  }
  assert.equal(
    onboarding.isOnboardingEligible({
      pathname: '/pos',
      user: null,
      currentTenant: makeTenant('owner'),
      demoMode: true,
    }),
    false,
    'unauthenticated user is never eligible',
  );

  // Blocked paths must never show onboarding — not for owner, not in Demo Mode.
  const blockedSamples = [
    '/kds',
    '/kds/',
    '/kds///',
    '/kds-standalone',
    '/kds-standalone/board',
    '/customer-display',
    '/customer-display/pair',
    '/server-standalone',
    '/auth/login',
    '/auth/recover',
    '/setup',
    '/setup/',
    '/trust',
    '',
  ];
  for (const blockedPath of blockedSamples) {
    assert.equal(
      onboarding.isOnboardingEligible({
        pathname: blockedPath,
        user: fakeUser,
        currentTenant: makeTenant('owner'),
        demoMode: false,
      }),
      false,
      `owner must be blocked on ${blockedPath || '(empty)'}`,
    );
    assert.equal(
      onboarding.isOnboardingEligible({
        pathname: blockedPath,
        user: fakeUser,
        currentTenant: makeTenant('owner'),
        demoMode: true,
      }),
      false,
      `demo mode must be blocked on ${blockedPath || '(empty)'}`,
    );
  }

  // Demo Mode enables onboarding on interactive dashboard routes for staff with pos.use,
  // but excludes non-POS roles (e.g. chef without pos.use) so checklist links never bounce.
  assert.equal(
    onboarding.isOnboardingEligible({
      pathname: '/pos',
      user: fakeUser,
      currentTenant: makeTenant('cashier'),
      demoMode: true,
    }),
    true,
    'demo mode cashier with pos.use on /pos is eligible',
  );
  assert.equal(
    onboarding.isOnboardingEligible({
      pathname: '/support',
      user: fakeUser,
      currentTenant: makeTenant('chef'),
      demoMode: true,
    }),
    false,
    'demo mode chef without pos.use is NOT eligible',
  );
  assert.equal(
    onboarding.canUseOnboardingForTenant(makeTenant('chef'), true),
    false,
    'canUseOnboardingForTenant returns false for non-POS role in Demo Mode',
  );

  // Demo Mode step gating:
  // - demo_complete_payment requires orders.create + bills.generate + payments.take
  // - demo_view_receipt requires printing.execute
  // - demo_explore_settings picks destination and copy matching catalog.manage -> orders.read -> settings.view (or omits)
  const ownerDemoSteps = onboarding.getChecklistSteps(true, makeTenant('owner'));
  assert.deepEqual(
    ownerDemoSteps.map((s) => s.id),
    ['demo_add_item', 'demo_complete_payment', 'demo_view_receipt', 'demo_explore_settings'],
    'owner gets all 4 Demo steps',
  );
  const ownerDemoExplore = ownerDemoSteps.find((step) => step.id === 'demo_explore_settings');
  assert.equal(
    ownerDemoExplore?.href,
    '/products',
    'owner routes demo_explore_settings to /products',
  );
  assert.equal(ownerDemoExplore?.titleKey, 'demoStepExploreTitle');
  assert.equal(ownerDemoExplore?.descriptionKey, 'demoStepExploreDesc');

  const managerDemoExplore = onboarding
    .getChecklistSteps(true, makeTenant('manager'))
    .find((step) => step.id === 'demo_explore_settings');
  assert.equal(
    managerDemoExplore?.href,
    '/products',
    'manager with catalog.manage routes demo_explore_settings to /products',
  );

  const cashierDemoSteps = onboarding.getChecklistSteps(true, makeTenant('cashier'));
  assert.deepEqual(
    cashierDemoSteps.map((s) => s.id),
    ['demo_add_item', 'demo_complete_payment', 'demo_view_receipt', 'demo_explore_settings'],
    'default cashier has payment and printing permissions and gets all 4 Demo steps',
  );
  const cashierDemoExplore = cashierDemoSteps.find((step) => step.id === 'demo_explore_settings');
  assert.equal(
    cashierDemoExplore?.href,
    '/orders',
    'cashier without catalog.manage falls back to /orders for demo_explore_settings',
  );
  assert.equal(
    cashierDemoExplore?.titleKey,
    'demoStepExploreOrdersTitle',
    'cashier /orders step uses orders-specific title key',
  );
  assert.equal(
    cashierDemoExplore?.descriptionKey,
    'demoStepExploreOrdersDesc',
    'cashier /orders step uses orders-specific description key',
  );

  const serverDemoSteps = onboarding.getChecklistSteps(true, makeTenant('server'));
  assert.deepEqual(
    serverDemoSteps.map((s) => s.id),
    ['demo_add_item', 'demo_view_receipt', 'demo_explore_settings'],
    'server without bills.generate/payments.take omits demo_complete_payment',
  );
  const serverDemoExplore = serverDemoSteps.find((step) => step.id === 'demo_explore_settings');
  assert.equal(serverDemoExplore?.href, '/orders');
  assert.equal(serverDemoExplore?.titleKey, 'demoStepExploreOrdersTitle');

  const restrictedCashierSteps = onboarding.getChecklistSteps(
    true,
    makeTenant('cashier', ['pos.use', 'orders.read']),
  );
  assert.deepEqual(
    restrictedCashierSteps.map((s) => s.id),
    ['demo_add_item', 'demo_explore_settings'],
    'restricted cashier lacking payments.take and printing.execute omits payment and receipt steps',
  );
  assert.equal(restrictedCashierSteps[1].href, '/orders');
  assert.equal(restrictedCashierSteps[1].titleKey, 'demoStepExploreOrdersTitle');

  const noPrintCashierSteps = onboarding.getChecklistSteps(
    true,
    makeTenant('cashier', ['pos.use', 'orders.create', 'bills.generate', 'payments.take']),
  );
  assert.deepEqual(
    noPrintCashierSteps.map((s) => s.id),
    ['demo_add_item', 'demo_complete_payment'],
    'cashier lacking printing.execute omits demo_view_receipt while keeping payment step',
  );

  const settingsOnlyDemoExplore = onboarding
    .getChecklistSteps(true, makeTenant('cashier', ['pos.use', 'settings.view']))
    .find((step) => step.id === 'demo_explore_settings');
  assert.equal(
    settingsOnlyDemoExplore?.href,
    '/settings',
    'staff with only pos.use and settings.view falls back to /settings',
  );
  assert.equal(settingsOnlyDemoExplore?.titleKey, 'demoStepExploreSettingsTitle');
  assert.equal(settingsOnlyDemoExplore?.descriptionKey, 'demoStepExploreSettingsDesc');

  const posOnlySteps = onboarding.getChecklistSteps(true, makeTenant('cashier', ['pos.use']));
  assert.deepEqual(
    posOnlySteps.map((s) => s.id),
    ['demo_add_item'],
    'staff with only pos.use sees only demo_add_item so 100% completion stays reachable',
  );
  console.log('✓ role, surface, and demo-mode gating verified');

  // 2. localStorage persistence, mode isolation, and error resilience
  backingStore.clear();
  const initialLive = onboarding.readOnboardingState('live');
  assert.deepEqual(initialLive, {
    dismissed: false,
    collapsed: false,
    completedSteps: [],
    tourCompleted: false,
  });

  onboarding.writeOnboardingState('live', {
    dismissed: true,
    collapsed: false,
    completedSteps: ['explore_pos', 'explore_pos'],
    tourCompleted: true,
  });
  const savedLive = onboarding.readOnboardingState('live');
  assert.equal(savedLive.dismissed, true);
  assert.deepEqual(savedLive.completedSteps, ['explore_pos']);
  assert.equal(savedLive.tourCompleted, true);
  // Demo storage remains independent from live dismissal.
  assert.equal(onboarding.readOnboardingState('demo').dismissed, false);

  const reopened = onboarding.reopenOnboardingGuide('live');
  assert.equal(reopened.dismissed, false);
  assert.equal(reopened.collapsed, false);
  assert.deepEqual(reopened.completedSteps, ['explore_pos']);

  const afterDemoStep = onboarding.markOnboardingStepDone('demo', 'demo_add_item');
  assert.deepEqual(afterDemoStep.completedSteps, ['demo_add_item']);
  const unchangedRef = onboarding.markOnboardingStepDone(
    'demo',
    'demo_add_item',
    undefined,
    afterDemoStep,
  );
  assert.equal(
    unchangedRef,
    afterDemoStep,
    'markOnboardingStepDone preserves state reference when step is already complete',
  );
  const afterSecondDemoStep = onboarding.markOnboardingStepDone(
    'demo',
    'demo_complete_payment',
    undefined,
    afterDemoStep,
  );
  assert.deepEqual(afterSecondDemoStep.completedSteps, ['demo_add_item', 'demo_complete_payment']);
  onboarding.clearDemoOnboardingState();
  assert.deepEqual(onboarding.readOnboardingState('demo').completedSteps, []);
  assert.deepEqual(onboarding.readOnboardingState('live').completedSteps, ['explore_pos']);

  // Corrupt JSON falls back safely to defaults.
  backingStore.set(onboarding.ONBOARDING_LIVE_STORAGE_KEY, '{broken json');
  assert.deepEqual(onboarding.readOnboardingState('live'), {
    dismissed: false,
    collapsed: false,
    completedSteps: [],
    tourCompleted: false,
  });

  // Throwing storage (SecurityError / QuotaExceededError) never crashes.
  const throwingStorage = {
    getItem: () => {
      throw new Error('SecurityError');
    },
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
    removeItem: () => {
      throw new Error('SecurityError');
    },
  };
  assert.deepEqual(onboarding.readOnboardingState('live', throwingStorage), {
    dismissed: false,
    collapsed: false,
    completedSteps: [],
    tourCompleted: false,
  });
  assert.equal(
    onboarding.writeOnboardingState('live', initialLive, throwingStorage),
    false,
    'QuotaExceededError returns false instead of throwing',
  );
  onboarding.clearDemoOnboardingState(throwingStorage);

  // Exiting Demo Mode back to live clears demo onboarding state and emits event.
  backingStore.clear();
  dispatchedEvents.length = 0;
  demo.setDemoMode(false);
  onboarding.writeOnboardingState('live', {
    dismissed: true,
    collapsed: false,
    completedSteps: ['customize_menu'],
    tourCompleted: false,
  });
  demo.setDemoMode(true);
  onboarding.writeOnboardingState('demo', {
    dismissed: true,
    collapsed: false,
    completedSteps: ['demo_add_item'],
    tourCompleted: true,
  });
  dispatchedEvents.length = 0;
  demo.setDemoMode(false);
  assert.equal(
    onboarding.readOnboardingState('demo').dismissed,
    false,
    'exiting demo resets demo walkthrough so next entry shows fresh guide',
  );
  assert.equal(
    onboarding.readOnboardingState('live').dismissed,
    true,
    'exiting demo preserves live onboarding state',
  );
  assert.equal(
    onboarding.ONBOARDING_DEMO_STORAGE_KEY,
    demo.DEMO_ONBOARDING_KEY,
    'onboarding reuses shared DEMO_ONBOARDING_KEY from demo.ts',
  );
  assert.equal(
    onboarding.ONBOARDING_EVENT_DEMO_MODE_CHANGED,
    demo.DEMO_MODE_CHANGED_EVENT,
    'onboarding reuses shared DEMO_MODE_CHANGED_EVENT from demo.ts',
  );
  assert.deepEqual(
    dispatchedEvents,
    [
      {
        type: onboarding.ONBOARDING_EVENT_DEMO_MODE_CHANGED,
        detail: { demo: false, previous: true },
      },
    ],
    'setDemoMode(false) dispatches exact exit payload { demo: false, previous: true }',
  );

  // QuotaExceededError on setItem must still clear DEMO_ONBOARDING_KEY on exit and still carry
  // reopened state in dispatchOnboardingOpen / dispatchOnboardingStartTour events.
  demo.setDemoMode(true);
  onboarding.writeOnboardingState('demo', {
    dismissed: true,
    collapsed: false,
    completedSteps: ['demo_add_item'],
    tourCompleted: false,
  });
  const originalSetItem = fakeStorage.setItem;
  fakeStorage.setItem = () => {
    throw new Error('QuotaExceededError');
  };
  try {
    demo.setDemoMode(false);
    assert.equal(
      backingStore.has(demo.DEMO_ONBOARDING_KEY),
      false,
      'exiting demo still removes DEMO_ONBOARDING_KEY even when setItem throws',
    );

    dispatchedEvents.length = 0;
    onboarding.dispatchOnboardingOpen('live');
    assert.equal(dispatchedEvents.length, 1);
    assert.equal(dispatchedEvents[0].type, onboarding.ONBOARDING_EVENT_OPEN);
    assert.equal(
      (dispatchedEvents[0].detail as { state?: onboarding.OnboardingModeState })?.state?.dismissed,
      false,
      'dispatchOnboardingOpen carries undismissed state when storage writes fail',
    );

    dispatchedEvents.length = 0;
    onboarding.dispatchOnboardingStartTour('live');
    assert.equal(dispatchedEvents.length, 1);
    assert.equal(dispatchedEvents[0].type, onboarding.ONBOARDING_EVENT_START_TOUR);
    assert.equal(
      (dispatchedEvents[0].detail as { state?: onboarding.OnboardingModeState })?.state?.dismissed,
      false,
      'dispatchOnboardingStartTour carries undismissed state when storage writes fail',
    );
  } finally {
    fakeStorage.setItem = originalSetItem;
  }
  console.log('✓ localStorage persistence, mode isolation, and error fallbacks verified');

  // 3. Tour stops & viewport clamping / RTL mirroring
  const liveStops = onboarding.getTourStops(false);
  const demoStops = onboarding.getTourStops(true);
  assert.equal(liveStops.length, 4);
  assert.equal(demoStops.length, 4);
  assert.equal(liveStops[3].target, 'help-status');
  assert.equal(demoStops[3].target, 'demo-banner');
  const cashierDemoStops = onboarding.getTourStops(true, makeTenant('cashier', ['pos.use']));
  assert.equal(
    cashierDemoStops.some((stop) => stop.target === 'settings-nav'),
    false,
    'staff without settings.view omits settings-nav stop',
  );
  assert.equal(cashierDemoStops.length, 3);

  const assertInsideViewport = (
    pos: onboarding.TourPopoverPosition,
    pw: number,
    ph: number,
    vw: number,
    vh: number,
    label: string,
  ) => {
    const effectiveW = Math.min(pw, vw - 24);
    const effectiveH = Math.min(ph, vh - 24);
    assert.ok(pos.left >= 12, `${label}: left ${pos.left} >= 12`);
    assert.ok(pos.top >= 12, `${label}: top ${pos.top} >= 12`);
    assert.ok(
      pos.left + effectiveW <= vw - 12,
      `${label}: right ${pos.left + effectiveW} <= ${vw - 12}`,
    );
    assert.ok(
      pos.top + effectiveH <= vh - 12,
      `${label}: bottom ${pos.top + effectiveH} <= ${vh - 12}`,
    );
  };

  // Desktop LTR sidebar on left -> popover places to the right.
  const ltrSidebar = onboarding.computeTourPopoverPosition({
    targetRect: { top: 60, left: 0, width: 240, height: 500, right: 240, bottom: 560 },
    popoverWidth: 336,
    popoverHeight: 220,
    viewportWidth: 1280,
    viewportHeight: 720,
    dir: 'ltr',
    preferredSide: 'inline-end',
  });
  assert.equal(ltrSidebar.placement, 'right');
  assert.ok(ltrSidebar.left >= 252);
  assertInsideViewport(ltrSidebar, 336, 220, 1280, 720, 'desktop LTR sidebar');

  // Desktop RTL sidebar on right -> inline-end mirrors to the left!
  const rtlSidebar = onboarding.computeTourPopoverPosition({
    targetRect: { top: 60, left: 1040, width: 240, height: 500, right: 1280, bottom: 560 },
    popoverWidth: 336,
    popoverHeight: 220,
    viewportWidth: 1280,
    viewportHeight: 720,
    dir: 'rtl',
    preferredSide: 'inline-end',
  });
  assert.equal(rtlSidebar.placement, 'left');
  assert.ok(rtlSidebar.left + 336 <= 1040 - 12);
  assertInsideViewport(rtlSidebar, 336, 220, 1280, 720, 'desktop RTL sidebar');

  // Near right edge in LTR -> flips to left cleanly.
  const flippedEdge = onboarding.computeTourPopoverPosition({
    targetRect: { top: 650, left: 1120, width: 150, height: 40, right: 1270, bottom: 690 },
    popoverWidth: 336,
    popoverHeight: 220,
    viewportWidth: 1280,
    viewportHeight: 720,
    dir: 'ltr',
    preferredSide: 'inline-end',
  });
  assert.equal(flippedEdge.placement, 'left');
  assertInsideViewport(flippedEdge, 336, 220, 1280, 720, 'right-edge auto-flip');

  // POS tablet 1024x768 and narrow mobile 360x640 -> zero clipping.
  const tabletPos = onboarding.computeTourPopoverPosition({
    targetRect: { top: 48, left: 240, width: 780, height: 630, right: 1020, bottom: 678 },
    popoverWidth: 336,
    popoverHeight: 220,
    viewportWidth: 1024,
    viewportHeight: 768,
    dir: 'ltr',
    preferredSide: 'bottom',
  });
  assertInsideViewport(tabletPos, 336, 220, 1024, 768, 'tablet full workspace');

  const mobilePos = onboarding.computeTourPopoverPosition({
    targetRect: { top: 10, left: 10, width: 340, height: 40, right: 350, bottom: 50 },
    popoverWidth: 336,
    popoverHeight: 220,
    viewportWidth: 360,
    viewportHeight: 640,
    dir: 'ltr',
    preferredSide: 'inline-end',
  });
  assertInsideViewport(mobilePos, 336, 220, 360, 640, 'mobile narrow clamp');

  // Missing or zero-size target -> graceful centered fallback.
  const fallbackNull = onboarding.computeTourPopoverPosition({
    targetRect: null,
    popoverWidth: 336,
    popoverHeight: 220,
    viewportWidth: 1280,
    viewportHeight: 720,
    dir: 'ltr',
  });
  assert.equal(fallbackNull.isFallback, true);
  assert.equal(fallbackNull.placement, 'center');
  assertInsideViewport(fallbackNull, 336, 220, 1280, 720, 'null target fallback');

  const fallbackZero = onboarding.computeTourPopoverPosition({
    targetRect: { top: 0, left: 0, width: 0, height: 0, right: 0, bottom: 0 },
    popoverWidth: 336,
    popoverHeight: 220,
    viewportWidth: 1280,
    viewportHeight: 720,
    dir: 'rtl',
  });
  assert.equal(fallbackZero.isFallback, true);
  assert.equal(fallbackZero.placement, 'center');

  // Off-screen targets outside the viewport fall back to centered placement.
  for (const [label, offscreenRect] of [
    ['below viewport', { top: 760, left: 12, width: 200, height: 36, right: 212, bottom: 796 }],
    ['above viewport', { top: -60, left: 12, width: 200, height: 36, right: 212, bottom: -24 }],
    [
      'right of viewport',
      { top: 100, left: 1300, width: 200, height: 36, right: 1500, bottom: 136 },
    ],
    ['left of viewport', { top: 100, left: -240, width: 200, height: 36, right: -40, bottom: 136 }],
  ] as const) {
    const pos = onboarding.computeTourPopoverPosition({
      targetRect: offscreenRect,
      popoverWidth: 336,
      popoverHeight: 220,
      viewportWidth: 1280,
      viewportHeight: 720,
      dir: 'ltr',
    });
    assert.equal(pos.isFallback, true, `${label}: falls back to centered`);
    assert.equal(pos.placement, 'center', `${label}: placement is center`);
    assertInsideViewport(pos, 336, 220, 1280, 720, label);
  }
  console.log('✓ tour positioning, RTL auto-flip, viewport clamping, and fallback verified');

  // 4. Blocking dialog detection
  const makeDialogEl = (attrs: Record<string, string>) => ({
    hasAttribute: (k: string) => Object.prototype.hasOwnProperty.call(attrs, k),
    getAttribute: (k: string) => attrs[k] ?? null,
  });
  const fakeDoc = (nodes: ReturnType<typeof makeDialogEl>[]) =>
    ({
      querySelectorAll: () => nodes,
    }) as unknown as Document;

  assert.equal(
    onboarding.hasOpenBlockingDialog(
      fakeDoc([
        makeDialogEl({ role: 'dialog', 'aria-hidden': 'true', inert: '' }),
        makeDialogEl({ role: 'dialog', 'data-state': 'closed' }),
        makeDialogEl({ role: 'dialog', 'data-onboarding-ui': 'tour' }),
      ]),
    ),
    false,
    'hidden, inert, closed, and onboarding dialogs do not block',
  );
  assert.equal(
    onboarding.hasOpenBlockingDialog(
      fakeDoc([makeDialogEl({ role: 'dialog', 'data-state': 'open' })]),
    ),
    true,
    'open modal dialog blocks onboarding card',
  );
  console.log('✓ blocking dialog yield detection verified');
}

run();
