import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { buildBillPrintData } from '../main/printers/document-classic';
import { buildKotPrintData } from '../main/printers/document-kot';
import { addonRows, itemAmountWidth } from '../main/printers/formatting-helpers';
import { pluginReceiptLines } from '../main/printers/thermal';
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

  const pluginTemplate = {
    template_id: 'addon-qty-pack-v1',
    renderer_json: JSON.stringify({ id: 'flocafe-thermal-receipt-template', version: 1 }),
    template_payload_json: JSON.stringify({
      format: 'escpos-line-template-v1',
      widthProfiles: [{ columns: 42, layout: { detailLines: ['addons'] } }],
    }),
  };
  const pluginRendered = pluginReceiptLines(
    pluginTemplate as Parameters<typeof pluginReceiptLines>[0],
    order,
    { bill_number: 'INV-7', subtotal: 230, tax_amount: 0, total: 230, paid_amount: 230 },
    { name: 'Test Cafe', country: 'US', currency: 'USD' },
    42,
    false,
    false,
  );
  const pluginAddonLine = pluginRendered.lines.find((line) => line.includes('Extra shot')) ?? '';
  assert.match(pluginAddonLine, /Extra shot x3/, 'tax-pack ESC/POS add-on line keeps quantity');
  assert.match(
    pluginAddonLine,
    /\$30\.00/,
    'tax-pack ESC/POS add-on line multiplies unit price x add-on qty x item qty',
  );
  assert.equal(
    itemAmountWidth(
      { items: [{ quantity: 10, total: 10, addons: [{ name: 'Shot', price: 50, quantity: 20 }] }] },
      '$',
      'en-US',
      false,
      42,
    ),
    11,
    'itemAmountWidth accounts for extended add-on line totals when item quantity is present',
  );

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

  verifyRenderedAddonQuantitySurfaces();

  console.log('✓ add-on quantity surfaces and Donate visibility verified');
}

function verifyRenderedAddonQuantitySurfaces(): void {
  const Module = require('node:module') as {
    createRequire: (filename: string) => NodeRequire;
    _resolveFilename: (...args: any[]) => string;
    _load: (request: string, parent: any, isMain: boolean) => any;
  };
  const frontendRequire = Module.createRequire(path.join(root, 'frontend/package.json'));
  const originalResolveFilename = Module._resolveFilename;
  const originalLoad = Module._load;
  const frontendResolved = new Map<string, string>(
    [
      'react',
      'react/jsx-runtime',
      'react-dom',
      'react-dom/server',
      'use-intl',
      '@dnd-kit/dom',
      '@dnd-kit/react',
      'lucide-react',
      'react-hot-toast',
      'radix-ui',
      'clsx',
      'tailwind-merge',
      'class-variance-authority',
      'zustand',
      'zustand/middleware',
      'axios',
    ].map((pkg) => [pkg, frontendRequire.resolve(pkg)]),
  );

  Module._resolveFilename = function (
    request: string,
    parent: any,
    isMain: boolean,
    options?: any,
  ) {
    let resolvedRequest = frontendResolved.get(request) ?? request;
    if (request === '@countries') {
      resolvedRequest = path.join(root, 'main/countries.ts');
    } else if (request.startsWith('@/')) {
      resolvedRequest = path.join(root, 'frontend/src', request.slice(2));
    } else if (request.startsWith('@print/')) {
      resolvedRequest = path.join(root, 'shared/print', request.slice('@print/'.length));
    } else if (request.startsWith('@shared/')) {
      resolvedRequest = path.join(root, 'shared', request.slice('@shared/'.length));
    }
    return originalResolveFilename.call(this, resolvedRequest, parent, isMain, options);
  };

  Module._load = function (request: string, parent: any, isMain: boolean) {
    if (request === 'next/navigation') {
      return {
        useRouter: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
        useSearchParams: () => new URLSearchParams(),
        usePathname: () => '/',
      };
    }
    if (request === 'radix-ui') {
      const mod = originalLoad.call(this, frontendRequire.resolve('radix-ui'), parent, isMain);
      const React = frontendRequire('react');
      return {
        ...mod,
        Dialog: {
          ...mod.Dialog,
          Portal: ({ children }: any) => React.createElement(React.Fragment, null, children),
        },
      };
    }
    return originalLoad.apply(this, arguments as any);
  };

  try {
    const React = frontendRequire('react');
    const ReactDOMServer = frontendRequire('react-dom/server');
    const { IntlProvider } = frontendRequire('use-intl');
    const enMessages = require('../frontend/src/lib/i18n/messages/en.json');
    const { useCartStore } = require('@/store/cart');

    const { OrderCard } = require('../frontend/src/components/orders/OrderCard');
    const { OrderDetailPanel } = require('../frontend/src/components/orders/OrderDetailPanel');
    const ScheduledOrdersDrawer =
      require('../frontend/src/components/pos/ScheduledOrdersDrawer').default;
    const PrepaidCheckoutModal =
      require('../frontend/src/components/pos/PrepaidCheckoutModal').default;
    const { KdsItemModal } = require('../frontend/src/components/kds/KdsItemModal');
    const { KdsKanbanBoard } = require('../frontend/src/components/kds/KdsKanbanBoard');
    const { KdsTabsView } = require('../frontend/src/components/kds/KdsTabsView');

    const renderWithIntl = (element: any) =>
      ReactDOMServer.renderToStaticMarkup(
        React.createElement(
          IntlProvider,
          { locale: 'en', messages: enMessages, timeZone: 'UTC', onError: () => {} },
          element,
        ),
      );

    const addons = [
      { id: 'addon-shot', name: 'Extra shot', price: 5, quantity: 3 },
      { id: 'addon-oat', name: 'Oat milk', price: 2, quantity: 1 },
    ];
    const assertSurfaceRendersAddonQuantities = (markup: string, surfaceName: string) => {
      assert.match(
        markup,
        /Extra shot ×3/,
        `${surfaceName} renders quantity suffix for add-ons with quantity > 1`,
      );
      assert.match(
        markup,
        /Oat milk(?! ×)/,
        `${surfaceName} omits ×1 suffix for single-quantity add-ons`,
      );
    };

    const orderItem = {
      id: 1,
      order_id: 7,
      product_id: 'prod-latte',
      product_name: 'Latte',
      unit_price: 100,
      quantity: 2,
      subtotal: 234,
      tax_amount: 0,
      discount_amount: 0,
      total: 234,
      addons,
      special_instructions: '',
      status: 'pending',
      created_at: '2026-08-21 18:42:00',
    };
    const order = {
      id: 7,
      order_number: 'A7',
      type: 'dine_in',
      status: 'pending',
      created_at: '2026-08-21 18:42:00',
      scheduled_for: '2026-08-22 10:00:00',
      release_status: 'scheduled',
      items: [orderItem],
      subtotal: 234,
      discount_amount: 0,
      tax_amount: 0,
      total: 234,
      delivery_charge: 0,
      service_charge: 0,
      packaging_charge: 0,
      charges_breakdown: null,
    };
    const orderProps = {
      order,
      now: Date.now(),
      canCancelItems: true,
      canRestoreItems: true,
      canRefund: true,
      isWhatsAppReady: false,
      printHistory: {},
      generatingBillId: null,
      printingBillId: null,
      sendingWaOrderId: null,
      cancellingOrderId: null,
      convertingOrderId: null,
      onCheckout: () => {},
      onAddItems: () => {},
      onRefund: () => {},
      onConvertToTakeaway: () => {},
      onCancelOrder: () => {},
      onPrint: () => {},
      onSendWhatsApp: () => {},
      onLinkCustomer: () => {},
      onCreateNewOrderForCustomer: () => {},
    } as const;

    assertSurfaceRendersAddonQuantities(
      renderWithIntl(React.createElement(OrderCard, orderProps)),
      'OrderCard',
    );
    assertSurfaceRendersAddonQuantities(
      renderWithIntl(React.createElement(OrderDetailPanel, orderProps)),
      'OrderDetailPanel',
    );
    assertSurfaceRendersAddonQuantities(
      renderWithIntl(
        React.createElement(ScheduledOrdersDrawer, {
          open: true,
          orders: [order],
          storeTimezone: 'UTC',
          onClose: () => {},
          onRefresh: () => {},
          onOrderReleased: () => {},
          onAddItemsToOrder: () => {},
          onPayOrder: () => {},
          onRefundOrder: () => {},
        }),
      ),
      'ScheduledOrdersDrawer',
    );

    const prevCartItems = useCartStore.getState().items;
    const prevInitialCartItems = useCartStore.getInitialState().items;
    try {
      useCartStore.setState({
        items: [
          {
            id: 'cart-1',
            product: { id: 'prod-latte', name: 'Latte', price: 100 },
            quantity: 2,
            addons,
            special_instructions: '',
          },
        ],
      });
      Object.assign(useCartStore.getInitialState(), useCartStore.getState());
      assertSurfaceRendersAddonQuantities(
        renderWithIntl(
          React.createElement(PrepaidCheckoutModal, {
            currency: 'USD',
            onClose: () => {},
            onConfirm: () => {},
          }),
        ),
        'PrepaidCheckoutModal',
      );
    } finally {
      useCartStore.setState({ items: prevCartItems });
      useCartStore.getInitialState().items = prevInitialCartItems;
    }

    const kdsOrder = {
      id: 101,
      order_number: 'KDS-7',
      type: 'dine_in',
      created_at: '2026-08-21 18:42:00',
      table: { name: 'T4' },
      items: [
        {
          id: 1,
          order_id: 101,
          product_id: 'prod-latte',
          product_name: 'Latte',
          quantity: 2,
          status: 'pending',
          addons,
        },
        {
          id: 2,
          order_id: 101,
          product_id: 'prod-mocha',
          product_name: 'Mocha',
          quantity: 1,
          status: 'voided',
          addons: [
            { id: 'addon-cream', name: 'Whipped cream', price: 3, quantity: 2 },
            { id: 'addon-cocoa', name: 'Cocoa dust', price: 1, quantity: 1 },
          ],
        },
      ],
    };

    assertSurfaceRendersAddonQuantities(
      renderWithIntl(
        React.createElement(KdsItemModal, {
          item: { ...kdsOrder.items[0], status: 'preparing' },
          orderNumber: 'KDS-7',
          updating: false,
          onClose: () => {},
          onUpdateStatus: () => {},
        }),
      ),
      'KdsItemModal',
    );

    const kanbanMarkup = renderWithIntl(
      React.createElement(KdsKanbanBoard, {
        updating: null,
        updateItemStatus: async () => true,
        orders: [kdsOrder],
      }),
    );
    assertSurfaceRendersAddonQuantities(kanbanMarkup, 'KdsKanbanBoard (active)');
    assert.match(
      kanbanMarkup,
      /Whipped cream ×2/,
      'KdsKanbanBoard (voided) renders quantity suffix for add-ons with quantity > 1',
    );
    assert.match(
      kanbanMarkup,
      /Cocoa dust(?! ×)/,
      'KdsKanbanBoard (voided) omits ×1 suffix for single-quantity add-ons',
    );

    assertSurfaceRendersAddonQuantities(
      renderWithIntl(
        React.createElement(KdsTabsView, {
          updating: null,
          updateItemStatus: async () => true,
          orders: [kdsOrder],
        }),
      ),
      'KdsTabsView',
    );
  } finally {
    Module._resolveFilename = originalResolveFilename;
    Module._load = originalLoad;
  }
}

run();
