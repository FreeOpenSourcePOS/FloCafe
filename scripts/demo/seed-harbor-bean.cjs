'use strict';

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const fs = require('fs');
const path = require('path');

const STORE_TIMEZONE = 'America/New_York';
const MAX_TODAY_LOOKBACK_MIN = 210;

function formatSqlUtc(ms) {
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
}

function localDateParts(instant, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return { year: get('year'), month: get('month'), day: get('day') };
}

function timezoneOffsetMs(instant, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return (
    Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) -
    instant.getTime()
  );
}

function localWallTimeToUtcMs(year, month, day, hour, minute, second, timeZone) {
  const wallMs = Date.UTC(year, month - 1, day, hour, minute, second);
  let instant = new Date(wallMs);
  for (let i = 0; i < 3; i++) {
    instant = new Date(wallMs - timezoneOffsetMs(instant, timeZone));
  }
  return instant.getTime();
}

function createBusinessDayClock(referenceDate, timeZone) {
  const nowMs = referenceDate.getTime();
  const today = localDateParts(referenceDate, timeZone);
  const todayStartMs = localWallTimeToUtcMs(today.year, today.month, today.day, 0, 0, 0, timeZone);
  const elapsedMs = Math.max(0, nowMs - todayStartMs);
  const maxSpanMs = MAX_TODAY_LOOKBACK_MIN * 60 * 1000;

  return {
    now() {
      return formatSqlUtc(nowMs);
    },
    todayLookback(lookbackMin) {
      const clampedMin = Math.min(Math.max(0, lookbackMin), MAX_TODAY_LOOKBACK_MIN);
      const offsetMs =
        elapsedMs >= maxSpanMs
          ? clampedMin * 60 * 1000
          : Math.floor((clampedMin / MAX_TODAY_LOOKBACK_MIN) * elapsedMs);
      return formatSqlUtc(Math.max(todayStartMs, nowMs - offsetMs));
    },
    priorDay(daysAgo) {
      const targetDay = today.day > 1 ? Math.max(1, today.day - daysAgo) : today.day - daysAgo;
      const localHour = Math.max(8, 16 - daysAgo * 2);
      return formatSqlUtc(
        localWallTimeToUtcMs(today.year, today.month, targetDay, localHour, 0, 0, timeZone),
      );
    },
  };
}

function installTaxPack(db, pack, installedAt = formatSqlUtc(Date.now())) {
  const versionId = `${pack.id}@${pack.version}`;
  const packJson = JSON.stringify(pack);

  db.prepare(`
    INSERT INTO country_packs (
      id, publisher, country, jurisdiction, active_version_id, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      publisher = excluded.publisher,
      country = excluded.country,
      jurisdiction = excluded.jurisdiction,
      active_version_id = excluded.active_version_id,
      status = 'active',
      updated_at = excluded.updated_at
  `).run(
    pack.id,
    pack.publisher,
    pack.country,
    pack.jurisdiction,
    versionId,
    installedAt,
    installedAt,
  );

  db.prepare(`
    INSERT OR REPLACE INTO country_pack_versions (
      id, pack_id, version, schema_version, manifest_json, pack_json, digest, signature,
      effective_from, effective_to, min_flo_version, published_at, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 'active', ?)
  `).run(
    versionId,
    pack.id,
    pack.version,
    pack.schemaVersion,
    JSON.stringify({
      id: pack.id,
      publisher: pack.publisher,
      country: pack.country,
      jurisdiction: pack.jurisdiction,
      version: pack.version,
      publishedAt: pack.publishedAt,
    }),
    packJson,
    crypto.createHash('sha256').update(packJson).digest('hex'),
    pack.effectiveFrom,
    pack.effectiveTo || null,
    pack.minFloVersion,
    pack.publishedAt,
    installedAt,
  );

  const insertCategory = db.prepare(`
    INSERT OR REPLACE INTO tax_categories (
      id, pack_version_id, category_id, label, default_behavior, definition_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  for (const category of pack.categories) {
    insertCategory.run(
      `${versionId}:category:${category.id}`,
      versionId,
      category.id,
      category.label,
      category.defaultBehavior || null,
      JSON.stringify(category),
      installedAt,
    );
  }

  const insertRule = db.prepare(`
    INSERT OR REPLACE INTO tax_rules (
      id, pack_version_id, rule_id, label, calculation_type, rate, amount,
      applies_per, base_rule_ids, definition_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const rule of pack.rules) {
    insertRule.run(
      `${versionId}:rule:${rule.id}`,
      versionId,
      rule.id,
      rule.label,
      rule.type,
      rule.rate || null,
      rule.amount || null,
      rule.appliesPer || null,
      JSON.stringify(rule.baseRuleIds || []),
      JSON.stringify(rule),
      installedAt,
    );
  }
}

function seedHarborBean(db, referenceDate = new Date()) {
  const clock = createBusinessDayClock(referenceDate, STORE_TIMEZONE);
  const createdAt = clock.now();

  // 1. Settings (US, USD, Harbor & Bean Café profile)
  const settings = [
    ['country', 'US'],
    ['currency', 'USD'],
    ['timezone', STORE_TIMEZONE],
    ['billing_type', 'prepaid'],
    ['business_type', 'restaurant'],
    ['tables_required', 'false'],
    ['store_name', 'Harbor & Bean Cafe'],
    ['business_name', 'Harbor & Bean Cafe'],
    ['store_address', '42 Ocean Pier Way, Suite 100'],
    ['store_phone', '+1 555-0100'],
    ['taxes_enabled', 'true'],
    ['kds_enabled', 'true'],
    ['split_checks_enabled', 'true'],
    ['kot_printing_enabled', 'true'],
    ['channel_orders_enabled', 'true'],
    [
      'drive_through_config',
      JSON.stringify({ enabled: true, show_plate: false, print_plate: false }),
    ],
    [
      'ordering_site_settings',
      JSON.stringify({
        mode: 'order',
        call_waiter: true,
        request_bill: true,
        counter_ordering: true,
        ask_name: true,
        ask_phone: false,
      }),
    ],
    ['customer_display_enabled', 'true'],
    ['onboarding_completed', 'true'],
    ['product_analytics_level', 'off'],
    ['telemetry_enabled', 'false'],
    ['language', 'en'],
    ['orders_layout', 'split'],
  ];
  for (const [k, v] of settings) {
    db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(
      k,
      v,
      createdAt,
    );
  }

  // 2. Install US Tax Pack
  const usPackPath = path.resolve(__dirname, '../../main/tax-packs/community-united-states.json');
  if (fs.existsSync(usPackPath)) {
    const usPack = JSON.parse(fs.readFileSync(usPackPath, 'utf8'));
    installTaxPack(db, usPack, createdAt);
  }

  // 3. Staff accounts with deterministic passwords and PINs
  const passwordHash = bcrypt.hashSync('E2ePass123!', 10);
  const users = [
    ['user-owner', 'Elena Vance', 'owner@harborbean.local', 'owner', '1111'],
    ['user-manager', 'Marcus Reed', 'manager@harborbean.local', 'manager', '2222'],
    ['user-cashier', 'Chloe Bennet', 'cashier@harborbean.local', 'cashier', '3333'],
    ['user-chef', 'Leo Hayes', 'chef@harborbean.local', 'chef', '4444'],
    ['user-server', 'Maya Lin', 'server@harborbean.local', 'server', '5555'],
    // Also include e2e fallback accounts for test compatibility
    ['e2e-owner', 'E2E Owner', 'owner@flo.local', 'owner', '1111'],
    ['e2e-manager', 'E2E Manager', 'manager@flo.local', 'manager', '2222'],
    ['e2e-server', 'E2E Server', 'server@flo.local', 'server', '5555'],
  ];

  for (const [id, name, email, role, pin] of users) {
    const pinHash = bcrypt.hashSync(pin, 10);
    db.prepare(`
      INSERT OR REPLACE INTO users (
        id, name, email, password, role, pin_hash, is_active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(id, name, email, passwordHash, role, pinHash, createdAt, createdAt);
  }

  // 4. Menu categories
  const categories = [
    ['cat-coffee', 'Hot & Iced Coffee', '#78350F', '☕', 1],
    ['cat-bakery', 'Artisan Bakery', '#D97706', '🥐', 2],
    ['cat-brunch', 'All-Day Brunch', '#EA580C', '🍳', 3],
  ];
  for (const [id, name, color, icon, order] of categories) {
    db.prepare(`
      INSERT OR REPLACE INTO categories (id, name, color, icon, sort_order, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?)
    `).run(id, name, color, icon, order, createdAt, createdAt);
  }

  // 5. Addon groups & Addons
  const addonGroups = [
    ['ag-milk', 'Milk Choice', 'Choose your milk', 1, 1, 1, 1],
    ['ag-shots', 'Espresso Shots', 'Extra shots', 0, 0, 2, 2],
  ];
  for (const [id, name, desc, req, min, max, order] of addonGroups) {
    db.prepare(`
      INSERT OR REPLACE INTO addon_groups (
        id, name, description, is_required, min_selection, max_selection, is_active, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
    `).run(id, name, desc, req, min, max, order, createdAt, createdAt);
  }

  const addons = [
    ['add-whole', 'ag-milk', 'Whole Milk', 0.0, 1],
    ['add-oat', 'ag-milk', 'Oat Milk', 0.75, 2],
    ['add-almond', 'ag-milk', 'Almond Milk', 0.75, 3],
    ['add-shot-1', 'ag-shots', 'Single Extra Shot', 0.85, 1],
    ['add-decaf', 'ag-shots', 'Decaf Option', 0.0, 2],
  ];
  for (const [id, groupId, name, price, order] of addons) {
    db.prepare(`
      INSERT OR REPLACE INTO addons (
        id, addon_group_id, name, price, tax_behavior, inherit_parent_tax_category, is_active, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'country_default', 1, 1, ?, ?, ?)
    `).run(id, groupId, name, price, order, createdAt, createdAt);
  }

  // 6. Products with authentic CC0 WebP photography (8 items = 2 full rows of 4)
  const assetsDir = path.resolve(__dirname, 'assets');
  const assetMap = {
    'prod-latte': 'prod-latte.webp',
    'prod-flat-white': 'prod-flat-white.webp',
    'prod-cold-brew': 'prod-cold-brew.webp',
    'prod-matcha': 'prod-matcha.webp',
    'prod-croissant': 'prod-croissant.webp',
    'prod-scone': 'prod-scone.webp',
    'prod-toast': 'prod-toast.webp',
    'prod-sandwich': 'prod-sandwich.webp',
  };

  const products = [
    ['prod-latte', 'cat-coffee', 'Vanilla Bean Latte', 4.75, 1],
    ['prod-flat-white', 'cat-coffee', 'Flat White', 4.25, 2],
    ['prod-cold-brew', 'cat-coffee', 'Nitro Cold Brew', 5.0, 3],
    ['prod-matcha', 'cat-coffee', 'Iced Matcha Latte', 5.25, 4],
    ['prod-croissant', 'cat-bakery', 'Almond Croissant', 4.25, 5],
    ['prod-scone', 'cat-bakery', 'Blueberry Scone', 3.75, 6],
    ['prod-toast', 'cat-brunch', 'Avocado Sourdough Toast', 9.5, 7],
    ['prod-sandwich', 'cat-brunch', 'Toasted Breakfast Sandwich', 10.5, 8],
  ];
  for (const [id, catId, name, price, order] of products) {
    let imageUrl = null;
    const assetFile = assetMap[id];
    if (assetFile) {
      const assetPath = path.join(assetsDir, assetFile);
      if (fs.existsSync(assetPath)) {
        const b64 = fs.readFileSync(assetPath).toString('base64');
        imageUrl = `data:image/webp;base64,${b64}`;
      }
    }

    db.prepare(`
      INSERT OR REPLACE INTO products (
        id, category_id, name, price, tax_type, tax_category_id, tax_behavior,
        cb_percent, track_inventory, stock_quantity, image_url, is_active, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'none', 'standard', 'exclusive', 0, 0, 999, ?, 1, ?, ?, ?)
    `).run(id, catId, name, price, imageUrl, order, createdAt, createdAt);
  }

  // Product size variants for Vanilla Bean Latte
  const variants = [
    ['var-latte-sm', 'prod-latte', 'Small (12oz)', 4.25, 1],
    ['var-latte-md', 'prod-latte', 'Regular (16oz)', 4.75, 2],
    ['var-latte-lg', 'prod-latte', 'Large (20oz)', 5.5, 3],
  ];
  for (const [id, prodId, name, price, order] of variants) {
    db.prepare(`
      INSERT OR REPLACE INTO product_variants (
        id, product_id, name, price, track_inventory, stock_quantity, is_active, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 0, 999, 1, ?, ?, ?)
    `).run(id, prodId, name, price, order, createdAt, createdAt);
  }

  // Link addon groups to coffee & tea products
  for (const pId of ['prod-latte', 'prod-flat-white']) {
    for (const gId of ['ag-milk', 'ag-shots']) {
      db.prepare(
        'INSERT OR IGNORE INTO addon_group_product (product_id, addon_group_id) VALUES (?, ?)',
      ).run(pId, gId);
    }
  }
  db.prepare(
    'INSERT OR IGNORE INTO addon_group_product (product_id, addon_group_id) VALUES (?, ?)',
  ).run('prod-matcha', 'ag-milk');

  // 7. Printers (Configure virtual receipt printer on 127.0.0.1:9123 so prints succeed without toasts)
  db.prepare(`
    INSERT OR REPLACE INTO printers (
      id, name, connection_type, ip_address, port, is_default, cash_drawer_pulse_enabled, paper_width, created_at, updated_at
    ) VALUES (?, ?, 'network', '127.0.0.1', 9123, 1, 0, '80mm', ?, ?)
  `).run('printer-counter', 'Receipt Printer (Epson TM-T88)', createdAt, createdAt);

  // 8. Supplies & Recipes (with realistic unit costs)
  const supplies = [
    ['sup-beans', 'Espresso Beans', 'kg', 5.0, 1.0, 24.0],
    ['sup-whole-milk', 'Whole Milk', 'l', 20.0, 5.0, 1.4],
    ['sup-oat-milk', 'Oat Milk', 'l', 12.0, 3.0, 2.6],
    ['sup-matcha', 'Ceremonial Matcha', 'kg', 1.4, 0.3, 48.0],
    ['sup-sourdough', 'Sourdough Loaves', 'each', 14.0, 4.0, 4.5],
    ['sup-avocados', 'Hass Avocados', 'each', 24.0, 6.0, 1.25],
  ];
  for (const [id, name, unit, qty, low, unitCost] of supplies) {
    db.prepare(`
      INSERT OR REPLACE INTO supplies (
        id, name, base_unit, stock_quantity, low_stock_threshold, unit_cost, is_active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(id, name, unit, qty, low, unitCost, createdAt, createdAt);
  }

  // Seed baseline stock movement history
  const initialMovements = [
    ['sup-beans', 10.0, 'receive', 'kg', 10.0, 'Opening inventory delivery', 'user-manager'],
    ['sup-whole-milk', 30.0, 'receive', 'l', 30.0, 'Fresh dairy delivery', 'user-manager'],
    ['sup-oat-milk', 15.0, 'receive', 'l', 15.0, 'Oat milk stock delivery', 'user-manager'],
    ['sup-matcha', 2.0, 'receive', 'kg', 2.0, 'Uji matcha restock', 'user-manager'],
    ['sup-sourdough', 18.0, 'receive', 'each', 18.0, 'Morning bakery drop', 'user-manager'],
  ];
  const movementAt = clock.todayLookback(120);
  for (const [sId, qty, type, unit, after, reason, user] of initialMovements) {
    db.prepare(`
      INSERT INTO supply_movements (
        supply_id, quantity_delta, movement_type, unit, stock_after, reason, actor_user_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(sId, qty, type, unit, after, reason, user, movementAt);
  }

  // Recipes for Flat White and Iced Matcha Latte
  db.prepare(`
    INSERT OR REPLACE INTO recipes (id, product_id, yield_quantity, is_active, created_at, updated_at)
    VALUES (?, ?, 1, 1, ?, ?)
  `).run('rec-flat-white', 'prod-flat-white', createdAt, createdAt);

  db.prepare(`
    INSERT OR REPLACE INTO recipe_items (id, recipe_id, supply_id, quantity, unit, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run('ri-beans', 'rec-flat-white', 'sup-beans', 0.018, 'kg', createdAt);

  db.prepare(`
    INSERT OR REPLACE INTO recipe_items (id, recipe_id, supply_id, quantity, unit, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run('ri-milk', 'rec-flat-white', 'sup-whole-milk', 0.25, 'l', createdAt);

  db.prepare(`
    INSERT OR REPLACE INTO recipes (id, product_id, yield_quantity, is_active, created_at, updated_at)
    VALUES (?, ?, 1, 1, ?, ?)
  `).run('rec-matcha', 'prod-matcha', createdAt, createdAt);

  db.prepare(`
    INSERT OR REPLACE INTO recipe_items (id, recipe_id, supply_id, quantity, unit, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run('ri-matcha-powder', 'rec-matcha', 'sup-matcha', 0.004, 'kg', createdAt);

  db.prepare(`
    INSERT OR REPLACE INTO recipe_items (id, recipe_id, supply_id, quantity, unit, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run('ri-matcha-milk', 'rec-matcha', 'sup-oat-milk', 0.25, 'l', createdAt);

  // 9. Tables & Floor Plan (percentage coordinates 0-100 on canvas)
  const tables = [
    ['tab-1', 'T1', 2, 'available', 'Main Dining', 'Center', 22, 30],
    ['tab-2', 'T2', 4, 'occupied', 'Main Dining', 'Window', 55, 30],
    ['tab-3', 'T3', 6, 'available', 'Main Dining', 'Corner', 36, 70],
    ['tab-5', 'T5', 2, 'occupied', 'Main Dining', 'Window', 80, 62],
    ['tab-4', 'T4', 4, 'available', 'Patio', 'Outdoor', 35, 45],
    ['tab-6', 'T6', 4, 'reserved', 'Patio', 'Garden', 70, 52],
  ];
  for (const [id, num, cap, status, floor, sec, x, y] of tables) {
    db.prepare(`
      INSERT OR REPLACE INTO tables (
        id, number, capacity, status, floor, section, position_x, position_y, is_active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(id, num, cap, status, floor, sec, x, y, createdAt, createdAt);
  }

  // 10. Customers
  const customers = [
    ['cust-1', 'Sarah Jenkins', '+15550142', '+1'],
    ['cust-2', 'David Chen', '+15550189', '+1'],
    ['cust-3', 'Olivia Taylor', '+15550211', '+1'],
    ['cust-4', 'Liam Patel', '+15550248', '+1'],
  ];
  for (const [id, name, phone, code] of customers) {
    db.prepare(`
      INSERT OR REPLACE INTO customers (
        id, name, phone, country_code, is_active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 1, ?, ?)
    `).run(id, name, phone, code, createdAt, createdAt);
  }

  // 11. Open active shift so POS header shows active shift state cleanly
  db.prepare(`
    INSERT INTO cash_sessions (opened_by, opened_by_name, opened_at, opening_float_cents, status)
    VALUES ('user-cashier', 'Chloe Bennet', ?, 25000, 'open')
  `).run(clock.todayLookback(MAX_TODAY_LOOKBACK_MIN));

  // 12. Historical completed orders for today + recent days (populates Sales Dashboard charts & KPIs)
  const completedOrders = [
    // Today (spread across recent hours)
    {
      lookbackMin: 195,
      type: 'takeaway',
      method: 'card',
      customerId: 'cust-1',
      items: [
        ['prod-latte', 'Vanilla Bean Latte', 4.75, 2],
        ['prod-croissant', 'Almond Croissant', 4.25, 2],
      ],
    },
    {
      lookbackMin: 165,
      type: 'dine_in',
      method: 'cash',
      customerId: 'cust-2',
      items: [
        ['prod-toast', 'Avocado Sourdough Toast', 9.5, 2],
        ['prod-flat-white', 'Flat White', 4.25, 2],
      ],
    },
    {
      lookbackMin: 135,
      type: 'takeaway',
      method: 'card',
      customerId: null,
      items: [
        ['prod-matcha', 'Iced Matcha Latte', 5.25, 2],
        ['prod-scone', 'Blueberry Scone', 3.75, 1],
      ],
    },
    {
      lookbackMin: 105,
      type: 'dine_in',
      method: 'card',
      customerId: 'cust-3',
      items: [
        ['prod-sandwich', 'Toasted Breakfast Sandwich', 10.5, 2],
        ['prod-cold-brew', 'Nitro Cold Brew', 5.0, 2],
      ],
    },
    {
      lookbackMin: 75,
      type: 'takeaway',
      method: 'cash',
      customerId: 'cust-4',
      items: [
        ['prod-latte', 'Vanilla Bean Latte', 4.75, 1],
        ['prod-croissant', 'Almond Croissant', 4.25, 1],
      ],
    },
    {
      lookbackMin: 45,
      type: 'dine_in',
      method: 'card',
      customerId: null,
      items: [
        ['prod-toast', 'Avocado Sourdough Toast', 9.5, 1],
        ['prod-matcha', 'Iced Matcha Latte', 5.25, 1],
        ['prod-scone', 'Blueberry Scone', 3.75, 2],
      ],
    },
    // Earlier this week (for Month/Range charts)
    {
      daysAgo: 1,
      type: 'dine_in',
      method: 'card',
      customerId: 'cust-1',
      items: [
        ['prod-sandwich', 'Toasted Breakfast Sandwich', 10.5, 3],
        ['prod-latte', 'Vanilla Bean Latte', 4.75, 3],
      ],
    },
    {
      daysAgo: 2,
      type: 'takeaway',
      method: 'cash',
      customerId: 'cust-2',
      items: [
        ['prod-cold-brew', 'Nitro Cold Brew', 5.0, 4],
        ['prod-croissant', 'Almond Croissant', 4.25, 4],
      ],
    },
    {
      daysAgo: 3,
      type: 'dine_in',
      method: 'card',
      customerId: 'cust-3',
      items: [
        ['prod-toast', 'Avocado Sourdough Toast', 9.5, 3],
        ['prod-flat-white', 'Flat White', 4.25, 3],
      ],
    },
  ];

  completedOrders.forEach((ord, idx) => {
    const ts =
      ord.lookbackMin !== undefined
        ? clock.todayLookback(ord.lookbackMin)
        : clock.priorDay(ord.daysAgo);
    const subtotal = Number(
      ord.items.reduce((sum, [, , price, qty]) => sum + price * qty, 0).toFixed(2),
    );
    const taxAmount = Number((subtotal * 0.075).toFixed(2));
    const total = Number((subtotal + taxAmount).toFixed(2));
    const type = idx % 3 === 2 && ord.type === 'takeaway' ? 'drive_through' : ord.type;
    const num = `ORD-HIST-${String(idx + 1).padStart(3, '0')}`;
    const billNum = `BILL-HIST-${String(idx + 1).padStart(3, '0')}`;

    const res = db
      .prepare(`
        INSERT INTO orders (
          order_number, customer_id, user_id, type, status,
          subtotal, tax_amount, total, created_at, updated_at
        ) VALUES (?, ?, 'user-cashier', ?, 'completed', ?, ?, ?, ?, ?)
      `)
      .run(num, ord.customerId, type, subtotal, taxAmount, total, ts, ts);

    const orderId = res.lastInsertRowid;
    if (type === 'drive_through') {
      const car = [
        ['Blue', 'Honda'],
        ['White', 'Toyota'],
        ['Red', 'Mazda'],
      ][idx % 3];
      db.prepare(`
        INSERT INTO order_drive_through (order_id, lane, call_out_name, vehicle_colour, vehicle_make,
                                         arrived_at, handed_off_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        orderId,
        String(1 + (idx % 2)),
        ['Sam', 'Priya', 'Leo'][idx % 3],
        car[0],
        car[1],
        ts,
        ts,
        ts,
      );
    }
    for (const [pId, pName, unitPrice, qty] of ord.items) {
      const lineSub = Number((unitPrice * qty).toFixed(2));
      const lineTax = Number((lineSub * 0.075).toFixed(2));
      const lineTot = Number((lineSub + lineTax).toFixed(2));
      const lineCost = Number((lineSub * 0.28).toFixed(2));
      db.prepare(`
        INSERT INTO order_items (
          order_id, product_id, product_name, unit_price, quantity,
          subtotal, tax_amount, total, ingredient_cost, ingredient_cost_known, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'served', ?, ?)
      `).run(orderId, pId, pName, unitPrice, qty, lineSub, lineTax, lineTot, lineCost, ts, ts);
    }

    const paymentDetails = JSON.stringify([{ method: ord.method, amount: total }]);
    db.prepare(`
      INSERT INTO bills (
        order_id, bill_number, subtotal, tax_amount, total,
        paid_amount, balance, payment_status, payment_details, paid_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 0, 'paid', ?, ?, ?, ?)
    `).run(orderId, billNum, subtotal, taxAmount, total, total, paymentDetails, ts, ts, ts);
  });

  console.log('[Showcase Seed] Harbor & Bean Café data initialized successfully.');
}

module.exports = { seedHarborBean };
