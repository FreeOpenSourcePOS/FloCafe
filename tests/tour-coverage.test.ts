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
import { effectiveMode, isStepDone, resolveSteps } from '../frontend/src/lib/tour/engine';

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
    for (const id of [...(step.before ?? []), ...(step.after ?? [])]) {
      assert.ok(literalTargets.has(id), `step ${step.id}: hook target ${id} does not exist`);
    }
    if (step.practice && 'click' in step.practice.done) {
      assert.ok(
        literalTargets.has(step.practice.done.click),
        `step ${step.id}: practice target missing`,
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
const practiceStep = pos.steps.find((step) => step.practice);
assert.ok(practiceStep?.practice);
assert.equal(
  isStepDone(practiceStep, { type: 'click', element: null }),
  false,
  'a stray click does not complete practice',
);

console.log('tour-coverage: ok');
