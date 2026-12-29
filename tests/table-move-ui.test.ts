/**
 * Table Move UI: modal rendering, disabled states, candidate table
 * filtering, and floor filtering edge cases.
 *
 * Usage: ts-node --transpile-only -P tests/tsconfig.json tests/table-move-ui.test.ts
 */

import assert from 'node:assert/strict';
import path from 'node:path';

const ROOT = path.join(__dirname, '..');
const Module = require('module');
const frontendRequire = Module.createRequire(path.join(ROOT, 'frontend/package.json'));
const moduleApi = require('module') as {
  _resolveFilename: (...args: any[]) => string;
  _load: (...args: any[]) => any;
};
const originalResolveFilename = moduleApi._resolveFilename;
moduleApi._resolveFilename = function (
  request: string,
  parent: any,
  isMain: boolean,
  options?: any,
) {
  const resolvedRequest = request.startsWith('@/')
    ? path.resolve(ROOT, 'frontend/src', request.slice(2))
    : request;
  return originalResolveFilename.call(this, resolvedRequest, parent, isMain, options);
};

const React = frontendRequire('react');
const ReactDOMServer = frontendRequire('react-dom/server');

const apiCalls: Array<{ url: string; payload?: unknown }> = [];
const authState = {
  currentTenant: {
    id: 'tenant-1',
    name: 'Flo Cafe',
    role: 'cashier',
    permission_ids: ['tables.orders.move'],
  },
  user: { id: 'usr-1', name: 'Staff' },
};

const heldTableIds = new Set<string>();
const mocks: Record<string, unknown> = {
  'use-intl': {
    useTranslations:
      (namespace: string) => (key: string, values?: Record<string, string | number>) => {
        let result = `${namespace}.${key}`;
        if (values) {
          for (const [k, v] of Object.entries(values)) {
            result = result.replace(`{${k}}`, String(v));
          }
        }
        return result;
      },
  },
  '@/hooks/useFormatCurrency': {
    useFormatCurrency: () => (value: number) => `$${Number(value).toFixed(2)}`,
  },
  'lucide-react': {
    X: () => null,
    ArrowRightLeft: () => null,
    Loader2: () => null,
    Users: () => null,
    MapPin: () => null,
    MapPinned: () => null,
    ChevronRight: () => null,
    Eye: () => null,
    LayoutGrid: () => null,
    Maximize2: () => null,
    Minimize2: () => null,
    MoreHorizontal: () => null,
    Pencil: () => null,
    Plus: () => null,
    Sparkles: () => null,
    Table2: () => null,
    Trash2: () => null,
    Search: () => null,
    UserPlus: () => null,
    RotateCcw: () => null,
    List: () => null,
    ShoppingCart: () => null,
    Printer: () => null,
    Bike: () => null,
    Globe: () => null,
    ShoppingBag: () => null,
  },
  '@/lib/api': {
    __esModule: true,
    default: {
      get: async (url: string) => {
        apiCalls.push({ url });
        return { data: { tables: [] } };
      },
      post: async (url: string, payload?: unknown) => {
        apiCalls.push({ url, payload });
        return { data: { success: true } };
      },
    },
  },
  '@/store/held-orders': {
    useHeldOrdersStore: () => ({ hasHeldOrder: (id: string) => heldTableIds.has(id) }),
  },
  '@/store/auth': {
    useAuthStore: (selector?: (state: typeof authState) => unknown) =>
      selector ? selector(authState) : authState,
  },
  'react-hot-toast': {
    __esModule: true,
    default: {
      success: () => undefined,
      error: () => undefined,
    },
  },
};

const originalLoad = moduleApi._load;
moduleApi._load = function (request: string, parent: any, isMain: boolean) {
  if (request in mocks) return mocks[request];
  return originalLoad.call(this, request, parent, isMain);
};

const MoveTableModalModule = require('../frontend/src/components/tables/MoveTableModal');
const MoveTableModal = MoveTableModalModule.default;
const TablePickerModalModule = require('../frontend/src/components/pos/TablePickerModal');
const TableFloorViewModule = require('../frontend/src/components/pos/TableFloorView');

function mockTable(
  id: string,
  name: string,
  status: 'available' | 'occupied' | 'reserved' | 'cleaning' | 'held',
  floor = 'Ground',
  capacity = 4,
  activeOrder?: any,
) {
  return {
    id,
    name,
    capacity,
    status,
    kitchen_station_id: null,
    floor,
    section: 'Main',
    position_x: null,
    position_y: null,
    is_active: true,
    activeOrder: activeOrder || null,
    current_order: activeOrder || null,
  };
}

function testMoveTableModalRendering() {
  const source = mockTable('tbl-1', 'Table 1', 'occupied', 'Ground', 4, {
    id: 101,
    order_number: '001',
    total: 35.5,
  });

  const candidates = [
    source,
    mockTable('tbl-2', 'Table 2', 'available', 'Ground', 2),
    mockTable('tbl-3', 'Table 3', 'occupied', 'Ground', 4),
    mockTable('tbl-4', 'Table 4', 'cleaning', 'Patio', 6),
    mockTable('tbl-5', 'Table 5', 'reserved', 'Patio', 4),
    mockTable('tbl-6', 'Table 6', 'held', 'Patio', 4),
  ];

  const markup = ReactDOMServer.renderToStaticMarkup(
    React.createElement(MoveTableModal, {
      sourceTable: source,
      tables: candidates,
      onClose: () => undefined,
      onSuccess: () => undefined,
    }),
  );

  // Source table banner
  assert.ok(markup.includes('Table 1'), 'renders source table name');
  assert.ok(markup.includes('tables.capacitySeats'), 'renders seat capacity');
  assert.ok(markup.includes('001'), 'renders active order number');
  assert.ok(markup.includes('$35.50'), 'renders formatted active order total');

  // Candidate tables
  assert.ok(markup.includes('Table 2'), 'renders available candidate table');
  assert.ok(markup.includes('Table 3'), 'renders occupied candidate table');
  assert.ok(markup.includes('Table 4'), 'renders cleaning candidate table');
  assert.ok(markup.includes('Table 5'), 'renders reserved candidate table');
  assert.ok(markup.includes('Table 6'), 'renders held candidate table');

  // Occupied and held tables must be disabled specifically; available must be enabled
  const table3Match = markup.match(/<button[^>]*>[\s\S]*?Table 3[\s\S]*?<\/button>/);
  assert.ok(table3Match, 'found Table 3 button');
  assert.ok(
    table3Match[0].includes('disabled=""'),
    'Table 3 (occupied) button has disabled attribute',
  );

  const table6Match = markup.match(/<button[^>]*>[\s\S]*?Table 6[\s\S]*?<\/button>/);
  assert.ok(table6Match, 'found Table 6 button');
  assert.ok(table6Match[0].includes('disabled=""'), 'Table 6 (held) button has disabled attribute');

  const table2Match = markup.match(/<button[^>]*>[\s\S]*?Table 2[\s\S]*?<\/button>/);
  assert.ok(table2Match, 'found Table 2 button');
  assert.ok(!table2Match[0].includes('disabled=""'), 'Table 2 (available) button is enabled');

  // Multiple floors present -> floor filter pills rendered
  assert.ok(markup.includes('tables.allFloors'), 'renders All Floors filter tab');
  assert.ok(markup.includes('Ground'), 'renders Ground floor filter tab');
  assert.ok(markup.includes('Patio'), 'renders Patio floor filter tab');

  console.log(
    '  ✓ MoveTableModal renders source summary, candidates, floor filters, and disabled states',
  );
}

function testMoveItemsToggle() {
  const render = (onItemsMoved?: () => void) =>
    ReactDOMServer.renderToStaticMarkup(
      React.createElement(MoveTableModal, {
        sourceTable: mockTable('t1', 'T1', 'occupied'),
        tables: [mockTable('t2', 'T2', 'available')],
        onClose: () => undefined,
        onSuccess: () => undefined,
        onItemsMoved,
      }),
    );
  assert.ok(!render().includes('tables.moveItems'), 'no item moving without a handler');
  assert.ok(render(() => undefined).includes('tables.moveItems'), 'offers Move items');
  console.log('  ✓ MoveTableModal offers Move items only to callers that handle it');
}

function testMoveTableModalFilteringAndEdgeCases() {
  const source = mockTable('tbl-source', 'Source Table', 'occupied', 'Main Room', 2);
  const inactiveCandidate = mockTable(
    'tbl-inactive',
    'Inactive Table',
    'available',
    'Main Room',
    4,
  );
  inactiveCandidate.is_active = false;

  const inactiveNumericCandidate = mockTable(
    'tbl-inactive-num',
    'Inactive Num Table',
    'available',
    'Main Room',
    4,
  );
  (inactiveNumericCandidate as any).is_active = 0;

  const activeCandidate = mockTable('tbl-active', 'Active Table', 'available', 'Main Room', 4);

  const markup = ReactDOMServer.renderToStaticMarkup(
    React.createElement(MoveTableModal, {
      sourceTable: source,
      tables: [source, inactiveCandidate, inactiveNumericCandidate, activeCandidate],
      onClose: () => undefined,
      onSuccess: () => undefined,
    }),
  );

  assert.ok(markup.includes('Source Table'), 'renders source table name');
  assert.ok(markup.includes('Main Room'), 'renders source table floor');
  assert.ok(!markup.includes('001'), 'omits order details when source has no active order');

  assert.ok(markup.includes('Active Table'), 'renders active candidate');
  assert.ok(!markup.includes('Inactive Table'), 'filters out inactive tables from candidates');
  assert.ok(
    !markup.includes('Inactive Num Table'),
    'filters out numeric 0 inactive tables from candidates',
  );
  assert.ok(
    !markup.includes('tables.allFloors'),
    'omits floor filter tabs when only one floor exists',
  );

  const emptyMarkup = ReactDOMServer.renderToStaticMarkup(
    React.createElement(MoveTableModal, {
      sourceTable: source,
      tables: [source],
      onClose: () => undefined,
      onSuccess: () => undefined,
    }),
  );
  assert.ok(
    emptyMarkup.includes('tables.noTablesYet'),
    'renders empty state when no destination tables available',
  );

  console.log('  ✓ MoveTableModal filtering and edge cases render correctly');
}

function testServerStandaloneMoveTableSafeguards() {
  const source = mockTable('tbl-1', 'Table 1', 'occupied', 'Ground', 4, {
    id: 101,
    order_number: '001',
    total: 128.4,
  });
  const candidates = [source, mockTable('tbl-2', 'Table 2', 'available', 'Ground', 2)];

  const customMarkup = ReactDOMServer.renderToStaticMarkup(
    React.createElement(MoveTableModal, {
      sourceTable: source,
      tables: candidates,
      apiClient: {
        defaults: { baseURL: 'http://127.0.0.1:3003' },
        get: async () => ({ data: { tables: candidates } }),
        post: async () => ({ data: {} }),
      } as any,
      formatPrice: (amount: number) => `THB ${amount.toFixed(2)}`,
      onClose: () => undefined,
      onSuccess: () => undefined,
    }),
  );
  assert.ok(
    customMarkup.includes('THB 128.40'),
    'MoveTableModal uses caller-supplied formatPrice when provided',
  );

  console.log('  ✓ MoveTableModal custom formatPrice and apiClient rendering verified');
}

function testTablePickerTreatsOpenOrderAsOccupied() {
  const { posTableStatus } = TablePickerModalModule;
  const TablePickerModal = TablePickerModalModule.default;
  const openOrder = { id: 7, order_number: 'ORD-OPEN-7' };
  const freedWithOrder = {
    ...mockTable('tbl-freed', 'T9', 'available'),
    current_order: openOrder,
  };
  assert.equal(
    posTableStatus(freedWithOrder),
    'occupied',
    'a free-marked table with an open order is occupied',
  );
  assert.equal(
    posTableStatus({ ...mockTable('tbl-res', 'T8', 'reserved'), activeOrder: openOrder }),
    'occupied',
    'a reserved-marked table with an open order is occupied',
  );
  assert.equal(
    posTableStatus(mockTable('tbl-free', 'T7', 'available')),
    'available',
    'a free table stays available',
  );
  assert.equal(
    posTableStatus({ ...mockTable('tbl-clean', 'T6', 'cleaning'), current_order: openOrder }),
    'occupied',
    'a cleaning-marked table with an open order is occupied, so its checkout stays reachable',
  );
  assert.equal(
    posTableStatus(mockTable('tbl-clean-empty', 'T5', 'cleaning')),
    'cleaning',
    'a cleaning table with no order stays cleaning',
  );

  const selected: string[] = [];
  const element = TablePickerModal({
    tables: [freedWithOrder],
    selectedTableId: null,
    onSelectAvailable: () => selected.push('available'),
    onSelectOccupied: () => selected.push('occupied'),
    onSelectHeld: () => selected.push('held'),
    onPlaceOrder: () => undefined,
    onHoldTable: () => undefined,
    onClose: () => undefined,
  });
  const markup = ReactDOMServer.renderToStaticMarkup(element);
  assert.ok(markup.includes('pos.tableOccupied'), 'the picker badges the table as occupied');
  assert.ok(markup.includes('#ORD-OPEN-7'), 'the picker shows the open order number');

  const findButton = (node: any): any => {
    if (!node || typeof node !== 'object') return null;
    if (node.type === 'button' && node.key === 'tbl-freed') return node;
    const children = node.props?.children;
    for (const child of Array.isArray(children) ? children.flat(Infinity) : [children]) {
      const found = findButton(child);
      if (found) return found;
    }
    return null;
  };
  findButton(element).props.onClick();
  assert.deepEqual(selected, ['occupied'], 'tapping the table opens its existing order');

  console.log('  ✓ TablePickerModal treats a table with an open order as occupied');
}

function testTableFloorViewOccupiedPrecedenceAndFloorplanScale() {
  const TableFloorView = TableFloorViewModule.default;
  const occupiedWithHeld = {
    ...mockTable('tbl-both', 'T1', 'occupied', 'Main', 4, {
      id: 21,
      order_number: 'ORD-21',
      total: 42.5,
    }),
    position_x: 25,
    position_y: 40,
  };
  const heldOnly = {
    ...mockTable('tbl-held', 'T2', 'available', 'Main', 4),
    position_x: 65,
    position_y: 40,
  };
  heldTableIds.clear();
  heldTableIds.add('tbl-both');
  heldTableIds.add('tbl-held');

  try {
    const gridMarkup = ReactDOMServer.renderToStaticMarkup(
      React.createElement(TableFloorView, {
        tables: [occupiedWithHeld, heldOnly],
        unsentItemCount: 0,
        unsentTableName: null,
        onSelectFree: () => undefined,
        onSelectOccupied: () => undefined,
        onSelectHeld: () => undefined,
        onStartTakeaway: () => undefined,
        onStartDelivery: () => undefined,
        onStartOnline: () => undefined,
        onContinueOrder: () => undefined,
        layout: 'grid',
      }),
    );

    assert.ok(
      gridMarkup.includes('aria-label="T1 — tables.statusOccupied"'),
      'table with both open order and local held draft renders as occupied',
    );
    assert.ok(
      gridMarkup.includes('$42.50'),
      'occupied table with local held draft still displays its open order total',
    );
    assert.ok(
      gridMarkup.includes('aria-label="T2 — tables.statusHeld"'),
      'table with only a local held draft renders as held',
    );

    const floorplanMarkup = ReactDOMServer.renderToStaticMarkup(
      React.createElement(TableFloorView, {
        tables: [occupiedWithHeld, heldOnly],
        unsentItemCount: 0,
        unsentTableName: null,
        onSelectFree: () => undefined,
        onSelectOccupied: () => undefined,
        onSelectHeld: () => undefined,
        onStartTakeaway: () => undefined,
        onStartDelivery: () => undefined,
        onStartOnline: () => undefined,
        onContinueOrder: () => undefined,
        layout: 'floorplan',
      }),
    );

    assert.ok(
      floorplanMarkup.includes('width:1000px'),
      'floorplan layout renders placed tables in the 1000-unit virtual coordinate space',
    );
    assert.ok(
      floorplanMarkup.includes('width:96px;height:96px'),
      'placed 4-seat table uses base 1x geometry inside the scaled virtual canvas instead of fixed 1.3x',
    );
    assert.ok(
      !floorplanMarkup.includes('width:124.8px'),
      'placed tables no longer use the fixed 1.3 scale',
    );
  } finally {
    heldTableIds.clear();
  }

  console.log(
    '  ✓ TableFloorView prioritizes occupied over held and scales placed tables via virtual canvas',
  );
}

async function main() {
  console.log('Table Move UI tests');
  try {
    testMoveTableModalRendering();
    testMoveTableModalFilteringAndEdgeCases();
    testMoveItemsToggle();
    testServerStandaloneMoveTableSafeguards();
    testTablePickerTreatsOpenOrderAsOccupied();
    testTableFloorViewOccupiedPrecedenceAndFloorplanScale();
  } finally {
    moduleApi._load = originalLoad;
    moduleApi._resolveFilename = originalResolveFilename;
  }
  console.log('All Table Move UI tests passed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
