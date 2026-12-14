/** Run: node tests/run-electron-node-test.cjs tests/ai-business-intelligence.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-bi-'));
Module._load = function (requestName: string, _parent: unknown, _isMain: boolean) {
  if (requestName === 'electron') {
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => '1.0.0' },
      safeStorage: {
        isEncryptionAvailable: () => true,
        getSelectedStorageBackend: () => 'gnome_libsecret',
        encryptString: (value: string) => Buffer.from(value, 'utf8').reverse(),
        decryptString: (value: Buffer) => Buffer.from(value).reverse().toString('utf8'),
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};
process.env.NODE_ENV = 'test';

const {
  initTestDb,
  assertOrThrow,
  assertEqualOrThrow,
  seedOwnerUser,
  seedCategory,
  seedProduct,
  seedCustomer,
} = require('./helpers/test-setup');

// The store runs in Asia/Kolkata (UTC+5:30). Frozen at 10:00 local on Wednesday 2026-03-18.
const NOW_ISO = '2026-03-18T04:30:00Z';
const TIMEZONE = 'Asia/Kolkata';

function freezeClock(iso: string) {
  const RealDate = Date;
  const fixed = new RealDate(iso).getTime();
  class FrozenDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(fixed);
      else super(...(args as [number]));
    }
    static now() {
      return fixed;
    }
  }
  (globalThis as any).Date = FrozenDate;
  return () => {
    (globalThis as any).Date = RealDate;
  };
}

const sqlStamp = (iso: string) => iso.replace('T', ' ').replace(/Z$/, '');

async function main(): Promise<void> {
  initTestDb();
  const { getDatabase } = require('../main/db');
  const db = getDatabase();
  const owner = seedOwnerUser(db);
  const insertUser = (id: string, name: string, role: string) =>
    db
      .prepare(
        `INSERT INTO users (id, name, email, password, role, pin_hash, is_active, created_at, updated_at)
         VALUES (?, ?, ?, 'x', ?, 'x', 1, datetime('now'), datetime('now'))`,
      )
      .run(id, name, `${id}@x.local`, role);
  insertUser('mgr', 'Mia Manager', 'manager');
  insertUser('cashier', 'Cass Cashier', 'cashier');
  insertUser('chef', 'Chet Chef', 'chef');

  seedCategory(db, 'cat', 'Menu');
  seedProduct(db, 'p-latte', 'cat', 'Latte', 100);
  seedProduct(db, 'p-cake', 'cat', 'Cake', 60);
  seedProduct(db, 'p-tea', 'cat', 'Tea', 40);
  seedProduct(db, 'p-sandwich', 'cat', 'Sandwich', 80);
  seedProduct(db, 'p-cookie', 'cat', 'Cookie', 20, { track_inventory: true, stock_quantity: 3 });
  seedProduct(db, 'p-bun', 'cat', 'Bun', 20, { track_inventory: true, stock_quantity: 0 });
  seedProduct(db, 'p-bagel', 'cat', 'Bagel', 20, { track_inventory: true, stock_quantity: 100 });
  db.prepare("UPDATE products SET low_stock_threshold = 5 WHERE id = 'p-cookie'").run();
  db.prepare("UPDATE products SET low_stock_threshold = 2 WHERE id = 'p-bun'").run();

  // Supplies and recipes: latte costs 26, cake 40, tea has a supply without a cost, sandwich has no recipe.
  const supply = (
    id: string,
    name: string,
    unit: string,
    stock: number,
    threshold: number,
    cost: number | null,
  ) =>
    db
      .prepare(
        `INSERT INTO supplies (id, name, base_unit, stock_quantity, low_stock_threshold, unit_cost)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, name, unit, stock, threshold, cost);
  supply('s-milk', 'Milk', 'l', 2, 5, 50);
  supply('s-beans', 'Beans', 'kg', 20, 2, 800);
  supply('s-sugar', 'Sugar', 'kg', 1, 3, null);
  const recipe = (id: string, productId: string, items: [string, number, string][]) => {
    db.prepare('INSERT INTO recipes (id, product_id, yield_quantity) VALUES (?, ?, 1)').run(
      id,
      productId,
    );
    items.forEach(([supplyId, quantity, unit], i) =>
      db
        .prepare(
          'INSERT INTO recipe_items (id, recipe_id, supply_id, quantity, unit) VALUES (?, ?, ?, ?, ?)',
        )
        .run(`${id}-${i}`, id, supplyId, quantity, unit),
    );
  };
  recipe('r-latte', 'p-latte', [
    ['s-milk', 0.2, 'l'],
    ['s-beans', 0.02, 'kg'],
  ]);
  recipe('r-cake', 'p-cake', [['s-beans', 0.05, 'kg']]);
  recipe('r-tea', 'p-tea', [
    ['s-milk', 0.1, 'l'],
    ['s-sugar', 0.01, 'kg'],
  ]);

  let orderId = 0;
  const unitCosts: Record<string, number | null> = {
    'p-latte': 26,
    'p-cake': 40,
    'p-tea': null,
    'p-sandwich': null,
  };
  const names: Record<string, string> = {
    'p-latte': 'Latte',
    'p-cake': 'Cake',
    'p-tea': 'Tea',
    'p-sandwich': 'Sandwich',
  };
  const prices: Record<string, number> = {
    'p-latte': 100,
    'p-cake': 60,
    'p-tea': 40,
    'p-sandwich': 80,
  };
  /** One paid order of one product at a UTC instant. */
  const sale = (
    iso: string,
    productId: string,
    quantity: number,
    customerId: string | null = null,
    price = prices[productId],
  ) => {
    orderId += 1;
    const at = sqlStamp(iso);
    const total = price * quantity;
    db.prepare(
      `INSERT INTO orders (id, order_number, customer_id, user_id, type, status, subtotal, total, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'takeaway', 'completed', ?, ?, ?, ?)`,
    ).run(orderId, `ORD-${orderId}`, customerId, owner.userId, total, total, at, at);
    const cost = unitCosts[productId] ?? null;
    db.prepare(
      `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, total, status,
         ingredient_cost, ingredient_cost_known, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
    ).run(
      orderId,
      productId,
      names[productId] ?? 'Item',
      price,
      quantity,
      total,
      total,
      cost === null ? null : cost * quantity,
      cost === null ? 0 : 1,
      at,
      at,
    );
    db.prepare(
      `INSERT INTO bills (id, bill_number, order_id, customer_id, subtotal, total, paid_amount, balance,
         payment_status, payment_details, paid_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'paid', ?, ?, ?, ?)`,
    ).run(
      orderId,
      `B-${orderId}`,
      orderId,
      customerId,
      total,
      total,
      total,
      JSON.stringify([{ method: 'cash', amount: total, timestamp: at }]),
      at,
      at,
      at,
    );
  };

  // Day boundary: 18:30Z is local midnight. Month boundary: 2026-02-28T18:30Z is 2026-03-01 00:00 local.
  sale('2026-03-17T18:29:59Z', 'p-latte', 2, 'c-active'); // Mar 17 23:59:59 local, yesterday
  sale('2026-03-17T18:30:00Z', 'p-cake', 1); // Mar 18 00:00:00 local, today
  sale('2026-03-18T02:00:00Z', 'p-latte', 1, 'c-active'); // today 07:30
  sale('2026-03-17T06:00:00Z', 'p-tea', 3); // yesterday 11:30
  sale('2026-03-16T18:30:00Z', 'p-sandwich', 1); // Mar 17 00:00:00 local, yesterday
  sale('2026-03-16T18:29:59Z', 'p-latte', 1); // Mar 16 23:59:59 local
  sale('2026-02-28T18:29:59Z', 'p-latte', 3); // Feb 28 23:59:59 local, last month
  sale('2026-02-28T18:30:00Z', 'p-cake', 2); // Mar 1 00:00:00 local, this month
  sale('2026-02-10T06:00:00Z', 'p-latte', 1); // Feb 10
  sale('2026-02-25T06:00:00Z', 'p-tea', 1); // Feb 25, after day 18

  // Customers: lapsed regulars, a one-time customer and an active one.
  for (const [id, name] of [
    ['c-active', 'Alex Active'],
    ['c-lapsed1', 'Lena Lapsed'],
    ['c-lapsed2', 'Lou Lapsed'],
    ['c-once', 'Otto Once'],
  ]) {
    seedCustomer(db, id, name);
  }
  sale('2025-12-05T06:00:00Z', 'p-latte', 3, 'c-lapsed1', 100);
  sale('2025-12-12T06:00:00Z', 'p-latte', 3, 'c-lapsed1', 100);
  sale('2025-12-20T06:00:00Z', 'p-latte', 3, 'c-lapsed1', 100);
  sale('2025-11-01T06:00:00Z', 'p-cake', 2, 'c-lapsed2', 100);
  sale('2025-11-02T06:00:00Z', 'p-cake', 2, 'c-lapsed2', 100);
  sale('2025-12-10T06:00:00Z', 'p-latte', 1, 'c-once', 150);

  // January baseline: 1000 a day, a spike on Wed Jan 14 and no sales on Fri Jan 16.
  for (let day = 5; day <= 31; day += 1) {
    if (day === 16) continue;
    const date = `2026-01-${String(day).padStart(2, '0')}`;
    sale(`${date}T06:30:00Z`, 'p-sandwich', 1, null, day === 14 ? 3000 : 1000);
  }

  // Stock usage for the restock tool: 14 units of cookies and 7 litres of milk over the lookback.
  const movement = (
    table: string,
    col: string,
    id: string,
    delta: number,
    type: string,
    after: number,
    iso: string,
    unit?: string,
  ) =>
    db
      .prepare(
        `INSERT INTO ${table} (${col}, quantity_delta, movement_type, ${unit ? 'unit, ' : ''}actor_user_id, stock_after, created_at)
         VALUES (?, ?, ?, ${unit ? '?, ' : ''}?, ?, ?)`,
      )
      .run(...[id, delta, type, ...(unit ? [unit] : []), owner.userId, after, sqlStamp(iso)]);
  movement('inventory_movements', 'product_id', 'p-cookie', -14, 'sale', 3, '2026-03-10T06:00:00Z');
  movement('inventory_movements', 'product_id', 'p-cookie', -5, 'sale', 3, '2026-03-18T02:00:00Z'); // today: outside the window
  movement(
    'supply_movements',
    'supply_id',
    's-milk',
    -7,
    'recipe_depletion',
    2,
    '2026-03-05T06:00:00Z',
    'l',
  );
  movement(
    'supply_movements',
    'supply_id',
    's-beans',
    -14,
    'recipe_depletion',
    20,
    '2026-03-05T06:00:00Z',
    'kg',
  );

  const registry = require('../main/services/ai/tools/registry');
  const executor = require('../main/services/ai/tools/executor');
  const { AI_TOOL_MAX_ROUNDS, AI_TOOL_MAX_CALLS_PER_TURN } = require('../shared/ai');

  const restoreClock = freezeClock(NOW_ISO);
  const run = (name: string, args: Record<string, unknown> = {}, userId = owner.userId) =>
    executor.executeToolSync({ userId, modelId: 'test', runId: 'bi', audit: false }, name, args);
  const ok = (name: string, args: Record<string, unknown> = {}, userId = owner.userId) => {
    const result = run(name, args, userId);
    assertEqualOrThrow(result.ok, true, `${name} runs: ${JSON.stringify(result.error ?? '')}`);
    return result.data;
  };
  const contract = (
    data: any,
    from: string | null,
    to: string | null,
    basis: string,
    label: string,
  ) => {
    assertEqualOrThrow(data.basis, basis, `${label} basis`);
    assertOrThrow(new Date(data.asOf).toISOString() === data.asOf, `${label} asOf is ISO UTC`);
    if (from) {
      assertEqualOrThrow(
        JSON.stringify(data.period),
        JSON.stringify({ from, to, timezone: TIMEZONE }),
        `${label} period`,
      );
    }
    if (basis === 'estimate') {
      assertOrThrow(
        typeof data.basisNote === 'string' && data.basisNote.length > 20,
        `${label} explains the estimate`,
      );
    }
  };

  try {
    // 1. Today and yesterday, split by the store's midnight rather than UTC.
    const today = ok('reports_sales_summary', { period: 'today', group_by: 'none' });
    assertEqualOrThrow(today.totals.orderCount, 2, 'today: orders after local midnight');
    assertEqualOrThrow(today.totals.netCollected, 160, 'today: net collected');
    contract(today, '2026-03-18', '2026-03-18', 'actual', 'today');
    const yesterday = ok('reports_sales_summary', { period: 'yesterday', group_by: 'none' });
    assertEqualOrThrow(
      yesterday.totals.orderCount,
      3,
      'yesterday: orders incl. 00:00:00 and 23:59:59 local',
    );
    assertEqualOrThrow(yesterday.totals.netCollected, 400, 'yesterday: net collected');
    contract(yesterday, '2026-03-17', '2026-03-17', 'actual', 'yesterday');
    assertEqualOrThrow(
      ok('reports_sales_summary', { start_date: '2026-03-17', end_date: '2026-03-17' }).totals
        .netCollected,
      400,
      'dates give the same answer',
    );
    assertEqualOrThrow(
      run('reports_sales_summary', { period: 'today', start_date: '2026-03-18' }).ok,
      false,
      'period and dates cannot be mixed',
    );
    assertEqualOrThrow(
      run('reports_sales_summary', { period: 'next_year' }).error.code,
      'invalid_arguments',
      'unknown period refused',
    );

    // 2. Best sellers this month: Feb 28 23:59:59 local is last month, Mar 1 00:00:00 local is this month.
    const menu = ok('reports_menu_performance', {
      period: 'this_month',
      include_zero_sales: false,
    });
    contract(menu, '2026-03-01', '2026-03-18', 'actual', 'best sellers');
    assertEqualOrThrow(
      menu.topSellers
        .map((row: any) => `${row.productName}:${row.quantitySold}:${row.revenue}`)
        .join(),
      'Latte:4:400,Cake:3:180,Tea:3:120,Sandwich:1:80',
      'best sellers this month by quantity',
    );

    // 3. Highest-margin products: from recorded costs, labelled estimate, missing costs reported.
    const margins = ok('products_margins', { period: 'this_month' });
    contract(margins, '2026-03-01', '2026-03-18', 'estimate', 'margins');
    assertEqualOrThrow(margins.costDataMissing, false, 'costs exist');
    assertEqualOrThrow(
      margins.soldProducts
        .map((row: any) => `${row.name}:${row.profit}:${row.marginPercent}`)
        .join(),
      'Latte:296:74,Cake:60:33.33',
      'margin ranking uses recorded ingredient cost',
    );
    assertEqualOrThrow(margins.totals.costedNetRevenue, 580, 'costed revenue');
    assertEqualOrThrow(margins.totals.marginPercent, 61.38, 'overall margin on costed lines');
    assertEqualOrThrow(
      margins.costCoverage.costedPercent,
      63.64,
      'share of units with a recorded cost',
    );
    assertEqualOrThrow(
      margins.missingCost.map((row: any) => `${row.name}:${row.uncostedQuantity}`).join(),
      'Tea:3,Sandwich:1',
      'products without cost data are listed, not guessed',
    );
    assertOrThrow(
      !margins.soldProducts.some((row: any) => ['Tea', 'Sandwich'].includes(row.name)),
      'no margin for uncosted products',
    );
    assertEqualOrThrow(
      margins.menuMargins
        .map((row: any) => `${row.name}:${row.recipeCost}:${row.marginPercent}`)
        .join(),
      'Latte:26:74,Cake:40:33.33',
      'menu margins only for fully costed recipes',
    );
    assertEqualOrThrow(
      ok('products_margins', { period: 'this_month', sort: 'profit', limit: 1 }).soldProducts[0]
        .name,
      'Latte',
      'sort by profit',
    );
    // With no cost data at all the tool says so instead of inventing a margin.
    db.prepare('UPDATE order_items SET ingredient_cost = NULL, ingredient_cost_known = 0').run();
    db.prepare('UPDATE supplies SET unit_cost = NULL').run();
    const noCost = ok('products_margins', { period: 'this_month' });
    assertEqualOrThrow(noCost.costDataMissing, true, 'missing cost data is stated');
    assertEqualOrThrow(
      noCost.soldProducts.length + noCost.menuMargins.length,
      0,
      'no margins without costs',
    );
    assertOrThrow(/No recorded costs/.test(noCost.message), 'message explains');
    db.prepare("UPDATE supplies SET unit_cost = 50 WHERE id = 's-milk'").run();
    db.prepare("UPDATE supplies SET unit_cost = 800 WHERE id = 's-beans'").run();
    db.prepare(
      "UPDATE order_items SET ingredient_cost = quantity * CASE product_id WHEN 'p-latte' THEN 26 WHEN 'p-cake' THEN 40 END, ingredient_cost_known = 1 WHERE product_id IN ('p-latte', 'p-cake')",
    ).run();

    // 4. What is running low, and what to restock.
    const ops = ok('ops_summary');
    assertEqualOrThrow(ops.lowStock.products, 2, 'low-stock products (cookie, bun)');
    assertEqualOrThrow(ops.lowStock.supplies, 2, 'low-stock supplies (milk, sugar)');
    assertEqualOrThrow(ops.salesToday.netCollected, 160, 'ops summary sales today');
    contract(ops, '2026-03-18', '2026-03-18', 'actual', 'ops summary');
    const restock = ok('inventory_restock');
    contract(restock, '2026-03-04', '2026-03-17', 'estimate', 'restock');
    assertEqualOrThrow(
      restock.items.map((row: any) => row.name).join(),
      'Bun,Cookie,Milk,Sugar',
      'most urgent first: out, then fewest days of cover',
    );
    const byName = (name: string) => restock.items.find((row: any) => row.name === name);
    assertEqualOrThrow(byName('Cookie').averageDailyUse, 1, 'usage excludes today');
    assertEqualOrThrow(byName('Cookie').daysOfCover, 3, 'cookie cover');
    assertEqualOrThrow(
      byName('Cookie').suggestedOrderQuantity,
      7,
      'cookie: twice the threshold minus stock',
    );
    assertEqualOrThrow(byName('Bun').suggestedOrderQuantity, 4, 'bun out of stock');
    assertEqualOrThrow(byName('Milk').daysOfCover, 4, 'milk cover');
    assertEqualOrThrow(byName('Milk').suggestedOrderQuantity, 8, 'milk quantity');
    assertEqualOrThrow(byName('Milk').estimatedCost, 400, 'milk cost from recorded unit cost');
    assertEqualOrThrow(byName('Sugar').estimatedCost, null, 'no cost recorded, none invented');
    assertEqualOrThrow(byName('Sugar').costMissing, true, 'missing cost flagged');
    assertEqualOrThrow(restock.estimatedSupplyCost, 400, 'only costed supplies are totalled');
    assertOrThrow(
      !restock.items.some((row: any) => row.name === 'Bagel' || row.name === 'Beans'),
      'healthy items not listed',
    );
    // Supplies are listed only for people who may manage them.
    assertEqualOrThrow(
      ok('inventory_restock', {}, 'mgr').suppliesIncluded,
      true,
      'manager sees supplies',
    );
    db.prepare(
      "INSERT INTO role_permission_overrides (role, permission_id, effect, updated_by) VALUES ('manager', 'supplies.manage', 'deny', ?)",
    ).run(owner.userId);
    const mgrRestock = ok('inventory_restock', {}, 'mgr');
    db.prepare("DELETE FROM role_permission_overrides WHERE role = 'manager'").run();
    assertEqualOrThrow(mgrRestock.suppliesIncluded, false, 'supplies need supplies.manage');
    assertEqualOrThrow(
      mgrRestock.items.map((row: any) => row.name).join(),
      'Bun,Cookie',
      'products only without supplies.manage',
    );
    assertEqualOrThrow(
      run('inventory_restock', {}, 'chef').error.code,
      'permission_denied',
      'chef refused',
    );

    // 5. This month against last month.
    const vsFull = ok('sales_compare_periods', { a_period: 'last_month', b_period: 'this_month' });
    assertEqualOrThrow(vsFull.periodA.netCollected, 440, 'last month, full');
    assertEqualOrThrow(vsFull.periodB.netCollected, 780, 'this month so far');
    assertEqualOrThrow(
      vsFull.bMinusA.netCollected.changePercent,
      77.27,
      'change against full last month',
    );
    contract(vsFull, '2026-03-01', '2026-03-18', 'actual', 'compare');
    const vsSame = ok('sales_compare_periods', {
      a_period: 'last_month_to_date',
      b_period: 'this_month',
    });
    assertEqualOrThrow(
      vsSame.periodA.startDate + vsSame.periodA.endDate,
      '2026-02-012026-02-18',
      'same elapsed days of last month',
    );
    assertEqualOrThrow(vsSame.periodA.netCollected, 100, 'last month to date');
    assertEqualOrThrow(vsSame.periodB.orderCount, 7, 'this month orders');
    assertEqualOrThrow(
      vsSame.bMinusA.netCollected.change,
      680,
      'change against like-for-like days',
    );
    assertEqualOrThrow(
      vsSame.bMinusA.netCollected.changePercent,
      680,
      'percent against like-for-like days',
    );
    assertEqualOrThrow(
      run('sales_compare_periods', { a_period: 'last_month' }).ok,
      false,
      'both sides are required',
    );

    // 6. Busiest periods by local clock hour.
    const busy = ok('sales_busiest_periods', { period: 'this_month', by: 'hour', limit: 2 });
    assertEqualOrThrow(
      `${busy.periods[0].hour}:${busy.periods[0].orderCount}`,
      '0:3',
      'local midnight hour is busiest',
    );
    assertEqualOrThrow(
      `${busy.periods[1].hour}:${busy.periods[1].orderCount}`,
      '23:2',
      'then 23:00 local',
    );
    contract(busy, '2026-03-01', '2026-03-18', 'actual', 'busiest');

    // 7. Unusual sales patterns.
    const unusual = ok('sales_unusual_days', { start_date: '2026-01-05', end_date: '2026-01-31' });
    contract(unusual, '2026-01-05', '2026-01-31', 'estimate', 'unusual days');
    const flagged = unusual.flags.map(
      (f: any) => `${f.date}:${f.direction}:${f.netCollected}:${f.usualNetCollected}`,
    );
    assertOrThrow(
      flagged.includes('2026-01-14:above_usual:3000:1000'),
      `spike flagged: ${flagged}`,
    );
    assertEqualOrThrow(
      flagged.join(),
      '2026-01-14:above_usual:3000:1000,2026-01-16:no_sales:0:1000',
      'only the spike and the empty day are flagged',
    );
    assertEqualOrThrow(unusual.daysChecked, 27, 'every day in the range was checked');
    const defaultUnusual = ok('sales_unusual_days');
    assertEqualOrThrow(defaultUnusual.period.to, '2026-03-18', 'default range ends today');
    assertOrThrow(
      defaultUnusual.flags.every((f: any) => f.date < '2026-03-18'),
      'today is never flagged',
    );

    // 8. Performance summary, one call.
    const perf = ok('reports_performance_summary', { period: 'this_month' });
    contract(perf, '2026-03-01', '2026-03-18', 'actual', 'performance');
    assertEqualOrThrow(perf.totals.netCollected, 780, 'performance net');
    assertEqualOrThrow(perf.totals.orderCount, 7, 'performance orders');
    assertEqualOrThrow(
      perf.previousPeriod.startDate + perf.previousPeriod.endDate,
      '2026-02-112026-02-28',
      'previous period has equal length',
    );
    assertEqualOrThrow(perf.previousPeriod.netCollected, 340, 'previous period net');
    assertEqualOrThrow(
      perf.previousPeriod.netCollectedChangePercent,
      129.41,
      'change against previous period',
    );
    assertEqualOrThrow(
      perf.bestDay.date + ':' + perf.bestDay.netCollected,
      '2026-03-17:400',
      'best day',
    );
    assertEqualOrThrow(perf.busiestHour.hour, 0, 'busiest hour');
    assertEqualOrThrow(perf.topSellers[0].productName, 'Latte', 'top seller');

    // 9. Customers who have not purchased recently (store time cutoff).
    const lapsed = ok('customers_lapsed');
    assertEqualOrThrow(
      lapsed.customers
        .map((c: any) => `${c.name}:${c.visits}:${c.totalSpent}:${c.daysSinceLastVisit}`)
        .join(),
      'Lena Lapsed:3:900:87,Lou Lapsed:2:400:135',
      'lapsed regulars, biggest spenders first',
    );
    assertEqualOrThrow(
      ok('customers_lapsed', { min_visits: 1 })
        .customers.map((c: any) => c.name)
        .join(),
      'Lena Lapsed,Lou Lapsed,Otto Once',
      'one-time customers on request',
    );
    assertEqualOrThrow(
      ok('customers_lapsed', { days_inactive: 100 })
        .customers.map((c: any) => c.name)
        .join(),
      'Lou Lapsed',
      'threshold respected',
    );
    assertOrThrow(
      !ok('customers_lapsed', { min_visits: 1 }).customers.some(
        (c: any) => c.name === 'Alex Active',
      ),
      'recent customer is not lapsed',
    );
    contract(lapsed, null, null, 'actual', 'lapsed');

    // Every analytical result carries the contract and states money units; money is never cents.
    for (const id of [
      'reports.sales_summary',
      'reports.menu_performance',
      'reports.performance_summary',
      'products.margins',
      'sales.compare_periods',
      'sales.trend',
      'sales.busiest_periods',
      'sales.unusual_days',
      'customers.lapsed',
      'ops.summary',
    ]) {
      assertOrThrow(
        /major currency units/.test(registry.findAiTool(id).description),
        `${id} states its money units`,
      );
    }

    // Permissions: each answer follows its screen's permission; orders are not gated by creator.
    assertEqualOrThrow(
      run('products_margins', {}, 'mgr').error.code,
      'permission_denied',
      'margins need financial reports',
    );
    assertEqualOrThrow(
      run('reports_performance_summary', {}, 'cashier').error.code,
      'permission_denied',
      'cashier has no reports',
    );
    assertEqualOrThrow(
      run('sales_unusual_days', {}, 'chef').error.code,
      'permission_denied',
      'chef has no reports',
    );
    assertEqualOrThrow(
      run('reports_performance_summary', {}, 'mgr').ok,
      true,
      'manager has reports',
    );
    assertEqualOrThrow(
      ok('orders_list', { period: 'today' }, 'mgr').orders.length,
      2,
      'a manager sees orders the owner created',
    );

    // A reply that quotes each new tool's real result is not flagged as unverified.
    const { findUnverifiedFigures, buildAnswerTrace } = require('../main/services/ai/grounding');
    const toResult = (name: string, args: Record<string, unknown>) => {
      const r = run(name, args);
      assertEqualOrThrow(r.ok, true, `${name} runs for grounding`);
      return { id: name, name, data: r.data, params: r.source.params, asOf: r.source.asOf };
    };
    const money = (n: number) => `₹${n.toLocaleString('en-IN')}`;
    const gMargins = toResult('products_margins', { period: 'this_month' });
    const m = gMargins.data.soldProducts[0];
    const gRestock = toResult('inventory_restock', {});
    const r0 = gRestock.data.items[0];
    const gUnusual = toResult('sales_unusual_days', {
      start_date: '2026-01-05',
      end_date: '2026-01-31',
    });
    const u = gUnusual.data.flags[0];
    const gPerf = toResult('reports_performance_summary', { period: 'last_30_days' });
    const replies: [string, unknown, string][] = [
      [
        'margins',
        gMargins,
        `**${m.name}** has the highest margin at ${m.marginPercent}% (profit ${money(m.profit)} on ${money(m.netRevenue)} net revenue, ${m.quantitySold} sold). Overall the costed items return ${gMargins.data.totals.marginPercent}%. Recommendation: price ${gMargins.data.missingCost[0]?.name ?? 'the rest'} once costs are in.`,
      ],
      [
        'restock',
        gRestock,
        `${gRestock.data.totalItems} items need attention. Most urgent: ${r0.name} with ${r0.stock} left, about ${r0.daysOfCover ?? 0} days of cover at ${r0.averageDailyUse} a day. Order ${r0.suggestedOrderQuantity} to reach ${gRestock.data.coverDays} days.`,
      ],
      [
        'unusual days',
        gUnusual,
        `${u.date} (${u.weekday}) was ${u.direction.replace('_', ' ')}: ${money(u.netCollected)} against a usual ${money(u.usualNetCollected)}, a change of ${u.changePercent}%.`,
      ],
      [
        'performance',
        gPerf,
        `Over the last 30 days you took ${money(gPerf.data.totals.netCollected)} from ${gPerf.data.totals.orderCount} orders, ${gPerf.data.previousPeriod.netCollectedChangePercent ?? 0}% against the previous 30 days. Top 5 sellers are below; the best day was ${gPerf.data.bestDay?.date}.`,
      ],
    ];
    for (const [label, result, reply] of replies) {
      const found = findUnverifiedFigures(reply, [result], 'how are we doing?');
      assertEqualOrThrow(found.checked, true, `${label} turn is grounding-checked`);
      assertEqualOrThrow(
        JSON.stringify(found.unverified),
        '[]',
        `${label} reply has no false flags`,
      );
      const trace = buildAnswerTrace([result], [], TIMEZONE);
      assertEqualOrThrow(trace?.calls[0].tool, result.name, `${label} is traced`);
      const basis = result.name === 'reports_performance_summary' ? 'actual' : 'estimate';
      assertEqualOrThrow(trace?.calls[0].basis, basis, `${label} trace carries the basis`);
      assertEqualOrThrow(!!trace?.calls[0].basisNote, basis === 'estimate', `${label} trace note`);
    }
    assertOrThrow(
      findUnverifiedFigures('Margin is 99.9%', [gMargins], '').unverified.includes('99.9'),
      'an invented margin is still flagged',
    );

    // basisNote survives only as the tool's own top-level method text; nested notes are scrubbed.
    const { readTool } = require('../main/services/ai/tools/definitions/read-support');
    const probe = readTool({
      id: 'probe.note',
      permissions: ['ai.use'],
      contexts: ['general'],
      description: 'probe',
      inputSchema: { type: 'object', properties: {} },
      run: () => ({
        data: {
          startDate: '2026-03-18',
          endDate: '2026-03-18',
          basisNote: 'Method text, mail me at boss@example.com',
          rows: [{ basisNote: 'Call 9876543210', note: 'free text', name: 'x' }],
        },
      }),
    }).run({}, {});
    assertEqualOrThrow(
      probe.data.basisNote,
      'Method text, mail me at [removed]',
      'top-level basisNote kept and masked',
    );
    assertEqualOrThrow(
      JSON.stringify(probe.data.rows),
      JSON.stringify([{ name: 'x' }]),
      'nested basisNote and notes dropped',
    );

    // Each question fits the chat loop with no date-lookup round first.
    const plans: Record<string, [string, Record<string, unknown>][]> = {
      'today and yesterday': [
        ['reports_sales_summary', { period: 'today' }],
        ['reports_sales_summary', { period: 'yesterday' }],
      ],
      'best sellers this month': [['reports_menu_performance', { period: 'this_month' }]],
      'highest margins': [['products_margins', { period: 'this_month' }]],
      'running low': [['inventory_restock', {}]],
      'this month against last': [
        ['sales_compare_periods', { a_period: 'last_month_to_date', b_period: 'this_month' }],
      ],
      'busiest periods': [['sales_busiest_periods', { period: 'last_30_days' }]],
      'unusual patterns': [
        ['sales_unusual_days', {}],
        ['reports_anomalies', { period: 'last_7_days' }],
      ],
      'performance summary': [['reports_performance_summary', {}]],
      'what to restock': [['inventory_restock', {}]],
      'lapsed customers': [['customers_lapsed', {}]],
    };
    for (const [question, plan] of Object.entries(plans)) {
      assertOrThrow(
        plan.length <= AI_TOOL_MAX_ROUNDS - 1 && plan.length <= AI_TOOL_MAX_CALLS_PER_TURN,
        `${question} fits the turn limit`,
      );
      for (const [name, args] of plan) {
        const result = run(name, args);
        assertEqualOrThrow(
          result.ok,
          true,
          `${question}: ${name} ${JSON.stringify(result.error ?? '')}`,
        );
        assertOrThrow(
          JSON.stringify(result.data).length < 32 * 1024,
          `${question}: result fits the size cap`,
        );
      }
    }
  } finally {
    restoreClock();
  }

  console.log('ai-business-intelligence tests passed');
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
