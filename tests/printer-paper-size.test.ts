/**
 * Printer form rules for paper size, printer type and characters per line.
 *
 * Run: npm run test:printer-paper-size
 */
import assert from 'node:assert/strict';
import {
  chooseColumns,
  chooseRoll,
  chooseType,
  impactWidthTooWide,
  GENERIC_TYPE,
  initialPaperChoice,
  paperRollOf,
  sendsPaperWidth,
  typeOptionOf,
  type PaperFields,
} from '../frontend/src/lib/printer-paper-size';

const fields = (profile_id: string, paper_width: string): PaperFields => ({
  profile_id,
  paper_width,
});
const EPSON = 'epson-tm-series';
const XPRINTER = 'xprinter-xp-v320m-v330m';
const IMPACT = 'escpos-impact-76';
const G58 = 'generic-escpos-58';
const G80 = 'generic-escpos-80';
const start = fields('', 'cols-42');

assert.deepEqual(
  [32, 36, 40, 42, 44, 48].map((cols) => paperRollOf(`cols-${cols}`)),
  [58, 58, 80, 80, 80, 80],
);
assert.equal(typeOptionOf(G58), GENERIC_TYPE);
assert.equal(typeOptionOf(G80), GENERIC_TYPE);
assert.equal(typeOptionOf(EPSON), EPSON);

// New printer: columns follow size and type.
const narrow = chooseRoll(start, initialPaperChoice, 58);
assert.deepEqual(narrow.fields, fields('', 'cols-32'));
for (const [option, profile, width58, width80] of [
  [EPSON, EPSON, 'cols-32', 'cols-48'],
  [XPRINTER, XPRINTER, 'cols-32', 'cols-48'],
  [GENERIC_TYPE, G58, 'cols-32', 'cols-42'],
  ['', '', 'cols-32', 'cols-42'],
] as const) {
  assert.deepEqual(
    chooseType(narrow.fields, narrow.choice, option, true).fields,
    fields(profile, width58),
  );
  assert.equal(chooseType(start, initialPaperChoice, option, true).fields.paper_width, width80);
}
assert.equal(chooseType(start, initialPaperChoice, GENERIC_TYPE, true).fields.profile_id, G80);

// Impact forces 32 columns, then the earlier size comes back.
const impact = chooseType(start, initialPaperChoice, IMPACT, true);
assert.deepEqual(impact.fields, fields(IMPACT, 'cols-32'));
assert.deepEqual(
  chooseType(impact.fields, impact.choice, EPSON, true).fields,
  fields(EPSON, 'cols-48'),
);

// Hand-picked columns survive a type change, and move a generic id with the size.
const manual = chooseColumns(start, initialPaperChoice, 'cols-40');
assert.equal(chooseType(manual.fields, manual.choice, EPSON, true).fields.paper_width, 'cols-40');
assert.deepEqual(
  chooseColumns(fields(G80, 'cols-42'), initialPaperChoice, 'cols-36').fields,
  fields(G58, 'cols-36'),
);
assert.equal(
  chooseColumns(fields(EPSON, 'cols-48'), initialPaperChoice, 'cols-32').fields.profile_id,
  EPSON,
);

// A saved printer never changes width on a type change.
for (const width of ['cols-32', 'cols-42', 'cols-48']) {
  for (const option of ['', EPSON, XPRINTER, GENERIC_TYPE, IMPACT]) {
    for (const from of [EPSON, IMPACT, G58]) {
      const next = chooseType(fields(from, width), initialPaperChoice, option, false);
      assert.equal(next.fields.paper_width, width, `${from} -> ${option || 'auto'} at ${width}`);
    }
  }
}
assert.equal(
  chooseType(fields(EPSON, 'cols-32'), initialPaperChoice, GENERIC_TYPE, false).fields.profile_id,
  G58,
);

// Size clicks: the pressed size changes nothing, the other one moves width and generic id.
const odd = fields(G58, 'cols-48');
assert.deepEqual(chooseRoll(odd, initialPaperChoice, 80).fields, odd);
assert.deepEqual(chooseRoll(odd, initialPaperChoice, 58).fields, fields(G58, 'cols-32'));
assert.deepEqual(
  chooseRoll(fields(G58, 'cols-32'), initialPaperChoice, 80).fields,
  fields(G80, 'cols-42'),
);

// Only an untouched new auto-detect printer leaves the width to the server.
assert.equal(sendsPaperWidth(start, initialPaperChoice, true), false);
assert.equal(sendsPaperWidth(start, initialPaperChoice, false), true);
assert.equal(sendsPaperWidth(fields(EPSON, 'cols-48'), initialPaperChoice, true), true);
assert.equal(sendsPaperWidth(start, chooseRoll(start, initialPaperChoice, 80).choice, true), true);
assert.equal(sendsPaperWidth(manual.fields, manual.choice, true), true);

// A saved width too wide for an impact printer is pointed out, not changed.
assert.equal(impactWidthTooWide(fields(IMPACT, 'cols-42')), true);
assert.equal(impactWidthTooWide(fields(IMPACT, 'cols-32')), false);
assert.equal(impactWidthTooWide(fields(EPSON, 'cols-48')), false);

console.log('printer paper size rules: OK');
