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
console.log('drive-through ui helper checks passed');
