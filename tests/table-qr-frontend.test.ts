/** Table QR output encoding, OnlineOrderingSettingsTab, GatewayCard, and TableQrCard tests. */
import { strict as assert } from 'node:assert';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import {
  DEFAULT_ORDERING_SITE,
  DEFAULT_TABLE_QR_DESIGN,
  TABLE_QR_LIMITS,
  type OrderingSiteSettings,
  type TableQrCode,
} from '../shared/table-qr';
import { renderCardSvg } from '../main/services/table-qr-render';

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
  else if (request === 'clsx') resolvedRequest = clsxPath;
  else if (request === 'tailwind-merge') resolvedRequest = tailwindMergePath;
  else if (request === 'axios') resolvedRequest = axiosPath;
  else if (request.startsWith('@/')) resolvedRequest = resolve(FRONTEND_SRC, request.slice(2));
  else if (request.startsWith('@shared/')) {
    resolvedRequest = resolve(ROOT, 'shared', request.slice('@shared/'.length));
  }
  return originalResolveFilename.call(this, resolvedRequest, parent, isMain, options);
};

function buildValidLargePngDataUrl(): string {
  const width = 200;
  const height = 200;
  const pixels = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1) {
    pixels[y * (1 + width * 3)] = 0;
    randomBytes(width * 3).copy(pixels, y * (1 + width * 3) + 1);
  }
  const crc32 = (bytes: Buffer) => {
    let crc = 0xffffffff;
    for (const b of bytes) {
      crc ^= b;
      for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
  };
  const chunk = (tag: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(tag), data]);
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), out.length - 4);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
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

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
}

async function main() {
  // 1. table-qr-output: valid large PNG logo + Unicode text encodes without stack overflow.
  const { buildCardsHtml } = require('../frontend/src/lib/table-qr-output');
  const logo = buildValidLargePngDataUrl();
  assert.ok(logo.length > 150_000 && logo.length < TABLE_QR_LIMITS.logoBytes);
  const svg = renderCardSvg({
    design: { ...DEFAULT_TABLE_QR_DESIGN, header: 'Café مرحبا', logo },
    storeName: 'Café',
    tableName: 'T1',
    url: 'https://order.example.test/t/AAAAAAAAAAAAAAAAAAAAAA',
    language: 'en',
    defaultHeader: 'Scan',
  });
  assert.ok(svg.length > 150_000, 'rendered SVG exceeds V8 variadic spread limit');
  const html = buildCardsHtml(
    [{ id: 'c1', kind: 'table', label: 'T1', svg }],
    'card_a6',
    'Table QR',
  );
  const match = html.match(/src="data:image\/svg\+xml;base64,([^"]+)"/);
  assert.ok(match, 'card HTML embeds base64 SVG data URL');
  assert.equal(
    Buffer.from(match[1], 'base64').toString('utf8'),
    svg,
    'chunked base64 round-trips Unicode and large logo bytes identically',
  );

  // 2. React component tests for OnlineOrderingSettingsTab, GatewayCard, OrderingPageCard, TableQrCard.
  const { doc, container } = createTestDom();
  const prevDocument = (globalThis as any).document;
  const prevWindow = (globalThis as any).window;
  const prevActEnv = (globalThis as any).IS_REACT_ACT_ENVIRONMENT;

  const toastErrors: string[] = [];
  const toastSuccesses: string[] = [];
  const reservedWindows: { closed: boolean; closeCalls: number }[] = [];
  const downloads: string[] = [];
  const renderPayloads: any[] = [];
  const printPayloads: any[] = [];
  let failRender = false;
  let failSettingsGet = false;
  let queuedTableQrGets: Array<(value: { data: any }) => void> | null = null;
  let gatewayDomain: string | null = null;
  let gatewayRemote: any = null;
  let gatewayDns: any = null;
  let gatewayExposeApi = false;
  let gatewayRefreshCalls = 0;
  let site: OrderingSiteSettings = { ...DEFAULT_ORDERING_SITE, counter_ordering: false };
  let codes: TableQrCode[] = [
    {
      id: 'code-t1',
      kind: 'table',
      table_id: 't1',
      label: 'T1',
      enabled: true,
      token: 'AAAAAAAAAAAAAAAAAAAAAA',
      link: null,
      created_at: '2026-12-02 00:00:00',
      rotated_at: null,
    },
    {
      id: 'code-t2',
      kind: 'table',
      table_id: 't2',
      label: 'T2',
      enabled: false,
      token: 'BBBBBBBBBBBBBBBBBBBBBB',
      link: null,
      created_at: '2026-12-02 00:00:00',
      rotated_at: null,
    },
    {
      id: 'code-counter',
      kind: 'counter',
      table_id: null,
      label: '',
      enabled: true,
      token: 'CCCCCCCCCCCCCCCCCCCCCC',
      link: null,
      created_at: '2026-12-02 00:00:00',
      rotated_at: null,
    },
  ];
  const savedDesign = { ...DEFAULT_TABLE_QR_DESIGN, header: 'Saved Header' };

  const currentCodes = () =>
    codes.map((code) => ({
      ...code,
      link: gatewayDomain ? `https://${gatewayDomain}/t/${code.token}` : null,
    }));

  const gatewayStatusBody = () => ({
    domain: gatewayDomain,
    connection: gatewayDomain ? 'connected' : 'not_configured',
    last_heartbeat: null,
    ordering: gatewayDomain ? 'accepting' : 'off',
    expose_api: gatewayExposeApi,
    dns_instructions: gatewayDns,
    remote: gatewayRemote,
    remote_error: null,
  });

  const fakeWindow: any = Object.assign(doc, {
    location: { href: 'http://localhost:3001/', origin: 'http://localhost:3001' },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
  });
  (globalThis as any).document = doc;
  (globalThis as any).window = fakeWindow;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

  const React = frontendRequire('react') as typeof import('react');
  const { createRoot } = frontendRequire('react-dom/client') as typeof import('react-dom/client');

  const translate = (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key;

  Module._load = function (request: string, parent: unknown, isMain: boolean) {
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
    if (request === '@/components/settings/SettingsTabShell') {
      return {
        SettingsTabShell: ({ children }: any) => React.createElement('div', null, children),
      };
    }
    if (request === '@/components/ui/button') {
      return {
        Button: ({ children, ...props }: any) => React.createElement('button', props, children),
      };
    }
    if (request === '@/components/settings/Toggle') {
      return {
        Toggle: ({ value, onChange, label, disabled }: any) =>
          React.createElement('input', {
            type: 'checkbox',
            'aria-label': label,
            checked: value,
            disabled,
            onChange: (e: any) => onChange(e.target.checked),
          }),
      };
    }
    if (request === '@/lib/download') {
      return {
        downloadBlob: (_blob: Blob, filename: string) => downloads.push(filename),
      };
    }
    if (request === '@/lib/printer/PrinterService') {
      return {
        printerService: { isConnected: true, tryReconnect: async () => {}, print: async () => {} },
      };
    }
    if (request === '@/lib/printer/menu-web-print') {
      return {
        reservePrintGesture: () => {
          const win = {
            closed: false,
            closeCalls: 0,
            close() {
              this.closed = true;
              this.closeCalls += 1;
            },
          };
          reservedWindows.push(win);
          return win;
        },
        printMenuInBrowser: () => true,
      };
    }
    if (request === '@/lib/export-pdf') {
      return {
        exportHtmlDocumentAsPdf: async () => {},
      };
    }
    if (request === '@/lib/api') {
      return {
        __esModule: true,
        default: {
          get: async (url: string) => {
            if (url === '/channel-orders/settings') {
              if (failSettingsGet) throw new Error('Forbidden');
              return {
                data: {
                  settings: {
                    acceptance_mode: 'cashier',
                    auto_accept_types: [],
                    expiry_minutes: 15,
                    paused: false,
                  },
                },
              };
            }
            if (url.startsWith('/gateway/status')) {
              if (url.includes('refresh=1')) gatewayRefreshCalls += 1;
              return { data: gatewayStatusBody() };
            }
            if (url === '/table-qr') {
              if (queuedTableQrGets) {
                return new Promise((resolve) => {
                  queuedTableQrGets!.push(resolve);
                });
              }
              return {
                data: {
                  codes: currentCodes(),
                  site,
                  design: savedDesign,
                  domain: gatewayDomain,
                  store_name: 'Cafe',
                  language: 'en',
                },
              };
            }
            if (url === '/printers') return { data: { printers: [] } };
            return { data: {} };
          },
          post: async (url: string, body?: any) => {
            if (url === '/gateway/enroll') {
              const requestedDomain = String(body?.domain ?? '').trim();
              if (requestedDomain) {
                gatewayDomain = requestedDomain;
                gatewayDns = {
                  cname: { name: gatewayDomain, value: 'gw.qa.localhost' },
                  txt: { name: `_flo-verify.${gatewayDomain}`, value: 'tok-paid' },
                };
                const initial = { ...gatewayStatusBody(), remote: null };
                gatewayRemote = { dns: 'pending', tls: 'pending', plan: 'paid' };
                return { data: initial };
              }
              gatewayDomain = 'cafe-free.qa.localhost';
              gatewayDns = {
                cname: { name: gatewayDomain, value: 'gw.qa.localhost' },
                txt: { name: `_flo-verify.${gatewayDomain}`, value: 'tok' },
              };
              // Simulate initial enroll reply with remote: null; immediate refresh resolves free plan ok.
              const initial = { ...gatewayStatusBody(), remote: null };
              gatewayRemote = { dns: 'ok', tls: 'ok', plan: 'free' };
              return { data: initial };
            }
            if (url === '/table-qr/rotate') {
              codes = codes.map((c) =>
                body?.target === 'all' || body?.target === c.id
                  ? { ...c, token: 'DDDDDDDDDDDDDDDDDDDDDD' }
                  : c,
              );
              return { data: { rotated: 1, codes: currentCodes() } };
            }
            if (url === '/table-qr/render') {
              renderPayloads.push(body);
              if (failRender) throw new Error('render failed');
              return {
                data: {
                  cards: (body.ids as string[]).map((id: string) => {
                    const found = codes.find((c) => c.id === id);
                    return {
                      id,
                      kind: found?.kind ?? 'table',
                      label: found?.label ?? '',
                      svg: '<svg></svg>',
                    };
                  }),
                },
              };
            }
            if (url === '/table-qr/print') {
              printPayloads.push(body);
              return { data: { success: true, printed: body.ids.length } };
            }
            return { data: {} };
          },
          put: async (url: string, body?: any) => {
            if (url === '/gateway/api-access') {
              gatewayExposeApi = Boolean(body?.enabled);
              return { data: { ...gatewayStatusBody(), remote: null, remote_error: null } };
            }
            if (url === '/table-qr/site') {
              site = { ...site, ...body };
              return { data: { site } };
            }
            const toggleMatch = url.match(/^\/table-qr\/([^/]+)\/enabled$/);
            if (toggleMatch) {
              codes = codes.map((c) =>
                c.id === toggleMatch[1] ? { ...c, enabled: Boolean(body.enabled) } : c,
              );
              return { data: { code: currentCodes().find((c) => c.id === toggleMatch[1]) } };
            }
            return { data: {} };
          },
          delete: async (url: string) => {
            if (url === '/gateway') {
              gatewayDomain = null;
              gatewayRemote = null;
              gatewayDns = null;
              gatewayExposeApi = false;
              return { data: { remote_revoked: true } };
            }
            return { data: {} };
          },
        },
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    const OnlineOrderingSettingsTab =
      require('../frontend/src/components/settings/OnlineOrderingSettingsTab').default;
    const root = createRoot(container);

    // 2a. If GET /channel-orders/settings fails, sibling cards still render.
    failSettingsGet = true;
    await React.act(async () => {
      root.render(React.createElement(OnlineOrderingSettingsTab, { isActive: true }));
      await flush();
    });
    assert.ok(
      findNodes(container, (n) => n.getAttribute('data-testid') === 'gateway-card').length === 1,
      'GatewayCard still renders when channel-orders/settings fails',
    );
    assert.ok(
      findNodes(container, (n) => n.getAttribute('data-testid') === 'ordering-page-card').length ===
        1,
      'OrderingPageCard still renders when channel-orders/settings fails',
    );
    assert.ok(
      findNodes(container, (n) => n.getAttribute('data-testid') === 'table-qr-card').length === 1,
      'TableQrCard still renders when channel-orders/settings fails',
    );

    const tableQrSection = () =>
      findNodes(container, (n) => n.getAttribute('data-testid') === 'table-qr-card')[0];
    const gatewaySection = () =>
      findNodes(container, (n) => n.getAttribute('data-testid') === 'gateway-card')[0];
    const orderingSection = () =>
      findNodes(container, (n) => n.getAttribute('data-testid') === 'ordering-page-card')[0];

    assert.ok(
      tableQrSection().textContent.includes('needDomain'),
      'TableQrCard starts with needDomain notice before gateway connects',
    );
    assert.equal(
      findNodes(
        tableQrSection(),
        (n) => n.getAttribute('data-testid') === 'table-qr-counter-inactive',
      ).length,
      1,
      'counter QR row displays inactive badge when counter_ordering is off',
    );

    // 2b. Connect free-plan gateway: refreshes TableQrCard immediately, triggers status refresh,
    //     and never renders bogus DNS records.
    const refreshBeforeConnect = gatewayRefreshCalls;
    const gatewayForm = findNodes(gatewaySection(), (n) => n.tagName === 'FORM')[0];
    await React.act(async () => {
      gatewayForm.dispatchEvent({ type: 'submit', bubbles: true, target: gatewayForm });
      await flush();
    });
    assert.equal(
      gatewayRefreshCalls,
      refreshBeforeConnect + 1,
      'GatewayCard refreshes remote status immediately after connect()',
    );
    assert.ok(
      !gatewaySection().textContent.includes('dnsTitle'),
      'free-plan enrollment does not show bogus DNS setup instructions',
    );
    assert.ok(
      !tableQrSection().textContent.includes('needDomain'),
      'TableQrCard immediately clears needDomain banner after GatewayCard connects',
    );

    // 2c. Edit unsaved design header, then toggle & rotate a code -> unsaved header survives.
    const headerInput = () =>
      findNodes(
        tableQrSection(),
        (n) =>
          n.tagName === 'INPUT' &&
          (n.maxLength === TABLE_QR_LIMITS.text ||
            n.getAttribute('maxlength') === String(TABLE_QR_LIMITS.text)),
      )[0];
    assert.equal(headerInput().value, 'Saved Header');
    await React.act(async () => {
      const input = headerInput();
      input.value = 'Unsaved Draft Header';
      input.dispatchEvent({ type: 'input', bubbles: true, target: input });
    });
    assert.equal(headerInput().value, 'Unsaved Draft Header');

    const rows = () =>
      findNodes(tableQrSection(), (n) => n.getAttribute('data-testid') === 'table-qr-row');
    const t2Toggle = findNodes(rows()[1], (n) => n.getAttribute('aria-label') === 'enabled')[0];
    await React.act(async () => {
      t2Toggle.checked = true;
      t2Toggle.dispatchEvent({ type: 'click', bubbles: true, target: t2Toggle });
      await flush();
    });
    assert.equal(
      headerInput().value,
      'Unsaved Draft Header',
      'toggling a code does not wipe unsaved QR design edits',
    );
    // Toggle T2 back off for disabled-selection tests.
    await React.act(async () => {
      const toggle = findNodes(rows()[1], (n) => n.getAttribute('aria-label') === 'enabled')[0];
      toggle.checked = false;
      toggle.dispatchEvent({ type: 'click', bubbles: true, target: toggle });
      await flush();
    });

    const t1RotateBtn = findNodes(
      rows()[0],
      (n) => n.tagName === 'BUTTON' && n.textContent === 'rotate',
    )[0];
    await React.act(async () => {
      t1RotateBtn.dispatchEvent({ type: 'click', bubbles: true, target: t1RotateBtn });
    });
    const confirmRotateBtn = findNodes(
      rows()[0],
      (n) => n.tagName === 'BUTTON' && n.textContent === 'rotate',
    )[0];
    await React.act(async () => {
      confirmRotateBtn.dispatchEvent({ type: 'click', bubbles: true, target: confirmRotateBtn });
      await flush();
    });
    assert.equal(
      headerInput().value,
      'Unsaved Draft Header',
      'rotating a code does not wipe unsaved QR design edits',
    );

    // 2d. Exporting SVG while counter_ordering is false excludes counter code.
    const qrButton = (label: string) =>
      findNodes(tableQrSection(), (n) => n.tagName === 'BUTTON' && n.textContent === label)[0];
    renderPayloads.length = 0;
    downloads.length = 0;
    await React.act(async () => {
      const svgBtn = qrButton('svg');
      svgBtn.dispatchEvent({ type: 'click', bubbles: true, target: svgBtn });
      await flush();
    });
    assert.deepEqual(
      renderPayloads.at(-1)?.ids,
      ['code-t1'],
      'counter code is excluded from default exports when counter_ordering is off',
    );

    // 2e. Selecting only a disabled code (or inactive counter) never sends ids: [] or opens popups.
    const t2Checkbox = findNodes(rows()[1], (n) => n.getAttribute('aria-label') === 'T2')[0];
    await React.act(async () => {
      t2Checkbox.checked = true;
      t2Checkbox.dispatchEvent({ type: 'click', bubbles: true, target: t2Checkbox });
    });
    toastErrors.length = 0;
    renderPayloads.length = 0;
    printPayloads.length = 0;
    reservedWindows.length = 0;
    for (const label of ['slip58', 'cardA6', 'pdfA4', 'svg']) {
      await React.act(async () => {
        const btn = qrButton(label);
        btn.dispatchEvent({ type: 'click', bubbles: true, target: btn });
        await flush();
      });
    }
    assert.equal(renderPayloads.length, 0, 'no /table-qr/render call made with empty ids');
    assert.equal(printPayloads.length, 0, 'no /table-qr/print call made with empty ids');
    assert.equal(reservedWindows.length, 0, 'no print popup opened when targets is empty');
    assert.deepEqual(
      toastErrors,
      ['noCodes', 'noCodes', 'noCodes', 'noCodes'],
      'each output shows localized noCodes error',
    );

    // Uncheck T2, check only Counter while counter_ordering is off -> also blocked cleanly.
    await React.act(async () => {
      t2Checkbox.checked = false;
      t2Checkbox.dispatchEvent({ type: 'click', bubbles: true, target: t2Checkbox });
    });
    const counterCheckbox = findNodes(
      rows()[2],
      (n) => n.getAttribute('aria-label') === 'counter',
    )[0];
    await React.act(async () => {
      counterCheckbox.checked = true;
      counterCheckbox.dispatchEvent({ type: 'click', bubbles: true, target: counterCheckbox });
    });
    toastErrors.length = 0;
    await React.act(async () => {
      const btn = qrButton('slip58');
      btn.dispatchEvent({ type: 'click', bubbles: true, target: btn });
      await flush();
    });
    assert.equal(
      printPayloads.length,
      0,
      'counter-only print blocked when counter_ordering is off',
    );
    assert.deepEqual(toastErrors, ['noCodes']);

    // 2f. Turning counter_ordering ON in OrderingPageCard refreshes TableQrCard and activates counter.
    const counterSiteToggle = findNodes(
      orderingSection(),
      (n) => n.getAttribute('aria-label') === 'counterOrdering',
    )[0];
    await React.act(async () => {
      counterSiteToggle.checked = true;
      counterSiteToggle.dispatchEvent({ type: 'click', bubbles: true, target: counterSiteToggle });
    });
    const saveSiteBtn = findNodes(
      orderingSection(),
      (n) => n.tagName === 'BUTTON' && n.textContent === 'save',
    )[0];
    await React.act(async () => {
      saveSiteBtn.dispatchEvent({ type: 'click', bubbles: true, target: saveSiteBtn });
      await flush();
    });
    assert.equal(
      findNodes(
        tableQrSection(),
        (n) => n.getAttribute('data-testid') === 'table-qr-counter-inactive',
      ).length,
      0,
      'saving counter_ordering: true refreshes TableQrCard and clears inactive badge',
    );
    await React.act(async () => {
      const btn = qrButton('slip58');
      btn.dispatchEvent({ type: 'click', bubbles: true, target: btn });
      await flush();
    });
    assert.deepEqual(
      printPayloads.at(-1)?.ids,
      ['code-counter'],
      'counter code is printable once counter_ordering is turned on',
    );

    // 2g. Reserved print popup is closed in try/finally when draw() throws for printPage and savePdf.
    failRender = true;
    reservedWindows.length = 0;
    for (const label of ['cardA6', 'pdfA4']) {
      await React.act(async () => {
        const btn = qrButton(label);
        btn.dispatchEvent({ type: 'click', bubbles: true, target: btn });
        await flush();
      });
    }
    failRender = false;
    assert.equal(
      reservedWindows.length,
      2,
      'reserved windows were opened for printPage and savePdf',
    );
    assert.ok(
      reservedWindows.every((win) => win.closed && win.closeCalls === 1),
      'failed printPage and savePdf close reserved popups with zero leaks',
    );

    // 2h. Disconnecting gateway refreshes TableQrCard back to needDomain.
    const disconnectBtn = findNodes(
      gatewaySection(),
      (n) => n.tagName === 'BUTTON' && n.textContent === 'disconnect',
    )[0];
    await React.act(async () => {
      disconnectBtn.dispatchEvent({ type: 'click', bubbles: true, target: disconnectBtn });
    });
    const confirmDisconnect = findNodes(
      gatewaySection(),
      (n) => n.tagName === 'BUTTON' && n.textContent === 'disconnect',
    )[0];
    await React.act(async () => {
      confirmDisconnect.dispatchEvent({ type: 'click', bubbles: true, target: confirmDisconnect });
      await flush();
    });
    assert.ok(
      tableQrSection().textContent.includes('needDomain'),
      'TableQrCard refreshes to needDomain immediately when GatewayCard disconnects',
    );

    // 2i. Reconnecting with a paid custom domain whose remote DNS is pending shows DNS records.
    const domainInput = findNodes(gatewaySection(), (n) => n.tagName === 'INPUT')[1];
    await React.act(async () => {
      domainInput.value = 'order.paidcafe.test';
      domainInput.dispatchEvent({ type: 'input', bubbles: true, target: domainInput });
    });
    const paidForm = findNodes(gatewaySection(), (n) => n.tagName === 'FORM')[0];
    await React.act(async () => {
      paidForm.dispatchEvent({ type: 'submit', bubbles: true, target: paidForm });
      await flush();
    });
    assert.ok(
      gatewaySection().textContent.includes('dnsTitle'),
      'paid domain with pending remote DNS displays DNS setup records',
    );
    const apiAccessToggle = findNodes(
      gatewaySection(),
      (n) => n.getAttribute('aria-label') === 'apiAccess',
    )[0];
    await React.act(async () => {
      apiAccessToggle.checked = true;
      apiAccessToggle.dispatchEvent({ type: 'click', bubbles: true, target: apiAccessToggle });
      await flush();
    });
    assert.equal(
      findNodes(gatewaySection(), (n) => n.getAttribute('aria-label') === 'apiAccess')[0].checked,
      true,
      'toggling API access updates expose_api state',
    );
    assert.ok(
      gatewaySection().textContent.includes('dnsTitle'),
      'toggling API access preserves DNS setup instructions when response omits remote status',
    );
    assert.ok(
      gatewaySection().textContent.includes('planPaid') &&
        gatewaySection().textContent.includes('statusPending') &&
        !gatewaySection().textContent.includes('stateUnchecked'),
      'toggling API access preserves Domain, Plan, and TLS remote status chips',
    );
    assert.ok(
      !tableQrSection().textContent.includes('needDomain'),
      'TableQrCard refreshes immediately after switching to paid domain',
    );

    // 2j. An older overlapping TableQrCard load() cannot overwrite newer state or design.
    const {
      TableQrCard,
    } = require('../frontend/src/components/settings/online-ordering/TableQrCard');
    await React.act(async () => {
      root.unmount();
    });
    const qrRoot = createRoot(container);
    queuedTableQrGets = [];
    let currentSiteRev = 0;
    let rerenderQr!: () => void;
    function TableQrRaceHarness() {
      const [, setTick] = React.useState(0);
      rerenderQr = () => setTick((n) => n + 1);
      return React.createElement(TableQrCard, {
        isActive: true,
        domainRevision: 0,
        siteRevision: currentSiteRev,
      });
    }
    await React.act(async () => {
      qrRoot.render(React.createElement(TableQrRaceHarness));
    });
    assert.equal(queuedTableQrGets.length, 1, 'initial TableQrCard load started');

    // Bump siteRevision before the initial load finishes, then resolve the newer load first.
    currentSiteRev = 1;
    await React.act(async () => {
      rerenderQr();
    });
    assert.equal(queuedTableQrGets.length, 2, 'second TableQrCard load started on revision bump');
    await React.act(async () => {
      queuedTableQrGets![1]({
        data: {
          codes: currentCodes(),
          site: { ...DEFAULT_ORDERING_SITE, counter_ordering: true },
          design: { ...DEFAULT_TABLE_QR_DESIGN, header: 'Newer Header' },
          domain: 'newer.paidcafe.test',
          store_name: 'Cafe',
          language: 'en',
        },
      });
      await flush();
    });
    // Now resolve the older stale load with counter_ordering: false and an older design.
    await React.act(async () => {
      queuedTableQrGets![0]({
        data: {
          codes: currentCodes(),
          site: { ...DEFAULT_ORDERING_SITE, counter_ordering: false },
          design: { ...DEFAULT_TABLE_QR_DESIGN, header: 'Stale Older Header' },
          domain: null,
          store_name: 'Cafe',
          language: 'en',
        },
      });
      await flush();
    });
    queuedTableQrGets = null;
    assert.equal(
      findNodes(
        tableQrSection(),
        (n) => n.getAttribute('data-testid') === 'table-qr-counter-inactive',
      ).length,
      0,
      'older TableQrCard load does not overwrite newer counter_ordering state',
    );
    assert.ok(
      !tableQrSection().textContent.includes('needDomain'),
      'older TableQrCard load does not overwrite newer domain',
    );
    assert.equal(
      headerInput().value,
      'Newer Header',
      'older TableQrCard load does not overwrite newer design',
    );
    await React.act(async () => {
      qrRoot.unmount();
    });
    console.log('Table QR frontend tests passed');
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
