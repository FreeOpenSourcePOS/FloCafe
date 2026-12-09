'use strict';

const fs = require('fs');
const path = require('path');

const TAX_RATE = 0.075;
const HISTORY_DAYS = 30;

// [id, category, name, price]
const PRODUCTS = [
  ['espresso', 'cat-coffee', 'Double Espresso', 3.25],
  ['cappuccino', 'cat-coffee', 'Cappuccino', 4.5],
  ['mocha', 'cat-coffee', 'Dark Chocolate Mocha', 5.25],
  ['chai', 'cat-drinks', 'Spiced Chai Latte', 4.75],
  ['berry-smoothie', 'cat-drinks', 'Berry Smoothie', 6.5],
  ['kiwi-smoothie', 'cat-drinks', 'Kiwi Mint Smoothie', 6.5],
  ['cinnamon', 'cat-bakery', 'Cinnamon Roll', 4.5],
  ['muffin', 'cat-bakery', 'Double Choc Muffin', 3.95],
  ['banana-bread', 'cat-bakery', 'Banana Bread', 3.75],
  ['bagel', 'cat-bakery', 'Bagel & Cream Cheese', 4.25],
  ['pancakes', 'cat-brunch', 'Berry Pancake Stack', 11.5],
  ['benedict', 'cat-brunch', 'Eggs Benedict', 12.5],
  ['salad', 'cat-brunch', 'Chicken Caesar Salad', 11.95],
  ['acai', 'cat-brunch', 'Açaí Granola Bowl', 9.75],
  ['parfait', 'cat-dessert', 'Berry Yogurt Parfait', 5.5],
  ['cheesecake', 'cat-dessert', 'Vanilla Cheesecake', 6.25],
  ['brownie', 'cat-dessert', 'Fudge Brownie', 4.5],
  ['tiramisu', 'cat-dessert', 'Tiramisu', 6.75],
];

const CUSTOMERS = [
  'Priya Raman',
  'Noah Williams',
  'Amara Okafor',
  'Lucas Martin',
  'Sofia Rossi',
  'Ethan Brooks',
  'Mei Tanaka',
  'Omar Haddad',
  'Grace Kim',
  'Mateo Alvarez',
  'Hannah Schultz',
  'Arjun Mehta',
];

const EXPENSES = [
  ['Ingredients', 'Coffee bean delivery', 'Northside Roasters', 412.5, 1, 'bank_transfer'],
  ['Ingredients', 'Dairy and oat milk', 'Valley Dairy Co.', 186.2, 2, 'card'],
  ['Ingredients', 'Bakery flour and butter', 'Mill & Co. Supply', 143.75, 4, 'card'],
  ['Utilities', 'Electricity bill', 'City Power', 268.0, 5, 'bank_transfer'],
  ['Supplies', 'Cups, lids and napkins', 'PackRight', 97.4, 5, 'card'],
  ['Maintenance', 'Espresso machine service', 'Barista Tech', 180.0, 6, 'card'],
  ['Utilities', 'Internet', 'Harbor Fiber', 69.99, 7, 'bank_transfer'],
  ['Rent', 'Monthly rent', 'Pier Properties', 2400.0, 16, 'bank_transfer'],
  ['Supplies', 'Cleaning supplies', 'BrightClean', 54.3, 19, 'cash'],
  ['Ingredients', 'Fresh fruit and greens', 'Green Market', 121.6, 21, 'cash'],
];

// Fixed-seed generator so repeated captures show the same figures.
function createRandom(seed) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

const cents = (n) => Math.round(n * 100) / 100;
const sqlUtc = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);

function localParts(ms, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const get = (type) => parts.find((p) => p.type === type).value;
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

function seedStoreData(db, timeZone) {
  const random = createRandom(2026);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const nowMs = Date.now();
  const createdAt = sqlUtc(nowMs);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const setting = (key, value) =>
    run(
      'INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)',
      key,
      value,
      createdAt,
    );

  setting('timezone', timeZone);
  setting('store_name', 'Harbor & Bean');
  setting('business_name', 'Harbor & Bean');
  // The community pack's rate label is a setup reminder; shorten it for the demo store.
  const shorten = (text) => text.replace(/(Estimated )?Sales Tax \([^)]*\)/g, 'Sales Tax');
  for (const [table, column] of [
    ['country_pack_versions', 'pack_json'],
    ['tax_categories', 'label'],
    ['tax_categories', 'definition_json'],
    ['tax_rules', 'label'],
    ['tax_rules', 'definition_json'],
  ]) {
    for (const row of db.prepare(`SELECT id, ${column} AS value FROM ${table}`).all()) {
      run(`UPDATE ${table} SET ${column} = ? WHERE id = ?`, shorten(row.value), row.id);
    }
  }
  run(
    "UPDATE customers SET email = lower(replace(name, ' ', '.')) || '@example.com' WHERE email IS NULL",
  );

  for (const [id, name, unit, quantity, low, cost] of [
    ['sup-almond-milk', 'Almond Milk', 'l', 9, 3, 2.9],
    ['sup-eggs', 'Free-Range Eggs', 'each', 60, 24, 0.35],
    ['sup-flour', 'Pastry Flour', 'kg', 18, 5, 1.1],
    ['sup-butter', 'Unsalted Butter', 'kg', 1.5, 2, 8.4],
    ['sup-berries', 'Mixed Berries', 'kg', 4.2, 1.5, 9.8],
    ['sup-chocolate', 'Dark Chocolate', 'kg', 3.1, 1, 12.5],
  ]) {
    run(
      `INSERT INTO supplies (id, name, base_unit, stock_quantity, low_stock_threshold, unit_cost, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      id,
      name,
      unit,
      quantity,
      low,
      cost,
      createdAt,
      createdAt,
    );
  }

  run("DELETE FROM users WHERE id LIKE 'e2e-%'");
  run('DELETE FROM order_items');
  run('DELETE FROM bills');
  run('DELETE FROM orders');

  for (const [id, name, color, icon, order] of [
    ['cat-drinks', 'Tea & Smoothies', '#15803D', '🍵', 4],
    ['cat-dessert', 'Desserts', '#BE185D', '🍰', 5],
  ]) {
    run(
      'INSERT INTO categories (id, name, color, icon, sort_order, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
      id,
      name,
      color,
      icon,
      order,
      createdAt,
      createdAt,
    );
  }

  PRODUCTS.forEach(([slug, category, name, price], index) => {
    const image = fs
      .readFileSync(path.join(__dirname, 'assets', `${slug}.webp`))
      .toString('base64');
    run(
      `INSERT INTO products (id, category_id, name, price, tax_type, tax_category_id, tax_behavior,
        cb_percent, track_inventory, stock_quantity, image_url, is_active, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'none', 'standard', 'exclusive', 0, 0, 999, ?, 1, ?, ?, ?)`,
      `prod-${slug}`,
      category,
      name,
      price,
      `data:image/webp;base64,${image}`,
      9 + index,
      createdAt,
      createdAt,
    );
  });

  for (const [id, number, capacity, status, floor, section, x, y] of [
    ['tab-7', 'T7', 4, 'available', 'Main Dining', 'Center', 62, 72],
    ['tab-8', 'T8', 2, 'available', 'Main Dining', 'Bar', 82, 24],
    ['tab-9', 'T9', 8, 'reserved', 'Main Dining', 'Corner', 14, 68],
  ]) {
    run(
      `INSERT INTO tables (id, number, capacity, status, floor, section, position_x, position_y, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      id,
      number,
      capacity,
      status,
      floor,
      section,
      x,
      y,
      createdAt,
      createdAt,
    );
  }

  CUSTOMERS.forEach((name, i) => {
    const email = `${name.toLowerCase().replace(/ /g, '.')}@example.com`;
    run(
      "INSERT INTO customers (id, name, email, phone, country_code, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, '+1', 1, ?, ?)",
      `cust-${i + 5}`,
      name,
      email,
      `+1555${String(300 + i * 7).padStart(4, '0')}`,
      createdAt,
      createdAt,
    );
  });

  const menu = db
    .prepare('SELECT id, name, price FROM products WHERE is_active = 1 ORDER BY sort_order')
    .all();
  const customerIds = db
    .prepare('SELECT id FROM customers')
    .all()
    .map((r) => r.id);
  const today = localParts(nowMs, timeZone);
  const opening = 7 * 60;

  for (let daysAgo = HISTORY_DAYS; daysAgo >= 0; daysAgo--) {
    const dayMs = nowMs - daysAgo * 86400000;
    const closing = daysAgo === 0 ? Math.max(today.minutes - 20, opening + 60) : 18 * 60;
    const count =
      daysAgo === 0
        ? Math.round((closing - opening) / 11)
        : 26 + Math.floor(random() * 16) + (HISTORY_DAYS - daysAgo) / 3;
    const date = localParts(dayMs, timeZone).date.replace(/-/g, '');
    const times = Array.from(
      { length: Math.round(count) },
      () => opening + Math.floor(random() * (closing - opening)),
    );

    times
      .sort((a, b) => a - b)
      .forEach((minute, index) => {
        const at = sqlUtc(dayMs - (today.minutes - minute) * 60000);
        const lines = new Map();
        const lineCount = 1 + Math.floor(random() * 3);
        for (let i = 0; i < lineCount; i++) {
          // Squaring favours the first items, giving the reports a clear best-seller ranking.
          const product = menu[Math.floor(random() ** 1.6 * menu.length)];
          const line = lines.get(product.id) || { ...product, quantity: 0 };
          line.quantity += random() > 0.8 ? 2 : 1;
          lines.set(product.id, line);
        }
        const subtotal = cents(
          [...lines.values()].reduce((sum, l) => sum + l.price * l.quantity, 0),
        );
        const tax = cents(subtotal * TAX_RATE);
        const total = cents(subtotal + tax);
        const type = pick(['takeaway', 'takeaway', 'dine_in']);
        const customerId = random() > 0.55 ? pick(customerIds) : null;
        const sequence = String(index + 1).padStart(4, '0');

        const createdMs = dayMs - (today.minutes - minute) * 60000;
        const after = (minutes) => sqlUtc(Math.min(createdMs + minutes * 60000, nowMs));
        const orderId = run(
          `INSERT INTO orders (order_number, customer_id, user_id, type, status, subtotal, tax_amount, total,
          cooking_started_at, ready_at, completed_at, created_at, updated_at)
         VALUES (?, ?, 'user-cashier', ?, 'completed', ?, ?, ?, ?, ?, ?, ?, ?)`,
          `ORD-${date}-${sequence}`,
          customerId,
          type,
          subtotal,
          tax,
          total,
          after(1),
          after(5 + Math.floor(random() * 7)),
          after(type === 'dine_in' ? 28 + Math.floor(random() * 30) : 12),
          at,
          at,
        ).lastInsertRowid;

        for (const l of lines.values()) {
          const lineSubtotal = cents(l.price * l.quantity);
          const lineTax = cents(lineSubtotal * TAX_RATE);
          run(
            `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, tax_amount, total,
            ingredient_cost, ingredient_cost_known, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'served', ?, ?)`,
            orderId,
            l.id,
            l.name,
            l.price,
            l.quantity,
            lineSubtotal,
            lineTax,
            cents(lineSubtotal + lineTax),
            cents(lineSubtotal * 0.28),
            at,
            at,
          );
        }

        const method = pick(['card', 'card', 'card', 'cash']);
        run(
          `INSERT INTO bills (order_id, bill_number, customer_id, subtotal, tax_amount, total, paid_amount, balance,
          payment_status, payment_details, paid_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'paid', ?, ?, ?, ?)`,
          orderId,
          `INV-${date}-${sequence}`,
          customerId,
          subtotal,
          tax,
          total,
          total,
          JSON.stringify([{ method, amount: total }]),
          at,
          at,
          at,
        );
      });
  }

  const categoryIds = new Map();
  EXPENSES.forEach(([category, description, payee, amount, daysAgo, method], i) => {
    if (!categoryIds.has(category)) {
      const id = `expcat-${categoryIds.size + 1}`;
      categoryIds.set(category, id);
      run(
        `INSERT OR IGNORE INTO expense_categories (id, name, name_key, is_active, created_by, updated_by, created_at, updated_at)
         VALUES (?, ?, ?, 1, 'user-manager', 'user-manager', ?, ?)`,
        id,
        category,
        category.toLowerCase(),
        createdAt,
        createdAt,
      );
    }
    const date = localParts(nowMs - daysAgo * 86400000, timeZone).date;
    const minor = Math.round(amount * 100);
    run(
      `INSERT INTO expenses (id, category_id, category_name, description, payee, amount_minor, currency_code, incurred_on, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'USD', ?, 'user-manager', ?)`,
      `exp-${i + 1}`,
      categoryIds.get(category),
      category,
      description,
      payee,
      minor,
      date,
      createdAt,
    );
    run(
      `INSERT INTO expense_payments (id, expense_id, amount_minor, method, business_date, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, 'user-manager', ?)`,
      `exppay-${i + 1}`,
      `exp-${i + 1}`,
      minor,
      method,
      date,
      createdAt,
    );
  });
}

module.exports = { seedStoreData };
