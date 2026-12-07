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
  get length() {
    return backingStore.size;
  },
  key: (index: number) => Array.from(backingStore.keys())[index] ?? null,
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
const tourEngine =
  require('../frontend/src/lib/tour/engine') as typeof import('../frontend/src/lib/tour/engine');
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

  // Roles without pos.use get the training tour card instead, only in Demo Mode.
  const allFeatures = { kds: true, tables: true, whatsapp: true };
  const trainingCard = (
    pathname: string,
    tenant: ReturnType<typeof makeTenant>,
    demoMode = true,
    features = allFeatures,
    touch = false,
  ) =>
    onboarding.isTrainingTourCardEligible({
      pathname,
      user: fakeUser,
      currentTenant: tenant,
      demoMode,
      features,
      touch,
    });
  assert.equal(trainingCard('/support', makeTenant('chef')), true, 'chef gets the training card');
  assert.equal(
    trainingCard('/support', makeTenant('chef'), false),
    false,
    'practice needs Demo Mode, so no training card on a live store',
  );
  assert.equal(
    trainingCard('/pos', makeTenant('cashier')),
    false,
    'roles with pos.use keep the Getting Started card only',
  );
  assert.equal(trainingCard('/kds', makeTenant('chef')), false, 'blocked paths stay blocked');
  assert.equal(
    trainingCard('/support', makeTenant('chef', [])),
    false,
    'a role with no visible tour step gets no card',
  );
  const kitchenOnly = makeTenant('chef', ['kitchen.stations.manage', 'kitchen.use']);
  assert.equal(
    trainingCard('/support', kitchenOnly),
    true,
    'a kitchen-only role gets the card while KDS is enabled',
  );
  assert.equal(
    trainingCard('/support', kitchenOnly, true, { ...allFeatures, kds: false }),
    false,
    'a kitchen-only role gets no card once KDS is disabled and its only steps are gone',
  );
  assert.equal(
    onboarding.isTrainingTourCardEligible({
      pathname: '/support',
      user: null,
      currentTenant: makeTenant('chef'),
      demoMode: true,
      features: allFeatures,
      touch: false,
    }),
    false,
    'unauthenticated user gets no training card',
  );
  for (const role of ['owner', 'manager', 'cashier', 'server', 'chef']) {
    const tenant = makeTenant(role);
    assert.ok(
      !(
        onboarding.canUseOnboardingForTenant(tenant, true) &&
        onboarding.isTrainingTourCardEligible({
          pathname: '/support',
          user: fakeUser,
          currentTenant: tenant,
          demoMode: true,
          features: allFeatures,
          touch: false,
        })
      ),
      `${role} never sees both the Getting Started and the training card`,
    );
  }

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
  });

  onboarding.writeOnboardingState('live', {
    dismissed: true,
    collapsed: false,
    completedSteps: ['explore_pos', 'explore_pos'],
  });
  const savedLive = onboarding.readOnboardingState('live');
  assert.equal(savedLive.dismissed, true);
  assert.deepEqual(savedLive.completedSteps, ['explore_pos']);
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
  });

  // Throwing storage (SecurityError / QuotaExceededError) never crashes.
  const throwingStorage = {
    get length(): number {
      throw new Error('SecurityError');
    },
    key: (): string | null => {
      throw new Error('SecurityError');
    },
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
  });
  assert.equal(
    onboarding.writeOnboardingState('live', initialLive, throwingStorage),
    false,
    'QuotaExceededError returns false instead of throwing',
  );
  onboarding.clearDemoOnboardingState(throwingStorage);

  // Exiting Demo Mode back to live clears demo onboarding state and notifies subscribers.
  backingStore.clear();
  demo.setDemoMode(false);
  onboarding.writeOnboardingState('live', {
    dismissed: true,
    collapsed: false,
    completedSteps: ['customize_menu'],
  });
  demo.setDemoMode(true);
  onboarding.writeOnboardingState('demo', {
    dismissed: true,
    collapsed: false,
    completedSteps: ['demo_add_item'],
  });
  const observedExitStates: { demo: boolean; demoDismissed: boolean }[] = [];
  const unsubscribeDemo = demo.subscribeDemoMode(() => {
    observedExitStates.push({
      demo: demo.isDemoMode(),
      demoDismissed: onboarding.readOnboardingState('demo').dismissed,
    });
  });
  try {
    demo.setDemoMode(false);
  } finally {
    unsubscribeDemo();
  }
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
  assert.deepEqual(
    observedExitStates,
    [{ demo: false, demoDismissed: false }],
    'setDemoMode(false) notifies subscribeDemoMode after clearing demo onboarding state',
  );

  // Reopening an already-completed checklist resets completedSteps so the user can walk it again,
  // while reopening a partially completed checklist preserves existing progress.
  onboarding.writeOnboardingState('live', {
    dismissed: true,
    collapsed: false,
    completedSteps: ['explore_pos', 'customize_menu', 'connect_printer', 'try_demo'],
  });
  const reopenedCompletedLive = onboarding.reopenOnboardingGuide('live');
  assert.equal(reopenedCompletedLive.dismissed, false);
  assert.equal(reopenedCompletedLive.collapsed, false);
  assert.deepEqual(
    reopenedCompletedLive.completedSteps,
    [],
    'reopening a 4/4 completed live checklist resets completedSteps cleanly',
  );

  // Restricted Demo cashier (2/2 steps done) resets cleanly when activeStepIds are supplied.
  onboarding.writeOnboardingState('demo', {
    dismissed: true,
    collapsed: false,
    completedSteps: ['demo_add_item', 'demo_explore_settings'],
  });
  const reopenedRestrictedDemo = onboarding.reopenOnboardingGuide('demo', undefined, [
    'demo_add_item',
    'demo_explore_settings',
  ]);
  assert.equal(reopenedRestrictedDemo.dismissed, false);
  assert.deepEqual(
    reopenedRestrictedDemo.completedSteps,
    [],
    'reopening a completed restricted Demo checklist resets completedSteps cleanly',
  );

  // QuotaExceededError on setItem must still clear DEMO_ONBOARDING_KEY on exit and still carry
  // reopened state in dispatchOnboardingOpen events.
  demo.setDemoMode(true);
  onboarding.writeOnboardingState('demo', {
    dismissed: true,
    collapsed: false,
    completedSteps: ['demo_add_item'],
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
  } finally {
    fakeStorage.setItem = originalSetItem;
  }
  console.log('✓ localStorage persistence, mode isolation, and error fallbacks verified');

  // 3. Shared guided tour integration
  backingStore.clear();
  dispatchedEvents.length = 0;
  tourEngine.writeProgress('u-1', onboarding.ONBOARDING_GUIDED_TOUR_ID, 'pos-cart');
  onboarding.launchOnboardingTour({ demoMode: false, userId: 'u-1', restart: true });
  assert.equal(
    backingStore.get(tourEngine.OFFER_KEY),
    'true',
    'launching tour from Getting Started marks flo-tour-offered so TourOffer does not double-prompt',
  );
  assert.equal(
    tourEngine.readProgress('u-1', onboarding.ONBOARDING_GUIDED_TOUR_ID),
    null,
    'restart: true clears saved tour progress so tour begins from step 1',
  );
  assert.deepEqual(dispatchedEvents, [
    {
      type: tourEngine.START_EVENT,
      detail: { id: onboarding.ONBOARDING_GUIDED_TOUR_ID, mode: 'explain' },
    },
  ]);

  dispatchedEvents.length = 0;
  tourEngine.writeProgress('u-1', onboarding.ONBOARDING_GUIDED_TOUR_ID, 'pos-cart', false);
  tourEngine.writeProgress('u-1', onboarding.ONBOARDING_GUIDED_TOUR_ID, 'pos-order-types', true);
  tourEngine.writeProgress('u-2', 'full', 'full-orders-page', true);
  assert.equal(
    tourEngine.readProgress('u-1', onboarding.ONBOARDING_GUIDED_TOUR_ID, false),
    'pos-cart',
    'live tour progress stays isolated from demo tour progress',
  );
  assert.equal(
    tourEngine.readProgress('u-1', onboarding.ONBOARDING_GUIDED_TOUR_ID, true),
    'pos-order-types',
    'demo tour progress reads from demo-scoped key',
  );

  onboarding.launchOnboardingTour({ demoMode: true, userId: 'u-1', restart: true });
  assert.equal(
    tourEngine.readProgress('u-1', onboarding.ONBOARDING_GUIDED_TOUR_ID, true),
    null,
    'restart: true in Demo Mode clears demo tour progress',
  );
  assert.equal(
    tourEngine.readProgress('u-1', onboarding.ONBOARDING_GUIDED_TOUR_ID, false),
    'pos-cart',
    'restart: true in Demo Mode preserves live tour progress',
  );
  assert.deepEqual(dispatchedEvents, [
    {
      type: tourEngine.START_EVENT,
      detail: { id: onboarding.ONBOARDING_GUIDED_TOUR_ID, mode: 'practice' },
    },
  ]);

  tourEngine.writeProgress('u-1', onboarding.ONBOARDING_GUIDED_TOUR_ID, 'pos-cart', true);
  onboarding.clearDemoOnboardingState();
  assert.equal(
    tourEngine.readProgress('u-1', onboarding.ONBOARDING_GUIDED_TOUR_ID, true),
    null,
    'clearDemoOnboardingState clears demo pos tour progress',
  );
  assert.equal(
    tourEngine.readProgress('u-2', 'full', true),
    null,
    'clearDemoOnboardingState clears all demo tour progress entries',
  );
  assert.equal(
    tourEngine.readProgress('u-1', onboarding.ONBOARDING_GUIDED_TOUR_ID, false),
    'pos-cart',
    'clearDemoOnboardingState preserves live tour progress',
  );

  demo.setDemoMode(true);
  tourEngine.writeProgress('u-1', onboarding.ONBOARDING_GUIDED_TOUR_ID, 'pos-cart', true);
  tourEngine.writeProgress('u-1', 'products', 'products-add', true);
  demo.setDemoMode(false);
  assert.equal(
    tourEngine.readProgress('u-1', onboarding.ONBOARDING_GUIDED_TOUR_ID, true),
    null,
    'exiting Demo Mode clears saved demo pos tour progress',
  );
  assert.equal(
    tourEngine.readProgress('u-1', 'products', true),
    null,
    'exiting Demo Mode clears saved demo page tour progress',
  );
  assert.equal(
    tourEngine.readProgress('u-1', onboarding.ONBOARDING_GUIDED_TOUR_ID, false),
    'pos-cart',
    'exiting Demo Mode preserves live tour progress',
  );
  console.log('✓ shared guided tour integration (explain/practice + progress reset) verified');

  // 4. Blocking dialog & guided tour active detection
  assert.equal(
    onboarding.isGuidedTourActive({ querySelector: () => null } as unknown as Document),
    false,
  );
  assert.equal(
    onboarding.isGuidedTourActive({ querySelector: () => ({}) } as unknown as Document),
    true,
  );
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
        makeDialogEl({ role: 'dialog', 'data-tour': 'tour-popover' }),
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
