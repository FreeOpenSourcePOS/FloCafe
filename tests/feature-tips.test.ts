/**
 * Unit Test: P6 Version-Gated "What's New" feature tips eligibility, route/overlay suppression,
 * RBAC permission filtering, per-user/per-version dismiss persistence, and Command Palette wiring.
 *
 * Run: npm run test:feature-tips
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Tenant } from '../frontend/src/lib/types';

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

interface FakeStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
  clear: () => void;
}

function createFakeStorage(): FakeStorage {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
}

const dispatchedEvents: string[] = [];
const globalStorage = createFakeStorage();

Object.assign(globalThis, {
  window: {
    localStorage: globalStorage,
    dispatchEvent: (evt: { type: string }) => {
      dispatchedEvents.push(evt.type);
      return true;
    },
  },
  localStorage: globalStorage,
});

const featureTips =
  require('../frontend/src/lib/feature-tips') as typeof import('../frontend/src/lib/feature-tips');
const onboarding =
  require('../frontend/src/lib/onboarding') as typeof import('../frontend/src/lib/onboarding');
const shortcuts =
  require('../frontend/src/components/command-palette/shortcuts') as typeof import('../frontend/src/components/command-palette/shortcuts');
const catalog =
  require('../frontend/src/components/command-palette/catalog') as typeof import('../frontend/src/components/command-palette/catalog');

interface FakeElement {
  attrs: Record<string, string>;
  hasAttribute: (name: string) => boolean;
  getAttribute: (name: string) => string | null;
}

function makeFakeElement(attrs: Record<string, string> = {}): FakeElement {
  return {
    attrs,
    hasAttribute: (name: string) => Object.prototype.hasOwnProperty.call(attrs, name),
    getAttribute: (name: string) =>
      Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null,
  };
}

function makeFakeDoc(options: {
  dialogs?: FakeElement[];
  selectors?: Record<string, boolean>;
}): Document {
  const dialogs = options.dialogs ?? [];
  const selectors = options.selectors ?? {};
  return {
    querySelectorAll: (selector: string) => {
      if (selector.includes('[role="dialog"]')) {
        return dialogs as unknown as NodeListOf<Element>;
      }
      return [] as unknown as NodeListOf<Element>;
    },
    querySelector: (selector: string) => {
      for (const [key, present] of Object.entries(selectors)) {
        if (present && selector.includes(key)) {
          return makeFakeElement() as unknown as Element;
        }
      }
      return null;
    },
  } as unknown as Document;
}

function makeTenant(role: string, permissionIds?: Tenant['permission_ids']): Tenant {
  return {
    id: 1,
    business_name: 'Flo Test Cafe',
    slug: 'flo-test-cafe',
    database_name: 'flo_test',
    business_type: 'restaurant',
    country: 'US',
    currency: 'USD',
    timezone: 'America/New_York',
    plan: 'free',
    status: 'active',
    role,
    ...(permissionIds !== undefined ? { permission_ids: permissionIds } : {}),
  };
}

function markLiveOnboardingDismissed(storage: FakeStorage): void {
  onboarding.writeOnboardingState(
    'live',
    { dismissed: true, collapsed: false, completedSteps: [] },
    storage,
  );
}

function run(): void {
  // 1. Route suppression (frontline service & standalone/auth routes never interrupted)
  const suppressedPaths = [
    '/pos',
    '/pos/',
    '/pos/checkout',
    '/kds',
    '/kds/',
    '/kds-standalone',
    '/customer-display',
    '/customer-display/',
    '/server-app',
    '/server-app/orders',
    '/server-standalone',
    '/auth',
    '/auth/login',
    '/auth/register',
    '/auth/recover',
    '/setup',
    '/trust',
    '',
    null,
    undefined,
  ];

  const storage = createFakeStorage();
  markLiveOnboardingDismissed(storage);
  const owner = makeTenant('owner');
  const user1 = { id: 101 };

  for (const pathname of suppressedPaths) {
    assert.equal(
      featureTips.isSuppressedFeatureTipsPath(pathname),
      true,
      `expected path ${String(pathname)} to be suppressed`,
    );
    const autoResult = featureTips.resolveFeatureTipsVisibility({
      pathname,
      user: user1,
      currentTenant: owner,
      demoMode: false,
      appVersion: '3.17.0',
      storage,
    });
    assert.equal(autoResult.visible, false, `auto-show must be blocked on ${String(pathname)}`);
    assert.equal(autoResult.suppressedReason, 'suppressed-path');

    const manualResult = featureTips.resolveFeatureTipsVisibility({
      pathname,
      user: user1,
      currentTenant: owner,
      demoMode: false,
      appVersion: '3.17.0',
      manualOpen: true,
      storage,
    });
    assert.equal(
      manualResult.visible,
      false,
      `manual open must also stay blocked on frontline/auth path ${String(pathname)}`,
    );
  }

  for (const allowedPath of [
    '/dashboard',
    '/dashboard/',
    '/orders',
    '/products',
    '/settings',
    '/support',
  ]) {
    assert.equal(
      featureTips.isSuppressedFeatureTipsPath(allowedPath),
      false,
      `expected path ${allowedPath} to be allowed`,
    );
  }

  // 2. Blocking dialog, guided tour, onboarding card, tour offer, and diagnostics prompt suppression
  const openModalDoc = makeFakeDoc({ dialogs: [makeFakeElement({ role: 'dialog' })] });
  assert.equal(featureTips.hasSuppressingFeatureTipsOverlay(openModalDoc), true);
  assert.equal(
    featureTips.resolveFeatureTipsVisibility({
      pathname: '/dashboard',
      user: user1,
      currentTenant: owner,
      demoMode: false,
      appVersion: '3.17.0',
      manualOpen: true,
      doc: openModalDoc,
      storage,
    }).suppressedReason,
    'blocking-overlay',
  );

  // Real modals carrying data-tour target hooks still suppress What's New
  const tourHookModalDoc = makeFakeDoc({
    dialogs: [makeFakeElement({ role: 'dialog', 'data-tour': 'support-flo-cafe-thank-you' })],
  });
  assert.equal(onboarding.hasOpenBlockingDialog(tourHookModalDoc), true);
  assert.equal(featureTips.hasSuppressingFeatureTipsOverlay(tourHookModalDoc), true);
  assert.equal(
    featureTips.resolveFeatureTipsVisibility({
      pathname: '/dashboard',
      user: user1,
      currentTenant: owner,
      demoMode: false,
      appVersion: '3.17.0',
      manualOpen: true,
      doc: tourHookModalDoc,
      storage,
    }).suppressedReason,
    'blocking-overlay',
  );

  const tourPopoverOnlyDoc = makeFakeDoc({
    dialogs: [makeFakeElement({ role: 'dialog', 'data-tour': 'tour-popover' })],
  });
  assert.equal(onboarding.hasOpenBlockingDialog(tourPopoverOnlyDoc), false);

  // Closed, hidden, or inert dialogs must NOT suppress What's New
  const closedDialogsDoc = makeFakeDoc({
    dialogs: [
      makeFakeElement({ role: 'dialog', 'data-state': 'closed' }),
      makeFakeElement({ role: 'dialog', 'aria-hidden': 'true' }),
      makeFakeElement({ role: 'dialog', inert: '' }),
      makeFakeElement({ role: 'dialog', hidden: '' }),
    ],
  });
  assert.equal(featureTips.hasSuppressingFeatureTipsOverlay(closedDialogsDoc), false);

  // Guided tour spotlight / popover suppresses What's New
  assert.equal(
    featureTips.hasSuppressingFeatureTipsOverlay(
      makeFakeDoc({ selectors: { '[data-tour="tour-spotlight"]': true } }),
    ),
    true,
  );
  assert.equal(
    featureTips.hasSuppressingFeatureTipsOverlay(
      makeFakeDoc({ selectors: { '[data-tour="tour-popover"]': true } }),
    ),
    true,
  );
  assert.equal(
    featureTips.hasSuppressingFeatureTipsOverlay(
      makeFakeDoc({ selectors: { '[data-tour="tour-offer"]': true } }),
    ),
    true,
  );

  // Active Getting Started / Training Tour card or Diagnostics prompt suppresses What's New
  assert.equal(
    featureTips.hasSuppressingFeatureTipsOverlay(
      makeFakeDoc({ selectors: { '[data-onboarding-ui="card"]': true } }),
    ),
    true,
  );
  assert.equal(
    featureTips.hasSuppressingFeatureTipsOverlay(
      makeFakeDoc({ selectors: { '[data-testid="diagnostics-prompt"]': true } }),
    ),
    true,
  );

  // 3. Brand-new store vs post-onboarding store gate
  const freshStoreStorage = createFakeStorage();
  const brandNewOwnerRes = featureTips.resolveFeatureTipsVisibility({
    pathname: '/dashboard',
    user: user1,
    currentTenant: owner,
    demoMode: false,
    appVersion: '3.17.0',
    storage: freshStoreStorage,
  });
  assert.equal(brandNewOwnerRes.visible, false, 'brand-new store owner must yield to onboarding');
  assert.equal(brandNewOwnerRes.suppressedReason, 'initial-onboarding');

  // Explicit manual open works even if onboarding was not dismissed yet
  const manualBrandNewRes = featureTips.resolveFeatureTipsVisibility({
    pathname: '/dashboard',
    user: user1,
    currentTenant: owner,
    demoMode: false,
    appVersion: '3.17.0',
    manualOpen: true,
    storage: freshStoreStorage,
  });
  assert.equal(manualBrandNewRes.visible, true);

  // Completing all live checklist steps transitions store to post-onboarding
  onboarding.writeOnboardingState(
    'live',
    {
      dismissed: false,
      collapsed: false,
      completedSteps: onboarding.LIVE_CHECKLIST_STEPS.map((s) => s.id),
    },
    freshStoreStorage,
  );
  const completedOnboardingRes = featureTips.resolveFeatureTipsVisibility({
    pathname: '/dashboard',
    user: user1,
    currentTenant: owner,
    demoMode: false,
    appVersion: '3.17.0',
    storage: freshStoreStorage,
  });
  assert.equal(
    completedOnboardingRes.visible,
    true,
    'completing all live onboarding steps unlocks What’s New',
  );

  // Demo Mode with incomplete demo onboarding yields until dismissed
  const demoStorage = createFakeStorage();
  const demoOwnerRes = featureTips.resolveFeatureTipsVisibility({
    pathname: '/dashboard',
    user: user1,
    currentTenant: owner,
    demoMode: true,
    appVersion: '3.17.0',
    storage: demoStorage,
  });
  assert.equal(demoOwnerRes.visible, false);
  assert.equal(demoOwnerRes.suppressedReason, 'initial-onboarding');

  // Non-owner staff does not have live owner onboarding, so post-onboarding gate does not block them
  const managerSupportOnly = makeTenant('manager', ['dashboard.view', 'support.use']);
  const managerFreshRes = featureTips.resolveFeatureTipsVisibility({
    pathname: '/dashboard',
    user: { id: 202 },
    currentTenant: managerSupportOnly,
    demoMode: false,
    appVersion: '3.17.0',
    storage: createFakeStorage(),
  });
  assert.equal(managerFreshRes.visible, true);

  // 4. Permission filtering (`tenantCan` for support.use, ai.use)
  const ownerTips = featureTips.filterEligibleFeatureTips(
    featureTips.FEATURE_TIP_RELEASES[0].tips,
    owner,
  );
  assert.deepEqual(
    ownerTips.map((t) => t.id),
    ['command-palette', 'store-doctor', 'ai-slash-recipes'],
  );

  const supportOnlyTips = featureTips.filterEligibleFeatureTips(
    featureTips.FEATURE_TIP_RELEASES[0].tips,
    makeTenant('manager', ['dashboard.view', 'support.use']),
  );
  assert.deepEqual(
    supportOnlyTips.map((t) => t.id),
    ['command-palette', 'store-doctor'],
  );

  const aiOnlyTips = featureTips.filterEligibleFeatureTips(
    featureTips.FEATURE_TIP_RELEASES[0].tips,
    makeTenant('manager', ['dashboard.view', 'ai.use']),
  );
  assert.deepEqual(
    aiOnlyTips.map((t) => t.id),
    ['command-palette', 'ai-slash-recipes'],
  );

  const minimalStaffTips = featureTips.filterEligibleFeatureTips(
    featureTips.FEATURE_TIP_RELEASES[0].tips,
    makeTenant('cashier', ['dashboard.view']),
  );
  assert.deepEqual(
    minimalStaffTips.map((t) => t.id),
    ['command-palette'],
  );

  // Zero eligible tips renders nothing (even when manually triggered)
  const gatedOnlyRelease = [
    {
      version: '3.17',
      tips: featureTips.FEATURE_TIP_RELEASES[0].tips.filter((t) => Boolean(t.requiredPermission)),
    },
  ];
  const zeroTipsRes = featureTips.resolveFeatureTipsVisibility({
    pathname: '/dashboard',
    user: { id: 303 },
    currentTenant: makeTenant('cashier', ['dashboard.view']),
    demoMode: false,
    appVersion: '3.17.0',
    manualOpen: true,
    storage,
    releases: gatedOnlyRelease,
  });
  assert.equal(zeroTipsRes.visible, false);
  assert.equal(zeroTipsRes.tips.length, 0);
  assert.equal(zeroTipsRes.suppressedReason, 'no-eligible-tips');

  // Unauthenticated renders nothing
  assert.equal(
    featureTips.resolveFeatureTipsVisibility({
      pathname: '/dashboard',
      user: null,
      currentTenant: owner,
      demoMode: false,
      appVersion: '3.17.0',
      storage,
    }).suppressedReason,
    'unauthenticated',
  );

  // 5. Version gating & per-user/per-version dismiss persistence across reloads
  assert.deepEqual(featureTips.parseReleaseLine('3.17.0'), { major: 3, minor: 17, label: '3.17' });
  assert.deepEqual(featureTips.parseReleaseLine('v3.18.2-beta.1'), {
    major: 3,
    minor: 18,
    label: '3.18',
  });
  assert.equal(featureTips.parseReleaseLine('not-a-version'), null);
  assert.equal(featureTips.parseReleaseLine(''), null);

  // Older app version than 3.17 does not show 3.17 tips
  const olderAppRes = featureTips.resolveFeatureTipsVisibility({
    pathname: '/dashboard',
    user: user1,
    currentTenant: owner,
    demoMode: false,
    appVersion: '3.16.9',
    storage,
  });
  assert.equal(olderAppRes.visible, false);
  assert.equal(olderAppRes.suppressedReason, 'no-release');

  // Multi-release registry: 3.17.x sees 3.17, 3.18.x sees 3.18
  const multiReleases = [
    ...featureTips.FEATURE_TIP_RELEASES,
    {
      version: '3.18',
      tips: [featureTips.FEATURE_TIP_RELEASES[0].tips[0]],
    },
  ];
  assert.equal(
    featureTips.resolveActiveFeatureTipRelease('3.17.4', multiReleases)?.version,
    '3.17',
  );
  assert.equal(
    featureTips.resolveActiveFeatureTipRelease('3.18.0', multiReleases)?.version,
    '3.18',
  );

  // Default version reads NEXT_PUBLIC_APP_VERSION and falls back to CURRENT_FEATURE_TIPS_RELEASE
  const previousAppVersionEnv = process.env.NEXT_PUBLIC_APP_VERSION;
  try {
    process.env.NEXT_PUBLIC_APP_VERSION = '3.16.0';
    assert.equal(featureTips.getDefaultAppVersion(), '3.16.0');
    assert.equal(featureTips.resolveActiveFeatureTipRelease(), null);

    process.env.NEXT_PUBLIC_APP_VERSION = ' 3.18.2 ';
    assert.equal(featureTips.getDefaultAppVersion(), '3.18.2');
    assert.equal(
      featureTips.resolveActiveFeatureTipRelease(undefined, multiReleases)?.version,
      '3.18',
    );

    process.env.NEXT_PUBLIC_APP_VERSION = '   ';
    assert.equal(featureTips.getDefaultAppVersion(), featureTips.CURRENT_FEATURE_TIPS_RELEASE);

    delete process.env.NEXT_PUBLIC_APP_VERSION;
    assert.equal(featureTips.getDefaultAppVersion(), featureTips.CURRENT_FEATURE_TIPS_RELEASE);
  } finally {
    if (previousAppVersionEnv === undefined) {
      delete process.env.NEXT_PUBLIC_APP_VERSION;
    } else {
      process.env.NEXT_PUBLIC_APP_VERSION = previousAppVersionEnv;
    }
  }

  // Dismiss persists across reload for user1, stays isolated from user2, and resurfaces on 3.18
  const persistStorage = createFakeStorage();
  markLiveOnboardingDismissed(persistStorage);
  const userA = { id: 1 };
  const userB = { id: 2 };

  assert.equal(
    featureTips.resolveFeatureTipsVisibility({
      pathname: '/dashboard',
      user: userA,
      currentTenant: owner,
      demoMode: false,
      appVersion: '3.17.0',
      storage: persistStorage,
      releases: multiReleases,
    }).visible,
    true,
  );

  assert.equal(featureTips.dismissFeatureTipRelease(userA.id, '3.17', persistStorage), true);

  // Reload for userA on 3.17.x stays dismissed
  const userAAfterReload = featureTips.resolveFeatureTipsVisibility({
    pathname: '/dashboard',
    user: userA,
    currentTenant: owner,
    demoMode: false,
    appVersion: '3.17.5',
    storage: persistStorage,
    releases: multiReleases,
  });
  assert.equal(userAAfterReload.visible, false);
  assert.equal(userAAfterReload.suppressedReason, 'dismissed');

  // Account switch to userB sees 3.17 tips cleanly
  const userBOnSameDevice = featureTips.resolveFeatureTipsVisibility({
    pathname: '/dashboard',
    user: userB,
    currentTenant: owner,
    demoMode: false,
    appVersion: '3.17.5',
    storage: persistStorage,
    releases: multiReleases,
  });
  assert.equal(userBOnSameDevice.visible, true);
  assert.equal(userBOnSameDevice.releaseVersion, '3.17');

  // Future release 3.18 surfaces again for userA even though 3.17 was dismissed
  const userAOnFutureRelease = featureTips.resolveFeatureTipsVisibility({
    pathname: '/dashboard',
    user: userA,
    currentTenant: owner,
    demoMode: false,
    appVersion: '3.18.0',
    storage: persistStorage,
    releases: multiReleases,
  });
  assert.equal(userAOnFutureRelease.visible, true);
  assert.equal(userAOnFutureRelease.releaseVersion, '3.18');

  // 6. Event dispatch helpers & Command Palette re-open trigger visibility
  dispatchedEvents.length = 0;
  featureTips.dispatchOpenWhatsNew();
  shortcuts.requestOpenCommandPalette();
  assert.deepEqual(dispatchedEvents, [
    featureTips.FEATURE_TIPS_OPEN_EVENT,
    shortcuts.COMMAND_PALETTE_OPEN_EVENT,
  ]);

  const enBundle = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'frontend/src/lib/i18n/messages/en.json'), 'utf8'),
  ) as Record<string, Record<string, string>>;
  const ns = (name: string) => (key: string) => enBundle[name]?.[key] ?? key;
  const translators: import('../frontend/src/components/command-palette/catalog').CommandPaletteTranslators =
    {
      commandPalette: ns('commandPalette'),
      nav: ns('nav'),
      settings: ns('settings'),
      pos: ns('pos'),
      tour: ns('tour'),
      common: ns('common'),
      settingsMap: {
        settings: ns('settings'),
        pos: ns('pos'),
        customerDisplay: ns('customerDisplay'),
        secureNetwork: ns('secureNetwork'),
        connect: ns('connect'),
        tax: ns('tax'),
        qrMenu: ns('qrMenu'),
        update: ns('update'),
        productAnalytics: ns('productAnalytics'),
        ai: ns('ai'),
        onboarding: ns('onboarding'),
      },
    };

  const dashboardActions = catalog.searchCommandPalette(
    'whats new',
    'actions',
    {
      tenant: owner,
      pathname: '/dashboard',
      tablesRequired: true,
      kdsEnabled: true,
      whatsappEnabled: true,
      demoMode: false,
      isElectron: false,
    },
    translators,
  );
  assert.ok(
    dashboardActions.items.some((item) => item.id === 'action-open-whats-new'),
    'Command Palette should expose What’s New re-open action on /dashboard',
  );

  const posActions = catalog.searchCommandPalette(
    'whats new',
    'actions',
    {
      tenant: owner,
      pathname: '/pos',
      tablesRequired: true,
      kdsEnabled: true,
      whatsappEnabled: true,
      demoMode: false,
      isElectron: false,
    },
    translators,
  );
  assert.equal(
    posActions.items.some((item) => item.id === 'action-open-whats-new'),
    false,
    'Command Palette must hide What’s New action on /pos',
  );

  // 7. i18n key parity for all tip definitions
  for (const release of featureTips.FEATURE_TIP_RELEASES) {
    for (const tip of release.tips) {
      assert.ok(
        typeof enBundle.featureTips?.[tip.titleKey] === 'string' &&
          enBundle.featureTips[tip.titleKey].length > 0,
        `en.json featureTips.${tip.titleKey} must exist`,
      );
      assert.ok(
        typeof enBundle.featureTips?.[tip.descriptionKey] === 'string' &&
          enBundle.featureTips[tip.descriptionKey].length > 0,
        `en.json featureTips.${tip.descriptionKey} must exist`,
      );
    }
  }

  console.log('✓ feature-tips unit tests passed');
}

run();
