import type { PermissionId } from '@shared/permissions';
import type { Tour, TourExemption, TourFeature, TourStep } from './types';

/** English-only plain data. Add translations later by keying these strings. */

/** Shown in Practice mode beside the English task text. */
export const PRACTICE_SKIP_LABEL = 'Skip this task';

interface PageSpec {
  route: string;
  title: string;
  nav?: string;
  introTarget?: string;
  pageTarget?: string;
  what: string;
  when: string;
  permission?: PermissionId | readonly PermissionId[];
  /** Permission for the page body and its action steps when the page opens with less than the nav item. */
  pagePermission?: PermissionId | readonly PermissionId[];
  anyPermission?: readonly PermissionId[];
  feature?: TourFeature;
  pageBefore?: readonly string[];
  extra?: readonly TourStep[];
}

function pageTour(spec: PageSpec): Tour {
  const slug = spec.route.slice(1);
  const steps: TourStep[] = [];
  const pagePermission = spec.pagePermission ?? spec.permission;
  if (spec.nav) {
    steps.push({
      id: `${slug}-nav`,
      target: spec.introTarget ?? `nav-${spec.nav}`,
      route: spec.introTarget ? spec.route : undefined,
      title: spec.title,
      body: spec.when,
      permission: spec.permission,
      anyPermission: spec.anyPermission,
      feature: spec.feature,
    });
  }
  steps.push({
    id: `${slug}-page`,
    target: spec.pageTarget ?? 'page-content',
    route: spec.route,
    title: spec.title,
    body: spec.what,
    before: spec.pageBefore,
    permission: pagePermission,
    anyPermission: spec.anyPermission,
    feature: spec.feature,
  });
  for (const extra of [...(spec.extra ?? []), ...(PAGE_EXTRAS[spec.route] ?? [])]) {
    steps.push({
      route: spec.route,
      permission: pagePermission,
      anyPermission: spec.anyPermission,
      feature: spec.feature,
      ...extra,
    });
  }
  return { id: slug, title: spec.title, route: spec.route, steps };
}

const POS_STEPS: readonly TourStep[] = [
  {
    id: 'pos-order-types',
    target: 'pos-order-types',
    title: 'Order type',
    body: 'Pick how this order is served, such as dine-in, takeaway or delivery. Choose it before you add items.',
    practice: {
      tasks: [
        {
          id: 'choose-type',
          text: 'Tap one of the order types.',
          done: { click: 'pos-order-types' },
        },
      ],
    },
  },
  {
    id: 'pos-products',
    target: 'pos-products',
    title: 'Add items',
    body: 'Tap a product to put it in the cart. Use the search box or a category to find it.',
    practice: {
      tasks: [
        {
          id: 'add-item',
          text: 'Tap a product to add it.',
          done: { click: 'pos-product-card' },
        },
      ],
    },
  },
  {
    id: 'pos-addon-dialog',
    target: 'pos-addon-modal',
    title: 'Variants and add-ons',
    body: 'Items with sizes or extras open this window. Choose a variant, tick the add-ons, set the quantity, then add the item to the cart.',
    practiceOnly: true,
    optional: true,
    practice: {
      tasks: [
        {
          id: 'confirm-addons',
          text: 'Add the item to the cart, or close the window.',
          done: { removed: 'pos-addon-modal' },
        },
      ],
    },
  },
  {
    id: 'pos-fill-cart',
    target: 'pos-products',
    title: 'Fill the cart',
    body: 'The cart is empty, so there is nothing to change yet. Add an item first.',
    practiceOnly: true,
    skipIfPresent: 'pos-cart-item',
    practice: {
      tasks: [
        {
          id: 'fill-cart',
          text: 'Add an item to the cart.',
          done: { added: 'pos-products' },
        },
      ],
    },
  },
  {
    id: 'pos-cart',
    target: 'pos-cart',
    title: 'The cart',
    body: 'Every item you add appears here with its quantity, add-ons and price. Tap an item to change it.',
    practice: {
      tasks: [
        {
          id: 'more',
          text: 'Tap + to add one more of the item.',
          done: { click: 'pos-cart-plus' },
        },
        {
          id: 'remove-item',
          text: 'Tap the bin icon to remove the item.',
          done: { removed: 'pos-cart-item' },
        },
      ],
    },
  },
  {
    id: 'pos-cart-footer',
    target: 'pos-cart-footer',
    title: 'Totals and payment',
    body: 'Check the taxes and total here, then send the order to the kitchen or take payment. On a dine-in order with a table, Hold parks it so you can serve someone else and bring it back later.',
  },
  {
    id: 'pos-table',
    target: 'pos-table-button',
    title: 'Choose a table',
    body: 'For a dine-in order, pick the table it belongs to. Open tables show here and busy ones are marked.',
    feature: 'tables',
    practice: {
      tasks: [
        { id: 'open-tables', text: 'Tap the table button.', done: { click: 'pos-table-button' } },
      ],
    },
  },
  {
    id: 'pos-table-picker',
    target: 'pos-table-picker',
    title: 'Pick a table',
    body: 'Tap a table to attach the order to it. Close this window instead if you do not need a table.',
    feature: 'tables',
    practiceOnly: true,
    optional: true,
    practice: {
      tasks: [
        {
          id: 'pick-table',
          text: 'Choose a table, or close the window.',
          done: { removed: 'pos-table-picker' },
        },
      ],
    },
  },
  {
    id: 'pos-add-again',
    target: 'pos-products',
    title: 'Fill the order',
    body: 'An order needs at least one item before it can be held or placed. Add one again.',
    practiceOnly: true,
    skipIfPresent: 'pos-cart-item',
    practice: {
      tasks: [
        {
          id: 'add-again',
          text: 'Add an item so the order is not empty.',
          done: { added: 'pos-products' },
        },
      ],
    },
  },
  {
    id: 'pos-hold',
    target: 'pos-hold',
    title: 'Hold the order',
    body: 'Hold parks a dine-in order on its table so you can serve someone else, then bring it back later. Practice does not press it.',
    feature: 'tables',
    practiceOnly: true,
    optional: true,
  },
  {
    id: 'pos-place-order',
    target: 'pos-place-order',
    title: 'Place the order',
    body: 'This sends the order to the kitchen and, depending on your setup, opens the payment window. Discounts, taxes and the split of the bill are handled there.',
    practice: {
      tasks: [{ id: 'place', text: 'Tap the order button.', done: { click: 'pos-place-order' } }],
    },
  },
  {
    id: 'pos-discount',
    target: 'pos-discount',
    title: 'Apply a discount',
    body: 'Open this to give a percentage or fixed discount on the bill. Some discounts need a manager PIN. Practice does not apply one.',
    practiceOnly: true,
    optional: true,
    before: ['pos-checkout-details'],
    after: ['pos-checkout-details'],
  },
  {
    id: 'pos-payment',
    target: 'pos-pay',
    title: 'Take payment',
    body: 'Choose how the guest pays and tap the amount received, then confirm. Practice payments are recorded in Demo mode only.',
    practiceOnly: true,
    optional: true,
    practice: {
      tasks: [{ id: 'pay', text: 'Tap the pay button.', done: { click: 'pos-pay' } }],
    },
  },
  {
    id: 'pos-receipt',
    target: 'pos-receipt',
    title: 'Print the receipt',
    body: 'Print or send the receipt once the payment is recorded. In Demo mode it goes to the virtual printer, not a real one.',
    practiceOnly: true,
    optional: true,
    practice: {
      tasks: [{ id: 'print', text: 'Tap the receipt button.', done: { click: 'pos-receipt' } }],
    },
  },
];

const PAGE_EXTRAS: Record<string, readonly TourStep[]> = {
  '/orders': [
    {
      id: 'orders-tabs',
      target: 'orders-tabs',
      title: 'Order lists',
      body: 'Switch between active, completed, held and other lists of orders.',
    },
    {
      id: 'orders-search',
      target: 'orders-search',
      title: 'Search orders',
      body: 'Type an order number, customer name or phone to find an order quickly.',
    },
    {
      id: 'orders-type-filter',
      target: 'orders-type-filter',
      title: 'Filter by type',
      body: 'Show only dine-in, takeaway, delivery or online orders.',
    },
  ],
  '/products': [
    {
      id: 'products-tabs',
      target: 'products-tabs',
      title: 'Menu sections',
      body: 'Switch between products, categories and add-on groups. Add-on groups are the extras attached to items.',
    },
    {
      id: 'products-add',
      target: 'products-add',
      title: 'Add to the menu',
      body: 'Create a new item, category or add-on group, depending on the section you are in.',
    },
    {
      id: 'products-search',
      target: 'products-search',
      title: 'Search the menu',
      body: 'Find an item or category by name or barcode.',
    },
    {
      id: 'products-csv',
      target: 'products-csv',
      title: 'Import and export',
      body: 'Move your menu in or out as a spreadsheet file, useful when you set up many items at once.',
    },
    {
      id: 'products-print-menu',
      target: 'products-print-menu',
      title: 'Print the menu',
      body: 'Print a menu card for guests or the counter.',
    },
  ],
  '/tables': [
    {
      id: 'tables-view-switch',
      target: 'tables-view-switch',
      title: 'List or floor plan',
      body: 'See tables as a list or as a drawn floor plan of your dining room.',
    },
    {
      id: 'tables-add',
      target: 'tables-add',
      title: 'Add a table',
      body: 'Create a table and give it a name and number of seats. Only shown in the list view.',
      permission: 'tables.manage',
      before: ['tables-view-list'],
    },
    {
      id: 'tables-edit-layout',
      target: 'tables-edit-layout',
      title: 'Edit the layout',
      body: 'Drag tables on the floor plan to match your real room, then save.',
      permission: 'tables.manage',
      before: ['tables-view-plan'],
      after: ['tables-view-list'],
    },
  ],
  '/customers': [
    {
      id: 'customers-search',
      target: 'customers-search',
      title: 'Find a customer',
      body: 'Search by name or phone number.',
    },
    {
      id: 'customers-add',
      target: 'customers-add',
      title: 'Add a customer',
      body: 'Save a new customer so you can link orders and loyalty points to them.',
    },
  ],
  '/staff': [
    {
      id: 'staff-add',
      target: 'staff-add',
      title: 'Add a team member',
      body: 'Create a login for someone new and choose their role. You can adjust their permissions afterwards.',
      permission: 'staff.operational.manage',
    },
  ],
  '/expenses': [
    {
      id: 'expenses-add',
      target: 'expenses-add',
      title: 'Record an expense',
      body: 'Log a purchase or bill, with its category and amount, so reports reflect your costs.',
      permission: 'expenses.manage',
    },
  ],
  '/inventory': [
    {
      id: 'inventory-tabs',
      target: 'inventory-tabs',
      title: 'Inventory sections',
      body: 'Supplies are what you stock, recipes link menu items to supplies, and movements show every change in stock.',
    },
    {
      id: 'inventory-add-supply',
      target: 'inventory-add-supply',
      title: 'Add a supply',
      body: 'Create a stock item such as milk or cups, with its unit and low-stock level.',
    },
  ],
  '/dashboard': [
    {
      id: 'dashboard-period',
      target: 'dashboard-period',
      title: 'Choose the period',
      body: 'Look at a single day, a whole month or a custom date range.',
    },
    {
      id: 'dashboard-close-shift',
      target: 'dashboard-close-shift',
      title: 'Close the shift',
      body: 'At the end of a shift, count the cash and close it so the day is reconciled.',
    },
    {
      id: 'dashboard-export',
      target: 'dashboard-export',
      title: 'Export sales',
      body: 'Download the sales as a spreadsheet or PDF to share with your accountant.',
    },
    {
      id: 'dashboard-support-button',
      target: 'support-flo-cafe',
      title: 'Support FloCafe',
      body: 'Opens a short note on how to support the free project. Nothing is charged in the app. It is hidden in store builds and while a cart is open.',
      permission: 'settings.manage',
      device: 'desktop',
      practice: {
        tasks: [
          {
            id: 'open-support',
            text: 'Tap the heart button.',
            done: { click: 'support-flo-cafe' },
          },
        ],
      },
    },
    {
      id: 'dashboard-support-dialog',
      target: 'support-flo-cafe-dialog',
      title: 'Why support FloCafe',
      body: 'The note explains what the project costs to run and where donations go. Its links open in your browser and nothing is charged in the app. Practice does not open them.',
      permission: 'settings.manage',
      device: 'desktop',
      practiceOnly: true,
      optional: true,
      after: ['dialog-close'],
    },
  ],
  '/channel-orders': [
    {
      id: 'channel-orders-tabs',
      target: 'channel-orders-tabs',
      title: 'Pending and recent',
      body: 'Pending orders wait for your decision. Recent shows what you already handled.',
    },
    {
      id: 'channel-orders-pause',
      target: 'channel-orders-pause',
      title: 'Pause online orders',
      body: 'Turn this on when you are too busy. New online orders stop arriving until you turn it off.',
    },
  ],
  '/addon-groups': [
    {
      id: 'addon-groups-add',
      target: 'addons-add',
      route: '/products',
      title: 'New add-on group',
      body: 'Start a new group of extras here, such as sizes or toppings.',
      before: ['products-tab-addons'],
    },
    {
      id: 'addon-groups-multiple',
      target: 'addon-allow-multiple',
      route: '/products',
      title: 'Several of one add-on',
      body: 'Turn this on when a guest may take the same add-on more than once, such as two extra shots. Leave it off for one-per-order choices.',
      before: ['products-tab-addons', 'addons-add'],
      after: ['addon-dialog-close'],
    },
  ],
  '/support': [
    {
      id: 'support-tabs',
      target: 'support-tabs',
      title: 'Ticket or diagnostics',
      body: 'Send a support request from one tab, or check this device for problems from the other before you write to us.',
    },
  ],
  '/audit': [
    {
      id: 'audit-date-range',
      target: 'audit-date-range',
      title: 'Date range',
      body: 'Limit the log to today, this week or any custom dates.',
    },
    {
      id: 'audit-more-filters',
      target: 'audit-more-filters',
      title: 'More filters',
      body: 'Narrow the log by person, area or type of change.',
    },
    {
      id: 'audit-export',
      target: 'audit-export',
      title: 'Export the log',
      body: 'Download the filtered log as a file for records or review.',
      permission: 'audit.export',
    },
  ],
  '/kds': [
    {
      id: 'kds-view-switch',
      target: 'kds-view-switch',
      title: 'Board or tabs',
      body: 'Choose how tickets are laid out on the kitchen screen.',
    },
    {
      id: 'kds-column',
      target: 'kds-column',
      title: 'Ticket stages',
      body: 'Tickets move across these stages as the kitchen works: new, preparing and ready.',
    },
  ],
};

const SETTINGS_EXTRAS: readonly (TourStep & { tab: string })[] = [
  {
    tab: 'payments',
    id: 'settings-payments-methods',
    target: 'settings-payment-methods',
    title: 'Payment methods list',
    body: 'Turn each method on or off and rename it. Only enabled methods appear at checkout.',
  },
  {
    tab: 'qr-menu',
    id: 'settings-qr-menu-publish',
    target: 'settings-qr-publish',
    title: 'Publish the QR menu',
    body: 'Turn the public menu on, then print the QR code for your tables. Guests need no app.',
  },
  {
    tab: 'data',
    id: 'settings-data-local-backup',
    target: 'settings-local-backup',
    title: 'Local backup',
    body: 'Create a backup file on this computer and restore from one if something goes wrong.',
  },
  {
    tab: 'data',
    id: 'settings-data-cloud-backup',
    target: 'settings-cloud-backup',
    title: 'Cloud backup',
    body: 'See which backup places are connected: this computer, Google Drive and Dropbox. A cloud copy is kept off-site. FloCafe does not encrypt backups before upload.',
    permission: 'database.manage',
  },
  {
    tab: 'online-ordering',
    id: 'settings-online-payments',
    target: 'settings-online-payments',
    title: 'Online payments',
    body: 'Set up a provider so online orders can be paid in advance. Only providers verified for FloCafe can be turned on.',
    permission: 'online-payments.manage',
  },
  {
    tab: 'online-ordering',
    id: 'settings-manual-payments',
    target: 'settings-manual-payments',
    title: 'Manual payment methods',
    body: 'Add ways for customers to pay outside the app, such as a bank transfer or a QR code. Customers follow your instructions and staff confirm each payment.',
    permission: 'online-payments.manage',
  },
  {
    tab: 'kds',
    id: 'settings-kds-customer-display',
    target: 'settings-customer-display',
    title: 'Customer display',
    body: 'Show the live order and total to the customer on a second screen.',
  },
  {
    tab: 'privacy',
    id: 'settings-privacy-offline',
    target: 'settings-offline-mode',
    title: 'Offline mode',
    body: 'Block every optional internet feature so the POS runs only on your own network.',
  },
  {
    tab: 'receipts-printers',
    id: 'settings-printers-content',
    target: 'settings-tab-content',
    title: 'Printer setup',
    body: 'Add a printer, assign it to receipts or the kitchen, then print a test page.',
  },
  {
    tab: 'tax',
    id: 'settings-tax-content',
    target: 'settings-tab-content',
    title: 'Tax rules',
    body: 'Choose your tax pack and rates. Totals on every bill follow these rules.',
  },
  {
    tab: 'sounds',
    id: 'settings-sounds-content',
    target: 'settings-tab-content',
    title: 'Sound choices',
    body: 'Pick a sound for each event and press play to hear it before you save.',
  },
  {
    tab: 'whatsapp',
    id: 'settings-whatsapp-content',
    target: 'settings-tab-content',
    title: 'WhatsApp connection',
    body: 'Connect your number and choose which messages to send. Nothing is sent until you turn it on.',
  },
  {
    tab: 'online-ordering',
    id: 'settings-online-content',
    target: 'settings-tab-content',
    title: 'Online ordering setup',
    body: 'Turn on ordering channels and choose how incoming orders are reviewed.',
  },
  {
    tab: 'ai',
    id: 'settings-ai-content',
    target: 'settings-tab-content',
    title: 'AI provider',
    body: 'Pick a provider and add your own key. Chats and files are sent only when you ask the assistant.',
  },
  {
    tab: 'demo',
    id: 'settings-demo-content',
    target: 'settings-tab-content',
    title: 'Demo controls',
    body: 'Start or stop Demo mode and reset the practice data.',
  },
  {
    tab: 'kitchen-stations',
    id: 'settings-stations-content',
    target: 'settings-tab-content',
    title: 'Station setup',
    body: 'Add a station, choose its categories and assign the staff who work it.',
  },
];

const SETTINGS_TABS: readonly {
  tab: string;
  title: string;
  body: string;
  permission?: PermissionId;
}[] = [
  {
    tab: 'store',
    title: 'Store details',
    body: 'Your business name, address, country, time zone and service model. Receipts and reports use these.',
  },
  {
    tab: 'receipts-printers',
    title: 'Receipts and printers',
    body: 'Connect printers, choose paper width and design receipts and kitchen tickets. Test a print before service.',
  },
  {
    tab: 'payments',
    title: 'Payment methods',
    body: 'Choose which ways of paying appear at checkout, such as cash, card or wallets.',
  },
  {
    tab: 'sounds',
    title: 'Sounds',
    body: 'Pick the alert sounds for new orders and kitchen events, and set the volume for this device.',
  },
  {
    tab: 'demo',
    title: 'Demo mode',
    body: 'Switch to practice data so staff can train without touching real orders. Real data is kept safe and returns when you leave.',
  },
  {
    tab: 'appearance',
    title: 'Appearance',
    body: 'Set the language, theme and accent colour used on this device.',
  },
  {
    tab: 'tax',
    title: 'Tax',
    body: 'Set up the taxes that are added to bills for your country. Check it whenever your tax rules change.',
  },
  {
    tab: 'pos',
    title: 'POS behaviour',
    body: 'Tune how the register works: tables, discounts, notes, sorting and checkout shortcuts.',
  },
  {
    tab: 'kitchen-stations',
    title: 'Kitchen stations',
    body: 'Create stations like grill or bar and decide which menu categories print or show at each one.',
  },
  {
    tab: 'kds',
    title: 'Kitchen display',
    body: 'Turn the kitchen screen on or off and choose how tickets are laid out for the cooks.',
  },
  {
    tab: 'server-app',
    title: 'Server app',
    body: 'Let waiters take orders from their own phones on your network. Pair each device here.',
  },
  {
    tab: 'whatsapp',
    title: 'WhatsApp',
    body: 'Send order updates and receipts to customers over WhatsApp. It stays off until you connect it.',
  },
  {
    tab: 'qr-menu',
    title: 'QR menu',
    body: 'Publish your menu as a page customers open by scanning a QR code at the table.',
  },
  {
    tab: 'online-ordering',
    title: 'Online ordering',
    body: 'Choose which online ordering channels to use and how incoming orders are handled.',
  },
  {
    tab: 'counters',
    title: 'Counters',
    body: 'Split ordering and payment across several counters when more than one till serves the same queue.',
  },
  {
    tab: 'customers',
    title: 'Customer settings',
    body: 'Choose what you collect about customers and how the customer list is used at checkout.',
  },
  {
    tab: 'loyalty',
    title: 'Loyalty',
    body: 'Reward returning customers with points and decide how they are earned and redeemed.',
  },
  {
    tab: 'discounts',
    title: 'Discounts',
    body: 'Create the discounts staff can apply and who must approve them.',
  },
  {
    tab: 'mobile-access',
    title: 'Mobile access',
    body: 'Open the POS from phones and tablets on your network. Only share the link with people you trust.',
  },
  {
    tab: 'data',
    title: 'Data and backups',
    body: 'Back up, export and restore your data, including optional cloud backups. Make sure a recent backup exists.',
  },
  {
    tab: 'integrations',
    title: 'Integrations',
    body: 'Create keys and webhooks so other software can read your menu and orders. It is off until you enable it.',
  },
  {
    tab: 'ai',
    title: 'AI assistant',
    body: 'Choose whether the assistant is available and which provider it uses. It only runs when you set it up.',
  },
  {
    tab: 'account',
    title: 'Account',
    body: 'Manage your sign-in details and the cloud account linked to this store.',
  },
  {
    tab: 'privacy',
    title: 'Privacy',
    body: 'Control what diagnostic information, if any, is shared to help improve the app.',
  },
  {
    tab: 'updates',
    title: 'Updates',
    body: 'Check for new versions and choose how updates are delivered.',
  },
  {
    tab: 'about',
    title: 'About',
    body: 'See your version number and licence information.',
  },
];
// Mirrors which tabs the Settings page renders; every other tab shows for any settings.view holder.
const TAB_ACCESS: Readonly<
  Record<string, { permission?: PermissionId; anyPermission?: readonly PermissionId[] }>
> = {
  demo: { permission: 'demo-mode.manage' },
  appearance: { permission: 'settings.manage' },
  tax: { permission: 'tax-packs.view-test' },
  'qr-menu': { anyPermission: ['catalog.manage', 'google-drive.manage'] },
  'online-ordering': { permission: 'settings.manage' },
  customers: { permission: 'customers.create' },
  'mobile-access': { permission: 'mobile-access.manage' },
  data: { permission: 'database.manage' },
  integrations: { permission: 'integrations.manage' },
  ai: { permission: 'ai.manage' },
};

function settingsAccess(
  tab: string,
  own?: PermissionId | readonly PermissionId[],
): Pick<TourStep, 'permission' | 'anyPermission'> {
  const access = TAB_ACCESS[tab];
  const ownList = own ? (Array.isArray(own) ? own : [own]) : [];
  return {
    permission: ['settings.view', ...(access?.permission ? [access.permission] : []), ...ownList],
    anyPermission: access?.anyPermission,
  };
}

const settingsTour: Tour = {
  id: 'settings',
  title: 'Settings',
  route: '/settings',
  steps: [
    {
      id: 'settings-nav',
      target: 'nav-settings',
      title: 'Settings',
      body: 'Everything about how your store is set up lives here. Most staff will never need it.',
      permission: 'settings.view',
    },
    {
      id: 'settings-page',
      target: 'page-content',
      route: '/settings',
      title: 'Settings',
      body: 'Pick a section on the left. Use the search box above it to jump straight to a setting.',
      permission: 'settings.view',
    },
    {
      id: 'settings-search',
      target: 'settings-search',
      route: '/settings',
      title: 'Search settings',
      body: 'Type what you are looking for, such as printer or tax, and jump straight to that setting.',
      permission: 'settings.view',
    },
    ...SETTINGS_TABS.flatMap((tab): TourStep[] => [
      {
        id: `settings-${tab.tab}`,
        target: `settings-tab-${tab.tab}`,
        route: '/settings',
        title: tab.title,
        body: tab.body,
        before: [`settings-tab-${tab.tab}`],
        ...settingsAccess(tab.tab),
      },
      ...SETTINGS_EXTRAS.filter((extra) => extra.tab === tab.tab).map(
        ({ tab: tabId, ...step }): TourStep => ({
          route: '/settings',
          before: [`settings-tab-${tabId}`],
          ...step,
          ...settingsAccess(tabId, step.permission),
        }),
      ),
    ]),
  ],
};

const PAGES: readonly PageSpec[] = [
  {
    route: '/pos',
    nav: 'pos',
    title: 'Point of sale',
    when: 'The register. Open it to take orders and payments.',
    what: 'Browse the menu, search for an item and tap it to add it to the cart. Items with variants or add-ons ask you to choose first.',
    permission: 'pos.use',
    extra: POS_STEPS,
  },
  {
    route: '/dashboard',
    nav: 'dashboard',
    title: 'Dashboard',
    when: 'Sales, orders and trends for your business.',
    what: 'See today at a glance and compare periods. Use it to spot slow days and best sellers.',
    permission: 'dashboard.view',
  },
  {
    route: '/orders',
    nav: 'orders',
    title: 'Orders',
    when: 'Every order, current and past.',
    what: 'Search and filter orders, open one to see its items and payments, and print or refund it when you are allowed to.',
    permission: 'orders.read',
  },
  {
    route: '/channel-orders',
    nav: 'channel-orders',
    title: 'Online orders',
    when: 'Orders that arrive from online channels wait here.',
    what: 'Review each incoming order, then accept it so it reaches the kitchen or reject it with a reason.',
    permission: 'channel-orders.manage',
  },
  {
    route: '/whatsapp',
    nav: 'whatsapp',
    title: 'WhatsApp',
    when: 'Customer messages and order updates over WhatsApp.',
    what: 'See the connection status and the messages sent to customers.',
    permission: 'whatsapp.use',
    feature: 'whatsapp',
  },
  {
    route: '/products',
    nav: 'products',
    title: 'Products',
    when: 'Your menu: items, categories, prices and variants.',
    what: 'Add and edit what you sell. Hide an item here when it runs out instead of deleting it.',
    permission: 'catalog.manage',
  },
  {
    route: '/addon-groups',
    pageBefore: ['products-tab-addons'],
    title: 'Add-on groups',
    when: 'Extras that can be attached to menu items.',
    what: 'Build groups such as sizes or toppings, set prices and rules, then link them to products.',
    permission: 'catalog.manage',
  },
  {
    route: '/inventory',
    nav: 'inventory',
    title: 'Inventory',
    when: 'Stock levels for ingredients and supplies.',
    what: 'Track what you have, record deliveries and see what is running low.',
    permission: 'inventory.view',
    pagePermission: 'inventory.manage',
  },
  {
    route: '/expenses',
    nav: 'expenses',
    title: 'Expenses',
    when: 'Money going out of the business.',
    what: 'Record purchases and bills so your reports show real profit.',
    permission: 'expenses.view',
  },
  {
    route: '/tables',
    nav: 'tables',
    title: 'Tables and floors',
    when: 'Your dining room layout.',
    what: 'Arrange floors and tables, and see which are free or occupied.',
    permission: 'tables.view',
    feature: 'tables',
  },
  {
    route: '/kds',
    nav: 'settings-tab-kds',
    introTarget: 'kds-header',
    pageTarget: 'kds-workspace',
    title: 'Kitchen display',
    when: 'Settings for the kitchen screen.',
    what: 'The kitchen screen shows new tickets for each station. Cooks move them from new to preparing to ready.',
    permission: ['kitchen.stations.manage', 'kitchen.use'],
    feature: 'kds',
  },
  {
    route: '/customers',
    nav: 'customers',
    title: 'Customers',
    when: 'The people who buy from you.',
    what: 'Find a customer, see what they ordered before and manage their details and loyalty.',
    permission: 'customers.view',
  },
  {
    route: '/staff',
    nav: 'staff',
    title: 'Staff and permissions',
    when: 'Who works here and what each person may do.',
    what: 'Add team members, give each a role and adjust exactly which actions they are allowed.',
    permission: 'staff.view',
  },
  {
    route: '/support',
    title: 'Support',
    when: 'Get help with FloCafe.',
    what: 'Send a support request with the details of your problem, or run diagnostics on this device to see what might be wrong.',
    permission: 'support.use',
  },
  {
    route: '/audit',
    nav: 'audit',
    title: 'Audit log',
    when: 'A record of who did what and when.',
    what: 'Filter the log to see changes to orders, settings and permissions. Use it to answer questions about a change.',
    permission: 'audit.view',
  },
];

export const PAGE_TOURS: readonly Tour[] = [...PAGES.map(pageTour), settingsTour];

export const TOUR_EXEMPTIONS: readonly TourExemption[] = [
  { route: '/print-test', reason: 'Developer print diagnostics, not part of staff workflows.' },
  { route: '/order-history-demo', reason: 'Fixture page used only by automated tests.' },
  { route: '/drive-through', reason: 'Opt-in waiting-car list with no setup steps.' },
];

export const FULL_TOUR_ID = 'full';

const FULL_ORDER = [
  'pos',
  'orders',
  'channel-orders',
  'products',
  'addon-groups',
  'tables',
  'customers',
  'inventory',
  'expenses',
  'dashboard',
  'staff',
  'kds',
  'whatsapp',
  'audit',
  'support',
  'settings',
];

function fullTour(): Tour {
  const byId = new Map(PAGE_TOURS.map((tour) => [tour.id, tour]));
  const steps = FULL_ORDER.flatMap(
    (id) => byId.get(id)?.steps.map((s) => ({ ...s, id: `full-${s.id}` })) ?? [],
  );
  return { id: FULL_TOUR_ID, title: 'Full guided tour', steps };
}

export const ALL_TOURS: readonly Tour[] = [...PAGE_TOURS, fullTour()];

export function getTour(id: string): Tour | undefined {
  return ALL_TOURS.find((tour) => tour.id === id);
}

export function tourForRoute(pathname: string): Tour | undefined {
  const route = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return PAGE_TOURS.find((tour) => tour.route === route);
}
