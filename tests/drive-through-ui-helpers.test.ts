/**
 * Drive-through payload helper: only drive-through orders carry the snapshot, empty fields are
 * dropped, and other order types are unchanged.
 */
const { orderTypeFields, EMPTY_DRIVE_THROUGH } = require('../frontend/src/lib/drive-through');
const { assertEqualOrThrow, assertOrThrow } = require('./helpers/test-setup');

const draft = { ...EMPTY_DRIVE_THROUGH, call_out_name: 'Sam', vehicle_colour: 'Blue', lane: ' ' };
const dt = orderTypeFields({ orderType: 'drive_through', driveThrough: draft });
assertEqualOrThrow(dt.type, 'drive_through', 'type kept');
assertEqualOrThrow(
  JSON.stringify(dt.drive_through),
  JSON.stringify({ call_out_name: 'Sam', vehicle_colour: 'Blue' }),
  'blank fields dropped',
);
const bare = orderTypeFields({ orderType: 'drive_through', driveThrough: EMPTY_DRIVE_THROUGH });
assertEqualOrThrow(JSON.stringify(bare.drive_through), '{}', 'nothing is required');
const take = orderTypeFields({ orderType: 'takeaway', driveThrough: draft });
assertOrThrow(!('drive_through' in take), 'takeaway never carries a snapshot');
assertEqualOrThrow(take.type, 'takeaway', 'takeaway type kept');
const {
  driveThroughKotNotes,
  driveThroughPrintLines,
  isWaitingTooLong,
  waitingMinutes,
} = require('../frontend/src/lib/drive-through');

const order = { drive_through: { lane: '2', vehicle: 'Blue Swift', plate: null } };
const lines = driveThroughPrintLines(order, 'Lane', 'Car number plate').join('|');
assertOrThrow(lines.includes('Lane 2') && lines.includes('Blue Swift'), 'lane and car lines');
assertEqualOrThrow(
  driveThroughPrintLines({}, 'Lane', 'Car number plate').length,
  0,
  'nothing without a snapshot',
);
const notes = driveThroughKotNotes(order, 'No onion', 'Lane', 'Car number plate');
assertOrThrow(notes.startsWith('No onion\n') && notes.includes('Lane 2'), 'notes keep and append');
assertEqualOrThrow(
  driveThroughKotNotes({}, 'No onion', 'Lane', 'Car number plate'),
  'No onion',
  'other orders',
);

const plated = { drive_through: { lane: '2', vehicle: 'Blue Swift', plate: 'MH12AB1234' } };
assertEqualOrThrow(
  JSON.stringify(driveThroughPrintLines(plated, 'Lane', 'Car number plate')),
  JSON.stringify(['Lane 2 - Blue Swift', 'Car number plate: MH12AB1234']),
  'plate on its own labelled line',
);
assertEqualOrThrow(
  JSON.stringify(
    driveThroughPrintLines(
      { drive_through: { lane: null, vehicle: null, plate: 'X 1' } },
      'Lane',
      'Plate',
    ),
  ),
  JSON.stringify(['Plate: X 1']),
  'plate-only order prints',
);
assertOrThrow(
  driveThroughKotNotes(plated, '', 'Lane', 'Car number plate').endsWith(
    '\nCar number plate: MH12AB1234',
  ),
  'kitchen ticket notes carry the plate line',
);
assertOrThrow(
  !driveThroughKotNotes(order, '', 'Lane', 'Car number plate').includes('Car number plate'),
  'no plate line when the plate is absent',
);

assertEqualOrThrow(waitingMinutes({ waiting_seconds: 299 }), 4, 'whole minutes');
assertOrThrow(!isWaitingTooLong({ waiting_seconds: 299 }, 5), 'below the threshold');
assertOrThrow(isWaitingTooLong({ waiting_seconds: 300 }, 5), 'at the threshold');
assertOrThrow(!isWaitingTooLong({ waiting_seconds: 9999 }, 0), 'zero turns the alert off');

const { formatBirthday } = require('../frontend/src/lib/iso-date');
assertEqualOrThrow(formatBirthday('--02-29', 'en-US'), 'Feb 29', 'yearless leap day');
assertEqualOrThrow(formatBirthday('1990-03-14', 'en-US'), 'Mar 14, 1990', 'no timezone shift');
assertEqualOrThrow(formatBirthday(null, 'en-US'), '', 'blank');

assertEqualOrThrow(
  formatBirthday('--03-20', 'fa-IR'),
  formatBirthday('--03-20', 'fa-IR-u-ca-gregory'),
  'a yearless birthday keeps its stored month and day',
);
assertOrThrow(/^[\x20-\x7e]+$/.test(lines), 'the printed line is plain ASCII for thermal profiles');

const { printExtraLines } = require('../frontend/src/lib/printer/extra-lines');
const rows: string[] = [];
printExtraLines(
  { newline: () => undefined },
  ['Lane 2 - ' + 'long vehicle '.repeat(5)],
  (enc: { newline(): void }, value: string) => {
    rows.push(value);
    return enc;
  },
  [],
  true,
  32,
);
assertOrThrow(rows.length > 1 && rows.every((row) => row.length <= 32), 'long values wrap');
assertOrThrow(rows.join(' ').match(/vehicle/g)?.length === 5, 'and nothing is cut');

// Minimal hook runtime: state is a slot, refs are plain objects, effects run on demand.
const Module = require('node:module');
const load = Module._load;
const effects: (() => () => void)[] = [];
const states: unknown[] = [];
Module._load = function (request: string, ...rest: unknown[]) {
  if (request !== 'react') return load.call(this, request, ...rest);
  return {
    useState: (initial: unknown) => {
      const value = typeof initial === 'function' ? initial() : initial;
      const slot = states.push(value) - 1;
      return [value, (next: unknown) => (states[slot] = next)];
    },
    useRef: (current: unknown) => ({ current }),
    useCallback: (fn: unknown) => fn,
    useEffect: (fn: () => () => void) => effects.push(fn),
  };
};
const { usePendingAction } = require('../frontend/src/hooks/usePendingAction');
const { useWaitingCars } = require('../frontend/src/components/drive-through/useWaitingCars');
Module._load = load;

async function hookChecks() {
  const [, guard] = usePendingAction();
  let runs = 0;
  let release: () => void = () => {};
  const slow = () => {
    runs += 1;
    return new Promise<void>((resolve) => (release = resolve));
  };
  const first = guard(slow);
  assertEqualOrThrow(states[0], true, 'pending while the save runs');
  let prevented = false;
  await guard(slow, { preventDefault: () => (prevented = true) });
  assertOrThrow(runs === 1 && prevented, 'a second submit is refused without reloading the page');
  release();
  await first;
  assertEqualOrThrow(states[0], false, 'released when the save settles');
  await assertRejects(guard(async () => Promise.reject(new Error('no'))));
  assertEqualOrThrow(states[0], false, 'released after a failure');

  states.length = 0;
  const replies: ((value: unknown) => void)[] = [];
  const failures: ((error: unknown) => void)[] = [];
  const client = {
    get: () =>
      new Promise((resolve, reject) => {
        replies.push(resolve);
        failures.push(reject);
      }),
  };
  const queue = useWaitingCars(client);
  const older = queue.refresh();
  const newer = queue.refresh();
  replies[1]({ data: { cars: [], alert_minutes: 5 } });
  replies[0]({ data: { cars: [{ order_id: 1 }], alert_minutes: 5 } });
  await Promise.all([older, newer]);
  assertEqualOrThrow(JSON.stringify(states[0]), '[]', 'a slow older poll cannot restore a car');
  const denied = queue.refresh();
  failures[2]({ response: { status: 403 } });
  await denied;
  assertOrThrow(states[0] === null && states[2] === true, 'a refused read is no longer shown');
}

async function assertRejects(promise: Promise<unknown>) {
  const failed = await promise.then(
    () => false,
    () => true,
  );
  assertOrThrow(failed, 'the failure reaches the caller');
}

hookChecks()
  .then(() => console.log('drive-through ui helper checks passed'))
  .catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
