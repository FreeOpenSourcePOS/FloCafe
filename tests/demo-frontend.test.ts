import assert from 'node:assert/strict';

const storage = new Map<string, string>([['token', 'demo-token']]);
const requests: { url: string; body: { data: string; target: string } }[] = [];
const sent: string[] = [];

const fakeWindow = {
  location: { origin: 'http://localhost:3001' },
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  },
};
Object.assign(globalThis, { window: fakeWindow, localStorage: fakeWindow.localStorage });
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {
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

  assert.equal(await demo.loadDemoMode(), true, 'the server decides');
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
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
