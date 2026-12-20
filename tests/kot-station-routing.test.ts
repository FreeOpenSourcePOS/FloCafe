// One category or menu item printing at several kitchen stations: overlap, precedence,
// fallbacks and partial printer failure.
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-kot-station-routing-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  }
  return originalLoad.apply(this, arguments as any);
};
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-kot-station-routing';

const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  seedCategory,
  seedProduct,
  api,
  assertOrThrow,
  assertEqualOrThrow,
  closeDatabase,
  now,
} = require('./helpers/test-setup');
const {
  buildCategoryTree,
} = require('../frontend/src/components/settings/kitchen-stations/routing');
const { kitchenStationRoutes } = require('../main/routes/kitchen-stations');
const { printerRoutes, routeItemsToStations } = require('../main/routes/printers');
const stationRouting = require('../main/services/station-routing');
const {
  getKdsStationRoutingScope,
  getKdsStationCategoryIds,
  isKdsStationItemAllowed,
  kdsScopeArgs,
  kdsTablelessItemSql,
} = require('../main/services/kds-station-scope');

type Group = { stationName: string; printer: any; items: any[] };

const summarize = (groups: Group[]) =>
  groups
    .filter((g) => g.items.length > 0)
    .map(
      (g) =>
        `${g.stationName}@${g.printer?.id ?? 'default'}:${g.items.map((i) => i.product_id).join(',')}`,
    )
    .sort();

const items = (...ids: string[]) => ids.map((id) => ({ product_id: id }));

let db: any;
function addStation(
  id: string,
  name: string,
  opts: {
    printer?: string | null;
    mode?: string | null;
    cats?: unknown;
    prods?: unknown;
    active?: number;
  } = {},
) {
  db.prepare(
    `INSERT INTO kitchen_stations (id, name, category_ids, routing_mode, product_ids, printer_id, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    name,
    opts.cats === undefined
      ? null
      : typeof opts.cats === 'string'
        ? opts.cats
        : JSON.stringify(opts.cats),
    opts.mode ?? null,
    opts.prods === undefined ? null : JSON.stringify(opts.prods),
    opts.printer === undefined ? 'p1' : opts.printer,
    opts.active ?? 1,
    now(),
    now(),
  );
}
const clearStations = () => db.prepare('DELETE FROM kitchen_stations').run();

function seedMenu() {
  seedCategory(db, 'drinks', 'Drinks');
  seedCategory(db, 'coffee', 'Coffee');
  db.prepare('UPDATE categories SET parent_id = ? WHERE id = ?').run('drinks', 'coffee');
  seedCategory(db, 'food', 'Food');
  seedCategory(db, 'dessert', 'Dessert');
  seedProduct(db, 'cold-coffee', 'coffee', 'Cold Coffee', 300);
  seedProduct(db, 'cola', 'drinks', 'Cola', 200);
  seedProduct(db, 'burger', 'food', 'Burger', 900);
  seedProduct(db, 'cake', 'dessert', 'Cake', 500);
  seedProduct(db, 'orphan', 'dessert', 'Orphan', 100);
  for (const [id, name, type] of [
    ['p1', 'Epson TM-T82', 'network'],
    ['p2', 'TVS RP3230', 'network'],
    ['pweb', 'Browser', 'webusb'],
  ]) {
    db.prepare(
      `INSERT INTO printers (id, name, connection_type, ip_address, port) VALUES (?, ?, ?, ?, 9100)`,
    ).run(id, name, type, type === 'webusb' ? null : `192.0.2.${id === 'p1' ? 61 : 62}`);
  }
}

/** The router as it behaved before stations could overlap. */
function legacyRoute(database: any, orderItems: any[]): Group[] {
  const raw = database
    .prepare(`SELECT * FROM kitchen_stations WHERE is_active = 1 AND printer_id IS NOT NULL`)
    .all() as any[];
  const stations = raw
    .map((s) => {
      let categoryIds: string[] = [];
      let valid = true;
      if (s.category_ids != null && String(s.category_ids).trim() !== '') {
        try {
          const parsed = JSON.parse(s.category_ids);
          if (Array.isArray(parsed)) {
            categoryIds = parsed.filter((id) => id != null && String(id).trim() !== '').map(String);
          } else valid = false;
        } catch {
          valid = false;
        }
      }
      const printer = database
        .prepare(`SELECT * FROM printers WHERE id = ? AND connection_type != 'webusb'`)
        .get(s.printer_id);
      return { ...s, categoryIds, valid, printer };
    })
    .filter((s) => s.valid && s.printer);
  if (stations.length === 0) return [{ stationName: 'Kitchen', printer: null, items: orderItems }];
  const restricted = stations.filter((s) => s.categoryIds.length > 0);
  const open = stations.find((s) => s.categoryIds.length === 0);
  const groups = new Map<string, Group>();
  const unrouted: any[] = [];
  for (const item of orderItems) {
    const product: any = item.product_id
      ? database
          .prepare(
            'SELECT p.category_id, c.parent_id FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = ?',
          )
          .get(item.product_id)
      : null;
    const cat = product?.category_id != null ? String(product.category_id) : null;
    const parent = product?.parent_id != null ? String(product.parent_id) : null;
    const matched =
      (cat ? restricted.find((s) => s.categoryIds.includes(cat)) : undefined) ??
      (parent ? restricted.find((s) => s.categoryIds.includes(parent)) : undefined) ??
      open;
    if (matched) {
      if (!groups.has(matched.id))
        groups.set(matched.id, { stationName: matched.name, printer: matched.printer, items: [] });
      groups.get(matched.id)!.items.push(item);
    } else unrouted.push(item);
  }
  const result = Array.from(groups.values());
  if (unrouted.length > 0) result.push({ stationName: 'Kitchen', printer: null, items: unrouted });
  return result;
}

function checkRouting() {
  console.log('\n─── Routing: two kitchens ───');
  clearStations();
  addStation('k1', 'Kitchen 1', { printer: 'p1', mode: 'all' });
  addStation('k2', 'Kitchen 2', {
    printer: 'p2',
    mode: 'selected',
    cats: ['dessert'],
    prods: ['burger'],
  });
  let out = summarize(routeItemsToStations(db, items('cake', 'burger', 'cola')));
  assertEqualOrThrow(
    out.join('|'),
    ['Kitchen 1@p1:cake,burger,cola', 'Kitchen 2@p2:cake,burger'].sort().join('|'),
    'Kitchen 1 prints everything, Kitchen 2 only its picks',
  );

  console.log('─── Routing: overlap, dedupe and shared printer ───');
  clearStations();
  addStation('a', 'Bar', { printer: 'p1', mode: 'selected', cats: ['drinks'] });
  addStation('b', 'Pass', { printer: 'p1', mode: 'selected', cats: ['drinks'], prods: ['cola'] });
  out = summarize(routeItemsToStations(db, items('cola')));
  assertEqualOrThrow(
    out.join('|'),
    ['Bar@p1:cola', 'Pass@p1:cola'].join('|'),
    'two stations on one printer print one ticket each with their own names, no duplicates',
  );

  console.log('─── Routing: exact category beats parent, items add on top ───');
  clearStations();
  addStation('drinks-st', 'Drinks', { printer: 'p1', mode: 'selected', cats: ['drinks'] });
  addStation('coffee-st', 'Coffee', { printer: 'p2', mode: 'selected', cats: ['coffee'] });
  out = summarize(routeItemsToStations(db, items('cold-coffee', 'cola')));
  assertEqualOrThrow(
    out.join('|'),
    ['Coffee@p2:cold-coffee', 'Drinks@p1:cola'].join('|'),
    'a subcategory picked elsewhere is not also printed at the parent station',
  );
  addStation('item-st', 'Item', { printer: 'p1', mode: 'selected', prods: ['cold-coffee'] });
  out = summarize(routeItemsToStations(db, items('cold-coffee')));
  assertEqualOrThrow(
    out.join('|'),
    ['Coffee@p2:cold-coffee', 'Item@p1:cold-coffee'].join('|'),
    'a picked item prints at its station in addition to the category station',
  );

  console.log('─── Routing: all, rest and default combinations ───');
  clearStations();
  addStation('rest', 'Everything else', { printer: 'p2', mode: 'rest' });
  addStation('sel', 'Grill', { printer: 'p1', mode: 'selected', cats: ['food'] });
  out = summarize(routeItemsToStations(db, items('burger', 'cake')));
  assertEqualOrThrow(
    out.join('|'),
    ['Grill@p1:burger', 'Everything else@p2:cake'].sort().join('|'),
    'rest only gets what nobody picked',
  );
  addStation('all', 'Expo', { printer: 'p1', mode: 'all' });
  out = summarize(routeItemsToStations(db, items('burger', 'cake')));
  assertEqualOrThrow(
    out.join('|'),
    ['Expo@p1:burger,cake', 'Grill@p1:burger', 'Everything else@p2:cake'].sort().join('|'),
    'an all station never takes the unpicked items away from the rest station',
  );
  clearStations();
  addStation('all', 'Expo', { printer: 'p1', mode: 'all' });
  out = summarize(routeItemsToStations(db, items('burger')));
  assertEqualOrThrow(
    out.join('|'),
    'Expo@p1:burger',
    'an all station alone leaves nothing for the default',
  );
  clearStations();
  out = summarize(routeItemsToStations(db, items('burger')));
  assertEqualOrThrow(out.join('|'), 'Kitchen@default:burger', 'no stations uses the default group');
  addStation('inactive', 'Gone', { printer: 'p1', mode: 'all', active: 0 });
  out = summarize(routeItemsToStations(db, items('burger')));
  assertEqualOrThrow(out.join('|'), 'Kitchen@default:burger', 'inactive stations are ignored');

  console.log('─── Routing: stations without a usable printer ───');
  clearStations();
  addStation('noprint', 'No printer', { printer: null, mode: 'selected', cats: ['food'] });
  out = summarize(routeItemsToStations(db, items('burger')));
  assertEqualOrThrow(
    out.join('|'),
    'Kitchen@default:burger',
    'single match without printer falls to default',
  );
  addStation('rest', 'Everything else', { printer: 'p2', mode: 'rest' });
  out = summarize(routeItemsToStations(db, items('burger')));
  assertEqualOrThrow(
    out.join('|'),
    'Everything else@p2:burger',
    'single match without printer falls to rest',
  );
  addStation('real', 'Grill', { printer: 'p1', mode: 'selected', cats: ['food'] });
  out = summarize(routeItemsToStations(db, items('burger')));
  assertEqualOrThrow(
    out.join('|'),
    ['Grill@p1:burger', 'Everything else@p2:burger'].sort().join('|'),
    'an overlap with a printer-less station keeps its copy at the rest station',
  );
  clearStations();
  addStation('noprint', 'No printer', { printer: null, mode: 'selected', cats: ['food'] });
  addStation('real', 'Grill', { printer: 'p1', mode: 'selected', cats: ['food'] });
  out = summarize(routeItemsToStations(db, items('burger')));
  assertEqualOrThrow(
    out.join('|'),
    ['Grill@p1:burger', 'Kitchen@default:burger'].sort().join('|'),
    'without a rest station the lost copy goes to the default group',
  );
  clearStations();
  addStation('allno', 'Expo', { printer: null, mode: 'all' });
  addStation('real', 'Grill', { printer: 'p1', mode: 'selected', cats: ['food'] });
  out = summarize(routeItemsToStations(db, items('burger', 'cake')));
  assertEqualOrThrow(
    out.join('|'),
    ['Grill@p1:burger', 'Expo@default:burger,cake'].sort().join('|'),
    'an all station without a printer sends its copy to the default group under its own name',
  );
  clearStations();
  addStation('web', 'Browser Bar', { printer: 'pweb', mode: 'selected', cats: ['drinks'] });
  out = summarize(routeItemsToStations(db, items('cola')));
  assertEqualOrThrow(
    out.join('|'),
    'Kitchen@default:cola',
    'webusb printers are not used for backend tickets',
  );
  clearStations();
  addStation('bad', 'Broken', { printer: 'p1', cats: 'not json' });
  out = summarize(routeItemsToStations(db, items('cola')));
  assertEqualOrThrow(
    out.join('|'),
    'Kitchen@default:cola',
    'malformed category lists keep the station out',
  );
}

function checkLegacyEquivalence() {
  console.log('\n─── Routing: no overlap, no all mode, no items matches the old router ───');
  const configs: Array<Array<[string, string, any]>> = [
    [],
    [['r', 'Rest', { printer: 'p1', cats: [] }]],
    [
      ['r', 'Rest', { printer: 'p1' }],
      ['g', 'Grill', { printer: 'p2', cats: ['food'] }],
    ],
    [
      ['d', 'Drinks', { printer: 'p1', cats: ['drinks'] }],
      ['c', 'Coffee', { printer: 'p2', cats: ['coffee'] }],
    ],
    [
      ['d', 'Drinks', { printer: 'p1', cats: ['drinks'] }],
      ['x', 'Cake', { printer: 'p2', cats: ['dessert'] }],
      ['r', 'Rest', { printer: 'p1' }],
    ],
    [
      ['n', 'None', { printer: null, cats: ['food'] }],
      ['r', 'Rest', { printer: 'p1' }],
    ],
    [['w', 'Web', { printer: 'pweb', cats: ['drinks'] }]],
    [
      ['b', 'Bad', { printer: 'p1', cats: '{"a":1}' }],
      ['g', 'Grill', { printer: 'p2', cats: ['food'] }],
    ],
    [
      ['r1', 'Rest A', { printer: 'p1' }],
      ['r2', 'Rest B', { printer: 'p2' }],
    ],
    [
      ['i', 'Off', { printer: 'p1', cats: ['food'], active: 0 }],
      ['r', 'Rest', { printer: 'p2' }],
    ],
    [
      ['n', 'None', { printer: null }],
      ['g', 'Grill', { printer: 'p2', cats: ['food', 'coffee'] }],
    ],
  ];
  const sets = [
    items('burger', 'cake', 'cola', 'cold-coffee', 'orphan'),
    items('cola'),
    [{ product_id: null }, ...items('burger')],
    [],
  ];
  let compared = 0;
  for (const [index, config] of configs.entries()) {
    for (const derived of [true, false]) {
      clearStations();
      for (const [id, name, opts] of config) {
        // Rows written before routing_mode existed derive their mode; explicit rows must agree.
        const emptyCats =
          opts.cats === undefined || (Array.isArray(opts.cats) && opts.cats.length === 0);
        addStation(id, name, {
          ...opts,
          cats: emptyCats ? undefined : opts.cats,
          mode: derived ? null : emptyCats ? 'rest' : 'selected',
        });
      }
      for (const set of sets) {
        const expected = legacyRoute(db, set).map((g) => ({
          n: g.stationName,
          p: g.printer?.id ?? null,
          i: g.items.map((x) => x.product_id),
        }));
        const actual = routeItemsToStations(db, set).map((g: Group) => ({
          n: g.stationName,
          p: g.printer?.id ?? null,
          i: g.items.map((x) => x.product_id),
        }));
        assertEqualOrThrow(
          JSON.stringify(actual),
          JSON.stringify(expected),
          `legacy configuration ${index} (${derived ? 'derived' : 'explicit'} mode) routes identically`,
        );
        compared += 1;
      }
    }
  }
  assertOrThrow(compared > 50, 'legacy comparison exercised many cases');
  assertOrThrow(
    routeItemsToStations === stationRouting.routeItemsToStations,
    'printers.ts re-exports the router',
  );
}

/** What a station's kitchen screen shows, by the item rule and by the order query. */
function screenItems(stationId: string, userCategories: string[] = []): string {
  const scope = getKdsStationRoutingScope(db, [stationId], userCategories);
  const products = db.prepare('SELECT id, category_id FROM products ORDER BY id').all();
  const byRule = products
    .filter((p: any) =>
      isKdsStationItemAllowed(
        [stationId],
        scope.tablelessCategoryIds,
        null,
        p.category_id,
        ...kdsScopeArgs(scope, p.id, null),
      ),
    )
    .map((p: any) => p.id)
    .join();
  const route = kdsTablelessItemSql('p', 'oi', scope);
  const bySql = route
    ? db
        .prepare(
          `SELECT oi.product_id AS id FROM (SELECT id AS product_id FROM products) oi
           JOIN products p ON p.id = oi.product_id WHERE ${route.sql} ORDER BY id`,
        )
        .all(...route.params)
        .map((p: any) => p.id)
        .join()
    : '';
  if (!scope.hasUnrestrictedStation) {
    assertEqualOrThrow(bySql, byRule, `${stationId}: order query and item rule agree`);
  }
  return byRule;
}

function checkScreensMatchTickets() {
  console.log('\n─── Kitchen screens show what prints at the station ───');
  clearStations();
  addStation('a', 'A', { printer: 'p1', mode: 'selected', cats: ['drinks'] });
  addStation('b', 'B', { printer: null, mode: 'selected', cats: ['coffee'] });
  assertEqualOrThrow(screenItems('a'), 'cola,cold-coffee', 'the backup shows the printed item');
  assertEqualOrThrow(screenItems('b'), 'cold-coffee', 'the station that picked it shows it too');
  assertEqualOrThrow(
    screenItems('a', ['coffee']),
    'cold-coffee',
    'a chef limited to that category sees it at the backup',
  );
  assertOrThrow(
    getKdsStationCategoryIds(db, ['a']).includes('coffee'),
    'that chef may open the backup station',
  );
  db.prepare("UPDATE kitchen_stations SET printer_id = 'p2' WHERE id = 'b'").run();
  assertEqualOrThrow(screenItems('a'), 'cola', 'it leaves once the station can print again');
  db.prepare('UPDATE kitchen_stations SET printer_id = NULL').run();
  assertEqualOrThrow(screenItems('a'), 'cola', 'screens without any printer keep their split');

  seedProduct(db, 'latte', 'coffee', 'Latte', 250);
  seedProduct(db, 'mocha', 'coffee', 'Mocha', 250);
  // Small deterministic generator, so a failing setup can be replayed.
  let seed = 7;
  const pick = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * n);
  };
  const some = (ids: string[]) => ids.filter(() => pick(3) === 0);
  const all = db.prepare('SELECT id AS product_id FROM products').all();
  let backups = 0;
  for (let round = 0; round < 400; round += 1) {
    clearStations();
    const ids = ['s0', 's1', 's2', 's3'];
    for (const [index, id] of ids.entries()) {
      const cats = some(['drinks', 'coffee', 'food', 'dessert']);
      const prods = some(['cold-coffee', 'cola', 'burger', 'cake']);
      const selected = cats.length + prods.length > 0;
      const mode = index === 0 && pick(2) === 0 ? 'rest' : selected ? 'selected' : 'all';
      addStation(id, id, {
        printer: ['p1', 'p2', null, 'pweb'][pick(4)],
        mode,
        cats: mode === 'selected' ? cats : undefined,
        prods: mode === 'selected' ? prods : undefined,
      });
    }
    backups += Object.keys(stationRouting.backupProductIdsByStation(db, ids)).length;
    const groups = routeItemsToStations(db, all);
    const rows = db.prepare('SELECT * FROM kitchen_stations').all();
    for (const row of rows) {
      if (!['p1', 'p2'].includes(row.printer_id)) continue;
      const printed = (groups.find((g: any) => g.stationId === row.id)?.items ?? [])
        .map((i: any) => i.product_id)
        .sort()
        .join();
      assertEqualOrThrow(
        screenItems(row.id),
        printed,
        `round ${round}: ${row.id} screen matches its ticket ${JSON.stringify(rows)}`,
      );
    }
  }
  assertOrThrow(backups > 50, 'the random setups exercised backup printing');
}

async function checkApi() {
  console.log('\n─── API: routing fields, independence and preview ───');
  clearStations();
  const { authHeader } = seedOwnerUser(db);
  const app = createApp({
    '/api/kitchen-stations': kitchenStationRoutes,
    '/api/printers': printerRoutes,
  });
  const { baseUrl, server } = await startServer(app);
  const call = (method: string, url: string, body?: unknown) =>
    api(baseUrl, `/api/kitchen-stations${url}`, { method, body, headers: authHeader });
  try {
    let res = await call('POST', '', { name: 'K1', printer_id: 'p1', routing_mode: 'all' });
    assertEqualOrThrow(res.status, 201, 'create an every-item station');
    const k1 = res.data.kitchenStation;
    assertEqualOrThrow(k1.routing_mode, 'all', 'mode stored');
    res = await call('POST', '', {
      name: 'K2',
      printer_id: 'p2',
      routing_mode: 'selected',
      category_ids: ['dessert'],
      product_ids: ['burger'],
    });
    assertEqualOrThrow(res.status, 201, 'create a picked station');
    const k2 = res.data.kitchenStation;
    assertEqualOrThrow(k2.product_ids, '["burger"]', 'product ids stored');
    res = await call('PUT', `/${k2.id}`, { category_ids: ['dessert', 'food'] });
    assertEqualOrThrow(res.status, 200, 'update categories');
    assertEqualOrThrow(res.data.reassignedFrom, undefined, 'no reassignment is reported');
    const k1After = db.prepare('SELECT * FROM kitchen_stations WHERE id = ?').get(k1.id);
    assertEqualOrThrow(k1After.routing_mode, 'all', 'saving one station leaves another untouched');

    res = await call('POST', '', { name: 'X', routing_mode: 'bogus' });
    assertEqualOrThrow(res.status, 400, 'unknown mode is rejected');
    res = await call('POST', '', { name: 'X', routing_mode: 'selected' });
    assertEqualOrThrow(res.status, 400, 'picked mode with nothing picked is rejected');
    assertOrThrow(/at least one/i.test(res.data.error), 'the message says what to do');
    res = await call('POST', '', { name: 'X', routing_mode: 'selected', product_ids: ['nope'] });
    assertEqualOrThrow(res.status, 400, 'unknown product is rejected');
    res = await call('POST', '', { name: 'X', routing_mode: 'selected', product_ids: 'burger' });
    assertEqualOrThrow(res.status, 400, 'product_ids must be an array');

    res = await call('POST', '', { name: 'Legacy', category_ids: ['drinks'] });
    assertEqualOrThrow(
      res.data.kitchenStation.routing_mode,
      'selected',
      'categories without a mode derive selected',
    );
    res = await call('PUT', `/${res.data.kitchenStation.id}`, { category_ids: [] });
    assertEqualOrThrow(
      res.data.kitchenStation.routing_mode,
      'rest',
      'an emptied list derives rest',
    );
    const rest = res.data.kitchenStation;
    res = await call('POST', '', { name: 'R2', routing_mode: 'rest' });
    assertEqualOrThrow(res.status, 409, 'a second everything-else station is refused');
    assertOrThrow(res.data.error.includes('Legacy'), 'the message names the first one');
    assertEqualOrThrow((await call('POST', '', { name: 'R2' })).status, 409, 'also by default');
    res = await call('PUT', `/${k2.id}`, { routing_mode: 'rest' });
    assertEqualOrThrow(res.status, 409, 'switching a station to it is refused');
    res = await call('PUT', `/${rest.id}`, { name: 'Legacy', routing_mode: 'rest' });
    assertEqualOrThrow(res.status, 200, 'the station already using it can be saved');
    addStation('r-old', 'Old duplicate', { mode: 'rest' });
    res = await call('PUT', '/r-old', { name: 'Still here', routing_mode: 'rest' });
    assertEqualOrThrow(res.status, 200, 'a duplicate from before can still be edited');
    res = await call('PUT', '/r-old', { is_active: false });
    assertEqualOrThrow(res.status, 200, 'and turned off');
    res = await call('PUT', '/r-old', { is_active: true });
    assertEqualOrThrow(res.status, 409, 'but not turned back on next to another one');
    db.prepare("DELETE FROM kitchen_stations WHERE id = 'r-old'").run();

    db.prepare("UPDATE products SET deleted_at = datetime('now') WHERE id = 'burger'").run();
    res = await call('PUT', `/${k2.id}`, { name: 'K2 renamed', product_ids: ['burger'] });
    assertEqualOrThrow(res.status, 200, 'an archived item that is already picked may stay');
    res = await call('PUT', `/${k2.id}`, { product_ids: ['burger', 'cola'] });
    assertEqualOrThrow(res.status, 200, 'adding an active item next to an archived one works');
    db.prepare("UPDATE products SET deleted_at = NULL WHERE id = 'burger'").run();

    const preview = await call('GET', '/route-preview?product_id=cake');
    assertEqualOrThrow(preview.status, 200, 'preview answers');
    const routed = routeItemsToStations(db, [{ product_id: 'cake' }]).map((g: Group) => ({
      station_name: g.stationName,
      printer_name: g.printer?.name ?? null,
      is_default: !g.printer,
    }));
    assertEqualOrThrow(
      JSON.stringify(preview.data),
      JSON.stringify(routed),
      'preview equals real routing',
    );
    db.prepare("UPDATE products SET requires_kitchen = 0 WHERE id = 'cake'").run();
    assertEqualOrThrow(
      JSON.stringify((await call('GET', '/route-preview?product_id=cake')).data),
      '[]',
      'a ready-made item prints nowhere',
    );
    db.prepare("UPDATE products SET requires_kitchen = 1 WHERE id = 'cake'").run();
    const menu = await call('GET', '/menu-items');
    assertOrThrow(
      menu.status === 200 && menu.data.products.some((p: any) => p.id === 'cake'),
      'the picker item list needs only station management',
    );
    assertEqualOrThrow(
      (await call('GET', '/route-preview')).status,
      400,
      'preview needs a product',
    );
    assertEqualOrThrow(
      (await call('GET', '/route-preview?product_id=zzz')).status,
      404,
      'unknown product',
    );
  } finally {
    server.close();
  }
}

function checkPickerTree() {
  const tree = buildCategoryTree([
    { id: 'food', name: 'Food' },
    { id: 'mains', name: 'Mains', parent_id: 'food' },
    { id: 'curries', name: 'Curries', parent_id: 'mains' },
  ]);
  assertEqualOrThrow(
    tree[0].children[0].children[0]?.category.id,
    'curries',
    'the picker keeps third-level categories',
  );
}

async function checkPartialFailure() {
  console.log('\n─── print-kot: a failing station does not stop the others ───');
  clearStations();
  db.prepare("UPDATE printers SET ip_address = '192.0.2.71' WHERE id = 'p1'").run();
  db.prepare("UPDATE printers SET ip_address = '192.0.2.72' WHERE id = 'p2'").run();
  db.prepare(
    "INSERT INTO printers (id, name, connection_type, ip_address, port) VALUES ('p3', 'Third', 'network', '192.0.2.73', 9100)",
  ).run();
  addStation('s1', 'Kitchen 1', { printer: 'p1', mode: 'all' });
  addStation('s2', 'Kitchen 2', { printer: 'p2', mode: 'selected', cats: ['dessert'] });
  addStation('s3', 'Bar', { printer: 'p3', mode: 'selected', cats: ['drinks'] });
  db.prepare(
    "INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('kot_printing_enabled', 'true', ?)",
  ).run(now());
  db.prepare(
    `INSERT INTO orders (order_number, type, status, subtotal, total, created_at, updated_at) VALUES ('KOT-1', 'takeaway', 'pending', 10, 10, ?, ?)`,
  ).run(now(), now());
  const orderId = (db.prepare("SELECT id FROM orders WHERE order_number = 'KOT-1'").get() as any)
    .id;
  const addItem = (product: string, name: string, kitchen: number) =>
    db
      .prepare(
        `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, tax_amount, total, status, requires_kitchen, created_at, updated_at)
         VALUES (?, ?, ?, 5, 1, 5, 0, 5, 'pending', ?, ?, ?)`,
      )
      .run(orderId, product, name, kitchen, now(), now());
  addItem('cake', 'Cake', 1);
  addItem('cola', 'Cola', 1);
  addItem('burger', 'Burger Nokitchen', 0);

  const failing = new Set<string>();
  const dispatched: string[] = [];
  const original = net.Socket.prototype.connect;
  (net.Socket.prototype as any).connect = function (this: any, ...args: any[]) {
    const [port, host, listener] = args;
    if (typeof host === 'string' && host.startsWith('192.0.2.7')) {
      if (failing.has(host)) {
        process.nextTick(() => this.emit('error', new Error('connect ECONNREFUSED')));
        return this;
      }
      const chunks: Buffer[] = [];
      this.setTimeout = () => this;
      this.write = (chunk: any, a?: any, b?: any) => {
        chunks.push(Buffer.from(chunk));
        const cb = typeof a === 'function' ? a : b;
        if (cb) process.nextTick(cb);
        return true;
      };
      const finish = () => {
        dispatched.push(`${host}:${Buffer.concat(chunks).toString('latin1')}`);
      };
      this.end = (cb?: () => void) => {
        finish();
        if (typeof cb === 'function') process.nextTick(cb);
        return this;
      };
      this.destroy = () => this;
      if (typeof listener === 'function') process.nextTick(listener);
      return this;
    }
    return original.apply(this, args);
  };

  const { authHeader } = seedOwnerUser(db);
  const app = createApp({ '/api/printers': printerRoutes });
  const { baseUrl, server } = await startServer(app);
  try {
    const post = () =>
      api(baseUrl, '/api/printers/print-kot', {
        method: 'POST',
        body: { orderId },
        headers: authHeader,
      });
    let res = await post();
    assertEqualOrThrow(res.status, 200, `all stations print (${JSON.stringify(res.data)})`);
    const text = dispatched.join('\n');
    assertOrThrow(
      text.includes('192.0.2.71') && text.includes('192.0.2.72') && text.includes('192.0.2.73'),
      'every station got a ticket',
    );
    assertOrThrow(!text.includes('Nokitchen'), 'items that skip the kitchen are never printed');

    failing.add('192.0.2.72');
    failing.add('192.0.2.73');
    dispatched.length = 0;
    res = await post();
    assertEqualOrThrow(res.status, 502, 'failures report 502');
    assertEqualOrThrow(
      JSON.stringify([...res.data.failed_stations].sort()),
      JSON.stringify(['Bar', 'Kitchen 2']),
      'failed_stations names every station that failed',
    );
    assertOrThrow(
      /Kitchen 2/.test(res.data.error) && /Bar/.test(res.data.error),
      'the error text names them',
    );
    assertOrThrow(
      dispatched.some((d) => d.startsWith('192.0.2.71')),
      'the working station still printed',
    );
  } finally {
    (net.Socket.prototype as any).connect = original;
    server.close();
  }
}

async function main() {
  db = initTestDb();
  seedMenu();
  try {
    checkRouting();
    checkLegacyEquivalence();
    checkScreensMatchTickets();
    await checkApi();
    checkPickerTree();
    await checkPartialFailure();
    console.log('\nAll kot-station-routing checks passed');
  } finally {
    closeDatabase();
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
