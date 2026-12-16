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
const lines = driveThroughPrintLines(order, 'Lane').join('|');
assertOrThrow(lines.includes('Lane 2') && lines.includes('Blue Swift'), 'lane and car lines');
assertEqualOrThrow(driveThroughPrintLines({}, 'Lane').length, 0, 'nothing without a snapshot');
const notes = driveThroughKotNotes(order, 'No onion', 'Lane');
assertOrThrow(notes.startsWith('No onion\n') && notes.includes('Lane 2'), 'notes keep and append');
assertEqualOrThrow(driveThroughKotNotes({}, 'No onion', 'Lane'), 'No onion', 'other orders');

assertEqualOrThrow(waitingMinutes({ waiting_seconds: 299 }), 4, 'whole minutes');
assertOrThrow(!isWaitingTooLong({ waiting_seconds: 299 }, 5), 'below the threshold');
assertOrThrow(isWaitingTooLong({ waiting_seconds: 300 }, 5), 'at the threshold');
assertOrThrow(!isWaitingTooLong({ waiting_seconds: 9999 }, 0), 'zero turns the alert off');

const { formatBirthday } = require('../frontend/src/lib/iso-date');
assertEqualOrThrow(formatBirthday('--02-29', 'en-US'), 'Feb 29', 'yearless leap day');
assertEqualOrThrow(formatBirthday('1990-03-14', 'en-US'), 'Mar 14, 1990', 'no timezone shift');
assertEqualOrThrow(formatBirthday(null, 'en-US'), '', 'blank');
console.log('drive-through ui helper checks passed');
