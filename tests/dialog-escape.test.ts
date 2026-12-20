/**
 * Escape closes hand-rolled dialogs: only the top layer, never while it is busy, and every
 * `fixed inset-0` backdrop in the frontend uses the shared overlay or handles Escape itself.
 *
 * Usage: npm run test:dialog-escape
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pushEscapeLayer } from '../frontend/src/components/ui/overlay';

const doc = new EventTarget();
(globalThis as { document?: unknown }).document = doc;

function press(key = 'Escape', handledAlready = false) {
  const event = new Event('keydown', { cancelable: true });
  Object.assign(event, { key });
  if (handledAlready) event.preventDefault();
  doc.dispatchEvent(event);
  return event.defaultPrevented;
}

const closed: string[] = [];
const removeLower = pushEscapeLayer({ current: () => closed.push('lower') });
const top: { current: (() => void) | undefined } = { current: () => closed.push('top') };
const removeTop = pushEscapeLayer(top);

press('Enter');
press('Escape', true);
assert.deepEqual(closed, [], 'other keys and already handled Escape are ignored');
assert.equal(press(), true);
assert.deepEqual(closed, ['top'], 'only the top layer closes');

top.current = undefined;
assert.equal(press(), true, 'a busy layer still consumes Escape');
assert.deepEqual(closed, ['top'], 'nothing underneath closes while the top layer is busy');

removeTop();
press();
assert.deepEqual(closed, ['top', 'lower']);
removeLower();
assert.equal(press(), false, 'the listener is gone once no layer is open');

// Files whose backdrops handle Escape themselves, or are not dialogs.
const OWN_HANDLING = new Set([
  'components/pos/CreateCustomerModal.tsx',
  'components/pos/EditCustomerModal.tsx',
  'components/pos/PaymentModal.tsx',
  'components/pos/PrepaidCheckoutModal.tsx',
  'components/pos/TableCheckoutModal.tsx',
  'components/layout/StatusBar.tsx',
]);
const NOT_DIALOGS = new Set([
  'components/tour/TourHost.tsx',
  'components/ui/dialog.tsx',
  'components/ui/drawer.tsx',
  'components/ui/sheet.tsx',
]);

const src = path.resolve(__dirname, '../frontend/src');
let overlays = 0;
for (const name of fs.readdirSync(src, { recursive: true, encoding: 'utf8' })) {
  if (!name.endsWith('.tsx')) continue;
  const file = name.split(path.sep).join('/');
  const source = fs.readFileSync(path.join(src, name), 'utf8');
  for (const match of source.matchAll(/fixed inset-0/g)) {
    if (NOT_DIALOGS.has(file)) continue;
    if (OWN_HANDLING.has(file)) {
      assert.match(source, /'Escape'/, `${file} must keep its Escape handling`);
      continue;
    }
    const before = source.slice(0, match.index);
    const tag = before.match(/<[A-Za-z]+(?=\s)/g);
    assert.equal(tag?.at(-1), '<Overlay', `${file}: use <Overlay> so Escape closes this dialog`);
    overlays += 1;
  }
}
assert.ok(overlays > 30, `expected the audited overlays, found ${overlays}`);

// Side panels and drawers (`fixed inset-y-0`, or `fixed inset-x-0 bottom-0 top-...`) must sit
// below the desktop title bar and close on Escape through the shared layer stack.
let panels = 0;
for (const name of fs.readdirSync(src, { recursive: true, encoding: 'utf8' })) {
  if (!name.endsWith('.tsx')) continue;
  const file = name.split(path.sep).join('/');
  if (NOT_DIALOGS.has(file)) continue;
  const source = fs.readFileSync(path.join(src, name), 'utf8');
  if (!/fixed inset-y-0|fixed (?:end|start)-0 top-|fixed inset-x-0 bottom-0 top-/.test(source))
    continue;
  panels += 1;
  assert.match(source, /--flo-sidebar-block-start/, `${file}: offset side panels by the title bar`);
  assert.match(source, /<Overlay\b|pushEscapeLayer/, `${file}: side panels must close on Escape`);
}
assert.ok(panels >= 3, `expected the audited side panels, found ${panels}`);

console.log('dialog escape checks passed');
