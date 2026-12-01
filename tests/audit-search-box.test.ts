import { strict as assert } from 'node:assert';
import { resolve } from 'node:path';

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
  else if (request.startsWith('@shared/')) {
    resolvedRequest = resolve(ROOT, 'shared', request.slice('@shared/'.length));
  }
  return originalResolveFilename.call(this, resolvedRequest, parent, isMain, options);
};

// Minimal DOM supporting React 19 createRoot, focus/activeElement tracking, and bubbling input/click events.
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
      _setNativeValue(next: string) {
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
        for (let cur = this.ownerDocument?.activeElement; cur; cur = cur.parentNode) {
          if (cur === child) {
            this.ownerDocument.activeElement = null;
            break;
          }
        }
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
  // Let bubbling reach document as well.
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

async function main() {
  const { doc, container } = createTestDom();
  const prevDocument = (globalThis as any).document;
  const prevWindow = (globalThis as any).window;
  const prevActEnv = (globalThis as any).IS_REACT_ACT_ENVIRONMENT;

  let currentSearch = '';
  const replaceCalls: string[] = [];
  let notifyRouterChange: (() => void) | null = null;
  let autoEcho = true;

  // Fake timers and localStorage controlled deterministically for debounce and saved-view testing.
  let nextTimerId = 1;
  const scheduledTimers = new Map<number, { fn: () => void; delay: number }>();
  const storage = new Map<string, string>();
  storage.set(
    'flo-audit-views:owner-1',
    JSON.stringify([{ name: 'SavedRefunds', query: { q: 'refund-match' } }]),
  );
  const fakeWindow: any = Object.assign(doc, {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, val: string) => storage.set(key, String(val)),
    },
    setTimeout: (fn: () => void, delay: number) => {
      const id = nextTimerId++;
      scheduledTimers.set(id, { fn, delay });
      return id;
    },
    clearTimeout: (id: number) => {
      scheduledTimers.delete(id);
    },
  });

  (globalThis as any).document = doc;
  (globalThis as any).window = fakeWindow;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

  const React = frontendRequire('react') as typeof import('react');
  const { createRoot } = frontendRequire('react-dom/client') as typeof import('react-dom/client');

  Module._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === 'next/navigation') {
      return {
        useRouter: () => ({
          replace: (url: string) => {
            replaceCalls.push(url);
            if (autoEcho) {
              const idx = url.indexOf('?');
              currentSearch = idx >= 0 ? url.slice(idx + 1) : '';
              notifyRouterChange?.();
            }
          },
          push: () => {},
        }),
        useSearchParams: () => new URLSearchParams(currentSearch),
      };
    }
    if (request === 'use-intl') {
      return { useTranslations: () => (key: string) => key };
    }
    if (request === 'react-hot-toast') {
      return { __esModule: true, default: Object.assign(() => {}, { error: () => {} }) };
    }
    if (request === '@/components/audit/AuditEntryDrawer') {
      return { AuditEntryDrawer: () => null };
    }
    if (request === '@/components/audit/AuditFilterPanel') {
      return { AuditFilterPanel: () => null };
    }
    if (request === '@/components/audit/AuditPruneDialog') {
      return { AuditPruneDialog: () => null };
    }
    if (request === '@/components/audit/useAuditEntries') {
      return {
        useAuditEntries: () => ({
          entries: [],
          error: null,
          hasMore: false,
          loading: false,
          loadingMore: false,
          loadMore: async () => {},
          refresh: () => {},
        }),
      };
    }
    if (request === '@/components/audit/useAuditLabels') {
      return {
        useAuditLabels: () => ({
          entity: (x: string) => x,
          actor: () => '',
          role: () => '',
          action: (x: string) => x,
          outcome: (x: string) => x,
          severity: (x: string) => x,
        }),
      };
    }
    if (request === '@/hooks/useFormatCurrency') {
      return { useFormatCurrency: () => (n: number) => String(n) };
    }
    if (request === '@/hooks/useFormatDate') {
      return { useFormatDate: () => ({ formatDateTime: (s: string) => s }) };
    }
    if (request === '@/lib/api') {
      return { __esModule: true, default: { get: async () => ({ data: {} }) } };
    }
    if (request === '@/lib/download') {
      return { downloadBlob: () => {} };
    }
    if (request === '@/lib/permissions') {
      return { tenantCan: () => false };
    }
    if (request === '@/store/auth') {
      return { useAuthStore: () => ({ user: { id: 'owner-1' }, currentTenant: null }) };
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    const AuditPage = require('../frontend/src/app/(dashboard)/audit/page').default;

    function TestHarness() {
      const [, setTick] = React.useState(0);
      notifyRouterChange = () => setTick((t) => t + 1);
      return React.createElement(AuditPage);
    }

    const root = createRoot(container);
    await React.act(async () => {
      root.render(React.createElement(TestHarness));
    });

    const getSearchInput = () => {
      const inputs = findNodes(
        container,
        (node) => node.tagName === 'INPUT' && node.type === 'search',
      );
      assert.equal(inputs.length, 1, 'exactly one search input rendered');
      return inputs[0];
    };

    const typeIntoSearch = async (input: any, nextValue: string) => {
      await React.act(async () => {
        input._setNativeValue(nextValue);
        input.dispatchEvent({ type: 'input', bubbles: true, target: input });
      });
    };

    const flushDebounceTimers = async () => {
      const entries = [...scheduledTimers.entries()];
      scheduledTimers.clear();
      await React.act(async () => {
        for (const [, entry] of entries) {
          entry.fn();
        }
      });
    };

    // 1. Typing preserves exact DOM node identity and focus across debounced URL sync.
    const initialInput = getSearchInput();
    initialInput.focus();
    assert.equal(doc.activeElement, initialInput, 'search input starts focused');

    await typeIntoSearch(initialInput, 'login');
    assert.equal(scheduledTimers.size, 1, 'debounce timer scheduled after typing');
    await flushDebounceTimers();

    assert.equal(
      replaceCalls.at(-1),
      '/audit?q=login',
      'router.replace called with trimmed search',
    );
    const afterEchoInput = getSearchInput();
    assert.equal(
      afterEchoInput,
      initialInput,
      'SearchBox input DOM node is NOT unmounted/remounted on debounced URL sync',
    );
    assert.equal(
      doc.activeElement,
      initialInput,
      'SearchBox input keeps focus after debounced URL sync',
    );
    assert.equal(afterEchoInput.value, 'login', 'SearchBox retains typed value');

    // 2. Stale debounce echo from an earlier keystroke must NOT overwrite newer locally typed text.
    autoEcho = false;
    await typeIntoSearch(initialInput, 'login-a');
    await flushDebounceTimers(); // emits onSearch('login-a'), URL not updated yet!
    assert.equal(replaceCalls.at(-1), '/audit?q=login-a');

    await typeIntoSearch(initialInput, 'login-ab');
    assert.equal(initialInput.value, 'login-ab', 'user typed newer text before URL echo arrived');

    // Deliver the stale 'login-a' URL update.
    await React.act(async () => {
      currentSearch = 'q=login-a';
      notifyRouterChange?.();
    });
    assert.equal(
      getSearchInput(),
      initialInput,
      'SearchBox still keeps same DOM node on stale echo',
    );
    assert.equal(
      initialInput.value,
      'login-ab',
      'stale debounce echo does NOT overwrite newer locally typed text',
    );

    // Flush the pending 'login-ab' debounce and let it echo back.
    autoEcho = true;
    await flushDebounceTimers();
    assert.equal(replaceCalls.at(-1), '/audit?q=login-ab');
    assert.equal(initialInput.value, 'login-ab');

    // 3. Genuine external changes (Clear Filters button and browser back/forward) resync draft cleanly.
    const clearButton = findNodes(
      container,
      (node) => node.tagName === 'BUTTON' && node.textContent === 'clearFilters',
    )[0];
    assert.ok(clearButton, 'Clear Filters button is rendered when query is active');
    await React.act(async () => {
      clearButton.dispatchEvent({ type: 'click', bubbles: true, target: clearButton });
    });
    assert.equal(currentSearch, '', 'Clear Filters cleared URL query');
    assert.equal(initialInput.value, '', 'Clear Filters resynced SearchBox input to empty string');

    // Browser back/forward restoring a previous query URL resyncs draft cleanly.
    await React.act(async () => {
      currentSearch = 'q=restored';
      notifyRouterChange?.();
    });
    assert.equal(
      initialInput.value,
      'restored',
      'external navigation (back/forward) resyncs SearchBox input',
    );

    // 4. Selecting a saved view whose q matches an in-flight submitted search still resyncs
    //    and cancels any newer unsent draft debounce timer.
    autoEcho = false;
    await typeIntoSearch(initialInput, 'refund-match');
    await flushDebounceTimers(); // emits onSearch('refund-match'), echo not delivered yet
    await typeIntoSearch(initialInput, 'refund-match-unsent');
    assert.equal(scheduledTimers.size, 1, 'unsent draft scheduled a debounce timer');

    const savedViewBtn = findNodes(
      container,
      (node) => node.tagName === 'BUTTON' && node.textContent === 'SavedRefunds',
    )[0];
    assert.ok(savedViewBtn, 'SavedRefunds view button is rendered');
    const replaceCountBeforeSavedView = replaceCalls.length;
    await React.act(async () => {
      savedViewBtn.dispatchEvent({ type: 'click', bubbles: true, target: savedViewBtn });
    });
    assert.equal(
      replaceCalls.length,
      replaceCountBeforeSavedView + 1,
      'clicking saved view triggers navigation',
    );
    assert.equal(replaceCalls.at(-1), '/audit?q=refund-match');
    assert.equal(
      scheduledTimers.size,
      0,
      'clicking saved view cancels pending unsent draft debounce timer',
    );

    // Deliver the saved view URL update ('q=refund-match'); even though it matches the earlier
    // in-flight search, SearchBox must stay synced to 'refund-match' rather than 'refund-match-unsent'.
    autoEcho = true;
    await React.act(async () => {
      currentSearch = 'q=refund-match';
      notifyRouterChange?.();
    });
    assert.equal(
      initialInput.value,
      'refund-match',
      'saved view resyncs draft even when q matches an earlier in-flight search',
    );

    // 5. Clicking a saved view with the SAME q as current URL cancels an unsent draft and resets input.
    await typeIntoSearch(initialInput, 'unsent-override');
    assert.equal(scheduledTimers.size, 1, 'unsent override typed before clicking saved view');
    const replaceCountBeforeSameQ = replaceCalls.length;
    await React.act(async () => {
      savedViewBtn.dispatchEvent({ type: 'click', bubbles: true, target: savedViewBtn });
    });
    assert.equal(replaceCalls.length, replaceCountBeforeSameQ + 1);
    assert.equal(replaceCalls.at(-1), '/audit?q=refund-match');
    assert.equal(
      initialInput.value,
      'refund-match',
      'saved view with unchanged q still resets unsent draft',
    );
    assert.equal(
      scheduledTimers.size,
      0,
      'saved view with unchanged q cancels pending debounce timer',
    );

    await React.act(async () => {
      root.unmount();
    });
    console.log('✅ Audit SearchBox focus, stale-echo, and external-sync tests passed');
  } finally {
    Module._resolveFilename = originalResolveFilename;
    Module._load = originalLoad;
    (globalThis as any).document = prevDocument;
    (globalThis as any).window = prevWindow;
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
