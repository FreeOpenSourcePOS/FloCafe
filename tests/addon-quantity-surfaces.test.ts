import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { buildBillPrintData } from '../main/printers/document-classic';
import { buildKotPrintData } from '../main/printers/document-kot';
import { addonRows } from '../main/printers/formatting-helpers';
import { isSupportSurfaceVisible } from '../frontend/src/lib/support-visibility';

const root = path.resolve(__dirname, '..');
const source = (relativePath: string) => fs.readFileSync(path.join(root, relativePath), 'utf8');

function run(): void {
  const order = {
    order_number: '7',
    items: [
      {
        product_name: 'Latte',
        quantity: 2,
        unit_price: 100,
        total: 230,
        addons: [{ name: 'Extra shot', price: 5, quantity: 3 }],
      },
    ],
  };

  const bill = buildBillPrintData(order, {}, {}, false);
  const billAddon = bill.order.items[0].addons[0];
  assert.equal(billAddon.quantity, 3, 'receipt data keeps the add-on quantity');
  assert.equal(billAddon.price, 30, 'receipt add-on price is unit price x add-on qty x item qty');

  const rows = addonRows({ name: 'Extra shot', price: 30, quantity: 3 }, 20, 8, 42, '$').join('\n');
  assert.match(rows, /Extra shot x3/, 'receipt add-on row renders the quantity');

  const kot = buildKotPrintData({ order_number: '7' }, order.items, 'Bar');
  assert.equal(kot.items[0].addons[0].quantity, 3, 'KOT data keeps the add-on quantity');

  const visible = {
    notStoreBuild: true,
    canManageSettings: true,
    cartItemCount: 0,
    pathname: '/dashboard/',
  };
  assert.equal(isSupportSurfaceVisible(visible), true, 'owner/manager sees Donate on idle pages');
  assert.equal(
    isSupportSurfaceVisible({ ...visible, notStoreBuild: false }),
    false,
    'store builds',
  );
  assert.equal(isSupportSurfaceVisible({ ...visible, canManageSettings: false }), false, 'staff');
  assert.equal(isSupportSurfaceVisible({ ...visible, cartItemCount: 1 }), false, 'cart has items');
  for (const route of [
    '/kds',
    '/kds/',
    '/kds-standalone/',
    '/server-standalone/',
    '/customer-display/',
  ]) {
    assert.equal(isSupportSurfaceVisible({ ...visible, pathname: route }), false, route);
  }

  for (const dirName of ['main/printers', 'shared/print', 'gateway/site']) {
    const dir = path.join(root, dirName);
    for (const name of fs.readdirSync(dir).filter((entry) => /\.(ts|js|html)$/.test(entry))) {
      assert.doesNotMatch(
        fs.readFileSync(path.join(dir, name), 'utf8'),
        /support-links|SupportFloCafe|donate/i,
        `${dirName}/${name} must not carry donation surfaces`,
      );
    }
  }
  for (const page of ['kds-standalone', 'server-standalone', 'customer-display']) {
    assert.doesNotMatch(source(`frontend/src/app/${page}/page.tsx`), /SupportFloCafe/);
  }

  for (const file of [
    'frontend/src/components/orders/OrderDetailPanel.tsx',
    'frontend/src/components/orders/OrderCard.tsx',
    'frontend/src/components/pos/ScheduledOrdersDrawer.tsx',
    'frontend/src/components/pos/PrepaidCheckoutModal.tsx',
    'frontend/src/components/kds/KdsItemModal.tsx',
    'frontend/src/components/kds/KdsKanbanBoard.tsx',
    'frontend/src/components/kds/KdsTabsView.tsx',
  ]) {
    assert.match(source(file), /quantity \|\| 1\) > 1/, `${file} renders the add-on quantity`);
  }

  const read = source('main/services/integrations/read.ts');
  assert.match(read, /quantity: addon\.quantity/, 'integration order read exposes add-on quantity');
  assert.match(
    read,
    /max_quantity: addon\.max_quantity/,
    'integration menu exposes the add-on cap',
  );
  assert.match(
    source('main/services/integrations/orders.ts'),
    /\['addon_id', 'quantity'\]/,
    'integration order create accepts add-on quantities',
  );
  assert.match(source('gateway/site/order.js'), /id: a\.id, quantity: a\.quantity/);

  console.log('✓ add-on quantity surfaces and Donate visibility verified');
}

run();
