// Which removal control each order line gets, by line state, permissions and payment state.
// Usage: tsx --tsconfig tests/tsconfig.json -r ./tests/register-tsx.cjs tests/order-item-removal-ui.test.ts

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const { getItemRemovalState } =
  require('../frontend/src/lib/order-item-removal') as typeof import('../frontend/src/lib/order-item-removal');

type Order = Parameters<typeof getItemRemovalState>[0];
type Item = Parameters<typeof getItemRemovalState>[1];

const unpaid: Order = {
  status: 'pending',
  bill: { payment_status: 'unpaid', paid_amount: 0, total: 300 },
} as unknown as Order;
const partial: Order = {
  status: 'pending',
  bill: { payment_status: 'partial', paid_amount: 100, total: 300 },
} as unknown as Order;
const paid: Order = {
  status: 'pending',
  bill: { payment_status: 'paid', paid_amount: 300, total: 300 },
} as unknown as Order;

const roles = {
  owner: { canCancel: true, canVoid: true },
  manager: { canCancel: true, canVoid: true },
  cashier: { canCancel: false, canVoid: true },
  server: { canCancel: false, canVoid: true },
  chef: { canCancel: false, canVoid: false },
};
const line = (status: string, requires_kitchen?: number): Item =>
  ({ status, requires_kitchen }) as unknown as Item;
const kind = (order: Order, item: Item, role: keyof typeof roles) => {
  const s = getItemRemovalState(order, item, roles[role]);
  return s.kind === 'action' ? s.action : s.kind;
};

// Unpaid order: line state x role.
for (const role of ['owner', 'manager'] as const) {
  assert.equal(kind(unpaid, line('pending', 1), role), 'cancel', `${role} cancels pending`);
  assert.equal(kind(unpaid, line('preparing', 1), role), 'void', `${role} voids preparing`);
  assert.equal(kind(unpaid, line('ready', 1), role), 'void', `${role} voids ready`);
  assert.equal(kind(unpaid, line('served', 1), role), 'void', `${role} voids served kitchen line`);
  assert.equal(
    kind(unpaid, line('served', 0), role),
    'cancel',
    `${role} cancels served ready-made`,
  );
}
assert.equal(kind(unpaid, line('pending', 1), 'cashier'), 'none', 'cashier cannot cancel pending');
assert.equal(kind(unpaid, line('preparing', 1), 'cashier'), 'void', 'cashier may start a void');
assert.equal(
  kind(unpaid, line('served', 0), 'cashier'),
  'void',
  'cashier voids served ready-made with a PIN',
);
for (const status of ['pending', 'preparing', 'ready', 'served']) {
  assert.equal(kind(unpaid, line(status, 0), 'chef'), 'none', `chef sees nothing on ${status}`);
}

// Missing requires_kitchen is treated as a kitchen line.
assert.equal(kind(unpaid, line('served'), 'manager'), 'void', 'unknown kitchen flag is a void');

// Terminal lines and terminal orders offer nothing.
for (const status of ['cancelled', 'voided', 'void_adjustment']) {
  assert.equal(kind(unpaid, line(status, 1), 'owner'), 'none', `${status} line has no control`);
}
assert.equal(
  kind({ ...unpaid, status: 'completed' } as Order, line('served', 0), 'owner'),
  'none',
  'completed order has no control',
);

// Paid and partly paid orders show the control locked, not hidden.
for (const order of [paid, partial]) {
  for (const [status, kitchen] of [
    ['pending', 1],
    ['preparing', 1],
    ['served', 1],
    ['served', 0],
  ] as const) {
    assert.equal(
      kind(order, line(status, kitchen), 'manager'),
      'locked',
      `locked: ${status}/${kitchen}`,
    );
  }
}
assert.equal(
  kind(paid, line('pending', 1), 'server'),
  'none',
  'a role without access still sees nothing',
);

// Every surface that lists lines uses the shared control.
const root = path.resolve(__dirname, '..');
for (const file of [
  'frontend/src/components/orders/OrderCard.tsx',
  'frontend/src/components/orders/OrderDetailPanel.tsx',
  'frontend/src/components/pos/TableCheckoutModal.tsx',
]) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  assert.match(source, /<ItemRemovalActions/, `${file} renders ItemRemovalActions`);
}

console.log('order item removal UI: all checks passed');
