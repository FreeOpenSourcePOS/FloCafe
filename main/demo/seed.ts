/** Only a stripped-down training seed crosses from the live store to the demo database. */
import bcrypt from 'bcryptjs';
import type Database from 'better-sqlite3';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { app } from 'electron';
import { DEMO_OWNER_EMAIL, DEMO_PASSWORD, DEMO_PIN, type DemoSeedKind } from '../../shared/demo';
import { getDatabase, now } from '../db';
import { seedSetupProfile } from '../setup/seed-data';
import { DEMO_SEED_FILE } from './marker';
import { isDemoMode } from './runtime';

type Row = Record<string, unknown>;

export type DemoSeed = {
  version: 1;
  kind: Exclude<DemoSeedKind, 'resume'>;
  history: boolean;
  settings: Record<string, string>;
  staff: { id: string; name: string; role: string; category_ids: string | null }[];
  tables: Record<string, Row[]>;
};

/** Store, regional and workflow settings. Anything not listed stays behind. */
const COPIED_SETTINGS = new Set([
  'business_name',
  'business_type',
  'country',
  'currency',
  'currency_symbol',
  'currency_position',
  'currency_display',
  'number_digits',
  'calendar',
  'timezone',
  'language',
  'additional_language',
  'business_address',
  'business_phone',
  'address',
  'phone',
  'taxes_enabled',
  'tax_registered',
  'tax_registration_number',
  'state_code',
  'billing_type',
  'tables_required',
  'service_model',
  'setup_profile',
  'business_day_start_time',
  'theme_mode',
  'kds_enabled',
  'kds_default_view',
  'server_app_enabled',
  'split_checks_enabled',
  'held_orders_enabled',
  'scheduled_orders_enabled',
  'require_open_shift',
  'one_shift_per_staff',
  'multi_counter_enabled',
  'loyalty_enabled',
  'category_sort',
  'item_sort',
  'custom_charges',
]);
const CONFIGURATION_SETTING = /^(bill_|kot_|receipt_|tax_|number_format|date_format|pos_)/;
const SENSITIVE_SETTING =
  /secret|token|api_?key|password|pin|credential|cloud|whatsapp|google|dropbox/i;

/** Parents before children. */
const COPIED_TABLES = [
  'country_packs',
  'country_pack_versions',
  'tax_categories',
  'tax_rules',
  'tax_overrides',
  'categories',
  'supplies',
  'products',
  'product_variants',
  'addon_groups',
  'addons',
  'category_addon_groups',
  'addon_group_product',
  'recipes',
  'recipe_items',
  'kitchen_stations',
  'station_users',
  'tables',
  'counters',
  'payment_methods',
  'expense_categories',
] as const;

/** Columns that point at people, customers or physical devices. */
const CLEARED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  country_packs: ['disclaimer_acknowledged_by'],
  tax_overrides: ['created_by_user_id'],
  kitchen_stations: ['printer_id', 'printer_ip', 'printer_name'],
  tables: ['reservation_customer_id'],
};

const DEMO_OWNER_ID = 'demo-owner';
const DEMO_PRINTER_ADDRESS = '192.0.2.1';

export function isCopiedSetting(key: string): boolean {
  if (SENSITIVE_SETTING.test(key)) return false;
  return COPIED_SETTINGS.has(key) || CONFIGURATION_SETTING.test(key);
}

function columnsOf(db: Database.Database, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
    (column) => column.name,
  );
}

/** Reads the live database; runs in the live process only. */
export function buildDemoSeed(
  options: { kind: DemoSeed['kind']; history: boolean },
  db: Database.Database = getDatabase(),
): DemoSeed {
  const settings = Object.fromEntries(
    (db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[])
      .filter((row) => row.value !== null && isCopiedSetting(row.key))
      .map((row) => [row.key, row.value]),
  );
  if (options.kind === 'sample') {
    return { version: 1, ...options, settings, staff: [], tables: {} };
  }
  const people = db
    .prepare('SELECT id, name, role, category_ids FROM users WHERE is_active = 1 ORDER BY name')
    .all() as DemoSeed['staff'];
  const demoId = new Map(people.map((person, index) => [person.id, `demo-staff-${index + 1}`]));
  const tables: Record<string, Row[]> = {};
  for (const table of COPIED_TABLES) {
    tables[table] = (db.prepare(`SELECT * FROM ${table}`).all() as Row[]).flatMap((row) => {
      const copy = { ...row };
      for (const column of CLEARED_COLUMNS[table] ?? []) {
        if (column in copy) copy[column] = null;
      }
      if (table === 'tables') copy.status = 'available';
      if (table === 'expense_categories') {
        copy.created_by = DEMO_OWNER_ID;
        copy.updated_by = DEMO_OWNER_ID;
      }
      if (table === 'station_users') {
        const user = demoId.get(String(copy.user_id));
        if (!user) return [];
        copy.user_id = user;
      }
      return [copy];
    });
  }
  return {
    version: 1,
    ...options,
    settings,
    staff: people.map((person) => ({ ...person, id: demoId.get(person.id)! })),
    tables,
  };
}

export function writeDemoSeed(directory: string, seed: DemoSeed): void {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(directory, DEMO_SEED_FILE), JSON.stringify(seed), { mode: 0o600 });
}

export function readDemoSeed(directory: string): DemoSeed | null {
  try {
    const seed = JSON.parse(
      fs.readFileSync(path.join(directory, DEMO_SEED_FILE), 'utf8'),
    ) as DemoSeed;
    return seed.version === 1 ? seed : null;
  } catch {
    return null;
  }
}

function insertRows(db: Database.Database, table: string, rows: Row[]): void {
  const known = new Set(columnsOf(db, table));
  for (const row of rows) {
    const columns = Object.keys(row).filter((column) => known.has(column));
    db.prepare(
      `INSERT OR REPLACE INTO ${table} (${columns.join(', ')})
       VALUES (${columns.map(() => '?').join(', ')})`,
    ).run(...columns.map((column) => row[column]));
  }
}

function upsertUser(
  db: Database.Database,
  user: { id: string; name: string; email: string; role: string; category_ids?: string | null },
  hashes: { password: string; pin: string },
): void {
  db.prepare(
    `INSERT INTO users (id, name, email, password, role, pin_hash, category_ids, is_active,
                        terms_accepted_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
  ).run(
    user.id,
    user.name,
    user.email,
    hashes.password,
    user.role,
    hashes.pin,
    user.category_ids ?? null,
    now(),
    now(),
    now(),
  );
}

function timestamp(daysAgo: number, minutes: number): string {
  const instant = new Date(Date.now() - daysAgo * 86_400_000);
  instant.setUTCHours(0, 0, 0, 0);
  return new Date(instant.getTime() + minutes * 60_000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ');
}

const DEMO_CALL_OUTS = ['Sam', 'Priya', 'Leo'];
const DEMO_CARS = [
  ['Blue', 'Honda'],
  ['White', 'Toyota'],
  ['Red', 'Mazda'],
];

/** A week of paid orders, so reports and day close have something to show. */
function generateHistory(db: Database.Database): void {
  const products = db
    .prepare(
      `SELECT id, name, price FROM products
       WHERE deleted_at IS NULL AND is_active = 1 AND price > 0 ORDER BY id LIMIT 20`,
    )
    .all() as { id: string; name: string; price: number }[];
  if (products.length === 0) return;
  let sequence = 0;
  for (let day = 7; day >= 1; day -= 1) {
    for (let slot = 0; slot < 8; slot += 1) {
      sequence += 1;
      const product = products[(sequence * 7) % products.length];
      const quantity = 1 + (sequence % 3);
      const total = Math.round(product.price * quantity * 100) / 100;
      const at = timestamp(day, 240 + slot * 75);
      const type = sequence % 5 === 0 ? 'drive_through' : 'takeaway';
      const order = db
        .prepare(
          `INSERT INTO orders (order_number, user_id, type, status, subtotal, tax_amount, total,
                               completed_at, created_at, updated_at)
           VALUES (?, ?, ?, 'completed', ?, 0, ?, ?, ?, ?)`,
        )
        .run(`TRAIN-${sequence}`, DEMO_OWNER_ID, type, total, total, at, at, at).lastInsertRowid;
      if (type === 'drive_through') {
        db.prepare(
          `INSERT INTO order_drive_through (order_id, lane, call_out_name, vehicle_colour, vehicle_make,
                                            arrived_at, handed_off_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          order,
          String(1 + (sequence % 2)),
          DEMO_CALL_OUTS[sequence % 3],
          DEMO_CARS[sequence % 3][0],
          DEMO_CARS[sequence % 3][1],
          at,
          at,
          at,
        );
      }
      db.prepare(
        `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity,
                                  subtotal, total, status, created_at, updated_at, added_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'served', ?, ?, ?)`,
      ).run(
        order,
        product.id,
        product.name,
        product.price,
        quantity,
        total,
        total,
        at,
        at,
        DEMO_OWNER_ID,
      );
      const method = sequence % 3 === 0 ? 'card' : 'cash';
      db.prepare(
        `INSERT INTO bills (bill_number, order_id, subtotal, tax_amount, total, paid_amount,
                            balance, payment_status, payment_details, paid_at, created_at,
                            updated_at)
         VALUES (?, ?, ?, 0, ?, ?, 0, 'paid', ?, ?, ?, ?)`,
      ).run(
        `TRAIN-B${sequence}`,
        order,
        total,
        total,
        total,
        JSON.stringify([{ method, amount: total, paid_at: at }]),
        at,
        at,
        at,
      );
    }
  }
}

/** Fills a freshly migrated demo database. Does nothing once the database has accounts. */
export function applyDemoSeed(db: Database.Database = getDatabase()): boolean {
  if (!isDemoMode()) throw new Error('Demo data can only be written in Demo mode');
  if ((db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n > 0) return false;
  const seed = readDemoSeed(app.getPath('userData'));
  if (!seed) throw new Error('The demo seed file is missing or unreadable');
  const hashes = {
    password: bcrypt.hashSync(DEMO_PASSWORD, 10),
    pin: bcrypt.hashSync(DEMO_PIN, 10),
  };

  db.transaction(() => {
    db.pragma('defer_foreign_keys = ON');
    const settings: Record<string, string> = {
      ...seed.settings,
      onboarding_completed: 'true',
      drive_through_config: JSON.stringify({
        enabled: true,
        show_plate: false,
        print_plate: false,
      }),
      cloud_sync_enabled: '0',
      cloud_services_disabled_by_user: 'true',
      telemetry_enabled: 'false',
      anonymous_data_consent: 'false',
      offline_mode: 'true',
    };
    const upsert = db.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    );
    for (const [key, value] of Object.entries(settings)) upsert.run(key, value, now());

    upsertUser(
      db,
      { id: DEMO_OWNER_ID, name: 'Demo Owner', email: DEMO_OWNER_EMAIL, role: 'owner' },
      hashes,
    );

    if (seed.kind === 'sample') {
      seedSetupProfile(
        db,
        'demo',
        settings.service_model === 'qsr' ? 'qsr' : 'finedine',
        settings.language,
        settings.country,
      );
      db.prepare('UPDATE users SET password = ?, pin_hash = ?, is_active = 1 WHERE id != ?').run(
        hashes.password,
        hashes.pin,
        DEMO_OWNER_ID,
      );
    } else {
      for (const table of [...COPIED_TABLES].reverse()) db.prepare(`DELETE FROM ${table}`).run();
      seed.staff.forEach((person, index) =>
        upsertUser(db, { ...person, email: `staff${index + 1}@demo.local` }, hashes),
      );
      for (const table of COPIED_TABLES) insertRows(db, table, seed.tables[table] ?? []);
    }

    db.prepare('DELETE FROM printers').run();
    db.prepare(
      `INSERT INTO printers (id, name, connection_type, ip_address, port, is_default,
                             created_at, updated_at)
       VALUES ('demo-printer', 'Virtual printer', 'network', ?, 9100, 1, ?, ?)`,
    ).run(DEMO_PRINTER_ADDRESS, now(), now());

    if (seed.history) generateHistory(db);
  })();
  return true;
}
