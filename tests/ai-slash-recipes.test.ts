import { strict as assert } from 'node:assert';
import { resolve } from 'node:path';
import type { AiProposalChange, AiToolId } from '../shared/ai';
import type { PermissionId } from '../shared/permissions';
import type { ReceiptLanguagePolicy } from '../shared/print/types';
import type { Tenant } from '../frontend/src/lib/types';

const ROOT = process.cwd();
const FRONTEND_SRC = resolve(ROOT, 'frontend/src');

const Module = require('node:module') as {
  createRequire: (filename: string) => NodeRequire;
  _resolveFilename: (...args: unknown[]) => string;
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
};

const frontendRequire = Module.createRequire(resolve(ROOT, 'frontend/package.json'));
const originalResolveFilename = Module._resolveFilename;
const originalLoad = Module._load;

const reactPath = frontendRequire.resolve('react');
const reactJsxRuntimePath = frontendRequire.resolve('react/jsx-runtime');
const reactDomPath = frontendRequire.resolve('react-dom');
const reactDomClientPath = frontendRequire.resolve('react-dom/client');
const lucideReactPath = frontendRequire.resolve('lucide-react');
const clsxPath = frontendRequire.resolve('clsx');
const tailwindMergePath = frontendRequire.resolve('tailwind-merge');

const enMessages = require(resolve(FRONTEND_SRC, 'lib/i18n/messages/en.json')) as Record<
  string,
  Record<string, string>
>;

let mockPathname = '/products';
let mockLocale = 'en';
let mockTenant: Tenant | null = null;
let mockBillLanguagePolicy: ReceiptLanguagePolicy = {
  primary: { mode: 'inherit' },
  additional: [],
};
const postedChatPayloads: Array<Record<string, unknown>> = [];
let mockProposalsResponse: { proposals: unknown[]; batches: unknown[] } = {
  proposals: [],
  batches: [],
};
let mockChatReply: Record<string, unknown> = {
  conversationId: 'conv-1',
  message: 'Demo assistant response.',
};

Module._resolveFilename = function (
  request: string,
  parent: unknown,
  isMain: boolean,
  options?: unknown,
) {
  let resolvedRequest = request;
  if (request === 'react') resolvedRequest = reactPath;
  else if (request === 'react/jsx-runtime') resolvedRequest = reactJsxRuntimePath;
  else if (request === 'react-dom') resolvedRequest = reactDomPath;
  else if (request === 'react-dom/client') resolvedRequest = reactDomClientPath;
  else if (request === 'lucide-react') resolvedRequest = lucideReactPath;
  else if (request === 'clsx') resolvedRequest = clsxPath;
  else if (request === 'tailwind-merge') resolvedRequest = tailwindMergePath;
  else if (request.startsWith('@/')) resolvedRequest = resolve(FRONTEND_SRC, request.slice(2));
  else if (request.startsWith('@print/')) {
    resolvedRequest = resolve(ROOT, 'shared/print', request.slice('@print/'.length));
  } else if (request.startsWith('@shared/')) {
    resolvedRequest = resolve(ROOT, 'shared', request.slice('@shared/'.length));
  }
  return originalResolveFilename.call(this, resolvedRequest, parent, isMain, options);
};

Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'next/navigation') {
    return { usePathname: () => mockPathname, useRouter: () => ({ push: () => undefined }) };
  }
  if (request === 'use-intl') {
    return {
      useLocale: () => mockLocale,
      useTranslations: (ns: string) => (key: string, values?: Record<string, unknown>) => {
        let text = enMessages[ns]?.[key] ?? `${ns}.${key}`;
        if (values) {
          for (const [k, v] of Object.entries(values)) {
            text = text.replaceAll(`{${k}}`, String(v));
          }
        }
        return text;
      },
    };
  }
  if (request === 'react-hot-toast') {
    const toast = Object.assign(() => {}, { success: () => {}, error: () => {} });
    return { __esModule: true, default: toast };
  }
  if (request === '@/store/auth') {
    return {
      useAuthStore: (selector: (state: { currentTenant: Tenant | null }) => unknown) =>
        selector({ currentTenant: mockTenant }),
    };
  }
  if (request === '@/store/pos-settings') {
    return {
      usePosSettingsStore: (
        selector: (state: { billLanguagePolicy: ReceiptLanguagePolicy }) => unknown,
      ) => selector({ billLanguagePolicy: mockBillLanguagePolicy }),
    };
  }
  if (request === '@/lib/api') {
    return {
      __esModule: true,
      default: {
        get: async (url: string) => {
          if (url === '/ai/status') return { data: { capabilities: { audioInput: false } } };
          if (url === '/ai/proposals') return { data: mockProposalsResponse };
          if (url === '/ai/history') return { data: { conversations: [] } };
          return { data: {} };
        },
        post: async (url: string, body?: Record<string, unknown>) => {
          if (url === '/ai/chat') {
            postedChatPayloads.push(body ?? {});
            return { data: mockChatReply };
          }
          return { data: { ok: true } };
        },
        delete: async () => ({ data: { ok: true } }),
      },
    };
  }
  if (request === '@/lib/ai-stream-client') {
    return {
      streamAiChat: async (
        body: Record<string, unknown>,
        _signal: AbortSignal,
        onEvent: (event: unknown) => void,
      ) => {
        postedChatPayloads.push(body);
        onEvent({ type: 'done', done: mockChatReply });
      },
    };
  }
  if (request === '@/lib/tour/engine') {
    return { startTour: () => {} };
  }
  if (request === '@/lib/tour/tours') {
    return { tourForRoute: () => null, FULL_TOUR_ID: 'full' };
  }
  if (request === '@/components/ui/button') {
    const React = require(reactPath);
    return {
      Button: ({ children, ...props }: Record<string, unknown>) =>
        React.createElement('button', props, children),
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

function makeTenant(
  permissions: readonly PermissionId[],
  role: Tenant['role'] = 'manager',
  extra: Partial<Tenant> = {},
): Tenant {
  return {
    id: 1,
    business_name: 'Test Cafe',
    slug: 'test-cafe',
    database_name: 'test.db',
    business_type: 'restaurant',
    country: 'US',
    currency: 'USD',
    timezone: 'UTC',
    plan: 'oss',
    status: 'active',
    role,
    permission_ids: [...permissions],
    ...extra,
  };
}

function makeChange(tool: AiToolId, overrides: Partial<AiProposalChange> = {}): AiProposalChange {
  return {
    id: 'chg-1',
    tool,
    entityType: tool === 'settings.text.propose' ? 'setting' : 'product',
    entityId: tool === 'settings.text.propose' ? 'receipt_footer' : 'prod-1',
    entityName: tool === 'settings.text.propose' ? undefined : 'Cappuccino',
    field: tool === 'settings.text.propose' ? 'receipt_footer' : 'description',
    before: 'Old copy',
    after: 'Freshly brewed espresso with steamed milk.',
    expectedUpdatedAt: null,
    ...overrides,
  };
}

// Minimal DOM supporting React 19 createRoot, bubbling events, and keyboard interactions.
function createTestDom() {
  type Listener = (event: any) => void;
  const makeNode = (
    nodeType: number,
    tagName = '',
    namespaceURI = 'http://www.w3.org/1999/xhtml',
  ) => {
    const listeners = new Map<string, Set<Listener>>();
    let internalValue = '';
    const node: any = {
      nodeType,
      tagName: tagName.toUpperCase(),
      nodeName: tagName.toUpperCase(),
      namespaceURI,
      parentNode: null,
      childNodes: [] as any[],
      attributes: new Map<string, string>(),
      style: {},
      disabled: false,
      readOnly: false,
      defaultValue: '',
      type: '',
      className: '',
      checked: false,
      ownerDocument: null as any,
      get value() {
        return internalValue;
      },
      set value(next: string) {
        internalValue = String(next ?? '');
      },
      get firstChild() {
        return this.childNodes[0] ?? null;
      },
      get lastChild() {
        return this.childNodes[this.childNodes.length - 1] ?? null;
      },
      get nextSibling() {
        if (!this.parentNode) return null;
        const idx = this.parentNode.childNodes.indexOf(this);
        return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
      },
      get previousSibling() {
        if (!this.parentNode) return null;
        const idx = this.parentNode.childNodes.indexOf(this);
        return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null;
      },
      get textContent(): string {
        if (this.nodeType === 3) return this.nodeValue ?? '';
        return this.childNodes.map((child: any) => child.textContent).join('');
      },
      set textContent(next: string) {
        while (this.childNodes.length > 0) {
          this.removeChild(this.childNodes[this.childNodes.length - 1]);
        }
        if (next) {
          this.appendChild(this.ownerDocument.createTextNode(String(next)));
        }
      },
      setAttribute(k: string, v: string) {
        this.attributes.set(k, String(v));
        if (k === 'disabled') this.disabled = true;
        if (k === 'readonly') this.readOnly = true;
        if (k === 'type') this.type = String(v);
        if (k === 'value') internalValue = String(v);
      },
      removeAttribute(k: string) {
        this.attributes.delete(k);
        if (k === 'disabled') this.disabled = false;
        if (k === 'readonly') this.readOnly = false;
      },
      getAttribute(k: string) {
        return this.attributes.get(k) ?? null;
      },
      appendChild(child: any) {
        return this.insertBefore(child, null);
      },
      insertBefore(child: any, before: any) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
        const idx = before ? this.childNodes.indexOf(before) : -1;
        if (idx >= 0) this.childNodes.splice(idx, 0, child);
        else this.childNodes.push(child);
        return child;
      },
      removeChild(child: any) {
        const idx = this.childNodes.indexOf(child);
        if (idx >= 0) this.childNodes.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      addEventListener(type: string, listener: Listener) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(listener);
      },
      removeEventListener(type: string, listener: Listener) {
        listeners.get(type)?.delete(listener);
      },
      dispatchEvent(event: any) {
        const evt = {
          bubbles: true,
          cancelable: true,
          defaultPrevented: false,
          preventDefault() {
            this.defaultPrevented = true;
          },
          stopPropagation() {
            this._stopped = true;
          },
          ...event,
          target: event.target ?? this,
        };
        let current: any = this;
        while (current && !evt._stopped) {
          evt.currentTarget = current;
          const set = current._listeners?.get(evt.type);
          if (set) {
            for (const fn of [...set]) fn(evt);
          }
          if (!evt.bubbles) break;
          current = current.parentNode;
        }
        return !evt.defaultPrevented;
      },
      focus() {
        if (this.ownerDocument) {
          this.ownerDocument.activeElement = this;
        }
      },
      setSelectionRange() {},
      scrollIntoView() {},
      _listeners: listeners,
    };
    return node;
  };

  const docListeners = new Map<string, Set<Listener>>();
  const winListeners = new Map<string, Set<Listener>>();

  const doc: any = {
    nodeType: 9,
    activeElement: null,
    oninput: null,
    onchange: null,
    HTMLIFrameElement: function HTMLIFrameElement() {},
    addEventListener(type: string, listener: Listener) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: Listener) {
      docListeners.get(type)?.delete(listener);
    },
    _listeners: docListeners,
    createElement(tag: string) {
      const el = makeNode(1, tag);
      el.ownerDocument = doc;
      return el;
    },
    createElementNS(ns: string, tag: string) {
      const el = makeNode(1, tag, ns);
      el.ownerDocument = doc;
      return el;
    },
    createTextNode(text: string) {
      const tn = makeNode(3);
      tn.nodeValue = String(text);
      tn.data = String(text);
      tn.ownerDocument = doc;
      return tn;
    },
    _listeners: docListeners,
  };

  const win: any = {
    document: doc,
    HTMLIFrameElement: doc.HTMLIFrameElement,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    addEventListener(type: string, listener: Listener) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: Listener) {
      winListeners.get(type)?.delete(listener);
    },
    dispatchEvent(event: any) {
      const set = winListeners.get(event.type);
      if (set) {
        for (const fn of [...set]) fn(event);
      }
      return !event.defaultPrevented;
    },
    _listeners: winListeners,
  };

  doc.defaultView = win;
  doc.document = doc;
  doc.parentNode = win;
  doc.documentElement = doc.createElement('html');
  doc.body = doc.createElement('body');
  doc.documentElement.appendChild(doc.body);
  doc.documentElement.ownerDocument = doc;
  doc.body.ownerDocument = doc;
  doc.documentElement.parentNode = doc;

  const container = doc.createElement('div');
  doc.body.appendChild(container);
  return { win, doc, container };
}

function findNodes(root: any, predicate: (node: any) => boolean): any[] {
  const matches: any[] = [];
  const visit = (node: any) => {
    if (!node) return;
    if (predicate(node)) matches.push(node);
    for (const child of node.childNodes ?? []) visit(child);
  };
  visit(root);
  return matches;
}

function findByTestId(root: any, testId: string): any | null {
  return findNodes(root, (n) => n.getAttribute?.('data-testid') === testId)[0] ?? null;
}

function setReactTextareaValue(textarea: any, nextValue: string) {
  const valueProp = Object.getOwnPropertyDescriptor(textarea, 'value');
  if (valueProp?.set) {
    valueProp.set.call(textarea, nextValue);
  } else {
    textarea.value = nextValue;
  }
  const reactPropsKey = Object.keys(textarea).find((k) => k.startsWith('__reactProps$'));
  if (reactPropsKey && typeof textarea[reactPropsKey]?.onChange === 'function') {
    textarea[reactPropsKey].onChange({ target: textarea, currentTarget: textarea });
  } else {
    textarea.dispatchEvent({ type: 'input', target: textarea });
  }
}

function pressKey(node: any, key: string, extra: Record<string, unknown> = {}) {
  let defaultPrevented = false;
  const synthetic = {
    type: 'keydown',
    key,
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    ...extra,
    get defaultPrevented() {
      return defaultPrevented;
    },
    preventDefault() {
      defaultPrevented = true;
    },
    stopPropagation() {},
  };
  const reactPropsKey = Object.keys(node).find((k) => k.startsWith('__reactProps$'));
  if (reactPropsKey && typeof node[reactPropsKey]?.onKeyDown === 'function') {
    node[reactPropsKey].onKeyDown(synthetic);
  }
  // The shared Escape layer stack listens on document, ahead of window listeners.
  for (const fn of [...(node.ownerDocument?._listeners?.get('keydown') ?? [])]) fn(synthetic);
  // Propagate to window keydown listeners (mirroring browser Escape handling).
  const win = node.ownerDocument?.defaultView;
  if (win) {
    win.dispatchEvent(synthetic);
  }
  return synthetic;
}

function clickNode(node: any) {
  const reactPropsKey = Object.keys(node).find((k) => k.startsWith('__reactProps$'));
  if (reactPropsKey && typeof node[reactPropsKey]?.onClick === 'function') {
    node[reactPropsKey].onClick({
      type: 'click',
      preventDefault() {},
      stopPropagation() {},
      target: node,
      currentTarget: node,
    });
  } else {
    node.dispatchEvent({ type: 'click', target: node });
  }
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

async function runPureLogicTests() {
  const {
    AI_MESSAGE_MAX_CHARS,
    AI_SLASH_RECIPES,
    applyStarterChipToDraft,
    expandSlashCommandInput,
    extractSlashQuery,
    formatRecipeUserPrompt,
    getKnownPromptPrefixes,
    getPermittedRecipes,
    getProposalDiscernmentChecks,
    getRouteStarterChips,
    isConsequentialProposal,
    matchSlashRecipes,
    normalizeAiRoute,
  } = require(
    resolve(FRONTEND_SRC, 'components/ai/recipes.ts'),
  ) as typeof import('../frontend/src/components/ai/recipes');

  assert.strictEqual(AI_SLASH_RECIPES.length, 5, 'Should expose 5 curated slash recipes');

  const fullTenant = makeTenant(
    ['ai.use', 'catalog.manage', 'catalog.view', 'settings.manage', 'reports.view'],
    'owner',
  );
  assert.deepStrictEqual(
    getPermittedRecipes(fullTenant).map((r) => r.command),
    [
      '/describe-items',
      '/check-menu-gaps',
      '/draft-receipt-footer',
      '/summarize-sales',
      '/audit-allergens',
    ],
    'Owner with all permissions sees all 5 recipes',
  );

  const catalogOnlyTenant = makeTenant(['ai.use', 'catalog.manage', 'catalog.view']);
  assert.deepStrictEqual(
    getPermittedRecipes(catalogOnlyTenant).map((r) => r.command),
    ['/describe-items', '/check-menu-gaps', '/audit-allergens'],
    'Catalog-only user excludes receipt footer and sales summary recipes',
  );

  const readOnlyCatalogTenant = makeTenant(['ai.use', 'catalog.view']);
  assert.deepStrictEqual(
    getPermittedRecipes(readOnlyCatalogTenant).map((r) => r.command),
    ['/audit-allergens'],
    'User with only catalog.view + ai.use sees only /audit-allergens',
  );

  const settingsOnlyTenant = makeTenant(['ai.use', 'settings.manage']);
  assert.deepStrictEqual(
    getPermittedRecipes(settingsOnlyTenant).map((r) => r.command),
    ['/draft-receipt-footer'],
    'User with only settings.manage + ai.use sees only /draft-receipt-footer',
  );

  const reportsOnlyTenant = makeTenant(['ai.use', 'reports.view']);
  assert.deepStrictEqual(
    getPermittedRecipes(reportsOnlyTenant).map((r) => r.command),
    ['/summarize-sales'],
    'User with only reports.view + ai.use sees only /summarize-sales',
  );

  const noAiUseTenant = makeTenant([
    'catalog.manage',
    'catalog.view',
    'settings.manage',
    'reports.view',
  ]);
  assert.deepStrictEqual(
    getPermittedRecipes(noAiUseTenant),
    [],
    'User without ai.use sees zero recipes even with entity permissions',
  );
  assert.deepStrictEqual(getPermittedRecipes(null), [], 'Null tenant sees zero recipes');
  assert.deepStrictEqual(getPermittedRecipes(undefined), [], 'Undefined tenant sees zero recipes');

  const roleOnlyCashier: Tenant = makeTenant([], 'cashier');
  delete roleOnlyCashier.permission_ids;
  assert.deepStrictEqual(
    getPermittedRecipes(roleOnlyCashier),
    [],
    'Default cashier role (without ai.use) sees zero recipes',
  );

  assert.strictEqual(extractSlashQuery('/'), '');
  assert.strictEqual(extractSlashQuery('/Desc'), 'desc');
  assert.strictEqual(extractSlashQuery('/describe-items extra'), null);
  assert.strictEqual(extractSlashQuery('hello /describe-items'), null);
  assert.strictEqual(extractSlashQuery('/desc\nline2'), null);
  assert.strictEqual(extractSlashQuery(''), null);

  const allRecipes = getPermittedRecipes(fullTenant);
  assert.strictEqual(matchSlashRecipes(allRecipes, '/').length, 5);
  assert.deepStrictEqual(
    matchSlashRecipes(allRecipes, '/desc').map((r) => r.id),
    ['describe-items'],
  );
  assert.deepStrictEqual(
    matchSlashRecipes(allRecipes, '/allergen').map((r) => r.id),
    ['audit-allergens'],
  );
  assert.deepStrictEqual(
    matchSlashRecipes(allRecipes, '/receipt').map((r) => r.id),
    ['draft-receipt-footer'],
  );
  assert.deepStrictEqual(
    matchSlashRecipes(allRecipes, '/header'),
    [],
    'Unsupported receipt header keyword must not match /draft-receipt-footer',
  );
  assert.deepStrictEqual(
    matchSlashRecipes(allRecipes, '/revenue').map((r) => r.id),
    ['summarize-sales'],
  );
  assert.deepStrictEqual(matchSlashRecipes(allRecipes, '/nonexistent-xyz'), []);
  assert.deepStrictEqual(
    matchSlashRecipes(allRecipes, '/describe-items coffee'),
    [],
    'Space after command closes autocomplete suggestions',
  );

  // Localized search callback works
  assert.deepStrictEqual(
    matchSlashRecipes(allRecipes, '/resumir', (r) =>
      r.id === 'summarize-sales' ? 'Resumir ventas' : '',
    ).map((r) => r.id),
    ['summarize-sales'],
  );

  const describeRecipe = allRecipes.find((r) => r.id === 'describe-items')!;
  const formatted = formatRecipeUserPrompt(describeRecipe);
  assert.ok(formatted.startsWith('[Recipe: /describe-items]'));
  assert.strictEqual(
    expandSlashCommandInput('/describe-items', allRecipes),
    formatted,
    'Exact slash command expands deterministically to structured user-turn prompt',
  );
  assert.strictEqual(
    expandSlashCommandInput('/describe-items focus on hot drinks', allRecipes),
    `${formatted}\n\nAdditional context: focus on hot drinks`,
    'Trailing context appends cleanly to structured user-turn prompt',
  );
  assert.strictEqual(
    expandSlashCommandInput('/draft-receipt-footer', getPermittedRecipes(catalogOnlyTenant)),
    '/draft-receipt-footer',
    'Unpermitted slash command is not expanded',
  );
  const receiptFooterPrompt = expandSlashCommandInput('/draft-receipt-footer', allRecipes);
  assert.ok(
    receiptFooterPrompt.startsWith('[Recipe: /draft-receipt-footer]') &&
      receiptFooterPrompt.includes('receipt footer copy'),
    '/draft-receipt-footer emits receipt footer guidance',
  );
  assert.strictEqual(
    /\bheader\b/i.test(receiptFooterPrompt),
    false,
    '/draft-receipt-footer prompt must not request unsupported receipt header copy',
  );
  assert.strictEqual(
    expandSlashCommandInput('  plain question  ', allRecipes),
    'plain question',
    'Plain text prompt passes through trimmed',
  );

  assert.strictEqual(normalizeAiRoute('/products'), 'products');
  assert.strictEqual(normalizeAiRoute('/products/'), 'products');
  assert.strictEqual(normalizeAiRoute('/products/123'), 'products');
  assert.strictEqual(normalizeAiRoute('/orders'), 'orders');
  assert.strictEqual(normalizeAiRoute('/dashboard/'), 'dashboard');
  assert.strictEqual(normalizeAiRoute('/settings'), 'settings');
  assert.strictEqual(normalizeAiRoute('/pos'), 'pos');
  assert.strictEqual(normalizeAiRoute('/customers'), 'customers');
  assert.strictEqual(normalizeAiRoute('/tables'), 'default');
  assert.strictEqual(normalizeAiRoute(null), 'default');

  const ownerAllPerms = makeTenant(
    [
      'ai.use',
      'catalog.manage',
      'catalog.view',
      'orders.read',
      'reports.view',
      'settings.manage',
      'pos.use',
      'customers.view',
    ],
    'owner',
  );

  const productChips = getRouteStarterChips('/products', ownerAllPerms);
  const orderChips = getRouteStarterChips('/orders', ownerAllPerms);
  const dashboardChips = getRouteStarterChips('/dashboard', ownerAllPerms);
  const settingsChips = getRouteStarterChips('/settings', ownerAllPerms);
  const posChips = getRouteStarterChips('/pos', ownerAllPerms);
  const customerChips = getRouteStarterChips('/customers', ownerAllPerms);
  const fallbackChips = getRouteStarterChips('/tables', ownerAllPerms);

  for (const [label, chips] of [
    ['/products', productChips],
    ['/orders', orderChips],
    ['/dashboard', dashboardChips],
    ['/settings', settingsChips],
    ['/pos', posChips],
    ['/customers', customerChips],
    ['fallback', fallbackChips],
  ] as const) {
    assert.ok(
      chips.length >= 2 && chips.length <= 3,
      `${label} should expose 2-3 starter chips (got ${chips.length})`,
    );
  }

  assert.deepStrictEqual(
    productChips.map((c) => c.id),
    ['recipe:describe-items', 'recipe:check-menu-gaps', 'recipe:audit-allergens'],
  );
  assert.deepStrictEqual(
    orderChips.map((c) => c.id),
    ['recipe:summarize-sales', 'orders:review-order-notes', 'orders:draft-delay-update'],
  );
  assert.deepStrictEqual(
    settingsChips.map((c) => c.id),
    ['recipe:draft-receipt-footer', 'settings:qr-card-copy', 'recipe:audit-allergens'],
  );
  assert.notDeepStrictEqual(
    productChips.map((c) => c.id),
    orderChips.map((c) => c.id),
    'Route starter chips differ between /products and /orders',
  );

  // Route starter permission filtering + fallback
  const settingsNoManage = getRouteStarterChips(
    '/settings',
    makeTenant(['ai.use', 'catalog.view']),
  );
  assert.deepStrictEqual(
    settingsNoManage.map((c) => c.id),
    ['recipe:audit-allergens'],
    '/settings without settings.manage filters out settings-mutating chips',
  );

  const ordersFallback = getRouteStarterChips('/orders', makeTenant(['ai.use', 'catalog.view']));
  assert.deepStrictEqual(
    ordersFallback.map((c) => c.id),
    ['recipe:audit-allergens'],
    'Route with zero permitted route-specific chips falls back to permitted defaults',
  );

  assert.deepStrictEqual(
    getRouteStarterChips('/products', noAiUseTenant),
    [],
    'User without ai.use receives zero starter chips',
  );

  for (const tool of [
    'catalog.describe',
    'catalog.propose',
    'menu.import.propose',
    'images.propose',
    'inventory.propose',
    'setup.propose',
    'settings.text.propose',
  ] as const) {
    assert.strictEqual(
      isConsequentialProposal([makeChange(tool)]),
      true,
      `${tool} proposal should trigger discernment cue`,
    );
  }
  for (const tool of ['reports.read', 'marketing.draft', 'audit.filter'] as const) {
    assert.strictEqual(
      isConsequentialProposal([makeChange(tool)]),
      false,
      `${tool} non-mutating tool should not trigger discernment cue`,
    );
  }
  assert.strictEqual(
    isConsequentialProposal([]),
    false,
    'Empty proposal changes should return false',
  );

  // Field-aware proposal discernment checks
  assert.deepStrictEqual(
    getProposalDiscernmentChecks([makeChange('images.propose', { field: 'image_url' })]),
    ['discernmentCheckImage'],
    'Image-only proposal renders image accuracy check instead of price/copy checks',
  );
  assert.deepStrictEqual(getProposalDiscernmentChecks([makeChange('catalog.describe')]), [
    'discernmentCheckPrices',
    'discernmentCheckAllergens',
    'discernmentCheckCopy',
  ]);
  assert.deepStrictEqual(
    getProposalDiscernmentChecks([
      makeChange('catalog.describe'),
      makeChange('images.propose', { id: 'chg-2', field: 'image_url' }),
    ]),
    [
      'discernmentCheckPrices',
      'discernmentCheckAllergens',
      'discernmentCheckCopy',
      'discernmentCheckImage',
    ],
    'Mixed catalog + image proposal includes both catalog/copy and image checks',
  );
  assert.deepStrictEqual(getProposalDiscernmentChecks([makeChange('reports.read')]), []);

  // Receipt-footer language resolution across bill_language_policy, UI locale, and unknown fallback
  const footerRecipe = allRecipes.find((r) => r.id === 'draft-receipt-footer')!;
  const jaFixedTenant = makeTenant(['ai.use', 'settings.manage'], 'owner', {
    bill_language_policy: JSON.stringify({
      primary: { mode: 'fixed', language: 'ja' },
      additional: [],
    }),
  });
  const jaFooterPrompt = formatRecipeUserPrompt(footerRecipe, undefined, {
    tenant: jaFixedTenant,
    uiLocale: 'en',
  });
  assert.ok(
    jaFooterPrompt.includes('日本語 (ja)'),
    'Receipt footer recipe should use bill_language_policy fixed language over UI locale',
  );

  const bilingualTenant = makeTenant(['ai.use', 'settings.manage'], 'owner', {
    bill_language_policy: JSON.stringify({
      primary: { mode: 'fixed', language: 'ar' },
      additional: ['en'],
    }),
  });
  const bilingualFooterPrompt = expandSlashCommandInput('/draft-receipt-footer', allRecipes, {
    tenant: bilingualTenant,
    uiLocale: 'en',
  });
  assert.ok(
    bilingualFooterPrompt.includes('العربية (ar) + English (en)'),
    'Bilingual receipt policy should include both configured receipt languages',
  );

  const fallbackLocalePrompt = formatRecipeUserPrompt(footerRecipe, undefined, { uiLocale: 'es' });
  assert.ok(
    fallbackLocalePrompt.includes('Español (es)'),
    'Receipt footer recipe falls back to UI locale when no bill policy is set',
  );

  // BCP-47 tags from useLocale() must override stale login-time tenant.language
  const staleEnglishTenant = makeTenant(['ai.use', 'settings.manage'], 'owner', {
    language: 'en',
  });
  for (const [bcp47, expected] of [
    ['ja-JP', '日本語 (ja)'],
    ['zh-TW', '繁體中文 (zh-tw)'],
    ['ar-SA', 'العربية (ar)'],
  ] as const) {
    const prompt = formatRecipeUserPrompt(footerRecipe, undefined, {
      tenant: staleEnglishTenant,
      uiLocale: bcp47,
    });
    assert.ok(
      prompt.includes(expected),
      `BCP-47 uiLocale ${bcp47} should resolve ${expected} instead of stale tenant.language`,
    );
  }

  // Inherit + bilingual live billLanguagePolicy with BCP-47 uiLocale resolves both languages
  const inheritBilingualPolicy: ReceiptLanguagePolicy = {
    primary: { mode: 'inherit' },
    additional: ['en'],
  };
  const liveInheritBilingual = formatRecipeUserPrompt(footerRecipe, undefined, {
    tenant: staleEnglishTenant,
    uiLocale: 'ja-JP',
    billLanguagePolicy: inheritBilingualPolicy,
  });
  assert.ok(
    liveInheritBilingual.includes('日本語 (ja) + English (en)'),
    'Inherit + bilingual policy should combine normalized BCP-47 UI locale and additional language',
  );

  // Live billLanguagePolicy from settings store overrides stale login-time tenant.bill_language_policy
  const liveFrPolicy: ReceiptLanguagePolicy = {
    primary: { mode: 'fixed', language: 'fr' },
    additional: [],
  };
  const liveOverridePrompt = formatRecipeUserPrompt(footerRecipe, undefined, {
    tenant: jaFixedTenant,
    uiLocale: 'en',
    billLanguagePolicy: liveFrPolicy,
  });
  assert.ok(
    liveOverridePrompt.includes('Français (fr)') && !liveOverridePrompt.includes('日本語'),
    'Live billLanguagePolicy must override stale tenant.bill_language_policy',
  );

  const unknownLocalePrompt = formatRecipeUserPrompt(footerRecipe);
  assert.ok(
    unknownLocalePrompt.includes('Ask which receipt language to use'),
    'Receipt footer recipe asks for target language when none can be inferred',
  );

  const settingsJaChips = getRouteStarterChips('/settings', jaFixedTenant, 'en');
  const settingsFooterChip = settingsJaChips.find((c) => c.id === 'recipe:draft-receipt-footer')!;
  assert.ok(
    settingsFooterChip.prompt.includes('日本語 (ja)'),
    'Starter chip for /draft-receipt-footer shares receipt language guidance',
  );

  const settingsLiveChips = getRouteStarterChips('/settings', jaFixedTenant, 'en', liveFrPolicy);
  const settingsLiveFooterChip = settingsLiveChips.find(
    (c) => c.id === 'recipe:draft-receipt-footer',
  )!;
  assert.ok(
    settingsLiveFooterChip.prompt.includes('Français (fr)'),
    'Starter chip respects live billLanguagePolicy override',
  );

  // Swapping starter chips preserves custom user context without double-nesting recipe prompts
  const knownPrefixes = getKnownPromptPrefixes({ tenant: ownerAllPerms, uiLocale: 'en' });
  const productsDescribe = getRouteStarterChips('/products', ownerAllPerms, 'en')[0].prompt;
  const productsGaps = getRouteStarterChips('/products', ownerAllPerms, 'en')[1].prompt;
  const ordersNotes = getRouteStarterChips('/orders', ownerAllPerms, 'en')[1].prompt;

  assert.strictEqual(
    applyStarterChipToDraft(productsGaps, productsDescribe, knownPrefixes),
    productsGaps,
    'Switching between starter chips replaces prior starter prompt cleanly',
  );
  const withDraft = applyStarterChipToDraft(
    productsDescribe,
    'Focus on iced drinks',
    knownPrefixes,
  );
  assert.strictEqual(
    withDraft,
    `${productsDescribe}\n\nAdditional context: Focus on iced drinks`,
    'Selecting a starter chip preserves existing custom draft text as additional context',
  );
  assert.strictEqual(
    applyStarterChipToDraft(productsGaps, withDraft, knownPrefixes),
    `${productsGaps}\n\nAdditional context: Focus on iced drinks`,
    'Swapping to another chip after a custom draft replaces only the recipe prefix without nesting',
  );
  assert.strictEqual(
    applyStarterChipToDraft(ordersNotes, productsDescribe, knownPrefixes),
    ordersNotes,
    'Cross-route chip swap strips prior route recipe prompt instead of nesting it',
  );
  assert.strictEqual(
    applyStarterChipToDraft(ordersNotes, withDraft, knownPrefixes),
    `${ordersNotes}\n\nAdditional context: Focus on iced drinks`,
    'Cross-route chip swap preserves custom draft tail without nesting prior recipe prompt',
  );

  assert.strictEqual(AI_MESSAGE_MAX_CHARS, 20_000);
}

async function runMountedPanelTests() {
  const React = require(reactPath) as typeof import('react');
  const { createRoot } = require(reactDomClientPath) as typeof import('react-dom/client');
  const { act } = React;
  const AiAssistantPanel = (
    require(resolve(FRONTEND_SRC, 'components/ai/AiAssistantPanel.tsx')) as {
      default: React.ComponentType;
    }
  ).default;

  const { win, doc, container } = createTestDom();
  const prevGlobal = {
    window: (globalThis as any).window,
    document: (globalThis as any).document,
    IS_REACT_ACT_ENVIRONMENT: (globalThis as any).IS_REACT_ACT_ENVIRONMENT,
  };

  (globalThis as any).window = win;
  (globalThis as any).document = doc;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

  try {
    mockTenant = makeTenant(
      [
        'ai.use',
        'catalog.manage',
        'catalog.view',
        'orders.read',
        'reports.view',
        'settings.manage',
        'pos.use',
        'customers.view',
      ],
      'owner',
    );
    mockPathname = '/products';
    mockProposalsResponse = { proposals: [], batches: [] };
    postedChatPayloads.length = 0;

    const root = createRoot(container);
    await act(async () => {
      root.render(React.createElement(AiAssistantPanel));
      await flushMicrotasks();
    });

    await act(async () => {
      win.dispatchEvent({ type: 'flo:open-ai-assistant' });
      await flushMicrotasks();
    });

    const dialog = findNodes(container, (n) => n.getAttribute?.('role') === 'dialog')[0];
    assert.ok(dialog, 'AI assistant dialog should be rendered');

    const starterBox = findByTestId(container, 'ai-starter-chips');
    assert.ok(starterBox, 'Starter chips container should render in empty state');
    assert.ok(
      findByTestId(container, 'ai-starter-chip-recipe:describe-items'),
      '/products should render describe-items chip',
    );
    assert.strictEqual(
      findByTestId(container, 'ai-starter-chip-orders:review-order-notes'),
      null,
      '/products should not render /orders-only chips',
    );

    let textarea = findNodes(container, (n) => n.tagName === 'TEXTAREA')[0];
    assert.ok(textarea, 'Composer textarea should exist');

    await act(async () => {
      setReactTextareaValue(textarea, 'Only iced beverages');
      await flushMicrotasks();
    });
    await act(async () => {
      clickNode(findByTestId(container, 'ai-starter-chip-recipe:describe-items'));
      await flushMicrotasks();
    });
    assert.ok(
      textarea.value.startsWith('[Recipe: /describe-items]') &&
        textarea.value.includes('Additional context: Only iced beverages'),
      'Clicking starter chip preserves an existing custom draft instead of erasing it',
    );
    await act(async () => {
      clickNode(findByTestId(container, 'ai-starter-chip-recipe:check-menu-gaps'));
      await flushMicrotasks();
    });
    assert.ok(
      textarea.value.startsWith('[Recipe: /check-menu-gaps]') &&
        !textarea.value.includes('[Recipe: /describe-items]') &&
        textarea.value.endsWith('\n\nAdditional context: Only iced beverages'),
      'Swapping starter chips replaces the previous recipe prefix and keeps only the user draft',
    );
    const starterCodes = findNodes(starterBox, (n) => n.tagName === 'CODE');
    assert.ok(
      starterCodes.length > 0 && starterCodes.every((code) => code.getAttribute('dir') === 'ltr'),
      'Starter chip slash command badges enforce dir="ltr" for RTL locales',
    );

    // Typing `/` opens the accessible listbox popover
    await act(async () => {
      setReactTextareaValue(textarea, '/');
      await flushMicrotasks();
    });
    const popover = findByTestId(container, 'ai-slash-popover');
    assert.ok(popover, 'Typing / should open slash recipe popover');
    assert.strictEqual(popover.getAttribute('role'), 'listbox');
    assert.strictEqual(textarea.getAttribute('aria-expanded'), 'true');
    assert.strictEqual(textarea.getAttribute('aria-controls'), popover.getAttribute('id'));

    const options = findNodes(popover, (n) => n.getAttribute?.('role') === 'option');
    assert.strictEqual(options.length, 5, 'Owner sees all 5 slash options');
    const popoverCodes = findNodes(popover, (n) => n.tagName === 'CODE');
    assert.ok(
      popoverCodes.length === 5 && popoverCodes.every((code) => code.getAttribute('dir') === 'ltr'),
      'Popover slash command badges enforce dir="ltr" for RTL locales',
    );
    assert.strictEqual(options[0].getAttribute('aria-selected'), 'true');
    assert.strictEqual(
      textarea.getAttribute('aria-activedescendant'),
      options[0].getAttribute('id'),
    );

    // ArrowDown moves selection to option 1; ArrowUp returns to option 0
    await act(async () => {
      pressKey(textarea, 'ArrowDown');
      await flushMicrotasks();
    });
    const optionsAfterDown = findNodes(
      findByTestId(container, 'ai-slash-popover'),
      (n) => n.getAttribute?.('role') === 'option',
    );
    assert.strictEqual(optionsAfterDown[1].getAttribute('aria-selected'), 'true');
    assert.strictEqual(
      textarea.getAttribute('aria-activedescendant'),
      optionsAfterDown[1].getAttribute('id'),
    );

    await act(async () => {
      pressKey(textarea, 'ArrowUp');
      await flushMicrotasks();
    });
    assert.strictEqual(
      findNodes(
        findByTestId(container, 'ai-slash-popover'),
        (n) => n.getAttribute?.('role') === 'option',
      )[0].getAttribute('aria-selected'),
      'true',
    );

    // Active IME composition keys must not be intercepted by the slash popover or Escape listener
    await act(async () => {
      const evt = pressKey(textarea, 'ArrowDown', { nativeEvent: { isComposing: true } });
      assert.strictEqual(evt.defaultPrevented, false);
      await flushMicrotasks();
    });
    assert.strictEqual(
      findNodes(
        findByTestId(container, 'ai-slash-popover'),
        (n) => n.getAttribute?.('role') === 'option',
      )[0].getAttribute('aria-selected'),
      'true',
      'ArrowDown during IME composition must not move slash selection',
    );

    await act(async () => {
      const evt = pressKey(textarea, 'Enter', { nativeEvent: { isComposing: true } });
      assert.strictEqual(evt.defaultPrevented, false);
      await flushMicrotasks();
    });
    assert.strictEqual(
      textarea.value,
      '/',
      'Enter during IME composition must not select slash recipe',
    );
    assert.ok(
      findByTestId(container, 'ai-slash-popover'),
      'Slash popover stays open during IME Enter',
    );

    await act(async () => {
      const evt = pressKey(textarea, 'Enter', { keyCode: 229 });
      assert.strictEqual(evt.defaultPrevented, false);
      await flushMicrotasks();
    });
    assert.strictEqual(textarea.value, '/', 'keyCode 229 Enter must not select slash recipe');

    await act(async () => {
      const evt = pressKey(textarea, 'Escape', {
        isComposing: true,
        nativeEvent: { isComposing: true },
      });
      assert.strictEqual(evt.defaultPrevented, false);
      await flushMicrotasks();
    });
    assert.ok(
      findByTestId(container, 'ai-slash-popover'),
      'Escape during IME composition must not dismiss slash popover',
    );
    assert.ok(
      findNodes(container, (n) => n.getAttribute?.('role') === 'dialog')[0],
      'Escape during IME composition must not close AI panel',
    );

    await act(async () => {
      const evt = pressKey(dialog, 'Escape', { keyCode: 229 });
      assert.strictEqual(evt.defaultPrevented, false);
      await flushMicrotasks();
    });
    assert.ok(
      findByTestId(container, 'ai-slash-popover'),
      'Window Escape with keyCode 229 must not dismiss slash popover',
    );

    // Escape closes ONLY the slash popover, keeping the AI panel open
    await act(async () => {
      pressKey(textarea, 'Escape');
      await flushMicrotasks();
    });
    assert.strictEqual(findByTestId(container, 'ai-slash-popover'), null, 'Escape closes popover');
    assert.ok(
      findNodes(container, (n) => n.getAttribute?.('role') === 'dialog')[0],
      'Escape on open popover must not close the AI panel',
    );

    // Unfocused Escape dismisses the slash popover first, and a second Escape closes the drawer
    await act(async () => {
      setReactTextareaValue(textarea, '/');
      await flushMicrotasks();
    });
    assert.ok(findByTestId(container, 'ai-slash-popover'), 'Re-opening slash popover');
    await act(async () => {
      const evt = pressKey(dialog, 'Escape');
      assert.strictEqual(evt.defaultPrevented, true);
      await flushMicrotasks();
    });
    assert.strictEqual(
      findByTestId(container, 'ai-slash-popover'),
      null,
      'Unfocused Escape dismisses open slash popover',
    );
    assert.ok(
      findNodes(container, (n) => n.getAttribute?.('role') === 'dialog')[0],
      'First unfocused Escape keeps AI panel open',
    );
    await act(async () => {
      const evt = pressKey(dialog, 'Escape', { isComposing: true });
      assert.strictEqual(evt.defaultPrevented, false);
      await flushMicrotasks();
    });
    assert.ok(
      findNodes(container, (n) => n.getAttribute?.('role') === 'dialog')[0],
      'Escape during IME composition must not close AI panel when popover is closed',
    );
    await act(async () => {
      const evt = pressKey(dialog, 'Escape');
      assert.strictEqual(evt.defaultPrevented, true);
      await flushMicrotasks();
    });
    assert.strictEqual(
      findNodes(container, (n) => n.getAttribute?.('role') === 'dialog').length,
      0,
      'Second unfocused Escape closes AI panel',
    );
    await act(async () => {
      win.dispatchEvent({ type: 'flo:open-ai-assistant' });
      await flushMicrotasks();
    });
    textarea = findNodes(container, (n) => n.tagName === 'TEXTAREA')[0];
    assert.ok(textarea, 'Composer textarea should exist after reopening');

    // Filtering ranks command prefix matches first and narrows to exact command
    await act(async () => {
      setReactTextareaValue(textarea, '/draft');
      await flushMicrotasks();
    });
    const prefixFilteredOptions = findNodes(
      findByTestId(container, 'ai-slash-popover'),
      (n) => n.getAttribute?.('role') === 'option',
    );
    assert.strictEqual(
      prefixFilteredOptions[0].getAttribute('data-testid'),
      'ai-slash-option-draft-receipt-footer',
      'Command prefix match ranks first',
    );

    await act(async () => {
      setReactTextareaValue(textarea, '/draft-receipt');
      await flushMicrotasks();
    });
    const filteredOptions = findNodes(
      findByTestId(container, 'ai-slash-popover'),
      (n) => n.getAttribute?.('role') === 'option',
    );
    assert.strictEqual(filteredOptions.length, 1);
    assert.strictEqual(
      filteredOptions[0].getAttribute('data-testid'),
      'ai-slash-option-draft-receipt-footer',
    );

    // Shift+Tab dismisses the popover without preventing backward focus traversal
    await act(async () => {
      const evt = pressKey(textarea, 'Tab', { shiftKey: true });
      assert.strictEqual(evt.defaultPrevented, false);
      await flushMicrotasks();
    });
    assert.strictEqual(textarea.value, '/draft-receipt', 'Shift+Tab leaves slash query untouched');
    assert.strictEqual(
      findByTestId(container, 'ai-slash-popover'),
      null,
      'Shift+Tab dismisses popover so it cannot obscure newly focused controls above the composer',
    );

    // Reopen filtered popover with BCP-47 locale + live billLanguagePolicy and select via Tab
    mockLocale = 'ja-JP';
    mockBillLanguagePolicy = { primary: { mode: 'inherit' }, additional: [] };
    await act(async () => {
      setReactTextareaValue(textarea, '/draft-receipt-f');
      await flushMicrotasks();
    });
    await act(async () => {
      pressKey(textarea, 'Tab');
      await flushMicrotasks();
    });
    assert.ok(
      textarea.value.startsWith('[Recipe: /draft-receipt-footer]') &&
        textarea.value.includes('日本語 (ja)'),
      'Unmodified Tab selects recipe and resolves BCP-47 UI locale in mounted panel',
    );
    assert.strictEqual(findByTestId(container, 'ai-slash-popover'), null);
    mockLocale = 'en';

    // Filtering + Enter selection + sending posts user-turn prompt with NO system prompt override
    await act(async () => {
      setReactTextareaValue(textarea, '/desc');
      await flushMicrotasks();
    });
    await act(async () => {
      pressKey(textarea, 'Enter');
      await flushMicrotasks();
    });
    assert.ok(textarea.value.startsWith('[Recipe: /describe-items]'));

    // Plain text reply (no proposals): discernment cue must NOT render
    const sendButton = findNodes(
      container,
      (n) => n.tagName === 'BUTTON' && n.textContent.includes(enMessages.ai.send),
    )[0];
    assert.ok(sendButton, 'Send button should exist');

    await act(async () => {
      clickNode(sendButton);
      await flushMicrotasks();
    });

    assert.strictEqual(postedChatPayloads.length, 1);
    assert.ok(
      String(postedChatPayloads[0].message).startsWith('[Recipe: /describe-items]'),
      'Chat payload sends recipe guidance in user turn',
    );
    assert.strictEqual(
      'systemPrompt' in postedChatPayloads[0],
      false,
      'Chat payload must not mutate or pass systemPrompt',
    );
    assert.strictEqual(
      'system' in postedChatPayloads[0],
      false,
      'Chat payload must not pass system prompt override',
    );
    assert.strictEqual(
      findByTestId(container, 'ai-proposal-discernment'),
      null,
      'Plain text assistant reply must not render proposal discernment cue',
    );

    // Expanded slash command that exceeds backend 20,000-char cap warns locally without sending
    const nearLimitInput = `/describe-items ${'x'.repeat(19_900)}`;
    await act(async () => {
      setReactTextareaValue(textarea, nearLimitInput);
      await flushMicrotasks();
    });
    await act(async () => {
      clickNode(sendButton);
      await flushMicrotasks();
    });
    assert.strictEqual(
      postedChatPayloads.length,
      1,
      'Over-limit expanded slash request must not dispatch /ai/chat',
    );
    const lengthAlert = findByTestId(container, 'ai-length-warning');
    assert.ok(lengthAlert, 'Over-limit expanded slash request renders inline length warning');
    assert.strictEqual(
      textarea.value,
      nearLimitInput,
      'Over-limit warning preserves user draft in composer',
    );

    // Now simulate a consequential proposal arriving from /ai/proposals
    mockProposalsResponse = {
      proposals: [
        {
          id: 'prop-1',
          modelId: 'flo-demo',
          status: 'pending',
          createdAt: new Date().toISOString(),
          changes: [makeChange('catalog.describe')],
        },
      ],
      batches: [],
    };
    mockChatReply = {
      conversationId: 'conv-1',
      message: 'I prepared a sample menu proposal for review.',
      proposalId: 'prop-1',
    };

    await act(async () => {
      setReactTextareaValue(textarea, '/describe-items');
      await flushMicrotasks();
    });
    await act(async () => {
      clickNode(sendButton);
      await flushMicrotasks();
    });

    const proposalCard = findByTestId(container, 'ai-proposal-card');
    assert.ok(proposalCard, 'Proposal card should render');
    const discernmentCue = findByTestId(proposalCard, 'ai-proposal-discernment');
    assert.ok(
      discernmentCue,
      'Consequential proposal card must render discernment verification cue',
    );
    assert.ok(
      discernmentCue.textContent.includes(enMessages.ai.discernmentTitle),
      'Discernment cue displays localized title',
    );
    assert.ok(
      discernmentCue.textContent.includes(enMessages.ai.discernmentCheckAllergens),
      'Discernment cue reminds staff to verify allergens',
    );
    assert.ok(
      discernmentCue.textContent.includes(enMessages.ai.discernmentCheckPrices),
      'Discernment cue reminds staff to confirm prices and tax categories',
    );

    const cardChildren = proposalCard.childNodes;
    const discernmentIdx = cardChildren.findIndex(
      (n: any) => n.getAttribute?.('data-testid') === 'ai-proposal-discernment',
    );
    const applyRowIdx = cardChildren.findIndex((n: any) =>
      n.textContent?.includes(enMessages.pos.applyCharge),
    );
    assert.ok(
      discernmentIdx >= 0 && applyRowIdx > discernmentIdx,
      'Discernment cue should appear right above the Apply action row',
    );

    // Image-only proposal card displays image accuracy check without unrelated price/copy checks
    mockProposalsResponse = {
      proposals: [
        {
          id: 'prop-img',
          modelId: 'flo-demo',
          status: 'pending',
          createdAt: new Date().toISOString(),
          changes: [makeChange('images.propose', { field: 'image_url' })],
        },
      ],
      batches: [],
    };
    mockChatReply = {
      conversationId: 'conv-1',
      message: 'Prepared an image proposal.',
      proposalId: 'prop-img',
    };
    await act(async () => {
      setReactTextareaValue(textarea, 'Propose an image');
      await flushMicrotasks();
    });
    await act(async () => {
      clickNode(sendButton);
      await flushMicrotasks();
    });
    const imgDiscernment = findByTestId(container, 'ai-proposal-discernment');
    assert.ok(imgDiscernment, 'Image-only proposal still renders discernment cue');
    assert.ok(
      imgDiscernment.textContent.includes(enMessages.ai.discernmentCheckImage),
      'Image-only proposal includes image accuracy check',
    );
    assert.strictEqual(
      imgDiscernment.textContent.includes(enMessages.ai.discernmentCheckPrices),
      false,
      'Image-only proposal omits unrelated price/tax check',
    );

    await act(async () => {
      root.unmount();
      await flushMicrotasks();
    });

    // Verify /orders route mounts /orders starter chips
    mockPathname = '/orders';
    mockProposalsResponse = { proposals: [], batches: [] };
    const root2 = createRoot(container);
    await act(async () => {
      root2.render(React.createElement(AiAssistantPanel));
      await flushMicrotasks();
    });
    await act(async () => {
      win.dispatchEvent({ type: 'flo:open-ai-assistant' });
      await flushMicrotasks();
    });
    assert.ok(
      findByTestId(container, 'ai-starter-chip-orders:review-order-notes'),
      '/orders route should render order-specific starter chip',
    );
    assert.strictEqual(
      findByTestId(container, 'ai-starter-chip-recipe:describe-items'),
      null,
      '/orders route should not render /products-only describe-items chip',
    );
    await act(async () => {
      root2.unmount();
      await flushMicrotasks();
    });
  } finally {
    (globalThis as any).window = prevGlobal.window;
    (globalThis as any).document = prevGlobal.document;
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = prevGlobal.IS_REACT_ACT_ENVIRONMENT;
  }
}

async function main() {
  await runPureLogicTests();
  await runMountedPanelTests();
  console.log('PASS: ai-slash-recipes unit and component tests');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
