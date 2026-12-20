/**
 * Drive-through details and customer profile fields: migration 144 tables, optional capture,
 * snapshot semantics, stage stamps, vehicle lookup, date validation, consent, birthdays,
 * anonymisation clearing, and order-type constants.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/drive-through-customer-profile.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-drive-through-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};
process.env.JWT_SECRET = 'test-secret-drive-through';

const { initDatabase, getDatabase, closeDatabase, now } = require('../main/db');
const dt = require('../main/services/drive-through');
const prof = require('../main/services/customer-profile');
const { VALID_ORDER_TYPES, ON_PAYMENT_ORDER_TYPES } = require('../shared/order-types');
const { assertOrThrow, assertEqualOrThrow } = require('./helpers/test-setup');

function throws(fn: () => unknown, status: number, label: string) {
  try {
    fn();
  } catch (e: any) {
    assertEqualOrThrow(e.statusCode, status, label);
    return;
  }
  throw new Error(`${label}: expected an error`);
}

async function main() {
  initDatabase();
  const db = getDatabase();
  const ts = now();
  const check = (name: string) => console.log(`  ✓ ${name}`);

  const cols = (db.prepare('PRAGMA table_info(customers)').all() as { name: string }[]).map(
    (c) => c.name,
  );
  for (const c of ['birthday', 'anniversary', 'nickname', 'marketing_consent', 'dietary_note'])
    assertOrThrow(cols.includes(c), `customers.${c} exists`);
  assertOrThrow(
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE name='order_drive_through'").get(),
    'table',
  );
  check('migration 144 adds columns and tables');

  assertOrThrow(VALID_ORDER_TYPES.includes('drive_through'), 'type listed');
  assertOrThrow(ON_PAYMENT_ORDER_TYPES.includes('drive_through'), 'on_payment allowed');
  assertOrThrow(!ON_PAYMENT_ORDER_TYPES.includes('delivery'), 'delivery still excluded');
  check('order type constants');

  db.prepare(
    `INSERT INTO customers (id, name, phone, is_active, created_at, updated_at) VALUES ('cu1','Asha','+15550001',1,?,?)`,
  ).run(ts, ts);
  const orderId = Number(
    db
      .prepare(
        `INSERT INTO orders (order_number, type, status, created_at, updated_at) VALUES ('DT-1','drive_through','pending',?,?)`,
      )
      .run(ts, ts).lastInsertRowid,
  );

  const vehicle: any = dt.addCustomerVehicle(db, 'cu1', {
    plate: 'ab12 cde',
    colour: 'Blue',
    make: 'Honda',
    model: 'Civic',
    is_default: true,
  });
  assertEqualOrThrow(vehicle.plate, 'AB12 CDE', 'plate uppercased');
  throws(() => dt.addCustomerVehicle(db, 'cu1', {}), 400, 'empty vehicle rejected');
  assertEqualOrThrow(dt.lookupVehicles(db, 'ab12 cde').length, 1, 'plate lookup');
  assertEqualOrThrow(dt.lookupVehicles(db, 'asha').length, 1, 'name lookup');
  assertEqualOrThrow(dt.lookupVehicles(db, 'a').length, 0, 'short query ignored');
  check('vehicles and lookup');

  dt.saveOrderDriveThrough(db, orderId, 'takeaway', { lane: '9' }, null);
  assertEqualOrThrow(dt.getOrderDriveThrough(db, orderId), null, 'non drive-through ignored');
  dt.saveOrderDriveThrough(
    db,
    orderId,
    'drive_through',
    { lane: '2', customer_vehicle_id: vehicle.id, vehicle_colour: 'Red' },
    'cu1',
  );
  const snap: any = dt.getOrderDriveThrough(db, orderId);
  assertEqualOrThrow(snap.vehicle_colour, 'Red', 'cashier value wins');
  assertEqualOrThrow(snap.vehicle_make, 'Honda', 'saved vehicle fills gaps');
  db.prepare("UPDATE customer_vehicles SET make = 'Toyota' WHERE id = ?").run(vehicle.id);
  assertEqualOrThrow(
    (dt.getOrderDriveThrough(db, orderId) as any).vehicle_make,
    'Honda',
    'snapshot unchanged',
  );
  check('snapshot semantics');

  const o2 = Number(
    db
      .prepare(
        `INSERT INTO orders (order_number, type, status, created_at, updated_at) VALUES ('DT-2','drive_through','pending',?,?)`,
      )
      .run(ts, ts).lastInsertRowid,
  );
  dt.saveOrderDriveThrough(db, o2, 'drive_through', undefined, null);
  assertOrThrow(!!dt.getOrderDriveThrough(db, o2), 'all fields optional');
  throws(
    () =>
      dt.saveOrderDriveThrough(db, o2 + 1, 'drive_through', { customer_vehicle_id: 'nope' }, null),
    400,
    'bad vehicle id',
  );
  throws(() => dt.parseDriveThroughInput({ lane: 'x'.repeat(50) }), 400, 'too long');
  const arrived: any = dt.markDriveThroughStage(db, orderId, 'arrived');
  assertOrThrow(!!arrived.arrived_at && !arrived.handed_off_at, 'arrived stamped');
  const first = arrived.arrived_at;
  assertEqualOrThrow(
    (dt.markDriveThroughStage(db, orderId, 'arrived') as any).arrived_at,
    first,
    'idempotent',
  );
  assertOrThrow(
    !!(dt.markDriveThroughStage(db, orderId, 'handed_off') as any).handed_off_at,
    'handed off',
  );
  check('capture and stages');

  assertEqualOrThrow(prof.normalizeCalendarDate('1990-05-17', 'b'), '1990-05-17', 'full date');
  assertEqualOrThrow(prof.normalizeCalendarDate('--02-29', 'b'), '--02-29', 'yearless leap day');
  for (const bad of ['2999-01-01', '1800-01-01', '1990-02-30', 'tomorrow', '--13-01'])
    throws(() => prof.normalizeCalendarDate(bad, 'b'), 400, `reject ${bad}`);
  check('date validation');

  throws(
    () => prof.saveCustomerProfile(db, 'cu1', { marketing_consent: true }),
    400,
    'consent needs channel',
  );
  const saved: any = prof.saveCustomerProfile(db, 'cu1', {
    birthday: '--06-15',
    nickname: 'Ash',
    dietary_note: 'Nut allergy',
    marketing_consent: true,
    marketing_consent_channel: 'whatsapp',
  });
  assertEqualOrThrow(saved.marketing_consent, 1, 'consent on');
  assertOrThrow(!!saved.marketing_consent_at, 'consent timestamp');
  assertEqualOrThrow(prof.getCustomerProfile(db, 'cu1').birthday, '--06-15', 'birthday kept');
  const off: any = prof.saveCustomerProfile(db, 'cu1', { marketing_consent: false });
  assertEqualOrThrow(off.marketing_consent_channel, null, 'channel cleared on opt-out');
  assertEqualOrThrow(off.birthday, '--06-15', 'other fields untouched');
  check('profile and consent');

  const today = new Date().toISOString().slice(0, 10);
  prof.saveCustomerProfile(db, 'cu1', { birthday: `--${today.slice(5)}` });
  const soon = prof.upcomingBirthdays(db, 7);
  assertEqualOrThrow(soon.length, 1, 'birthday today listed');
  assertEqualOrThrow(soon[0].in_days, 0, 'in 0 days');
  check('upcoming birthdays');

  const shown: any = prof.customerWithoutProfile(db, 'cu1');
  assertEqualOrThrow(shown.name, 'Asha', 'bill customer keeps name');
  for (const f of ['birthday', 'dietary_note', 'marketing_consent', 'nickname'])
    assertEqualOrThrow(f in shown, false, `bill customer hides ${f}`);
  check('bill customer hides profile-only fields');
  const kds = require('../main/services/drive-through').dtKds({
    id: orderId,
    type: 'drive_through',
  }).drive_through;
  assertEqualOrThrow(kds.vehicle, 'Red Honda Civic', 'kds car description');
  assertEqualOrThrow('vehicle_plate' in kds, false, 'plate never sent to kds');
  assertEqualOrThrow(
    require('../main/services/drive-through').dtKds({ id: orderId, type: 'takeaway' })
      .drive_through,
    null,
    'null for other types',
  );
  check('kitchen-safe chip');
  const putConfig = (value: unknown) =>
    db
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES ('drive_through_config', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(JSON.stringify(value), ts);
  const pair = (c: any) => `${c.show_plate}/${c.print_plate}`;
  putConfig({ enabled: true, show_plate: false, print_plate: true });
  assertEqualOrThrow(pair(dt.getDriveThroughConfig(db)), 'true/true', 'legacy config now asks');
  putConfig({ enabled: true, show_plate: true, print_plate: false });
  assertEqualOrThrow(pair(dt.getDriveThroughConfig(db)), 'true/false', 'ask-only stays');
  assertEqualOrThrow(pair(dt.saveDriveThroughConfig(db, { print_plate: true })), 'true/true', 'on');
  assertEqualOrThrow(
    pair(dt.saveDriveThroughConfig(db, { show_plate: false })),
    'false/false',
    'off',
  );
  assertEqualOrThrow(
    pair(dt.saveDriveThroughConfig(db, { show_plate: false, print_plate: true })),
    'true/true',
    'contradiction resolves on',
  );
  const stored = JSON.parse(
    (db.prepare("SELECT value FROM settings WHERE key = 'drive_through_config'").get() as any)
      .value,
  );
  assertOrThrow(stored.show_plate === true && stored.print_plate === true, 'stored normalised');

  const kdsOn = dt.dtKds({ id: orderId, type: 'drive_through' }).drive_through;
  assertEqualOrThrow(kdsOn.plate, 'AB12 CDE', 'kds plate when shown');
  const waitingId = Number(
    db
      .prepare(
        `INSERT INTO orders (order_number, type, status, created_at, updated_at) VALUES ('DT-Q','drive_through','pending',datetime('now'),datetime('now'))`,
      )
      .run().lastInsertRowid,
  );
  dt.saveOrderDriveThrough(db, waitingId, 'drive_through', { vehicle_plate: 'QQ 11' }, null);
  const queueOn = dt.driveThroughQueue(db).cars.find((c: any) => c.order_id === waitingId);
  assertEqualOrThrow(queueOn.plate, 'QQ 11', 'queue plate when shown');
  assertEqualOrThrow(
    dt.driveThroughSnapshot(db, dt.getOrderDriveThrough(db, orderId)).print_plate,
    'AB12 CDE',
    'snapshot plate when shown',
  );
  assertEqualOrThrow(
    dt.driveThroughBillLines(db, orderId, 'Lane', 'Car number plate').at(-1),
    'Car number plate: AB12 CDE',
    'bill plate line',
  );
  dt.saveDriveThroughConfig(db, { show_plate: false });
  const kdsOff = dt.dtKds({ id: orderId, type: 'drive_through' }).drive_through;
  assertEqualOrThrow(kdsOff.plate, null, 'kds plate null when off');
  const queueOff = dt.driveThroughQueue(db).cars.find((c: any) => c.order_id === waitingId);
  assertEqualOrThrow(queueOff.plate, null, 'queue plate null when off');
  assertEqualOrThrow(
    dt.driveThroughSnapshot(db, dt.getOrderDriveThrough(db, orderId)).print_plate,
    null,
    'snapshot plate null when off',
  );
  assertOrThrow(
    !dt.driveThroughBillLines(db, orderId, 'Lane', 'Car number plate').join().includes('AB12'),
    'bill hides the plate when off',
  );
  check('plate follows the print_plate switch');
  db.prepare("UPDATE orders SET customer_id = 'cu1' WHERE id = ?").run(orderId);
  const { anonymizeCustomerProfileData } = require('../main/services/customer-profile');
  anonymizeCustomerProfileData(db, 'cu1');
  const gone: any = db
    .prepare('SELECT birthday, nickname, dietary_note FROM customers WHERE id=?')
    .get('cu1');
  assertEqualOrThrow(gone.birthday, null, 'birthday cleared');
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) c FROM customer_vehicles WHERE customer_id=?').get('cu1').c,
    0,
    'vehicles removed',
  );
  assertEqualOrThrow(
    (dt.getOrderDriveThrough(db, orderId) as any).vehicle_plate,
    null,
    'order plate cleared',
  );
  check('anonymisation clears personal data');

  const { calculateAppliedCharges, normalizeChargeDefinitions } = require('../shared/charges');
  const defs = normalizeChargeDefinitions([
    {
      id: 'svc',
      name: 'Service',
      type: 'percentage',
      value: 10,
      calculation_basis: 'net',
      order_types: ['dine_in', 'takeaway'],
      is_optional: false,
      is_default_active: true,
      is_active: true,
    },
    {
      id: 'lane',
      name: 'Lane fee',
      type: 'fixed',
      value: 1,
      calculation_basis: 'net',
      order_types: ['drive_through'],
      is_optional: false,
      is_default_active: true,
      is_active: true,
    },
  ]);
  const charge = (orderType: string) =>
    calculateAppliedCharges({ definitions: defs, orderType, subtotal: 100, discountAmount: 0 }).map(
      (c: any) => c.id,
    );
  assertEqualOrThrow(
    charge('drive_through').join(),
    'lane',
    'only drive-through rules apply to the new type',
  );
  assertEqualOrThrow(
    charge('takeaway').join(),
    'svc',
    'existing rules do not start applying to drive-through or lose takeaway',
  );
  check('charges per order type');

  closeDatabase();
  console.log('all drive-through checks passed');
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
