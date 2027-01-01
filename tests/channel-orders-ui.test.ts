/**
 * Channel orders inbox UI, card editing, store session-boundary clearing,
 * and tab-switch / unmount polling cancellation regressions.
 */
import { strict as assert } from 'node:assert';
import { resolve } from 'node:path';
import type { ChannelOrder } from '../shared/channel-orders';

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
const zustandPath = frontendRequire.resolve('zustand');
const clsxPath = frontendRequire.resolve('clsx');
const tailwindMergePath = frontendRequire.resolve('tailwind-merge');
const axiosPath = frontendRequire.resolve('axios');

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
  else if (request === 'zustand') resolvedRequest = zustandPath;
  else if (request === 'clsx') resolvedRequest = clsxPath;
  else if (request === 'tailwind-merge') resolvedRequest = tailwindMergePath;
  else if (request === 'axios') resolvedRequest = axiosPath;
  else if (request.startsWith('@/')) resolvedRequest = resolve(FRONTEND_SRC, request.slice(2));
  else if (request.startsWith('@shared/')) {
    resolvedRequest = resolve(ROOT, 'shared', request.slice('@shared/'.length));
  }
  return originalResolveFilename.call(this, resolvedRequest, parent, isMain, options);
};

function createTestDom() {
  type Listener = (event: any) => void;
  const makeNode = (
    nodeType: number,
    tagName = '',
    namespaceURI = 'http://www.w3.org/1999/xhtml',
  ) => {
    const listeners = new Map<string, Set<Listener>>();
    let internalValue = '';
    let internalChecked = false;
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
      defaultChecked: false,
      type: tagName.toUpperCase() === 'INPUT' ? 'text' : '',
      className: '',
      selectedIndex: 0,
      ownerDocument: null as any,
      get options() {
        return this.childNodes.filter((child: any) => child.tagName === 'OPTION');
      },
      get value() {
        return internalValue;
      },
      set value(next: string) {
        internalValue = String(next ?? '');
      },
      get checked() {
        return internalChecked;
      },
      set checked(next: boolean) {
        internalChecked = Boolean(next);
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
        if (next) this.appendChild(this.ownerDocument.createTextNode(String(next)));
      },
      setAttribute(k: string, v: string) {
        const key = k.toLowerCase();
        this.attributes.set(key, String(v));
        if (key === 'disabled') this.disabled = true;
        if (key === 'readonly') this.readOnly = true;
        if (key === 'type') this.type = String(v);
        if (key === 'value') internalValue = String(v);
        if (key === 'checked') internalChecked = true;
      },
      removeAttribute(k: string) {
        const key = k.toLowerCase();
        this.attributes.delete(key);
        if (key === 'disabled') this.disabled = false;
        if (key === 'readonly') this.readOnly = false;
        if (key === 'checked') internalChecked = false;
      },
      getAttribute(k: string) {
        return this.attributes.get(k.toLowerCase()) ?? null;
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
      _listeners: listeners,
    };
    return node;
  };

  const docListeners = new Map<string, Set<Listener>>();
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
  };
  doc.defaultView = doc;
  doc.document = doc;
  doc.documentElement = doc.createElement('html');
  doc.body = doc.createElement('body');
  doc.documentElement.appendChild(doc.body);
  doc.documentElement.ownerDocument = doc;
  doc.body.ownerDocument = doc;
  doc.documentElement.parentNode = doc;
  doc._listeners = docListeners;

  const container = doc.createElement('div');
  doc.body.appendChild(container);
  return { doc, container };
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

function sampleOrder(overrides: Partial<ChannelOrder> = {}): ChannelOrder {
  return {
    id: 'co-1',
    gateway_order_id: 'gw-1',
    source: 'api:shop',
    order_type: 'dine_in',
    table_id: 't1',
    table_label: 'T1',
    display_number: 'A-0001',
    customer_name: 'Sam',
    customer_phone: null,
    note: null,
    items: [
      {
        product_id: 'p1',
        variant_id: 'v1',
        name: 'Matcha Latte',
        variant_name: 'Regular',
        quantity: 2,
        special_instructions: 'Less ice',
        addons: [
          { id: 'ad1', name: 'Oat Milk', quantity: 1 },
          { id: 'ad2', name: 'Extra Shot', quantity: 2 },
        ],
      },
      {
        product_id: 'p1',
        variant_id: 'v2',
        name: 'Matcha Latte',
        variant_name: 'Large',
        quantity: 1,
        special_instructions: null,
        addons: [{ id: 'ad-deleted', name: '', quantity: 1 }],
      },
    ],
    estimated_subtotal: 18,
    currency: 'USD',
    status: 'pending_review',
    reason: null,
    last_error: null,
    payment_state: 'pay_later',
    order_id: null,
    order_number: null,
    edited: false,
    received_at: '2026-12-02T12:00:00Z',
    expires_at: '2026-12-02T12:15:00Z',
    decided_at: null,
    decided_by: null,
    ...overrides,
  };
}

async function main() {
  const { doc, container } = createTestDom();
  const prevDocument = (globalThis as any).document;
  const prevWindow = (globalThis as any).window;
  const prevActEnv = (globalThis as any).IS_REACT_ACT_ENVIRONMENT;

  const toastErrors: string[] = [];
  const toastSuccesses: string[] = [];
  const postCalls: { url: string; body: any }[] = [];
  let getHandler: (url: string, config?: any) => Promise<{ data: any }> = async () => ({
    data: {},
  });

  let nextIntervalId = 1;
  const intervals = new Map<number, () => void>();
  const fakeWindow: any = Object.assign(doc, {
    location: { href: 'http://localhost:3001/', origin: 'http://localhost:3001' },
    setInterval: (fn: () => void) => {
      const id = nextIntervalId++;
      intervals.set(id, fn);
      return id;
    },
    clearInterval: (id: number) => {
      intervals.delete(id);
    },
    setTimeout: (fn: () => void) => {
      fn();
      return 1;
    },
    clearTimeout: () => {},
  });
  (globalThis as any).document = doc;
  (globalThis as any).window = fakeWindow;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

  const React = frontendRequire('react') as typeof import('react');
  const { createRoot } = frontendRequire('react-dom/client') as typeof import('react-dom/client');

  let currentTenant: Record<string, unknown> | null = {
    role: 'manager',
    permission_ids: ['channel-orders.manage', 'payments.take'],
  };

  const translate = (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key;

  Module._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === '@/store/auth') {
      return {
        useAuthStore: (selector?: (state: { currentTenant: typeof currentTenant }) => unknown) =>
          selector ? selector({ currentTenant }) : { currentTenant },
      };
    }
    if (request === 'use-intl') {
      return { useTranslations: () => translate };
    }
    if (request === 'react-hot-toast') {
      return {
        __esModule: true,
        default: Object.assign(() => {}, {
          error: (msg: string) => toastErrors.push(msg),
          success: (msg: string) => toastSuccesses.push(msg),
        }),
      };
    }
    if (request === '@/hooks/useFormatCurrency') {
      return { useFormatCurrency: () => (n: number) => `$${n.toFixed(2)}` };
    }
    if (request === '@/hooks/useFormatDate') {
      return { useFormatDate: () => ({ formatTime: (s: string) => s }) };
    }
    if (request === '@/lib/api') {
      return {
        __esModule: true,
        default: {
          // The partner offline notice reads its own route, outside the inbox polls counted below.
          get: (url: string, config?: any) =>
            url === '/partners/offline'
              ? Promise.resolve({ data: { connected: false, paused: false } })
              : getHandler(url, config),
          post: async (url: string, body?: any) => {
            postCalls.push({ url, body });
            return { data: {} };
          },
          put: async () => ({ data: {} }),
        },
      };
    }
    if (request === '@/components/ui/button') {
      return {
        Button: ({ children, ...props }: any) => React.createElement('button', props, children),
      };
    }
    if (request === '@/components/settings/Toggle') {
      return {
        Toggle: ({ value, onChange, label }: any) =>
          React.createElement('input', {
            type: 'checkbox',
            'aria-label': label,
            checked: value,
            onChange: (e: any) => onChange(e.target.checked),
          }),
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    const {
      ChannelOrderCard,
    } = require('../frontend/src/components/channel-orders/ChannelOrderCard');
    const ChannelOrdersPage =
      require('../frontend/src/app/(dashboard)/channel-orders/page').default;
    const { useChannelOrderStore } = require('../frontend/src/store/channel-orders');
    const { notifySessionBoundary } = require('../frontend/src/store/session-events');

    const root = createRoot(container);

    // 1. ChannelOrderCard: api:* source label, add-ons in view & edit modes, variant in edit mode,
    //    quantity clamping, cancel reset, and preserving edits across identical poll props.
    let currentOrder = sampleOrder();
    let rerenderCard!: () => void;
    function CardHarness() {
      const [, setTick] = React.useState(0);
      rerenderCard = () => setTick((n) => n + 1);
      return React.createElement(ChannelOrderCard, {
        order: currentOrder,
        onChange: async () => {},
      });
    }

    await React.act(async () => {
      root.render(React.createElement(CardHarness));
    });

    const viewText = container.textContent;
    assert.ok(viewText.includes('sourceApi'), 'api:<system> maps to sourceApi');
    assert.ok(!viewText.includes('sourceOther'), 'api:<system> never falls back to sourceOther');

    for (const [source, label] of [
      ['partner:rappi', 'rappi'],
      ['partner:custom_api', 'sourceCustomApi'],
      ['partner:mock', 'Demo partner (simulated)'],
    ]) {
      currentOrder = sampleOrder({ source });
      await React.act(async () => {
        rerenderCard();
      });
      assert.ok(container.textContent.includes(`${label} ·`), `${source} is labelled ${label}`);
      assert.ok(!container.textContent.includes('sourceOther'), `${source} is named`);
    }
    currentOrder = sampleOrder();
    assert.ok(viewText.includes('+ Oat Milk'), 'view mode renders single-quantity add-on name');
    assert.ok(
      viewText.includes('+ Extra Shot ×2'),
      'view mode renders multi-quantity add-on count',
    );
    assert.ok(viewText.includes('+ ad-deleted'), 'view mode falls back to addon.id if name empty');

    assert.ok(!viewText.includes('paymentAttention'), 'no refund warning on an ordinary order');
    currentOrder = sampleOrder({ status: 'expired', payment_state: 'needs_attention' });
    await React.act(async () => {
      rerenderCard();
    });
    assert.ok(
      container.textContent.includes('paymentAttention'),
      'an expired order with a payment needing a manual refund shows the warning',
    );

    // Manual payment Confirm/Decline buttons are shown only when tenant has payments.take.
    currentOrder = sampleOrder({
      manual_payment: {
        method_name: 'Bank transfer',
        amount: '10.00',
        currency: 'USD',
        reference: 'REF-100',
        claimed_at: '2026-04-19T12:01:00Z',
        state: 'customer_says_paid',
      },
    });
    await React.act(async () => {
      rerenderCard();
    });
    assert.ok(
      findNodes(container, (node) => node.tagName === 'BUTTON' && node.textContent === 'payConfirm')
        .length === 1,
      'staff with payments.take sees manual payment confirm button',
    );
    assert.ok(
      findNodes(container, (node) => node.tagName === 'BUTTON' && node.textContent === 'payDecline')
        .length === 1,
      'staff with payments.take sees manual payment decline button',
    );

    currentTenant = { role: 'manager', permission_ids: ['channel-orders.manage'] };
    await React.act(async () => {
      rerenderCard();
    });
    assert.ok(
      container.textContent.includes('payVerify'),
      'staff without payments.take still sees the manual payment verification notice',
    );
    assert.equal(
      findNodes(container, (node) => node.tagName === 'BUTTON' && node.textContent === 'payConfirm')
        .length,
      0,
      'staff without payments.take does not see manual payment confirm button',
    );
    assert.equal(
      findNodes(container, (node) => node.tagName === 'BUTTON' && node.textContent === 'payDecline')
        .length,
      0,
      'staff without payments.take does not see manual payment decline button',
    );
    currentTenant = { role: 'manager', permission_ids: ['channel-orders.manage', 'payments.take'] };

    currentOrder = sampleOrder();
    await React.act(async () => {
      rerenderCard();
    });

    const buttonByText = (text: string) =>
      findNodes(container, (node) => node.tagName === 'BUTTON' && node.textContent === text)[0];

    // Enter edit mode.
    await React.act(async () => {
      const editBtn = buttonByText('editAndAccept');
      editBtn.dispatchEvent({ type: 'click', bubbles: true, target: editBtn });
    });

    const editText = container.textContent;
    assert.ok(editText.includes('(Regular)'), 'edit mode keeps first variant name');
    assert.ok(editText.includes('(Large)'), 'edit mode keeps second variant name');
    assert.ok(editText.includes('+ Oat Milk'), 'edit mode renders add-on names');
    assert.ok(editText.includes('+ Extra Shot ×2'), 'edit mode renders multi-quantity add-ons');

    const qtyInputs = () =>
      findNodes(container, (node) => node.tagName === 'INPUT' && node.type === 'number');
    const removeBoxes = () =>
      findNodes(container, (node) => node.tagName === 'INPUT' && node.type === 'checkbox');

    // Clamp > 99 to 99 and truncate decimals.
    await React.act(async () => {
      const first = qtyInputs()[0];
      first.value = '150';
      first.dispatchEvent({ type: 'input', bubbles: true, target: first });
    });
    assert.equal(
      qtyInputs()[0].value,
      '99',
      'quantity above 99 is clamped to CHANNEL_LIMITS.quantity',
    );

    await React.act(async () => {
      const first = qtyInputs()[0];
      first.value = '2.8';
      first.dispatchEvent({ type: 'input', bubbles: true, target: first });
    });
    assert.equal(qtyInputs()[0].value, '2', 'fractional quantity is truncated to whole integer');

    await React.act(async () => {
      const first = qtyInputs()[0];
      first.value = '5';
      first.dispatchEvent({ type: 'input', bubbles: true, target: first });
      const secondRemove = removeBoxes()[1];
      secondRemove.checked = true;
      secondRemove.dispatchEvent({ type: 'click', bubbles: true, target: secondRemove });
    });

    // Background poll with identical items must NOT wipe in-progress edits.
    currentOrder = sampleOrder();
    await React.act(async () => {
      rerenderCard();
    });
    assert.equal(qtyInputs()[0].value, '5', 'identical poll refresh preserves edited quantity');
    assert.equal(removeBoxes()[1].checked, true, 'identical poll refresh preserves remove state');

    // Clicking Cancel resets quantities and removed checkboxes for next edit open.
    await React.act(async () => {
      const cancelBtn = buttonByText('cancelEdit');
      cancelBtn.dispatchEvent({ type: 'click', bubbles: true, target: cancelBtn });
    });
    await React.act(async () => {
      const editBtn = buttonByText('editAndAccept');
      editBtn.dispatchEvent({ type: 'click', bubbles: true, target: editBtn });
    });
    assert.equal(qtyInputs()[0].value, '2', 'cancel edit resets quantity to original');
    assert.equal(removeBoxes()[1].checked, false, 'cancel edit resets removed flag');

    // Updating order.items content resyncs edit state cleanly.
    currentOrder = sampleOrder({
      items: [
        {
          product_id: 'p1',
          variant_id: 'v1',
          name: 'Matcha Latte',
          variant_name: 'Regular',
          quantity: 4,
          special_instructions: null,
          addons: [],
        },
      ],
    });
    await React.act(async () => {
      rerenderCard();
    });
    assert.equal(qtyInputs().length, 1, 'updated order.items length syncs inputs');
    assert.equal(qtyInputs()[0].value, '4', 'updated order.items quantity syncs value');

    // Reject mode Cancel resets reason and note.
    await React.act(async () => {
      const cancelBtn = buttonByText('cancelEdit');
      cancelBtn.dispatchEvent({ type: 'click', bubbles: true, target: cancelBtn });
    });
    await React.act(async () => {
      const rejectBtn = buttonByText('reject');
      rejectBtn.dispatchEvent({ type: 'click', bubbles: true, target: rejectBtn });
    });
    const noteInput = () =>
      findNodes(
        container,
        (node) =>
          node.tagName === 'INPUT' &&
          (node.maxLength === 200 || node.getAttribute('maxlength') === '200'),
      )[0];
    await React.act(async () => {
      const input = noteInput();
      input.value = 'Out of oat milk';
      input.dispatchEvent({ type: 'input', bubbles: true, target: input });
    });
    assert.equal(noteInput().value, 'Out of oat milk');
    await React.act(async () => {
      const cancelReject = buttonByText('cancel');
      cancelReject.dispatchEvent({ type: 'click', bubbles: true, target: cancelReject });
    });
    await React.act(async () => {
      const rejectBtn = buttonByText('reject');
      rejectBtn.dispatchEvent({ type: 'click', bubbles: true, target: rejectBtn });
    });
    assert.equal(noteInput().value, '', 'cancel reject resets note');
    assert.equal(postCalls.length, 0, 'card edit/reject cancellations submit no mutations');

    // 2. useChannelOrderStore clears on session boundary and ignores stale in-flight refreshes.
    let resolveSummary!: (value: { data: any }) => void;
    getHandler = (url: string) => {
      if (url === '/channel-orders/summary') {
        return new Promise((resolve) => {
          resolveSummary = resolve;
        });
      }
      return Promise.resolve({ data: {} });
    };
    const pendingRefresh = useChannelOrderStore.getState().refresh();
    notifySessionBoundary('logout');
    resolveSummary({ data: { pending: 7, assists: 2, paused: false, simulate_available: false } });
    await pendingRefresh;
    assert.equal(
      useChannelOrderStore.getState().summary,
      null,
      'stale summary refresh resolving after session boundary is ignored',
    );
    getHandler = async () => ({
      data: { pending: 3, assists: 1, paused: false, simulate_available: false },
    });
    await useChannelOrderStore.getState().refresh();
    assert.equal(useChannelOrderStore.getState().summary?.pending, 3);
    const summaryResolvers: Array<(value: { data: any }) => void> = [];
    getHandler = (url: string) => {
      if (url === '/channel-orders/summary') {
        return new Promise((resolve) => {
          summaryResolvers.push(resolve);
        });
      }
      return Promise.resolve({ data: {} });
    };
    const firstRefresh = useChannelOrderStore.getState().refresh();
    const overlappingRefresh = useChannelOrderStore.getState().refresh();
    assert.equal(
      summaryResolvers.length,
      1,
      'overlapping summary refresh calls coalesce onto a single in-flight request',
    );
    assert.equal(
      overlappingRefresh,
      firstRefresh,
      'overlapping refresh returns the existing in-flight promise',
    );
    summaryResolvers[0]({
      data: { pending: 4, assists: 1, paused: true, simulate_available: false },
    });
    await Promise.all([firstRefresh, overlappingRefresh]);
    assert.equal(
      useChannelOrderStore.getState().summary?.paused,
      true,
      'coalesced summary refresh populates paused state',
    );
    assert.equal(
      useChannelOrderStore.getState().summary?.pending,
      4,
      'coalesced summary refresh populates pending count',
    );
    const supersededResolvers: Array<(value: { data: any }) => void> = [];
    getHandler = (url: string) => {
      if (url === '/channel-orders/summary') {
        return new Promise((resolve) => {
          supersededResolvers.push(resolve);
        });
      }
      return Promise.resolve({ data: {} });
    };
    const stalePoll = useChannelOrderStore.getState().refresh();
    const forcedRefresh = useChannelOrderStore.getState().refresh({ force: true });
    const coalescedOntoForced = useChannelOrderStore.getState().refresh();
    assert.equal(
      supersededResolvers.length,
      2,
      'forced refresh issues a new request while subsequent passive poll coalesces onto it',
    );
    assert.notEqual(
      forcedRefresh,
      stalePoll,
      'forced refresh does not reuse an older in-flight poll promise',
    );
    assert.equal(
      coalescedOntoForced,
      forcedRefresh,
      'passive poll coalesces onto the newer forced refresh',
    );
    supersededResolvers[1]({
      data: { pending: 2, assists: 0, paused: false, simulate_available: false },
    });
    await Promise.all([forcedRefresh, coalescedOntoForced]);
    assert.equal(
      useChannelOrderStore.getState().summary?.paused,
      false,
      'forced refresh writes post-mutation paused state',
    );
    assert.equal(
      useChannelOrderStore.getState().summary?.pending,
      2,
      'forced refresh writes post-mutation pending count',
    );
    supersededResolvers[0]({
      data: { pending: 9, assists: 5, paused: true, simulate_available: false },
    });
    await stalePoll;
    assert.equal(
      useChannelOrderStore.getState().summary?.paused,
      false,
      'older superseded poll cannot overwrite paused state from forced refresh',
    );
    assert.equal(
      useChannelOrderStore.getState().summary?.pending,
      2,
      'older superseded poll cannot overwrite pending count from forced refresh',
    );
    notifySessionBoundary('lock');
    assert.equal(
      useChannelOrderStore.getState().summary,
      null,
      'lock session boundary clears summary badge count',
    );

    // 3. ChannelOrdersPage keeps slow polls alive across timer ticks, aborts on tab switch/unmount.
    let pendingGetCount = 0;
    const deferred: Record<
      string,
      { resolve: (v: any) => void; reject: (e: any) => void; signal?: AbortSignal }
    > = {};
    getHandler = (url: string, config?: any) => {
      if (url === '/channel-orders/summary') {
        return Promise.resolve({
          data: { pending: 1, assists: 0, paused: false, simulate_available: false },
        });
      }
      if (url === '/channel-orders/assists') {
        return Promise.resolve({ data: { assists: [] } });
      }
      const status = config?.params?.status ?? 'pending_review';
      if (status === 'pending_review') pendingGetCount += 1;
      return new Promise((resolve, reject) => {
        deferred[status] = { resolve, reject, signal: config?.signal };
      });
    };

    toastErrors.length = 0;
    await React.act(async () => {
      root.render(React.createElement(ChannelOrdersPage));
    });
    assert.ok(deferred.pending_review, 'initial pending_review request started');
    assert.equal(pendingGetCount, 1, 'initial mount fires one pending_review request');

    // A 5s poll tick while a slow request is still in flight must NOT abort or duplicate it.
    await React.act(async () => {
      for (const tick of intervals.values()) tick();
      await Promise.resolve();
    });
    assert.equal(
      deferred.pending_review.signal?.aborted,
      false,
      'slow poll (>5s) is not aborted by the periodic timer',
    );
    assert.equal(
      pendingGetCount,
      1,
      'periodic timer skips starting a duplicate poll while a request is in flight',
    );
    await React.act(async () => {
      deferred.pending_review.resolve({
        data: {
          orders: [
            sampleOrder({ id: 'co-slow', display_number: 'S-0001', status: 'pending_review' }),
          ],
        },
      });
      await Promise.resolve();
    });
    assert.ok(
      container.textContent.includes('S-0001'),
      'slow poll resolves cleanly and populates the inbox',
    );

    // Next timer tick after completion starts a fresh poll; switching tabs aborts it cleanly.
    await React.act(async () => {
      for (const tick of intervals.values()) tick();
      await Promise.resolve();
    });
    assert.equal(pendingGetCount, 2, 'periodic timer resumes polling after prior load completes');

    // Switch to recent tab while pending_review request is still in flight.
    await React.act(async () => {
      const recentTab = findNodes(
        container,
        (node) => node.tagName === 'BUTTON' && node.textContent === 'tabRecent',
      )[0];
      recentTab.dispatchEvent({ type: 'click', bubbles: true, target: recentTab });
    });
    assert.equal(
      deferred.pending_review.signal?.aborted,
      true,
      'switching tabs aborts in-flight pending_review request',
    );
    assert.ok(deferred.recent, 'recent tab request started');

    // Resolve recent first, then resolve stale pending_review out of order.
    await React.act(async () => {
      deferred.recent.resolve({
        data: {
          orders: [sampleOrder({ id: 'co-recent', display_number: 'R-0009', status: 'accepted' })],
        },
      });
      await Promise.resolve();
    });
    await React.act(async () => {
      deferred.pending_review.resolve({
        data: {
          orders: [
            sampleOrder({ id: 'co-stale', display_number: 'P-9999', status: 'pending_review' }),
          ],
        },
      });
      await Promise.resolve();
    });
    assert.ok(container.textContent.includes('R-0009'), 'recent tab shows recent order');
    assert.ok(
      !container.textContent.includes('P-9999'),
      'stale pending_review response does not overwrite recent tab',
    );

    // Pause action forces a fresh summary even when a background sidebar poll is in flight,
    // while periodic timer ticks coalesce onto an in-flight background summary poll.
    const pageSummaryResolvers: Array<(value: { data: any }) => void> = [];
    getHandler = (url: string) => {
      if (url === '/channel-orders/summary') {
        return new Promise((resolve) => {
          pageSummaryResolvers.push(resolve);
        });
      }
      if (url === '/channel-orders/assists') {
        return Promise.resolve({ data: { assists: [] } });
      }
      return Promise.resolve({ data: { orders: [] } });
    };
    const backgroundSidebarPoll = useChannelOrderStore.getState().refresh();
    assert.equal(pageSummaryResolvers.length, 1, 'background summary poll started');

    // Periodic 5s poll coalesces with the in-flight background summary poll.
    await React.act(async () => {
      for (const tick of intervals.values()) tick();
      await Promise.resolve();
    });
    assert.equal(
      pageSummaryResolvers.length,
      1,
      'periodic page poll coalesces onto in-flight background summary poll',
    );

    // Clicking Pause forces a new post-mutation summary fetch that supersedes the older poll.
    await React.act(async () => {
      const pauseToggle = findNodes(
        container,
        (node) => node.tagName === 'INPUT' && node.getAttribute('aria-label') === 'pause',
      )[0];
      pauseToggle.checked = true;
      pauseToggle.dispatchEvent({ type: 'click', bubbles: true, target: pauseToggle });
      await Promise.resolve();
      await Promise.resolve();
    });
    assert.equal(
      pageSummaryResolvers.length,
      2,
      'pause toggle forces a fresh summary request despite an in-flight background poll',
    );
    await React.act(async () => {
      pageSummaryResolvers[1]({
        data: { pending: 0, assists: 0, paused: true, simulate_available: true },
      });
      await Promise.resolve();
    });
    assert.ok(
      container.textContent.includes('pausedNotice'),
      'forced summary refresh displays paused notice immediately',
    );
    await React.act(async () => {
      pageSummaryResolvers[0]({
        data: { pending: 3, assists: 1, paused: false, simulate_available: true },
      });
      await backgroundSidebarPoll;
    });
    assert.ok(
      container.textContent.includes('pausedNotice'),
      'stale background poll resolving later does not clear paused notice',
    );

    // Post-mutation load() (simulate) also forces a fresh summary request over an in-flight poll.
    const preSimulatePoll = useChannelOrderStore.getState().refresh();
    assert.equal(pageSummaryResolvers.length, 3, 'second background summary poll started');
    await React.act(async () => {
      const simulateBtn = buttonByText('simulate');
      simulateBtn.dispatchEvent({ type: 'click', bubbles: true, target: simulateBtn });
      await Promise.resolve();
      await Promise.resolve();
    });
    assert.equal(
      pageSummaryResolvers.length,
      4,
      'post-mutation load forces a fresh summary request despite an in-flight background poll',
    );
    await React.act(async () => {
      pageSummaryResolvers[3]({
        data: { pending: 1, assists: 0, paused: true, simulate_available: true },
      });
      await Promise.resolve();
    });
    await React.act(async () => {
      pageSummaryResolvers[2]({
        data: { pending: 0, assists: 0, paused: false, simulate_available: true },
      });
      await preSimulatePoll;
    });
    assert.equal(
      useChannelOrderStore.getState().summary?.pending,
      1,
      'post-mutation load keeps fresh pending count when older poll resolves later',
    );
    assert.ok(
      container.textContent.includes('tabPending (1)'),
      'tab badge shows post-mutation pending count after stale poll resolves',
    );

    // Bounded polling timeouts: all three reads pass a positive timeout, and a timed-out
    // read clears single-flight state so the next poll succeeds.
    const observedTimeouts = new Map<string, number | undefined>();
    let failSummaryOnce = true;
    getHandler = (url: string, config?: any) => {
      observedTimeouts.set(url, config?.timeout);
      if (url === '/channel-orders/summary') {
        if (failSummaryOnce) {
          failSummaryOnce = false;
          return Promise.reject(new Error('timeout of 15000ms exceeded'));
        }
        return Promise.resolve({
          data: { pending: 6, assists: 0, paused: false, simulate_available: false },
        });
      }
      return Promise.resolve({ data: {} });
    };
    await useChannelOrderStore.getState().refresh();
    await useChannelOrderStore.getState().refresh();
    assert.equal(
      useChannelOrderStore.getState().summary?.pending,
      6,
      'timed-out summary refresh clears single-flight state so next refresh succeeds',
    );

    let failOrdersOnce = true;
    toastErrors.length = 0;
    getHandler = (url: string, config?: any) => {
      observedTimeouts.set(url, config?.timeout);
      if (url === '/channel-orders/summary') {
        return Promise.resolve({
          data: { pending: 1, assists: 0, paused: false, simulate_available: false },
        });
      }
      if (url === '/channel-orders/assists') {
        return Promise.resolve({ data: { assists: [] } });
      }
      if (failOrdersOnce) {
        failOrdersOnce = false;
        return Promise.reject(new Error('timeout of 15000ms exceeded'));
      }
      return Promise.resolve({
        data: {
          orders: [sampleOrder({ id: 'co-after-timeout', display_number: 'T-0042' })],
        },
      });
    };
    await React.act(async () => {
      for (const tick of intervals.values()) tick();
      await Promise.resolve();
      await Promise.resolve();
    });
    await React.act(async () => {
      for (const tick of intervals.values()) tick();
      await Promise.resolve();
      await Promise.resolve();
    });
    for (const endpoint of [
      '/channel-orders/summary',
      '/channel-orders',
      '/channel-orders/assists',
    ]) {
      const timeout = observedTimeouts.get(endpoint);
      assert.ok(
        typeof timeout === 'number' && timeout > 5_000 && Number.isFinite(timeout),
        `${endpoint} sets a bounded timeout above POLL_MS (got ${String(timeout)})`,
      );
    }
    assert.ok(
      container.textContent.includes('T-0042'),
      'timed-out inbox poll clears single-flight state so the next timer tick succeeds',
    );

    // Trigger a failing poll on unmount and verify zero stray error toasts.
    toastErrors.length = 0;
    getHandler = (url: string, config?: any) => {
      if (url === '/channel-orders/summary') {
        return Promise.resolve({
          data: { pending: 0, assists: 0, paused: false, simulate_available: false },
        });
      }
      if (url === '/channel-orders/assists') {
        return Promise.resolve({ data: { assists: [] } });
      }
      return new Promise((_resolve, reject) => {
        deferred.unmount = { resolve: () => {}, reject, signal: config?.signal };
      });
    };
    await React.act(async () => {
      const pendingTab = findNodes(
        container,
        (node) => node.tagName === 'BUTTON' && node.textContent.startsWith('tabPending'),
      )[0];
      pendingTab.dispatchEvent({ type: 'click', bubbles: true, target: pendingTab });
    });
    await React.act(async () => {
      root.unmount();
    });
    assert.equal(deferred.unmount.signal?.aborted, true, 'unmount aborts in-flight poll');
    await React.act(async () => {
      deferred.unmount.reject(new Error('network error after unmount'));
      await Promise.resolve();
    });
    assert.equal(toastErrors.length, 0, 'unmounted poll rejection produces no stray error toast');
    assert.deepEqual(
      postCalls.map((call) => call.url),
      ['/channel-orders/simulate'],
      'only the expected simulate mutation posted',
    );

    console.log('Channel orders UI tests passed');
  } finally {
    Module._resolveFilename = originalResolveFilename;
    Module._load = originalLoad;
    (globalThis as any).document = prevDocument;
    (globalThis as any).window = prevWindow;
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
