import assert from 'node:assert/strict';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const FRONTEND_SRC = path.resolve(ROOT, 'frontend/src');
const serverClientPath = path.resolve(FRONTEND_SRC, 'lib/server-app-client.ts');
const Module = require('node:module') as {
  createRequire: (filename: string) => NodeRequire;
  _resolveFilename: (...args: unknown[]) => string;
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
};
const frontendRequire = Module.createRequire(path.resolve(ROOT, 'frontend/package.json'));
const originalResolveFilename = Module._resolveFilename;
const originalLoad = Module._load;

const storage = new Map<string, string>([['token', 'demo-token']]);
const requests: { url: string; body: { data: string; target: string } }[] = [];
const sent: string[] = [];

const fakeWindow: any = {
  location: { origin: 'http://localhost:3001' },
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  },
  open: () => null,
};
Object.assign(globalThis, { window: fakeWindow, localStorage: fakeWindow.localStorage });
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {
    userAgent: '',
    usb: {
      getDevices: async () => {
        sent.push('getDevices');
        return [];
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  },
});
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  if (String(url).endsWith('/api/health')) {
    return { json: async () => ({ demo: true }) } as Response;
  }
  requests.push({ url: String(url), body: JSON.parse(String(init?.body)) });
  return {} as Response;
}) as typeof fetch;

const demo = require('../frontend/src/lib/demo') as typeof import('../frontend/src/lib/demo');
const { printerService } =
  require('../frontend/src/lib/printer/PrinterService') as typeof import('../frontend/src/lib/printer/PrinterService');
const { downloadBlob } =
  require('../frontend/src/lib/download') as typeof import('../frontend/src/lib/download');

function popup(text: string) {
  const state = { closed: false };
  const target = {
    document: { body: { innerText: text } },
    close: () => {
      state.closed = true;
    },
  };
  return { state, target: target as unknown as Window };
}

function downloadedName(filename: string): string {
  const link = { href: '', download: '', click: () => {} };
  Object.assign(globalThis, {
    document: {
      createElement: () => link,
      body: { appendChild: () => {}, removeChild: () => {} },
    },
  });
  downloadBlob(new Blob(['x']), filename);
  return link.download;
}

async function run(): Promise<void> {
  assert.equal(demo.isDemoMode(), false, 'a device that never saw Demo mode prints normally');
  const live = popup('Live receipt');
  assert.equal(demo.captureDemoPrint(live.target, 'Browser receipt'), false);
  assert.equal(live.state.closed, false);
  assert.equal(requests.length, 0);
  assert.equal(downloadedName('sales.csv'), 'sales.csv');

  const seen: boolean[] = [];
  const unsubscribe = demo.subscribeDemoMode(() => seen.push(demo.isDemoMode()));
  assert.equal(await demo.loadDemoMode(), true, 'the server decides');
  assert.deepEqual(seen, [true], 'a late answer reaches subscribers');
  unsubscribe();
  storage.set('flo-demo-mode', 'true');

  const bytes = new Uint8Array([0x41, 0x0a]);
  await printerService.print(bytes);
  await printerService.printToConfiguredDevice(bytes, 'Counter printer');
  assert.deepEqual(sent, [], 'no USB device is looked up or written to');
  assert.deepEqual(
    requests.map((request) => request.body.target),
    ['USB printer', 'Counter printer'],
  );
  assert.equal(requests[0].url, 'http://localhost:3001/api/demo/virtual-prints');
  assert.equal(requests[0].body.data, Buffer.from(bytes).toString('base64'));
  console.log('✓ WebUSB jobs go to the virtual printer');

  const receipt = popup('Demo receipt');
  assert.equal(demo.captureDemoPrint(receipt.target, 'Browser receipt'), true);
  assert.equal(receipt.state.closed, true, 'the staging popup is closed');
  assert.equal(
    Buffer.from(requests.at(-1)!.body.data, 'base64').toString('utf8'),
    'Demo receipt\n',
  );
  console.log('✓ browser print dialogs are replaced');

  assert.equal(downloadedName('sales.csv'), 'DEMO-sales.csv');
  assert.equal(downloadedName('DEMO-sales.csv'), 'DEMO-sales.csv');
  console.log('✓ downloads are marked');

  globalThis.fetch = (async () => {
    throw new Error('offline');
  }) as typeof fetch;
  assert.equal(await demo.loadDemoMode(), true, 'an unreachable server never ends Demo mode');
  await printerService.print(bytes);
  assert.deepEqual(sent, [], 'a refused virtual print never falls back to a device');
  console.log('✓ failures stay in Demo mode');

  // Verify delayed /api/health and live-to-demo mode switches are confirmed before physical print.
  demo.setDemoMode(false);
  let resolveHealth!: (value: Response) => void;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url).endsWith('/api/health')) {
      return new Promise<Response>((resolve) => {
        resolveHealth = resolve;
      });
    }
    requests.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return {} as Response;
  }) as typeof fetch;

  const beforeReqs = requests.length;
  const printPending = printerService.print(bytes);
  const switchPopup = popup('Switched to demo');
  const capturePending = demo.captureDemoPrintAsync(switchPopup.target, 'Browser receipt');
  assert.deepEqual(sent, [], 'WebUSB waits for server mode before touching hardware');
  assert.equal(switchPopup.state.closed, false, 'browser print waits for server mode');
  resolveHealth({ ok: true, json: async () => ({ demo: true }) } as Response);
  await printPending;
  assert.equal(await capturePending, true, 'browser print diverts once server reports demo');
  assert.equal(switchPopup.state.closed, true, 'diverted popup closes');
  assert.deepEqual(sent, [], 'still no physical WebUSB access after mode switch');
  assert.equal(requests.length, beforeReqs + 2, 'both jobs routed to virtual printer');
  demo.setDemoMode(false);
  globalThis.fetch = (async (_url, options) => {
    assert.ok(options?.signal, 'health requests have a deadline');
    throw new Error('unreachable');
  }) as typeof fetch;
  await assert.rejects(printerService.print(bytes), /confirm printer mode/);
  assert.deepEqual(sent, [], 'an unconfirmed live mode never touches USB');
  console.log('✓ printing confirms server demo mode before physical output');

  await testPrintViaBrowserPopupCleanup();
  await testWebPrintAndPrintTestErrorToasts();
  await testDemoSettingsTabResetOnDelete();
  await testDemoBannerUnmountsVirtualPrintsOnNoPrinterRoute();
  await testTourHostStrictModeAndCleanup();
  await testServerStandaloneLogoutClearsSessionImmediately();
  await testServerStandaloneLogoutDuringInFlightSend();
  await testWebhooksCardDeliveryLogRefreshAndReplay();
  await testProductsBulkRemovalSearchScoping();
}

function makeBrowserPrintPopup(opts: { throwOnPrint?: boolean } = {}) {
  let closed = false;
  let closeCalls = 0;
  let printCalls = 0;
  const listeners = new Map<string, Set<() => void>>();
  const headChildren: unknown[] = [];
  const bodyChildren: unknown[] = [];
  const win = {
    get closed() {
      return closed;
    },
    document: {
      readyState: 'complete',
      head: {
        appendChild: (node: unknown) => headChildren.push(node),
      },
      body: {
        innerText: 'KITCHEN ORDER TICKET',
        replaceChildren: (...nodes: unknown[]) => {
          bodyChildren.length = 0;
          bodyChildren.push(...nodes);
        },
      },
      createElement: (tag: string) => ({ tagName: tag.toUpperCase(), textContent: '' }),
      importNode: (node: unknown) => node,
      open: () => {},
      write: () => {},
      close: () => {},
    },
    addEventListener: (type: string, fn: () => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    print: () => {
      printCalls += 1;
      if (opts.throwOnPrint) throw new Error('print dialog failed');
    },
    close: () => {
      closeCalls += 1;
      closed = true;
    },
    fireAfterPrint: () => {
      for (const fn of listeners.get('afterprint') ?? []) fn();
    },
  };
  return {
    win: win as unknown as Window,
    get closed() {
      return closed;
    },
    get closeCalls() {
      return closeCalls;
    },
    get printCalls() {
      return printCalls;
    },
    fireAfterPrint: win.fireAfterPrint,
  };
}

async function testPrintViaBrowserPopupCleanup(): Promise<void> {
  const prevDOMParser = (globalThis as any).DOMParser;
  const prevOpen = fakeWindow.open;
  (globalThis as any).DOMParser = class {
    parseFromString(html: string) {
      return {
        querySelectorAll: () => [],
        body: { childNodes: [{ textContent: html }] },
      };
    }
  };
  try {
    // 1. /api/health failure when printViaBrowser opens its own popup closes the popup and never prints.
    demo.setDemoMode(false);
    const leakedPopup = makeBrowserPrintPopup();
    fakeWindow.open = () => leakedPopup.win;
    globalThis.fetch = (async () => ({ ok: false, status: 500 }) as Response) as typeof fetch;
    await assert.rejects(
      printerService.printViaBrowser('<p>KOT</p>', 80),
      /Cannot confirm printer mode/,
    );
    assert.equal(leakedPopup.closed, true, 'failed mode check closes self-opened popup');
    assert.equal(leakedPopup.closeCalls, 1, 'popup closed cleanly once');
    assert.equal(leakedPopup.printCalls, 0, 'failed mode check never invokes print()');

    // 2. printWindow.print() throwing in confirmed live mode still closes the popup.
    const throwPopup = makeBrowserPrintPopup({ throwOnPrint: true });
    fakeWindow.open = () => throwPopup.win;
    globalThis.fetch = (async () =>
      ({ ok: true, json: async () => ({ demo: false }) }) as Response) as typeof fetch;
    await assert.rejects(printerService.printViaBrowser('<p>KOT</p>', 80), /print dialog failed/);
    assert.equal(throwPopup.closed, true, 'print() error closes popup');

    // 3. Confirmed live mode opens print dialog and closes on afterprint.
    const okPopup = makeBrowserPrintPopup();
    fakeWindow.open = () => okPopup.win;
    const prevSetTimeout = globalThis.setTimeout;
    const scheduled: ReturnType<typeof setTimeout>[] = [];
    globalThis.setTimeout = ((fn: () => void, ms?: number) => {
      const id = prevSetTimeout(fn, ms);
      scheduled.push(id);
      return id;
    }) as typeof setTimeout;
    try {
      await printerService.printViaBrowser('<p>KOT</p>', 80);
      assert.equal(okPopup.printCalls, 1, 'confirmed live mode prints once');
      assert.equal(okPopup.closed, false, 'popup remains open until afterprint');
      okPopup.fireAfterPrint();
      assert.equal(okPopup.closed, true, 'afterprint closes popup');
    } finally {
      for (const id of scheduled) clearTimeout(id);
      globalThis.setTimeout = prevSetTimeout;
    }
    console.log('✓ PrinterService.printViaBrowser closes popup on mode-check or print errors');
  } finally {
    fakeWindow.open = prevOpen;
    if (prevDOMParser === undefined) delete (globalThis as any).DOMParser;
    else (globalThis as any).DOMParser = prevDOMParser;
  }
}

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
      open: false,
      defaultValue: '',
      defaultChecked: false,
      type: tagName.toUpperCase() === 'INPUT' ? 'text' : '',
      name: '',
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
        this.attributes.set(k, String(v));
        if (k === 'disabled') this.disabled = true;
        if (k === 'readonly') this.readOnly = true;
        if (k === 'type') this.type = String(v);
        if (k === 'name') this.name = String(v);
        if (k === 'value') internalValue = String(v);
        if (k === 'open') this.open = true;
      },
      removeAttribute(k: string) {
        this.attributes.delete(k);
        if (k === 'disabled') this.disabled = false;
        if (k === 'readonly') this.readOnly = false;
        if (k === 'open') this.open = false;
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
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(listener);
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
        if (this.ownerDocument) this.ownerDocument.activeElement = this;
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
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type)!.add(listener);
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
    querySelectorAll(selector: string) {
      const nameMatch = selector.match(/name="([^"]+)"/);
      if (nameMatch) {
        return findNodes(doc.body, (n) => n.tagName === 'INPUT' && n.name === nameMatch[1]);
      }
      return [];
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

async function withReactTestEnv<T>(
  mockLoad: (request: string) => unknown,
  fn: (ctx: {
    React: typeof import('react');
    createRoot: typeof import('react-dom/client').createRoot;
    doc: any;
    container: any;
    win: any;
  }) => Promise<T>,
): Promise<T> {
  const reactPath = frontendRequire.resolve('react');
  const reactJsxRuntimePath = frontendRequire.resolve('react/jsx-runtime');
  const reactDomPath = frontendRequire.resolve('react-dom');
  const reactDomClientPath = frontendRequire.resolve('react-dom/client');
  const { doc, container } = createTestDom();
  const prevWindow = (globalThis as any).window;
  const prevDocument = (globalThis as any).document;
  const prevActEnv = (globalThis as any).IS_REACT_ACT_ENVIRONMENT;

  const win: any = Object.assign(doc, {
    location: { origin: 'http://localhost:3001', pathname: '/', search: '' },
    localStorage: fakeWindow.localStorage,
    open: () => null,
    setTimeout,
    clearTimeout,
  });

  (globalThis as any).document = doc;
  (globalThis as any).window = win;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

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
    else if (request.startsWith('@/'))
      resolvedRequest = path.resolve(FRONTEND_SRC, request.slice(2));
    else if (request.startsWith('@shared/'))
      resolvedRequest = path.resolve(ROOT, 'shared', request.slice('@shared/'.length));
    else if (request.startsWith('@print/'))
      resolvedRequest = path.resolve(ROOT, 'shared/print', request.slice('@print/'.length));
    return originalResolveFilename.call(this, resolvedRequest, parent, isMain, options);
  };

  const React = frontendRequire('react') as typeof import('react');
  const { createRoot } = frontendRequire('react-dom/client') as typeof import('react-dom/client');
  const Icon = () => null;

  Module._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === 'lucide-react') return new Proxy({}, { get: () => Icon });
    if (request === '@/components/ui/button') {
      return {
        Button: ({ children, ...rest }: any) => React.createElement('button', rest, children),
      };
    }
    const mocked = mockLoad(request);
    if (mocked !== undefined) return mocked;
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    return await fn({ React, createRoot, doc, container, win });
  } finally {
    Module._resolveFilename = originalResolveFilename;
    Module._load = originalLoad;
    (globalThis as any).window = prevWindow;
    (globalThis as any).document = prevDocument;
    if (prevActEnv === undefined) delete (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
    else (globalThis as any).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
  }
}

async function testWebPrintAndPrintTestErrorToasts(): Promise<void> {
  const toastErrors: string[] = [];
  const toastMock = Object.assign(() => {}, {
    success: () => {},
    error: (msg: string) => toastErrors.push(msg),
  });
  const webPrintPath = path.resolve(FRONTEND_SRC, 'lib/printer/web-print.ts');
  const printTestPath = path.resolve(FRONTEND_SRC, 'app/(dashboard)/print-test/page.tsx');
  delete require.cache[webPrintPath];
  delete require.cache[printTestPath];

  await withReactTestEnv(
    (request) => {
      if (request === 'react-hot-toast')
        return { __esModule: true, default: toastMock, toast: toastMock };
      if (request === 'use-intl') {
        return {
          useTranslations: () => (key: string, params?: Record<string, string>) =>
            params?.message ? `${key}:${params.message}` : key,
        };
      }
      if (request === '@/lib/demo') return demo;
      if (request === '@/lib/printer/print-document') {
        return {
          buildFrontendBillDocument: () => ({
            direction: { base: 'ltr' },
            blocks: [],
          }),
          ensurePrintLanguagesLoaded: async () => [],
          printLabelResolver: (key: string) => key,
          resolveBillPrintLanguages: () => ['en'],
          resolveReadyBillPrintLanguages: async () => ['en'],
        };
      }
      if (request === '@/hooks/usePrinter') {
        class PrintCancelledOnTenantChangeError extends Error {}
        let currentMethod: 'browser' | 'escpos' = 'browser';
        return {
          PrintCancelledOnTenantChangeError,
          isPrintCancelledOnTenantChangeError: (err: unknown) =>
            err instanceof PrintCancelledOnTenantChangeError,
          usePrinterStore: () => {
            const React = frontendRequire('react');
            const [method, setMethod] = React.useState<'browser' | 'escpos'>(currentMethod);
            return {
              printBill: async () => {
                throw new Error('');
              },
              printTaxBill: async () => [],
              printKot: async () => [],
              printMethod: method,
              setPrintMethod: (next: 'browser' | 'escpos') => {
                currentMethod = next;
                setMethod(next);
              },
              downloadLastReceipt: () => {},
              lastPrintedBytes: null,
              status: 'disconnected',
            };
          },
        };
      }
      if (request === '@/hooks/useReceiptSettingsSync') {
        return { ensureReceiptSettingsLoaded: async () => true };
      }
      if (request === '@/lib/printer/warnings-toast') {
        return {
          showPrintLanguageLoadErrorsToast: () => {},
          showPrintWarningsToast: () => {},
        };
      }
      if (request === '@/store/pos-settings') {
        const state = {
          kotPrintingEnabled: true,
          printerPaperSize: 'thermal58',
          billShowLargeOrderNumber: false,
        };
        const hook: any = (sel?: (s: typeof state) => unknown) => (sel ? sel(state) : state);
        hook.getState = () => state;
        return { usePosSettingsStore: hook };
      }
      if (request === '@/store/auth') {
        const state = { currentTenant: { id: 1, country: 'US', currency: 'USD', timezone: 'UTC' } };
        const hook: any = (sel?: (s: typeof state) => unknown) => (sel ? sel(state) : state);
        hook.getState = () => state;
        return { useAuthStore: hook };
      }
      if (request === '@/lib/printer/PrinterService') return { printerService };
      if (request === '@/lib/printer/kot-web-print') {
        return {
          generateKotHtml: () => '<p>KOT</p>',
          resolveReadyKotTicketLanguage: async () => 'en',
        };
      }
      if (request === '@/lib/whatsapp-share') {
        return { shareBillViaWhatsApp: async () => true, getWhatsAppMessage: () => '' };
      }
      return undefined;
    },
    async ({ React, createRoot, container, win }) => {
      const { printWebBill } = require(
        webPrintPath,
      ) as typeof import('../frontend/src/lib/printer/web-print');
      const PrintTestPage = require(printTestPath).default;

      // 1. Direct printWebBill rejects with the real mode-check error without emitting a generic toast.
      demo.setDemoMode(false);
      globalThis.fetch = (async () => ({ ok: false, status: 500 }) as Response) as typeof fetch;
      const directPopup = makeBrowserPrintPopup();
      await assert.rejects(
        printWebBill(
          { id: 1, items: [] } as any,
          { business_name: 'Cafe', currency: 'USD', country: 'US', timezone: 'UTC' },
          { languages: ['en'] as any },
          directPopup.win,
        ),
        /Cannot confirm printer mode\. Check the connection and retry\./,
      );
      assert.equal(directPopup.closed, true, 'web-print closes popup on mode-check failure');
      assert.equal(directPopup.printCalls, 0, 'web-print never prints on mode-check failure');
      assert.deepEqual(toastErrors, [], 'web-print emits no redundant generic toast');

      // 2. PrintTestPage surfaces a single toast containing the real mode-check error.
      const pagePopup = makeBrowserPrintPopup();
      win.open = () => pagePopup.win;
      const root = createRoot(container);
      await React.act(async () => {
        root.render(React.createElement(PrintTestPage));
      });
      const runTestBtn = findNodes(
        container,
        (node) => node.tagName === 'BUTTON' && node.textContent.includes('runTest'),
      )[0];
      assert.ok(runTestBtn, 'Run Test button rendered');
      await React.act(async () => {
        runTestBtn.dispatchEvent({ type: 'click', bubbles: true, target: runTestBtn });
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      assert.deepEqual(
        toastErrors,
        ['failedWithReason:Cannot confirm printer mode. Check the connection and retry.'],
        'PrintTestPage shows exactly one toast with the real mode-check error',
      );

      // 3. When a print error has an empty message, PrintTestPage falls back to somethingWrong.
      toastErrors.length = 0;
      const escposBtn = findNodes(
        container,
        (node) => node.tagName === 'BUTTON' && node.textContent.includes('escpos'),
      )[0];
      assert.ok(escposBtn, 'ESC/POS method button rendered');
      await React.act(async () => {
        escposBtn.dispatchEvent({ type: 'click', bubbles: true, target: escposBtn });
      });
      await React.act(async () => {
        runTestBtn.dispatchEvent({ type: 'click', bubbles: true, target: runTestBtn });
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      assert.deepEqual(
        toastErrors,
        ['failedWithReason:somethingWrong'],
        'PrintTestPage falls back to somethingWrong when error has no message',
      );
      await React.act(async () => {
        root.unmount();
      });
      console.log('✓ web-print and print-test surface a single actionable error toast');
    },
  );
  delete require.cache[webPrintPath];
  delete require.cache[printTestPath];
}

async function testDemoSettingsTabResetOnDelete(): Promise<void> {
  const demoTabPath = path.resolve(FRONTEND_SRC, 'components/settings/DemoSettingsTab.tsx');
  delete require.cache[demoTabPath];
  let hasDemoData = true;
  const posts: { url: string; body: any }[] = [];
  const toastMock = Object.assign(() => {}, { success: () => {}, error: () => {} });

  const stableT = (key: string) => key;
  await withReactTestEnv(
    (request) => {
      if (request === 'react-hot-toast')
        return { __esModule: true, default: toastMock, toast: toastMock };
      if (request === 'use-intl') return { useTranslations: () => stableT };
      if (request === '@/hooks/use-confirm') {
        return { useConfirm: () => ({ confirm: async () => true, ConfirmDialog: null }) };
      }
      if (request === '@/components/settings/SettingsTabShell') {
        return {
          SettingsTabShell: ({ children }: any) => children,
        };
      }
      if (request === '@/components/settings/MasterPinPrompt') {
        const React = frontendRequire('react');
        return {
          MasterPinPrompt: ({ open, onSubmit }: any) =>
            open
              ? React.createElement(
                  'button',
                  { 'data-testid': 'submit-pin', onClick: () => void onSubmit('1234') },
                  'submit-pin',
                )
              : null,
        };
      }
      if (request === '@/lib/api') {
        return {
          __esModule: true,
          default: {
            get: async (url: string) => {
              assert.equal(url, '/demo/status');
              return {
                data: {
                  demo: false,
                  supported: true,
                  has_demo_data: hasDemoData,
                  blockers: { open_shifts: [], active_orders: [] },
                },
              };
            },
            post: async (url: string, body: any) => {
              posts.push({ url, body });
              if (url === '/demo/delete') {
                hasDemoData = false;
                return { data: { success: true, restarting: false } };
              }
              return { data: { success: true, restarting: true } };
            },
          },
        };
      }
      return undefined;
    },
    async ({ React, createRoot, container }) => {
      const DemoSettingsTab = require(demoTabPath).default;
      const root = createRoot(container);
      await React.act(async () => {
        root.render(React.createElement(DemoSettingsTab, { isActive: true }));
      });

      const radioFor = (labelText: string) =>
        findNodes(
          container,
          (node) => node.tagName === 'LABEL' && node.textContent.includes(labelText),
        )[0]?.childNodes.find((child: any) => child.tagName === 'INPUT');

      const resumeRadio = radioFor('seedResume');
      assert.ok(resumeRadio, 'resume radio rendered when demo data exists');
      await React.act(async () => {
        resumeRadio.checked = true;
        resumeRadio.dispatchEvent({ type: 'click', bubbles: true, target: resumeRadio });
      });
      assert.equal(resumeRadio.checked, true, 'resume radio selected');
      assert.equal(
        findNodes(container, (node) => node.tagName === 'LABEL' && node.textContent === 'history')
          .length,
        0,
        'history checkbox hidden while resume is selected',
      );

      // Delete demo data with Master PIN while resume is selected.
      const deleteBtn = findNodes(
        container,
        (node) => node.tagName === 'BUTTON' && node.textContent === 'delete',
      )[0];
      await React.act(async () => {
        deleteBtn.dispatchEvent({ type: 'click', bubbles: true, target: deleteBtn });
      });
      const submitPinBtn = findNodes(
        container,
        (node) => node.tagName === 'BUTTON' && node.textContent === 'submit-pin',
      )[0];
      await React.act(async () => {
        submitPinBtn.dispatchEvent({ type: 'click', bubbles: true, target: submitPinBtn });
      });

      assert.equal(radioFor('seedResume'), undefined, 'resume option disappears after deletion');
      const copyRadio = radioFor('seedCopy');
      assert.ok(copyRadio?.checked, 'copy radio is checked after deleting demo data');
      assert.equal(
        findNodes(container, (node) => node.tagName === 'LABEL' && node.textContent === 'history')
          .length,
        1,
        'history checkbox is restored after deletion',
      );

      // Confirm and enter demo mode; must submit seed: 'copy', never orphaned 'resume'.
      const confirmCheckbox = findNodes(
        container,
        (node) => node.tagName === 'LABEL' && node.textContent === 'confirm',
      )[0].childNodes.find((child: any) => child.tagName === 'INPUT');
      await React.act(async () => {
        confirmCheckbox.checked = true;
        confirmCheckbox.dispatchEvent({ type: 'click', bubbles: true, target: confirmCheckbox });
      });
      const startBtn = findNodes(
        container,
        (node) => node.tagName === 'BUTTON' && node.textContent === 'start',
      )[0];
      await React.act(async () => {
        startBtn.dispatchEvent({ type: 'click', bubbles: true, target: startBtn });
      });
      const enterPinBtn = findNodes(
        container,
        (node) => node.tagName === 'BUTTON' && node.textContent === 'submit-pin',
      )[0];
      await React.act(async () => {
        enterPinBtn.dispatchEvent({ type: 'click', bubbles: true, target: enterPinBtn });
      });

      const enterPost = posts.find((entry) => entry.url === '/demo/enter');
      assert.deepEqual(
        enterPost?.body,
        { seed: 'copy', history: true, confirm: true },
        'Start Demo mode submits valid copy seed after demo data deletion',
      );
      await React.act(async () => {
        root.unmount();
      });
      console.log('✓ DemoSettingsTab resets orphaned resume seed after deleting demo data');
    },
  );
  delete require.cache[demoTabPath];
}

async function testWebhooksCardDeliveryLogRefreshAndReplay(): Promise<void> {
  const webhooksCardPath = path.resolve(
    FRONTEND_SRC,
    'components/settings/integrations/WebhooksCard.tsx',
  );
  delete require.cache[webhooksCardPath];

  const deliveryGets = { 'wh-1': 0, 'wh-2': 0 };
  let onChangeCalls = 0;
  let serverWebhook = {
    id: 'wh-1',
    label: 'QA Fail Hook',
    url: 'https://example.test/fail',
    enabled: true,
    event_types: ['order.created'],
    api_key_id: null,
    needs_secret: false,
    pending: 0,
    dead: 0,
    last_error: null as string | null,
  };
  const siblingWebhook = {
    id: 'wh-2',
    label: 'Sibling Hook',
    url: 'https://example.test/sibling',
    enabled: true,
    event_types: ['order.created'],
    api_key_id: null,
    needs_secret: false,
    pending: 0,
    dead: 0,
    last_error: null as string | null,
  };
  let serverDeliveries: any[] = [];
  let deferredDeliveryGet: { reject: (err: Error) => void } | null = null;
  let deferNextWh1Get = false;
  let failNextWh1Get = false;
  const toastErrors: string[] = [];
  const toastMock = Object.assign(() => {}, {
    success: () => {},
    error: (msg: string) => toastErrors.push(msg),
  });

  const stableWebhooksT = (key: string, params?: Record<string, unknown>) =>
    params ? `${key}:${JSON.stringify(params)}` : key;

  await withReactTestEnv(
    (request) => {
      if (request === 'react-hot-toast')
        return { __esModule: true, default: toastMock, toast: toastMock };
      if (request === 'use-intl') {
        return { useTranslations: () => stableWebhooksT };
      }
      if (request === '@/hooks/use-confirm') {
        return { useConfirm: () => ({ confirm: async () => true, ConfirmDialog: null }) };
      }
      if (request === '@/hooks/useFormatDate') {
        return { useFormatDate: () => ({ formatDateTime: (v: string) => v }) };
      }
      if (request === '@/components/settings/Toggle') {
        return { Toggle: () => null };
      }
      if (request === '@/lib/api') {
        return {
          __esModule: true,
          default: {
            get: async (url: string) => {
              if (url === '/integrations/webhooks/wh-1/deliveries') {
                deliveryGets['wh-1'] += 1;
                if (deferNextWh1Get) {
                  deferNextWh1Get = false;
                  return new Promise((_, reject) => {
                    deferredDeliveryGet = { reject };
                  });
                }
                if (failNextWh1Get) {
                  failNextWh1Get = false;
                  throw new Error('latest deliveries failure');
                }
                return { data: { deliveries: [...serverDeliveries] } };
              }
              if (url === '/integrations/webhooks/wh-2/deliveries') {
                deliveryGets['wh-2'] += 1;
                return { data: { deliveries: [] } };
              }
              return { data: {} };
            },
            post: async (url: string) => {
              if (url === '/integrations/webhooks/wh-1/test') {
                serverWebhook = {
                  ...serverWebhook,
                  pending: 0,
                  dead: 1,
                  last_error: 'The receiver answered 500',
                };
                serverDeliveries = [
                  {
                    id: 10,
                    event_type: 'webhook.test',
                    status: 'dead',
                    attempts: 1,
                    created_at: '2026-12-02T12:00:00Z',
                    last_error: 'The receiver answered 500',
                  },
                ];
                return { data: { delivery: serverDeliveries[0] } };
              }
              if (url === '/integrations/webhooks/wh-1/secret') {
                return { data: { secret: 'whsec_rotated' } };
              }
              if (url === '/integrations/deliveries/10/replay') {
                serverWebhook = {
                  ...serverWebhook,
                  pending: 1,
                  dead: 0,
                  last_error: null,
                };
                serverDeliveries = [
                  {
                    id: 10,
                    event_type: 'webhook.test',
                    status: 'pending',
                    attempts: 0,
                    created_at: '2026-12-02T12:00:00Z',
                    last_error: null,
                  },
                ];
                return { data: { ok: true } };
              }
              return { data: {} };
            },
          },
        };
      }
      return undefined;
    },
    async ({ React, createRoot, container }) => {
      const { WebhooksCard } = require(webhooksCardPath);
      function Host() {
        const [webhooks, setWebhooks] = React.useState([serverWebhook, siblingWebhook]);
        return React.createElement(WebhooksCard, {
          webhooks,
          keys: [],
          supported: true,
          paused: null,
          onChange: async () => {
            onChangeCalls += 1;
            setWebhooks([{ ...serverWebhook }, { ...siblingWebhook }]);
          },
        });
      }

      const root = createRoot(container);
      await React.act(async () => {
        root.render(React.createElement(Host));
      });
      assert.deepEqual(
        deliveryGets,
        { 'wh-1': 0, 'wh-2': 0 },
        'closed DeliveryLog does not fetch on mount',
      );

      // Expand both Delivery logs -> each fetches once.
      const [details, siblingDetails] = findNodes(container, (node) => node.tagName === 'DETAILS');
      assert.ok(details && siblingDetails, 'Delivery log details rendered for both webhooks');
      await React.act(async () => {
        details.open = true;
        details.dispatchEvent({ type: 'toggle', bubbles: false, target: details });
        siblingDetails.open = true;
        siblingDetails.dispatchEvent({ type: 'toggle', bubbles: false, target: siblingDetails });
      });
      assert.deepEqual(
        deliveryGets,
        { 'wh-1': 1, 'wh-2': 1 },
        'opening Delivery logs fetches each webhook once',
      );
      assert.ok(details.textContent.includes('noDeliveries'), 'shows empty state initially');

      // Click Send test event on wh-1 -> refreshes wh-1 exactly once without touching wh-2.
      const testBtn = findNodes(
        container,
        (node) => node.tagName === 'BUTTON' && node.textContent === 'test',
      )[0];
      await React.act(async () => {
        testBtn.dispatchEvent({ type: 'click', bubbles: true, target: testBtn });
      });
      assert.deepEqual(
        deliveryGets,
        { 'wh-1': 2, 'wh-2': 1 },
        'Send test event re-fetches only the targeted open Delivery log once',
      );
      assert.ok(
        details.textContent.includes('webhook.test') &&
          details.textContent.includes('statusDead') &&
          details.textContent.includes('The receiver answered 500'),
        'expanded Delivery log immediately shows the new test delivery',
      );
      assert.ok(
        container.textContent.includes('counts:{"pending":0,"dead":1}'),
        'parent card shows failed count after test event',
      );

      // Click Send again on wh-1 -> refreshes wh-1 exactly once and updates parent counts/error without touching wh-2.
      const onChangeBeforeReplay = onChangeCalls;
      const resendBtn = findNodes(
        details,
        (node) => node.tagName === 'BUTTON' && node.textContent === 'resend',
      )[0];
      assert.ok(resendBtn, 'Send again button rendered for dead delivery');
      await React.act(async () => {
        resendBtn.dispatchEvent({ type: 'click', bubbles: true, target: resendBtn });
      });
      assert.equal(
        onChangeCalls,
        onChangeBeforeReplay + 1,
        'Send again refreshes parent webhook list',
      );
      assert.deepEqual(
        deliveryGets,
        { 'wh-1': 3, 'wh-2': 1 },
        'Send again re-fetches only the targeted Delivery log once',
      );
      assert.ok(
        details.textContent.includes('statusPending'),
        'Delivery log row immediately updates to pending',
      );
      assert.ok(
        container.textContent.includes('counts:{"pending":1,"dead":0}'),
        'parent webhook counts update immediately after Send again',
      );
      assert.equal(
        container.textContent.includes('The receiver answered 500'),
        false,
        'stale parent error clears immediately after Send again',
      );

      // Unrelated mutation (rotate secret) refreshes parent list without re-fetching any open Delivery log.
      const onChangeBeforeRotate = onChangeCalls;
      const rotateBtn = findNodes(
        container,
        (node) => node.tagName === 'BUTTON' && node.textContent === 'newSecret',
      )[0];
      assert.ok(rotateBtn, 'Rotate secret button rendered');
      await React.act(async () => {
        rotateBtn.dispatchEvent({ type: 'click', bubbles: true, target: rotateBtn });
      });
      assert.equal(
        onChangeCalls,
        onChangeBeforeRotate + 1,
        'rotate secret refreshes parent webhook list',
      );
      assert.deepEqual(
        deliveryGets,
        { 'wh-1': 3, 'wh-2': 1 },
        'unrelated webhook mutation does not re-fetch open Delivery logs',
      );

      // Collapse Delivery log, then click Send test event -> closed log must NOT fetch.
      await React.act(async () => {
        details.open = false;
        details.dispatchEvent({ type: 'toggle', bubbles: false, target: details });
      });
      await React.act(async () => {
        testBtn.dispatchEvent({ type: 'click', bubbles: true, target: testBtn });
      });
      assert.deepEqual(
        deliveryGets,
        { 'wh-1': 3, 'wh-2': 1 },
        'closed Delivery log does not fetch deliveries on Send test event',
      );

      // Out-of-order stale GET failure must not toast after a newer refresh succeeds.
      toastErrors.length = 0;
      deferNextWh1Get = true;
      await React.act(async () => {
        details.open = true;
        details.dispatchEvent({ type: 'toggle', bubbles: false, target: details });
      });
      assert.ok(deferredDeliveryGet, 'stale deliveries GET is pending');
      await React.act(async () => {
        testBtn.dispatchEvent({ type: 'click', bubbles: true, target: testBtn });
      });
      toastErrors.length = 0;
      await React.act(async () => {
        deferredDeliveryGet!.reject(new Error('stale deliveries failure'));
        await Promise.resolve();
      });
      assert.deepEqual(
        toastErrors,
        [],
        'stale failed deliveries request emits no error toast after a newer request succeeds',
      );

      // A failing latest deliveries request still reports an error toast.
      failNextWh1Get = true;
      await React.act(async () => {
        details.open = false;
        details.dispatchEvent({ type: 'toggle', bubbles: false, target: details });
      });
      await React.act(async () => {
        details.open = true;
        details.dispatchEvent({ type: 'toggle', bubbles: false, target: details });
      });
      assert.deepEqual(
        toastErrors,
        ['failed'],
        'latest failed deliveries request still emits an error toast',
      );

      await React.act(async () => {
        root.unmount();
      });
      console.log(
        '✓ WebhooksCard refreshes expanded Delivery log and parent counts on test/replay',
      );
    },
  );
  delete require.cache[webhooksCardPath];
}

async function testProductsBulkRemovalSearchScoping(): Promise<void> {
  const productsPagePath = path.resolve(FRONTEND_SRC, 'app/(dashboard)/products/page.tsx');
  delete require.cache[productsPagePath];

  let currentBulkSelection: { entity: string; ids: string[] } | null = null;
  let currentTabParam = 'categories';
  const toastMock = Object.assign(() => {}, { success: () => {}, error: () => {} });

  const stableProductsT = (key: string, params?: Record<string, string>) =>
    params?.name ? `${key}:${params.name}` : key;
  const stableRouter = { replace: () => {}, push: () => {} };

  await withReactTestEnv(
    (request) => {
      if (request === 'next/navigation') {
        return {
          useRouter: () => stableRouter,
          useSearchParams: () => new URLSearchParams(`tab=${currentTabParam}`),
        };
      }
      if (request === 'next/dynamic') return () => () => null;
      if (request === 'react-hot-toast')
        return { __esModule: true, default: toastMock, toast: toastMock };
      if (request === 'use-intl') {
        return { useTranslations: () => stableProductsT };
      }
      if (request === '@/store/auth') {
        const state = {
          currentTenant: {
            id: 1,
            currency: 'USD',
            country: 'US',
            timezone: 'UTC',
            business_type: 'restaurant',
            permissions: ['catalog.manage'],
          },
        };
        const hook: any = (sel?: (s: typeof state) => unknown) => (sel ? sel(state) : state);
        hook.getState = () => state;
        return { useAuthStore: hook };
      }
      if (request === '@/components/ui/tabs') {
        const React = frontendRequire('react');
        const Ctx = React.createContext({ value: '', onValueChange: (_v: string) => {} });
        return {
          Tabs: ({ value, onValueChange, children }: any) =>
            React.createElement(Ctx.Provider, { value: { value, onValueChange } }, children),
          TabsList: ({ children }: any) => React.createElement('div', null, children),
          TabsTrigger: ({ value, children }: any) => {
            const ctx = React.useContext(Ctx);
            return React.createElement(
              'button',
              { 'data-tab': value, onClick: () => ctx.onValueChange(value) },
              children,
            );
          },
          TabsContent: ({ value, children }: any) => {
            const ctx = React.useContext(Ctx);
            return ctx.value === value ? React.createElement('div', null, children) : null;
          },
        };
      }
      if (request === '@/hooks/useFormatCurrency')
        return { useFormatCurrency: () => (n: number) => `$${n}` };
      if (request === '@/hooks/useAmountFormat') return { useAmountFormat: () => ({}) };
      if (request === '@/hooks/use-confirm') {
        return { useConfirm: () => ({ confirm: async () => true, ConfirmDialog: null }) };
      }
      if (request === '@/lib/permissions') return { tenantCan: () => true };
      if (request === '@/components/pos/DietaryBadge')
        return { __esModule: true, default: () => null, tagLabel: (x: string) => x };
      if (request === '@/components/products/ImageUploader')
        return { __esModule: true, default: () => null };
      if (request === '@/components/products/MenuImportReview') {
        return { __esModule: true, default: () => null, MenuImportIssues: () => null };
      }
      if (request === '@/components/ui/CurrencyAmountInput')
        return { __esModule: true, default: () => null };
      if (request === '@/components/audit/EntityHistory') return { HistoryButton: () => null };
      if (request === '@/components/removal/ArchivedButton') return { ArchivedButton: () => null };
      if (request === '@/components/removal/ClearCatalogButton')
        return { ClearCatalogButton: () => null };
      if (request === '@/components/removal/RemovalDialog') return { RemovalDialog: () => null };
      if (request === '@/components/removal/BulkRemovalDialog') {
        return {
          BulkRemovalDialog: ({ selection }: any) => {
            currentBulkSelection = selection;
            return null;
          },
        };
      }
      if (request === '@/lib/api') {
        return {
          __esModule: true,
          default: {
            get: async (url: string) => {
              if (url.startsWith('/products')) {
                return {
                  data: {
                    products: [
                      {
                        id: 'prod-coffee',
                        name: 'Iced Coffee',
                        price: 60,
                        category_id: 'cat-drinks',
                        is_active: true,
                      },
                      {
                        id: 'prod-croissant',
                        name: 'Butter Croissant',
                        price: 75,
                        category_id: 'cat-pastries',
                        is_active: true,
                      },
                      {
                        id: 'prod-sandwich',
                        name: 'Club Sandwich',
                        price: 120,
                        category_id: 'cat-sandwiches',
                        is_active: true,
                      },
                    ],
                  },
                };
              }
              if (url === '/categories') {
                return {
                  data: {
                    categories: [
                      { id: 'cat-drinks', name: 'Drinks', is_active: true, sort_order: 1 },
                      { id: 'cat-pastries', name: 'Pastries', is_active: true, sort_order: 2 },
                      { id: 'cat-food', name: 'Food', is_active: true, sort_order: 3 },
                      {
                        id: 'cat-sandwiches',
                        name: 'Sandwiches',
                        parent_id: 'cat-food',
                        is_active: true,
                        sort_order: 4,
                      },
                    ],
                  },
                };
              }
              if (url === '/addon-groups') return { data: { addon_groups: [] } };
              if (url === '/tax/categories') return { data: { categories: [] } };
              return { data: {} };
            },
          },
        };
      }
      return undefined;
    },
    async ({ React, createRoot, container }) => {
      const ProductsPage = require(productsPagePath).default;
      const root = createRoot(container);
      await React.act(async () => {
        root.render(React.createElement(ProductsPage));
      });

      const getSearch = () =>
        findNodes(
          container,
          (n) => n.tagName === 'INPUT' && n.getAttribute('id') === 'products-search',
        )[0];
      const setSearch = async (text: string) => {
        const input = getSearch();
        await React.act(async () => {
          input.value = text;
          input.dispatchEvent({ type: 'input', bubbles: true, target: input });
        });
      };
      const getRemoveBtn = () =>
        findNodes(
          container,
          (n) => n.tagName === 'BUTTON' && n.textContent.includes('removeSelected'),
        )[0];
      const getCheckboxByLabel = (label: string) =>
        findNodes(
          container,
          (n) =>
            n.tagName === 'INPUT' &&
            n.type === 'checkbox' &&
            n.getAttribute('aria-label') === label,
        )[0];

      // 1. Categories tab: select Drinks, then filter to "Food" (hiding Drinks).
      const drinksCheckbox = getCheckboxByLabel('selectRecord:Drinks');
      assert.ok(drinksCheckbox, 'Drinks checkbox rendered');
      await React.act(async () => {
        drinksCheckbox.checked = true;
        drinksCheckbox.dispatchEvent({ type: 'click', bubbles: true, target: drinksCheckbox });
      });
      assert.equal(getRemoveBtn()?.textContent.trim(), 'removeSelected (1)');

      await setSearch('Food');
      assert.equal(
        getRemoveBtn(),
        undefined,
        'Remove selected button hides when only hidden categories are selected',
      );

      // Select all visible categories (Food + Sandwiches) and open BulkRemovalDialog.
      const catSelectAll = getCheckboxByLabel('removeSelected');
      await React.act(async () => {
        catSelectAll.checked = true;
        catSelectAll.dispatchEvent({ type: 'click', bubbles: true, target: catSelectAll });
      });
      assert.equal(getRemoveBtn()?.textContent.trim(), 'removeSelected (2)');
      await React.act(async () => {
        getRemoveBtn().dispatchEvent({ type: 'click', bubbles: true, target: getRemoveBtn() });
      });
      assert.deepEqual(
        currentBulkSelection,
        { entity: 'category', ids: ['cat-food', 'cat-sandwiches'] },
        'BulkRemovalDialog only receives visible filtered categories, never hidden Drinks',
      );

      // Uncheck visible select-all -> Remove selected disappears instead of leaking hidden Drinks.
      await React.act(async () => {
        catSelectAll.checked = false;
        catSelectAll.dispatchEvent({ type: 'click', bubbles: true, target: catSelectAll });
      });
      assert.equal(
        getRemoveBtn(),
        undefined,
        'unchecking visible rows leaves zero removable selection',
      );

      // Clear search -> Drinks is visible again and counted accurately.
      await setSearch('');
      assert.equal(getRemoveBtn()?.textContent.trim(), 'removeSelected (1)');

      // 2. Products tab: select Iced Coffee, then filter to "Croissant" (hiding Iced Coffee).
      currentTabParam = 'products';
      const productsTabBtn = findNodes(
        container,
        (n) => n.tagName === 'BUTTON' && n.getAttribute('data-tab') === 'products',
      )[0];
      await React.act(async () => {
        productsTabBtn.dispatchEvent({ type: 'click', bubbles: true, target: productsTabBtn });
      });
      const coffeeCheckbox = getCheckboxByLabel('selectRecord:Iced Coffee');
      assert.ok(coffeeCheckbox, 'Iced Coffee checkbox rendered');
      await React.act(async () => {
        coffeeCheckbox.checked = true;
        coffeeCheckbox.dispatchEvent({ type: 'click', bubbles: true, target: coffeeCheckbox });
      });
      assert.equal(getRemoveBtn()?.textContent.trim(), 'removeSelected (1)');

      await setSearch('Croissant');
      assert.equal(
        getRemoveBtn(),
        undefined,
        'Remove selected button hides when only hidden products are selected',
      );

      // Exercise Products header select-all while filtered: only visible rows are targeted and hidden selection stays intact.
      const prodSelectAll = getCheckboxByLabel('removeSelected');
      assert.ok(prodSelectAll, 'Products header select-all checkbox rendered');
      await React.act(async () => {
        prodSelectAll.checked = true;
        prodSelectAll.dispatchEvent({ type: 'click', bubbles: true, target: prodSelectAll });
      });
      assert.equal(getRemoveBtn()?.textContent.trim(), 'removeSelected (1)');
      await React.act(async () => {
        getRemoveBtn().dispatchEvent({ type: 'click', bubbles: true, target: getRemoveBtn() });
      });
      assert.deepEqual(
        currentBulkSelection,
        { entity: 'product', ids: ['prod-croissant'] },
        'BulkRemovalDialog only receives visible filtered products, never hidden Iced Coffee',
      );

      await React.act(async () => {
        prodSelectAll.checked = false;
        prodSelectAll.dispatchEvent({ type: 'click', bubbles: true, target: prodSelectAll });
      });
      assert.equal(
        getRemoveBtn(),
        undefined,
        'unchecking filtered Products header checkbox leaves zero removable visible selection',
      );

      await setSearch('');
      assert.equal(
        getCheckboxByLabel('selectRecord:Iced Coffee')?.checked,
        true,
        'clearing search preserves hidden Iced Coffee selection after filtered header toggle',
      );
      assert.equal(getRemoveBtn()?.textContent.trim(), 'removeSelected (1)');
      await React.act(async () => {
        getRemoveBtn().dispatchEvent({ type: 'click', bubbles: true, target: getRemoveBtn() });
      });
      assert.deepEqual(
        currentBulkSelection,
        { entity: 'product', ids: ['prod-coffee'] },
        'BulkRemovalDialog targets restored Iced Coffee selection once visible again',
      );

      await React.act(async () => {
        root.unmount();
      });
      console.log('✓ ProductsPage scopes bulk removal selection to visible filtered rows');
    },
  );
  delete require.cache[productsPagePath];
}

async function testDemoBannerUnmountsVirtualPrintsOnNoPrinterRoute(): Promise<void> {
  const bannerPath = path.resolve(FRONTEND_SRC, 'components/demo/DemoBanner.tsx');
  delete require.cache[bannerPath];
  let currentPath = '/pos';
  let virtualPrintFetches = 0;

  await withReactTestEnv(
    (request) => {
      if (request === 'next/navigation') return { usePathname: () => currentPath };
      if (request === 'use-intl') return { useTranslations: () => (k: string) => k };
      if (request === '@/lib/demo') {
        return {
          isDemoMode: () => true,
          loadDemoMode: async () => true,
        };
      }
      if (request === '@/lib/api') {
        return {
          __esModule: true,
          default: {
            get: async (url: string) => {
              if (url === '/demo/virtual-prints') virtualPrintFetches += 1;
              return { data: { prints: [] } };
            },
          },
        };
      }
      if (request === '@/lib/download') return { downloadBlob: () => {} };
      if (request === '@/lib/onboarding') {
        return {
          ONBOARDING_EVENT_DEMO_OPEN_PRINTS: 'flo:demo-open-prints',
          dispatchDemoOnboardingSignal: () => {},
        };
      }
      return undefined;
    },
    async ({ React, createRoot, doc, container, win }) => {
      doc.head = doc.createElement('head');
      doc.title = 'FloCafe';
      doc.documentElement.dataset = {};
      win.setInterval = () => 1;
      win.clearInterval = () => {};
      const prevMutationObserver = (globalThis as any).MutationObserver;
      (globalThis as any).MutationObserver = class {
        observe() {}
        disconnect() {}
      };
      try {
        const { DemoBanner } = require(bannerPath);
        const root = createRoot(container);
        await React.act(async () => {
          root.render(React.createElement(DemoBanner));
          await Promise.resolve();
        });
        const printerBtn = findNodes(
          container,
          (node) => node.tagName === 'BUTTON' && node.getAttribute('aria-label') === 'printer',
        )[0];
        assert.ok(printerBtn, 'printer toggle button rendered on /pos');
        await React.act(async () => {
          printerBtn.dispatchEvent({ type: 'click', bubbles: true, target: printerBtn });
          await Promise.resolve();
        });
        assert.equal(virtualPrintFetches, 1, 'VirtualPrints fetches when opened on /pos');

        // Navigate to /auth (NO_PRINTER_PATHS): VirtualPrints panel must close/unmount.
        currentPath = '/auth';
        await React.act(async () => {
          root.render(React.createElement(DemoBanner));
          await Promise.resolve();
        });
        const headings = findNodes(container, (node) => node.tagName === 'H2');
        assert.equal(
          headings.some((h) => h.textContent === 'printer'),
          false,
          'VirtualPrints panel is not shown on /auth (non-printer route)',
        );

        // Return to /pos: VirtualPrints panel must stay closed and not resume polling spontaneously.
        currentPath = '/pos';
        await React.act(async () => {
          root.render(React.createElement(DemoBanner));
          await Promise.resolve();
        });
        const headingsBack = findNodes(container, (node) => node.tagName === 'H2');
        assert.equal(
          headingsBack.some((h) => h.textContent === 'printer'),
          false,
          'VirtualPrints panel stays closed after returning from /auth to /pos',
        );
        assert.equal(
          virtualPrintFetches,
          1,
          'VirtualPrints does not re-fetch when returning from /auth to /pos',
        );
        await React.act(async () => {
          root.unmount();
        });
        console.log('✓ DemoBanner closes VirtualPrints when leaving printer-allowed routes');
      } finally {
        if (prevMutationObserver === undefined) delete (globalThis as any).MutationObserver;
        else (globalThis as any).MutationObserver = prevMutationObserver;
      }
    },
  );
  delete require.cache[bannerPath];
}

async function testTourHostStrictModeAndCleanup(): Promise<void> {
  const tourHostPath = path.resolve(FRONTEND_SRC, 'components/tour/TourHost.tsx');
  const enginePath = path.resolve(FRONTEND_SRC, 'lib/tour/engine.ts');
  delete require.cache[tourHostPath];
  delete require.cache[enginePath];

  const prevHTMLElement = (globalThis as any).HTMLElement;
  const prevMouseEvent = (globalThis as any).MouseEvent;
  const prevDOMRect = (globalThis as any).DOMRect;
  const prevRAF = (globalThis as any).requestAnimationFrame;
  const prevCAF = (globalThis as any).cancelAnimationFrame;

  class FakeHTMLElement {
    readonly id: string;
    clicks = 0;
    mousedowns = 0;
    constructor(id: string) {
      this.id = id;
    }
    getClientRects() {
      return [{ top: 10, left: 10, width: 100, height: 40 }];
    }
    getBoundingClientRect() {
      return { top: 10, left: 10, bottom: 50, right: 110, width: 100, height: 40 };
    }
    scrollIntoView() {}
    hasAttribute(_name: string) {
      return false;
    }
    getAttribute(_name: string) {
      return null;
    }
    dispatchEvent(event: { type?: string }) {
      if (event?.type === 'mousedown') this.mousedowns += 1;
      return true;
    }
    click() {
      this.clicks += 1;
    }
  }

  const after1 = new FakeHTMLElement('after-1');
  const after2 = new FakeHTMLElement('after-2');
  const afterB1 = new FakeHTMLElement('after-b1');
  const tourTargets = new Map<string, FakeHTMLElement>([
    ['after-1', after1],
    ['after-2', after2],
    ['after-b1', afterB1],
  ]);

  const resolveCalls: Array<{ demo: boolean; mode: string }> = [];
  const writeProgressCalls: Array<{
    userId: string;
    tourId: string;
    stepId: string | null;
    demo: boolean;
  }> = [];

  const tours: Record<string, any> = {
    'tour-a': {
      id: 'tour-a',
      title: 'Tour A',
      steps: [
        { id: 'step-1', title: 'Step 1', body: 'Body 1', after: ['after-1'] },
        { id: 'step-2', title: 'Step 2', body: 'Body 2', after: ['after-2'] },
      ],
    },
    'tour-b': {
      id: 'tour-b',
      title: 'Tour B',
      steps: [{ id: 'step-b1', title: 'Step B1', body: 'Body B1', after: ['after-b1'] }],
    },
  };

  let realEngine: typeof import('../frontend/src/lib/tour/engine') | null = null;
  let capturedPopoverOpen = false;

  await withReactTestEnv(
    (request) => {
      if (request === 'next/navigation') {
        return { usePathname: () => '/pos', useRouter: () => ({ push: () => {} }) };
      }
      if (request === 'use-intl') return { useTranslations: () => (k: string) => k };
      if (request === 'radix-ui') {
        const React = frontendRequire('react') as typeof import('react');
        return {
          Popover: {
            Root: ({ open, children }: any) => {
              capturedPopoverOpen = Boolean(open);
              return open
                ? React.createElement('div', { 'data-mock-popover': 'open' }, children)
                : null;
            },
            Anchor: ({ children }: any) => children,
            Portal: ({ children }: any) => children,
            Content: ({
              children,
              'aria-label': ariaLabel,
              'data-tour': dataTour,
              onKeyDown,
            }: any) =>
              React.createElement(
                'div',
                { 'aria-label': ariaLabel, 'data-tour': dataTour, onKeyDown },
                children,
              ),
          },
        };
      }
      if (request === '@/store/auth') {
        const state = {
          user: { id: 'u-1', name: 'Owner' },
          currentTenant: { id: 1, role: 'staff' },
        };
        const hook: any = (sel?: (s: typeof state) => unknown) => (sel ? sel(state) : state);
        hook.getState = () => state;
        return { useAuthStore: hook };
      }
      if (request === '@/store/pos-settings') {
        const state = { tablesRequired: true, kdsEnabled: true, whatsappEnabled: false };
        return {
          usePosSettingsStore: (sel?: (s: typeof state) => unknown) => (sel ? sel(state) : state),
        };
      }
      if (request === '@/lib/permissions') return { tenantCan: () => true };
      if (request === '@/lib/demo') return { isDemoMode: () => true };
      if (request === '@/lib/onboarding') return { canUseOnboardingForTenant: () => false };
      if (request === '@/hooks/usePosKeyboardShortcuts') return { isTypingTarget: () => false };
      if (request === '@/lib/utils') return { normalizePathname: (p: string) => p };
      if (request === './TourHelpButton') return { TourHelpButton: () => null };
      if (request === '@/lib/tour/tours') {
        return {
          getTour: (id: string) => tours[id],
          FULL_TOUR_ID: 'tour-a',
          PRACTICE_SKIP_LABEL: 'Skip practice',
        };
      }
      if (request === '@/lib/tour/engine') {
        if (!realEngine) {
          realEngine = require(enginePath) as typeof import('../frontend/src/lib/tour/engine');
        }
        return {
          ...realEngine,
          resolveSteps: (tour: any, ctx: any, mode: any) => {
            resolveCalls.push({ demo: ctx.demo, mode });
            return realEngine!.resolveSteps(tour, ctx, mode);
          },
          writeProgress: (userId: string, tourId: string, stepId: string | null, demo: boolean) => {
            writeProgressCalls.push({ userId, tourId, stepId, demo });
            return realEngine!.writeProgress(userId, tourId, stepId, demo);
          },
        };
      }
      return undefined;
    },
    async ({ React, createRoot, doc, container, win }) => {
      (globalThis as any).HTMLElement = FakeHTMLElement;
      (globalThis as any).MouseEvent = class {
        type: string;
        constructor(type: string) {
          this.type = type;
        }
      };
      (globalThis as any).DOMRect = {
        fromRect: (r: any) => ({ ...r, bottom: r.y + r.height, right: r.x + r.width }),
      };
      (globalThis as any).requestAnimationFrame = () => 1;
      (globalThis as any).cancelAnimationFrame = () => {};
      win.innerWidth = 1024;
      win.innerHeight = 768;
      win.setInterval = () => 1;
      win.clearInterval = () => {};
      win.requestAnimationFrame = (globalThis as any).requestAnimationFrame;
      win.cancelAnimationFrame = (globalThis as any).cancelAnimationFrame;
      doc.querySelectorAll = (selector: string) => {
        const match = selector.match(/^\[data-tour="([^"]+)"\]$/);
        if (match && tourTargets.has(match[1])) return [tourTargets.get(match[1])];
        return [];
      };
      doc.querySelector = (selector: string) => doc.querySelectorAll(selector)[0] ?? null;
      win.dispatchEvent = (evt: any) => {
        for (const fn of [...(doc._listeners.get(evt.type) ?? [])]) fn(evt);
        return true;
      };

      storage.delete('flo-tour-progress:demo:u-1:tour-a');
      storage.delete('flo-tour-progress:demo:u-1:tour-b');

      try {
        const { TourHost } = require(tourHostPath);
        const root = createRoot(container);
        await React.act(async () => {
          root.render(React.createElement(React.StrictMode, null, React.createElement(TourHost)));
        });

        const dispatchStart = async (id: string, mode: 'explain' | 'practice' = 'explain') => {
          await React.act(async () => {
            win.dispatchEvent({ type: 'flo:start-tour', detail: { id, mode } });
          });
          await React.act(async () => {
            await new Promise((r) => setTimeout(r, 10));
          });
        };

        await dispatchStart('tour-a', 'practice');
        assert.deepEqual(
          resolveCalls,
          [{ demo: true, mode: 'practice' }],
          'TourHost passes live demo context into resolveSteps and enables practice in demo mode',
        );
        assert.equal(capturedPopoverOpen, true, 'TourHost opens popover for step 1');
        assert.ok(container.textContent.includes('Step 1'), 'TourHost renders step 1 title');

        // Advance step 1 -> step 2 under StrictMode: after-1 activates exactly once.
        const nextBtn = findNodes(
          container,
          (n) => n.tagName === 'BUTTON' && n.textContent.trim() === 'next',
        )[0];
        assert.ok(nextBtn, 'Next button rendered on step 1');
        await React.act(async () => {
          nextBtn.dispatchEvent({ type: 'click', bubbles: true, target: nextBtn });
        });
        await React.act(async () => {
          await new Promise((r) => setTimeout(r, 10));
        });
        assert.equal(after1.clicks, 1, 'StrictMode advance runs step 1 after-cleanup exactly once');
        assert.equal(after1.mousedowns, 1, 'StrictMode advance fires mousedown once on after-1');
        assert.ok(container.textContent.includes('Step 2'), 'TourHost advances to step 2');

        // Start a second tour while tour-a is active: prior step's after-2 cleanup runs once.
        await dispatchStart('tour-b', 'explain');
        assert.equal(after2.clicks, 1, 'Starting a new tour runs prior tour after-cleanup once');
        assert.ok(container.textContent.includes('Step B1'), 'TourHost switches to tour-b');

        // Finish tour-b: after-b1 runs once and writeProgress(null) runs once.
        const writeCountBeforeStop = writeProgressCalls.length;
        const doneBtn = findNodes(
          container,
          (n) => n.tagName === 'BUTTON' && n.textContent.trim() === 'done',
        )[0];
        assert.ok(doneBtn, 'Done button rendered on final step');
        await React.act(async () => {
          doneBtn.dispatchEvent({ type: 'click', bubbles: true, target: doneBtn });
        });
        assert.equal(afterB1.clicks, 1, 'StrictMode stop runs final step after-cleanup once');
        const stopWrites = writeProgressCalls.slice(writeCountBeforeStop);
        assert.deepEqual(
          stopWrites,
          [{ userId: 'u-1', tourId: 'tour-b', stepId: null, demo: true }],
          'StrictMode stop records completion progress exactly once with demo=true',
        );
        assert.equal(
          storage.has('flo-tour-progress:demo:u-1:tour-b'),
          false,
          'finished tour clears saved demo progress',
        );

        // Starting tour-b again and advancing past end via ArrowRight also cleans up once.
        await dispatchStart('tour-b', 'explain');
        const writeCountBeforeArrowEnd = writeProgressCalls.length;
        await React.act(async () => {
          win.dispatchEvent({
            type: 'keydown',
            key: 'ArrowRight',
            target: null,
            preventDefault() {},
            stopImmediatePropagation() {},
          });
        });
        assert.equal(afterB1.clicks, 2, 'StrictMode go() past end runs after-cleanup once');
        assert.deepEqual(
          writeProgressCalls.slice(writeCountBeforeArrowEnd),
          [{ userId: 'u-1', tourId: 'tour-b', stepId: null, demo: true }],
          'StrictMode go() past end clears progress exactly once',
        );

        await React.act(async () => {
          root.unmount();
        });
        console.log(
          '✓ TourHost runs cleanup/progress once in StrictMode and preserves demo context',
        );
      } finally {
        if (prevHTMLElement === undefined) delete (globalThis as any).HTMLElement;
        else (globalThis as any).HTMLElement = prevHTMLElement;
        if (prevMouseEvent === undefined) delete (globalThis as any).MouseEvent;
        else (globalThis as any).MouseEvent = prevMouseEvent;
        if (prevDOMRect === undefined) delete (globalThis as any).DOMRect;
        else (globalThis as any).DOMRect = prevDOMRect;
        if (prevRAF === undefined) delete (globalThis as any).requestAnimationFrame;
        else (globalThis as any).requestAnimationFrame = prevRAF;
        if (prevCAF === undefined) delete (globalThis as any).cancelAnimationFrame;
        else (globalThis as any).cancelAnimationFrame = prevCAF;
      }
    },
  );
  delete require.cache[tourHostPath];
  delete require.cache[enginePath];
}

async function testServerStandaloneLogoutClearsSessionImmediately(): Promise<void> {
  const serverPagePath = path.resolve(FRONTEND_SRC, 'app/server-standalone/page.tsx');
  delete require.cache[serverPagePath];
  delete require.cache[serverClientPath];

  const TOKEN_KEY = 'flocafe:server-app-token';
  const serverUser = {
    id: 'srv-1',
    name: 'Server One',
    email: 'server1@cafe.test',
    role: 'server',
    permission_ids: ['orders.create', 'orders.view', 'tables.view'],
  };
  const sampleProduct = {
    id: 'prod-latte',
    name: 'Oat Latte',
    price: 5.5,
    category_id: 'cat-1',
    is_active: true,
    has_variants: false,
    addons: [],
  };
  const sampleTable = { id: 'tbl-1', name: 'Table 1', number: '1', status: 'available' };

  const logoutRequests: Array<{ authHeader?: string }> = [];
  let resolveLogout!: () => void;

  const mockApi = {
    interceptors: {
      request: { use: () => 0 },
      response: { use: () => 0 },
    },
    get: async (url: string) => {
      if (url === '/api/server-app/info') {
        return {
          data: {
            country: 'US',
            currency: 'USD',
            currency_symbol: '$',
            currency_position: 'prefix',
            currency_fraction_digits: 2,
          },
        };
      }
      if (url === '/api/auth/me') return { data: { user: serverUser } };
      if (url === '/api/auth/pin-users') return { data: { users: [] } };
      if (url === '/api/settings/auto_lock_minutes') return { data: { setting: { value: '0' } } };
      if (url === '/api/categories') {
        return { data: { categories: [{ id: 'cat-1', name: 'Coffee', is_active: true }] } };
      }
      if (url === '/api/products') return { data: { products: [sampleProduct] } };
      if (url === '/api/tables') return { data: { tables: [sampleTable] } };
      if (url.startsWith('/api/tables/') && url.endsWith('/order')) {
        return { data: { order: null } };
      }
      return { data: {} };
    },
    post: (url: string, _body?: unknown, config?: { headers?: Record<string, string> }) => {
      if (url === '/api/auth/logout') {
        logoutRequests.push({ authHeader: config?.headers?.Authorization });
        return new Promise((resolve) => {
          resolveLogout = () => resolve({ data: { success: true } });
        });
      }
      if (url === '/api/auth/login') {
        return Promise.resolve({
          data: { access_token: 'tok-server-2', user: serverUser },
        });
      }
      return Promise.resolve({ data: {} });
    },
  };

  const React = frontendRequire('react') as typeof import('react');
  const stableT = (k: string) => k;
  await withReactTestEnv(
    (request) => {
      if (request === 'axios') {
        return { __esModule: true, default: { create: () => mockApi } };
      }
      if (request === 'react-hot-toast') {
        const toastFn = Object.assign(() => {}, { success: () => {}, error: () => {} });
        return { __esModule: true, default: toastFn, toast: toastFn };
      }
      if (request === 'use-intl') return { useTranslations: () => stableT };
      if (request === '@/lib/i18n') return { useSyncServerLanguage: () => {} };
      if (request === '@/components/ui/drawer') {
        return {
          Drawer: ({ children }: any) => React.createElement('div', null, children),
          DrawerContent: ({ children }: any) => React.createElement('div', null, children),
          DrawerTrigger: ({ children }: any) => children,
        };
      }
      if (request === '@/components/layout/Ltr') {
        return { Ltr: ({ children }: any) => React.createElement('span', null, children) };
      }
      if (request === '@/components/pos/ProductGrid') {
        return {
          __esModule: true,
          default: ({ products, onProductClick }: any) =>
            React.createElement(
              'div',
              null,
              (products || []).map((p: any) =>
                React.createElement(
                  'button',
                  {
                    key: p.id,
                    type: 'button',
                    'data-testid': `mock-add-${p.id}`,
                    onClick: () => onProductClick(p, 1),
                  },
                  `Add ${p.name}`,
                ),
              ),
            ),
        };
      }
      if (request === '@/components/pos/AddonModal')
        return { __esModule: true, default: () => null };
      if (request === '@/components/tables/MoveTableModal') {
        return { __esModule: true, default: () => null };
      }
      if (request === '@/components/auth/AccountCredentialsDialog') {
        return { AccountCredentialsDialog: () => null };
      }
      if (request === '@/components/orders/ServerAppMenu') return { ServerAppMenu: () => null };
      if (request === '@/components/sound/SoundAlertCenter')
        return { SoundAlertCenter: () => null };
      if (request === '@/lib/sound/client') return { soundTransport: () => ({}) };
      return undefined;
    },
    async ({ React, createRoot, container, win }) => {
      win.setInterval = () => 1;
      win.clearInterval = () => {};
      storage.set(TOKEN_KEY, 'tok-server-1');

      const ServerStandalonePage = require(serverPagePath).default;
      const root = createRoot(container);
      await React.act(async () => {
        root.render(React.createElement(ServerStandalonePage));
        await new Promise((r) => setTimeout(r, 20));
      });

      // Populate unsent draft item, customer name, and order notes.
      const addLatteBtn = findNodes(
        container,
        (n) => n.tagName === 'BUTTON' && n.getAttribute('data-testid') === 'mock-add-prod-latte',
      )[0];
      assert.ok(addLatteBtn, 'ProductGrid renders product button for signed-in server');
      await React.act(async () => {
        addLatteBtn.dispatchEvent({ type: 'click', bubbles: true, target: addLatteBtn });
      });
      assert.ok(
        container.textContent.includes('Oat Latte'),
        'unsent draft item appears in ticket panel',
      );

      const customerInput = findNodes(
        container,
        (n) => n.tagName === 'INPUT' && n.getAttribute('placeholder') === 'customerNamePlaceholder',
      )[0];
      const notesInput = findNodes(
        container,
        (n) =>
          n.tagName === 'TEXTAREA' && n.getAttribute('placeholder') === 'orderNotesPlaceholder',
      )[0];
      assert.ok(customerInput && notesInput, 'customer name and order notes fields rendered');
      await React.act(async () => {
        customerInput.value = 'Alice';
        customerInput.dispatchEvent({ type: 'input', bubbles: true, target: customerInput });
        notesInput.value = 'Extra hot';
        notesInput.dispatchEvent({ type: 'input', bubbles: true, target: notesInput });
      });
      assert.equal(customerInput.value, 'Alice');
      assert.equal(notesInput.value, 'Extra hot');

      // Click Logout while /api/auth/logout stays unresolved: token and UI must clear immediately.
      const logoutBtn = findNodes(
        container,
        (n) => n.tagName === 'BUTTON' && n.getAttribute('aria-label') === 'logout',
      )[0];
      assert.ok(logoutBtn, 'logout button rendered');
      await React.act(async () => {
        logoutBtn.dispatchEvent({ type: 'click', bubbles: true, target: logoutBtn });
        await Promise.resolve();
      });

      assert.equal(
        storage.get(TOKEN_KEY),
        undefined,
        'manual logout clears local token immediately before server responds',
      );
      assert.equal(
        findNodes(
          container,
          (n) => n.tagName === 'BUTTON' && n.getAttribute('aria-label') === 'logout',
        ).length,
        0,
        'manual logout exits workspace immediately while /api/auth/logout is still pending',
      );
      assert.deepEqual(
        logoutRequests,
        [{ authHeader: 'Bearer tok-server-1' }],
        'manual logout posts captured Bearer token to /api/auth/logout',
      );

      // Sign in again (same user) and verify prior draft, customer name, and notes are completely clean.
      await React.act(async () => {
        await new Promise((r) => setTimeout(r, 10));
      });
      const emailInput = findNodes(
        container,
        (n) => n.tagName === 'INPUT' && n.getAttribute('placeholder') === 'emailPlaceholder',
      )[0];
      const passwordInput = findNodes(
        container,
        (n) => n.tagName === 'INPUT' && n.getAttribute('placeholder') === 'password',
      )[0];
      const loginForm = findNodes(container, (n) => n.tagName === 'FORM')[0];
      assert.ok(
        emailInput && passwordInput && loginForm,
        'sign-in form rendered immediately after logout',
      );

      await React.act(async () => {
        emailInput.value = 'server1@cafe.test';
        emailInput.dispatchEvent({ type: 'input', bubbles: true, target: emailInput });
        passwordInput.value = 'secret';
        passwordInput.dispatchEvent({ type: 'input', bubbles: true, target: passwordInput });
      });
      await React.act(async () => {
        loginForm.dispatchEvent({ type: 'submit', bubbles: true, target: loginForm });
        await new Promise((r) => setTimeout(r, 20));
      });

      resolveLogout();
      await React.act(async () => {
        await Promise.resolve();
      });

      assert.equal(storage.get(TOKEN_KEY), 'tok-server-2', 'subsequent login stores fresh token');
      const customerInputAfter = findNodes(
        container,
        (n) => n.tagName === 'INPUT' && n.getAttribute('placeholder') === 'customerNamePlaceholder',
      )[0];
      assert.ok(customerInputAfter, 'workspace re-rendered after re-login');
      assert.equal(
        customerInputAfter.value,
        '',
        'subsequent login starts with clean customer name after manual logout',
      );
      assert.ok(
        container.textContent.includes('emptyDraft'),
        'subsequent login starts with an empty draft cart',
      );
      assert.equal(
        findNodes(
          container,
          (n) =>
            n.tagName === 'TEXTAREA' && n.getAttribute('placeholder') === 'orderNotesPlaceholder',
        ).length,
        0,
        'order notes field is hidden while draft cart is empty',
      );

      // Adding a new draft item reveals the notes field and proves prior order notes were cleared.
      const addLatteAgainBtn = findNodes(
        container,
        (n) => n.tagName === 'BUTTON' && n.getAttribute('data-testid') === 'mock-add-prod-latte',
      )[0];
      assert.ok(addLatteAgainBtn, 'ProductGrid renders product button after re-login');
      await React.act(async () => {
        addLatteAgainBtn.dispatchEvent({ type: 'click', bubbles: true, target: addLatteAgainBtn });
      });
      const notesInputAfterAdd = findNodes(
        container,
        (n) =>
          n.tagName === 'TEXTAREA' && n.getAttribute('placeholder') === 'orderNotesPlaceholder',
      )[0];
      assert.ok(notesInputAfterAdd, 'order notes field renders when adding an item after re-login');
      assert.equal(
        notesInputAfterAdd.value,
        '',
        'subsequent login starts with clean order notes after manual logout',
      );

      await React.act(async () => {
        root.unmount();
      });
      storage.delete(TOKEN_KEY);
      console.log(
        '✓ ServerStandalonePage manual logout clears session and draft state immediately',
      );
    },
  );
  delete require.cache[serverPagePath];
  delete require.cache[serverClientPath];
}

async function testServerStandaloneLogoutDuringInFlightSend(): Promise<void> {
  const serverPagePath = path.resolve(process.cwd(), 'frontend/src/app/server-standalone/page.tsx');
  delete require.cache[serverPagePath];
  delete require.cache[serverClientPath];

  const TOKEN_KEY = 'flocafe:server-app-token';
  const server1 = {
    id: 'srv-1',
    name: 'Server One',
    email: 'server1@cafe.test',
    role: 'server',
  };
  const server2 = {
    id: 'srv-2',
    name: 'Server Two',
    email: 'server2@cafe.test',
    role: 'server',
  };
  const sampleProduct = {
    id: 'prod-latte',
    name: 'Oat Latte',
    price: 5.5,
    category_id: 'cat-1',
    is_active: true,
    is_available: true,
    variants: [],
  };
  const sampleTable = { id: 'tbl-1', name: 'Table 1', number: '1', status: 'available' };

  const orderPostResolvers: Array<(value: unknown) => void> = [];
  let workspaceTableLoads = 0;

  const mockApi = {
    interceptors: {
      request: { use: () => 0 },
      response: { use: () => 0 },
    },
    get: async (url: string) => {
      if (url === '/api/server-app/info') {
        return {
          data: {
            country: 'US',
            currency: 'USD',
            currency_symbol: '$',
            currency_position: 'prefix',
            currency_fraction_digits: 2,
          },
        };
      }
      if (url === '/api/auth/me') return { data: { user: server1 } };
      if (url === '/api/auth/pin-users') return { data: { users: [] } };
      if (url === '/api/settings/auto_lock_minutes') return { data: { setting: { value: '0' } } };
      if (url === '/api/categories') {
        return { data: { categories: [{ id: 'cat-1', name: 'Coffee', is_active: true }] } };
      }
      if (url === '/api/products') return { data: { products: [sampleProduct] } };
      if (url === '/api/tables') {
        workspaceTableLoads += 1;
        return { data: { tables: [sampleTable] } };
      }
      if (url === '/api/orders') return { data: { orders: [] } };
      return { data: {} };
    },
    post: (url: string) => {
      if (url === '/api/auth/logout') {
        return Promise.resolve({ data: { success: true } });
      }
      if (url === '/api/auth/login') {
        return Promise.resolve({
          data: { access_token: 'tok-server-2', user: server2 },
        });
      }
      if (url === '/api/orders') {
        return new Promise((resolve) => {
          orderPostResolvers.push(resolve);
        });
      }
      return Promise.resolve({ data: {} });
    },
  };

  const React = frontendRequire('react') as typeof import('react');
  const stableT = (k: string) => k;
  await withReactTestEnv(
    (request) => {
      if (request === 'axios') {
        return { __esModule: true, default: { create: () => mockApi } };
      }
      if (request === 'react-hot-toast') {
        const toastFn = Object.assign(() => {}, { success: () => {}, error: () => {} });
        return { __esModule: true, default: toastFn, toast: toastFn };
      }
      if (request === 'use-intl') return { useTranslations: () => stableT };
      if (request === '@/lib/i18n') return { useSyncServerLanguage: () => {} };
      if (request === '@/components/ui/drawer') {
        return {
          Drawer: ({ children }: any) => React.createElement('div', null, children),
          DrawerContent: ({ children }: any) => React.createElement('div', null, children),
          DrawerTrigger: ({ children }: any) => children,
        };
      }
      if (request === '@/components/layout/Ltr') {
        return { Ltr: ({ children }: any) => React.createElement('span', null, children) };
      }
      if (request === '@/components/pos/ProductGrid') {
        return {
          __esModule: true,
          default: ({ products, onProductClick }: any) =>
            React.createElement(
              'div',
              null,
              (products || []).map((p: any) =>
                React.createElement(
                  'button',
                  {
                    key: p.id,
                    type: 'button',
                    'data-testid': `mock-add-${p.id}`,
                    onClick: () => onProductClick(p, 1),
                  },
                  `Add ${p.name}`,
                ),
              ),
            ),
        };
      }
      if (request === '@/components/pos/AddonModal')
        return { __esModule: true, default: () => null };
      if (request === '@/components/tables/MoveTableModal') {
        return { __esModule: true, default: () => null };
      }
      if (request === '@/components/auth/AccountCredentialsDialog') {
        return { AccountCredentialsDialog: () => null };
      }
      if (request === '@/components/orders/ServerAppMenu') return { ServerAppMenu: () => null };
      if (request === '@/components/sound/SoundAlertCenter')
        return { SoundAlertCenter: () => null };
      if (request === '@/lib/sound/client') return { soundTransport: () => ({}) };
      return undefined;
    },
    async ({ React, createRoot, container, win }) => {
      win.setInterval = () => 1;
      win.clearInterval = () => {};
      storage.set(TOKEN_KEY, 'tok-server-1');

      const findSendButton = () =>
        findNodes(
          container,
          (n) =>
            n.tagName === 'BUTTON' &&
            (n.textContent.includes('sendToKitchen') || n.textContent.includes('sending')),
        )[0];

      const ServerStandalonePage = require(serverPagePath).default;
      const root = createRoot(container);
      await React.act(async () => {
        root.render(React.createElement(ServerStandalonePage));
        await new Promise((r) => setTimeout(r, 25));
      });

      // Server 1 adds an item and initiates an order send that stays in flight.
      const addBtn1 = findNodes(
        container,
        (n) => n.tagName === 'BUTTON' && n.getAttribute('data-testid') === 'mock-add-prod-latte',
      )[0];
      assert.ok(addBtn1, 'Server 1 workspace renders product button');
      await React.act(async () => {
        addBtn1.dispatchEvent({ type: 'click', bubbles: true, target: addBtn1 });
      });

      const sendBtn1 = findSendButton();
      assert.ok(sendBtn1, 'Server 1 send button rendered');
      assert.equal(sendBtn1.disabled, false, 'Server 1 send button enabled before sending');
      await React.act(async () => {
        sendBtn1.dispatchEvent({ type: 'click', bubbles: true, target: sendBtn1 });
        await new Promise((r) => setTimeout(r, 10));
      });
      assert.equal(orderPostResolvers.length, 1, 'Server 1 POST /api/orders is in flight');
      assert.equal(
        findSendButton()?.disabled,
        true,
        'send button is disabled while send is in flight',
      );

      // Server 1 logs out while POST /api/orders is still unresolved.
      const logoutBtn = findNodes(
        container,
        (n) => n.tagName === 'BUTTON' && n.getAttribute('aria-label') === 'logout',
      )[0];
      assert.ok(logoutBtn, 'logout button rendered');
      const loadsBeforeRelogin = workspaceTableLoads;
      await React.act(async () => {
        logoutBtn.dispatchEvent({ type: 'click', bubbles: true, target: logoutBtn });
        await new Promise((r) => setTimeout(r, 15));
      });

      // Server 2 signs in before Server 1's send settles.
      const emailInput = findNodes(
        container,
        (n) => n.tagName === 'INPUT' && n.getAttribute('placeholder') === 'emailPlaceholder',
      )[0];
      const passwordInput = findNodes(
        container,
        (n) => n.tagName === 'INPUT' && n.getAttribute('placeholder') === 'password',
      )[0];
      const loginForm = findNodes(container, (n) => n.tagName === 'FORM')[0];
      assert.ok(emailInput && passwordInput && loginForm, 'login form rendered after logout');
      await React.act(async () => {
        emailInput.value = 'server2@cafe.test';
        emailInput.dispatchEvent({ type: 'input', bubbles: true, target: emailInput });
        passwordInput.value = 'secret';
        passwordInput.dispatchEvent({ type: 'input', bubbles: true, target: passwordInput });
      });
      await React.act(async () => {
        loginForm.dispatchEvent({ type: 'submit', bubbles: true, target: loginForm });
        await new Promise((r) => setTimeout(r, 25));
      });

      assert.ok(
        workspaceTableLoads > loadsBeforeRelogin,
        'Server 2 initial workspace load runs even while prior session send is still in flight',
      );
      const addBtn2 = findNodes(
        container,
        (n) => n.tagName === 'BUTTON' && n.getAttribute('data-testid') === 'mock-add-prod-latte',
      )[0];
      assert.ok(addBtn2, 'Server 2 product grid populated after re-login');
      await React.act(async () => {
        addBtn2.dispatchEvent({ type: 'click', bubbles: true, target: addBtn2 });
      });
      assert.ok(
        container.textContent.includes('Oat Latte'),
        'Server 2 can add items to draft while prior session send is still pending',
      );

      // Server 2 initiates a second in-flight send; Server 1 settling must NOT clear Server 2's sending state.
      const sendBtn2 = findSendButton();
      assert.ok(sendBtn2, 'Server 2 send button rendered');
      assert.equal(sendBtn2.disabled, false, 'Server 2 send button is enabled before sending');
      await React.act(async () => {
        sendBtn2.dispatchEvent({ type: 'click', bubbles: true, target: sendBtn2 });
        await new Promise((r) => setTimeout(r, 10));
      });
      assert.equal(orderPostResolvers.length, 2, 'Server 2 POST /api/orders is in flight');
      assert.equal(
        findSendButton()?.disabled,
        true,
        'Server 2 send button is disabled while its send is in flight',
      );

      // Resolve Server 1's stale request: Server 2 must remain in sending=true.
      await React.act(async () => {
        orderPostResolvers[0]({ data: { order: { id: 101, items: [] } } });
        await new Promise((r) => setTimeout(r, 15));
      });
      assert.equal(
        findSendButton()?.disabled,
        true,
        'stale session send settling does not clear the new session sending state',
      );

      // Resolve Server 2's active request: Server 2 sending state clears cleanly.
      await React.act(async () => {
        orderPostResolvers[1]({ data: { order: { id: 102, items: [] } } });
        await new Promise((r) => setTimeout(r, 25));
      });
      assert.equal(
        findNodes(container, (n) => n.tagName === 'BUTTON' && n.textContent.includes('sending'))
          .length,
        0,
        'Server 2 sending state clears once its own send settles',
      );

      await React.act(async () => {
        root.unmount();
      });
      storage.delete(TOKEN_KEY);
      console.log(
        '✓ ServerStandalonePage logout during in-flight send resets and isolates sending state',
      );
    },
  );
  delete require.cache[serverPagePath];
  delete require.cache[serverClientPath];
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
