import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { SETTINGS_SEARCH_CATALOG } from '../frontend/src/lib/settings-search';
import {
  ALL_TOURS,
  FULL_TOUR_ID,
  PAGE_TOURS,
  TOUR_EXEMPTIONS,
  tourForRoute,
} from '../frontend/src/lib/tour/tours';
import {
  effectiveMode,
  isTaskDone,
  readProgress,
  resolveSteps,
  routeSettled,
  watchedTarget,
  writeProgress,
} from '../frontend/src/lib/tour/engine';

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'frontend/src');
const DASHBOARD = path.join(SRC, 'app/(dashboard)');

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const dashboardRoutes = fs
  .readdirSync(DASHBOARD, { withFileTypes: true })
  .filter(
    (entry) => entry.isDirectory() && fs.existsSync(path.join(DASHBOARD, entry.name, 'page.tsx')),
  )
  .map((entry) => `/${entry.name}`);

const settingsSource = fs.readFileSync(path.join(DASHBOARD, 'settings/page.tsx'), 'utf8');
const navTabs = [...settingsSource.matchAll(/<SettingsNavItem[^>]*?\bvalue="([a-z-]+)"/gs)].map(
  (m) => m[1],
);
const catalogTabs = SETTINGS_SEARCH_CATALOG.map((entry) => entry.tab as string);

const sidebarSource = fs.readFileSync(path.join(SRC, 'components/layout/Sidebar.tsx'), 'utf8');
const navTargets = [...sidebarSource.matchAll(/href: '(\/[^']+)'/g)].map(
  (m) => `nav-${m[1].slice(1).replace(/[?=&/]+/g, '-')}`,
);

const literalTargets = new Set<string>(['page-content', ...navTargets]);
for (const tab of [...navTabs, ...catalogTabs]) literalTargets.add(`settings-tab-${tab}`);
for (const file of walk(SRC)) {
  if (file.includes(`${path.sep}lib${path.sep}tour${path.sep}`)) continue;
  for (const m of fs.readFileSync(file, 'utf8').matchAll(/data-tour="([^"]+)"/g)) {
    literalTargets.add(m[1]);
  }
}

// Every dashboard route has a tour or a documented exemption.
const exempt = new Map(TOUR_EXEMPTIONS.map((e) => [e.route, e.reason]));
for (const route of dashboardRoutes) {
  const covered = tourForRoute(route) !== undefined || exempt.has(route);
  assert.ok(covered, `dashboard route ${route} has neither a tour nor a documented exemption`);
}
for (const e of TOUR_EXEMPTIONS) {
  assert.ok(e.reason.trim().length > 10, `exemption for ${e.route} needs a reason`);
  assert.equal(tourForRoute(e.route), undefined, `${e.route} is both exempt and toured`);
  assert.ok(dashboardRoutes.includes(e.route), `exemption ${e.route} is not a dashboard route`);
}
for (const tour of PAGE_TOURS) {
  if (tour.route)
    assert.ok(
      dashboardRoutes.includes(tour.route),
      `tour ${tour.id} targets unknown route ${tour.route}`,
    );
}

// Every Settings tab, from navigation and from the search catalogue, has a step.
const settingsTour = PAGE_TOURS.find((tour) => tour.id === 'settings');
assert.ok(settingsTour, 'settings tour is registered');
const toured = new Set(settingsTour.steps.map((step) => step.target));
assert.ok(navTabs.length >= 20, 'settings navigation was not parsed');
for (const tab of new Set([...navTabs, ...catalogTabs])) {
  assert.ok(toured.has(`settings-tab-${tab}`), `settings tab "${tab}" has no tour step`);
}

// Targets resolve to a real data-tour attribute; steps are short; ids are unique.
const seen = new Set<string>();
for (const tour of ALL_TOURS) {
  assert.ok(tour.steps.length > 0, `tour ${tour.id} has no steps`);
  for (const step of tour.steps) {
    assert.ok(!seen.has(step.id), `duplicate step id ${step.id}`);
    seen.add(step.id);
    if (step.target)
      assert.ok(
        literalTargets.has(step.target),
        `step ${step.id}: no data-tour="${step.target}" in the app`,
      );
    if (step.skipIfPresent)
      assert.ok(
        literalTargets.has(step.skipIfPresent),
        `step ${step.id}: skipIfPresent target data-tour="${step.skipIfPresent}" does not exist`,
      );
    for (const id of [...(step.before ?? []), ...(step.after ?? [])]) {
      assert.ok(literalTargets.has(id), `step ${step.id}: hook target ${id} does not exist`);
    }
    for (const task of step.practice?.tasks ?? []) {
      const watched = watchedTarget(task);
      const target = 'click' in task.done ? task.done.click : watched;
      if (target)
        assert.ok(
          literalTargets.has(target),
          `step ${step.id}: practice task ${task.id} watches data-tour="${target}", which is missing`,
        );
    }
    assert.ok(step.title.length > 0 && step.body.length > 0, `step ${step.id} is empty`);
    assert.ok(step.body.length <= 220, `step ${step.id} is longer than two plain sentences`);
  }
}

// The full tour walks every page tour.
const full = ALL_TOURS.find((tour) => tour.id === FULL_TOUR_ID);
assert.ok(full, 'full tour is registered');
for (const tour of PAGE_TOURS) {
  assert.ok(
    full.steps.some((step) => step.id === `full-${tour.steps[0].id}`),
    `full tour omits ${tour.id}`,
  );
}

// Role, feature, device and mode awareness.
const base = {
  can: () => true,
  features: { kds: true, tables: true, whatsapp: true },
  touch: false,
  demo: false,
};
const pos = PAGE_TOURS.find((tour) => tour.id === 'pos');
assert.ok(pos);
assert.equal(
  resolveSteps(pos, { ...base, can: () => false }).length,
  0,
  'permission-gated steps are skipped',
);
const tablesTour = PAGE_TOURS.find((tour) => tour.id === 'tables');
assert.ok(tablesTour);
assert.equal(
  resolveSteps(tablesTour, { ...base, features: { ...base.features, tables: false } }).length,
  0,
  'disabled modules are skipped',
);
assert.equal(effectiveMode('practice', base), 'explain', 'practice needs Demo mode');
assert.equal(effectiveMode('practice', { ...base, demo: true }), 'practice');
const practiceSteps = pos.steps.filter((step) => step.practice);
assert.ok(
  practiceSteps.some((step) => (step.practice?.tasks.length ?? 0) > 1),
  'a step offers more than one practice task',
);
const orderTypeTask = practiceSteps[0]?.practice?.tasks[0];
assert.ok(orderTypeTask);
assert.equal(
  isTaskDone(orderTypeTask, { type: 'click', element: null }),
  false,
  'a stray click does not complete practice',
);
const practiceClick = (enabledButton: boolean) => {
  const group = { closest: () => ({}) };
  const element = {
    closest: (selector: string) =>
      selector === 'button:not(:disabled)' ? (enabledButton ? group : null) : group,
  } as unknown as Element;
  return isTaskDone(orderTypeTask, { type: 'click', element });
};
assert.equal(practiceClick(false), false, 'the group background does not complete practice');
assert.equal(practiceClick(true), true, 'an enabled button in the target completes practice');

const added = { id: 'a', text: 'Add', done: { added: 'x' } };
const removed = { id: 'r', text: 'Remove', done: { removed: 'x' } };
const route = { id: 'p', text: 'Go', done: { route: '/orders' } };
assert.equal(isTaskDone(added, { type: 'count', count: 1, baseline: 1 }), false, 'no new element');
assert.equal(isTaskDone(added, { type: 'count', count: 2, baseline: 1 }), true);
assert.equal(
  isTaskDone(added, { type: 'click', element: null }),
  false,
  'a click alone is not an outcome',
);
assert.equal(isTaskDone(removed, { type: 'count', count: 1, baseline: 1 }), false);
assert.equal(isTaskDone(removed, { type: 'count', count: 0, baseline: 1 }), true);
assert.equal(isTaskDone(route, { type: 'route', pathname: '/orders/' }), true);
assert.equal(isTaskDone(route, { type: 'route', pathname: '/pos' }), false);
assert.equal(watchedTarget(added), 'x');
assert.equal(watchedTarget(removed), 'x');
assert.equal(watchedTarget(route), null);

// A step that targets a route waits for the pathname that route settles on, including redirects.
assert.equal(routeSettled('/orders', '/orders'), true);
assert.equal(routeSettled('/pos', '/orders'), false, 'the previous page is not the step route');
assert.equal(routeSettled('/products', '/addon-groups'), true, 'a redirect settles on its target');
assert.equal(
  routeSettled('/addon-groups', '/addon-groups'),
  false,
  'the redirect page is transient',
);

// Saved progress is keyed by user and tour; a page tour never erases the full tour's resume point.
const storage = new Map<string, string>();
(globalThis as { window?: unknown }).window = {
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  },
};
writeProgress('1', FULL_TOUR_ID, 'full-orders-page');
writeProgress('1', 'orders', 'orders-tabs');
writeProgress('2', FULL_TOUR_ID, 'full-staff-page');
assert.equal(readProgress('2', FULL_TOUR_ID), 'full-staff-page');
assert.equal(
  readProgress('1', FULL_TOUR_ID),
  'full-orders-page',
  'another user does not overwrite',
);
writeProgress('1', 'orders', null);
assert.equal(readProgress('1', 'orders'), null);
assert.equal(
  readProgress('1', FULL_TOUR_ID),
  'full-orders-page',
  'finishing a page tour keeps the full tour',
);
assert.equal(readProgress('3', FULL_TOUR_ID), null, 'a new user starts from the top');
delete (globalThis as { window?: unknown }).window;

// Action steps need the permission that renders their target, not just the page's view permission.
const stepIds = (id: string, granted: readonly string[]) => {
  const tour = PAGE_TOURS.find((t) => t.id === id);
  assert.ok(tour, `tour ${id}`);
  return resolveSteps(tour, { ...base, can: (p) => granted.includes(p) }).map((step) => step.id);
};
assert.ok(!stepIds('tables', ['tables.view']).includes('tables-add'));
assert.ok(!stepIds('tables', ['tables.view']).includes('tables-edit-layout'));
assert.ok(stepIds('tables', ['tables.view', 'tables.manage']).includes('tables-edit-layout'));
assert.ok(!stepIds('staff', ['staff.view']).includes('staff-add'));
assert.ok(stepIds('staff', ['staff.view', 'staff.operational.manage']).includes('staff-add'));
assert.ok(!stepIds('expenses', ['expenses.view']).includes('expenses-add'));
assert.ok(!stepIds('audit', ['audit.view']).includes('audit-export'));
assert.ok(!stepIds('inventory', ['inventory.view']).includes('inventory-page'));
assert.ok(
  stepIds('inventory', ['inventory.view', 'inventory.manage']).includes('inventory-add-supply'),
);
assert.ok(
  !stepIds('kds', ['kitchen.stations.manage']).includes('kds-page'),
  'kds needs a kitchen session',
);
assert.ok(stepIds('kds', ['kitchen.stations.manage', 'kitchen.use']).includes('kds-page'));

// Settings steps mirror the Settings page's tab visibility.
assert.deepEqual(
  stepIds('settings', ['settings.manage']),
  [],
  'no settings.view, no settings steps',
);
const viewOnly = stepIds('settings', ['settings.view']);
assert.ok(viewOnly.includes('settings-store') && viewOnly.includes('settings-payments'));
for (const hidden of [
  'settings-demo',
  'settings-ai',
  'settings-data',
  'settings-appearance',
  'settings-tax',
]) {
  assert.ok(!viewOnly.includes(hidden), `${hidden} is hidden without its permission`);
}
assert.ok(!viewOnly.includes('settings-qr-menu'));
assert.ok(
  stepIds('settings', ['settings.view', 'google-drive.manage']).includes('settings-qr-menu'),
);
const withData = stepIds('settings', ['settings.view', 'database.manage']);
assert.ok(withData.includes('settings-data-local-backup'));
assert.ok(withData.includes('settings-data-cloud-backup'));
assert.ok(
  !stepIds('settings', ['settings.view', 'settings.manage']).includes('settings-online-payments'),
);

// Steps on a view-specific control switch to that view first.
const tableStep = (id: string) =>
  PAGE_TOURS.find((t) => t.id === 'tables')?.steps.find((s) => s.id === id);
assert.deepEqual(tableStep('tables-add')?.before, ['tables-view-list']);
assert.deepEqual(tableStep('tables-edit-layout')?.before, ['tables-view-plan']);
assert.deepEqual(tableStep('tables-edit-layout')?.after, ['tables-view-list']);
const addonStep = PAGE_TOURS.find((t) => t.id === 'addon-groups')?.steps.find(
  (s) => s.id === 'addon-groups-add',
);
assert.deepEqual(addonStep?.before, ['products-tab-addons']);

// Steps inside POS dialogs exist only in Practice, skip themselves, and never press anything.
const posStep = (id: string) => pos.steps.find((step) => step.id === id);
for (const id of ['pos-table-picker', 'pos-addon-dialog', 'pos-hold', 'pos-discount']) {
  const step = posStep(id);
  assert.ok(step, `POS tour has ${id}`);
  assert.ok(step.practiceOnly && step.optional, `${id} is Practice-only and skippable`);
  assert.ok(step.target, `${id} is anchored to a target`);
  assert.ok(
    !resolveSteps(pos, base, 'explain').some((s) => s.id === id),
    `${id} is not shown in Explain mode`,
  );
  assert.ok(
    resolveSteps(pos, { ...base, demo: true }, 'practice').some((s) => s.id === id),
    `${id} is shown in Practice mode`,
  );
}
const posOrder = pos.steps.map((step) => step.id);
assert.ok(
  posOrder.indexOf('pos-products') < posOrder.indexOf('pos-addon-dialog') &&
    posOrder.indexOf('pos-addon-dialog') < posOrder.indexOf('pos-fill-cart') &&
    posOrder.indexOf('pos-fill-cart') < posOrder.indexOf('pos-cart'),
  'the add-on dialog and empty-cart guard sit between products and cart',
);
assert.ok(
  posOrder.indexOf('pos-place-order') < posOrder.indexOf('pos-discount') &&
    posOrder.indexOf('pos-discount') < posOrder.indexOf('pos-payment'),
  'the discount step sits between placing the order and taking payment',
);
assert.ok(
  posOrder.indexOf('pos-add-again') < posOrder.indexOf('pos-hold') &&
    posOrder.indexOf('pos-hold') < posOrder.indexOf('pos-place-order'),
  'the hold step comes once the order has an item and before it is placed',
);
for (const id of ['pos-hold', 'pos-discount']) {
  assert.equal(posStep(id)?.practice, undefined, `${id} is explained, never practised`);
}
assert.deepEqual(posStep('pos-discount')?.before, ['pos-checkout-details']);
assert.deepEqual(posStep('pos-discount')?.after, ['pos-checkout-details']);
for (const id of ['pos-fill-cart', 'pos-add-again']) {
  const step = posStep(id);
  assert.ok(step?.practiceOnly, `${id} is Practice-only`);
  assert.equal(step?.skipIfPresent, 'pos-cart-item', `${id} skips when the cart already has items`);
  assert.deepEqual(
    step?.practice?.tasks.map((task) => task.done),
    [{ added: 'pos-products' }],
    `${id} watches cart additions via pos-products count`,
  );
}
assert.deepEqual(
  posStep('pos-addon-dialog')?.practice?.tasks.map((task) => task.done),
  [{ removed: 'pos-addon-modal' }],
  'the add-on dialog task finishes when the dialog closes',
);
assert.deepEqual(
  posStep('pos-products')?.practice?.tasks.map((task) => task.done),
  [{ click: 'pos-product-card' }],
  'tapping a product ends the product step, so a dialog it opens can be toured',
);

// Pages without the floating "?" carry the shared help button in their own header.
const headerHelp: Record<string, string> = {
  '/pos': 'components/pos/PosTopbar.tsx',
  '/kds': 'components/kds/KdsHeader.tsx',
};
const hostSource = fs.readFileSync(path.join(SRC, 'components/tour/TourHost.tsx'), 'utf8');
for (const [route, file] of Object.entries(headerHelp)) {
  assert.ok(tourForRoute(route), `${route} has a tour`);
  assert.ok(
    fs.readFileSync(path.join(SRC, file), 'utf8').includes(`<TourHelpButton\n`) &&
      fs.readFileSync(path.join(SRC, file), 'utf8').includes(`route="${route}"`),
    `${file} renders the help button for ${route}`,
  );
  assert.ok(
    hostSource.includes(`pathname === '${route}'`),
    `the floating "?" steps aside on ${route}`,
  );
}

console.log('tour-coverage: ok');
