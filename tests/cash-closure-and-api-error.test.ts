import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import express from 'express';
import rateLimit from 'express-rate-limit';

const frontendRequire = createRequire(path.join(__dirname, '../frontend/package.json'));
const axios = frontendRequire('axios') as {
  AxiosError: new (...args: unknown[]) => Error;
  AxiosHeaders: new () => unknown;
  Cancel: new (message?: string) => Error;
  CanceledError: new (message?: string) => Error;
};
const { AxiosError, AxiosHeaders, CanceledError } = axios;

type ApiErrorModule = typeof import('../frontend/src/lib/api-error');
type CashClosurePrintModule = typeof import('../frontend/src/lib/cash-closure-print');

const moduleApi = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
};

function makeAxiosError(message: string, data?: Record<string, unknown>, status = 400): Error {
  return new AxiosError(
    message,
    'ERR_BAD_REQUEST',
    { headers: new AxiosHeaders() },
    undefined,
    data === undefined
      ? undefined
      : {
          data,
          status,
          statusText: 'Bad Request',
          headers: {},
          config: { headers: new AxiosHeaders() },
        },
  );
}

function loadApiErrorModule(): ApiErrorModule {
  const priorLoad = moduleApi._load;
  const targetPath = require.resolve('../frontend/src/lib/api-error');
  delete require.cache[targetPath];
  moduleApi._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === 'react-hot-toast') {
      return { __esModule: true, default: { error: () => undefined, success: () => undefined } };
    }
    return priorLoad.call(this, request, parent, isMain);
  };
  try {
    return require('../frontend/src/lib/api-error') as ApiErrorModule;
  } finally {
    moduleApi._load = priorLoad;
    delete require.cache[targetPath];
  }
}

function loadPrintCashClosureHarness(stubs: {
  post: (url: string, body: unknown, config?: any) => Promise<{ data?: unknown }>;
  print: (bytes: Uint8Array) => Promise<void>;
}) {
  const priorLoad = moduleApi._load;
  const successToasts: string[] = [];
  const errorToasts: string[] = [];
  const apiErrorPath = require.resolve('../frontend/src/lib/api-error');
  const printPath = require.resolve('../frontend/src/lib/cash-closure-print');
  delete require.cache[apiErrorPath];
  delete require.cache[printPath];

  moduleApi._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === 'react-hot-toast') {
      return {
        __esModule: true,
        default: {
          success: (msg: string) => {
            successToasts.push(msg);
          },
          error: (msg: string) => {
            errorToasts.push(msg);
          },
        },
      };
    }
    if (request === '@/lib/api') {
      return { __esModule: true, default: { post: stubs.post } };
    }
    if (request === '@/lib/printer/PrinterService') {
      return { printerService: { print: stubs.print } };
    }
    return priorLoad.call(this, request, parent, isMain);
  };

  try {
    const mod = require('../frontend/src/lib/cash-closure-print') as CashClosurePrintModule;
    return {
      printCashClosure: mod.printCashClosure,
      printXReport: mod.printXReport,
      successToasts,
      errorToasts,
    };
  } finally {
    moduleApi._load = priorLoad;
    delete require.cache[apiErrorPath];
    delete require.cache[printPath];
  }
}

test('isRequestCanceled recognizes axios cancel, CanceledError, and AbortError only', () => {
  const { isRequestCanceled } = loadApiErrorModule();
  assert.equal(isRequestCanceled(new CanceledError('canceled')), true);
  assert.equal(isRequestCanceled(new axios.Cancel('legacy cancel')), true);

  const canceled = new Error('stopped');
  canceled.name = 'CanceledError';
  assert.equal(isRequestCanceled(canceled), true);

  const aborted = new Error('aborted');
  aborted.name = 'AbortError';
  assert.equal(isRequestCanceled(aborted), true);

  assert.equal(isRequestCanceled(new Error('network failure')), false);
  assert.equal(isRequestCanceled(makeAxiosError('Request failed', { error: 'Bad' })), false);
  assert.equal(isRequestCanceled(null), false);
  assert.equal(isRequestCanceled(undefined), false);
});

test('extractApiErrorMessage honors error, detail, and includeErrorMessage options', () => {
  const { extractApiErrorMessage } = loadApiErrorModule();

  assert.equal(
    extractApiErrorMessage(
      makeAxiosError('HTTP 400', { error: 'Shift already closed' }),
      'Fallback',
    ),
    'Shift already closed',
  );
  assert.equal(
    extractApiErrorMessage(
      makeAxiosError('HTTP 500', { error: 'Primary error', detail: 'Extra detail' }),
      'Fallback',
      { includeDetail: true },
    ),
    'Primary error',
  );
  assert.equal(
    extractApiErrorMessage(makeAxiosError('HTTP 500', { detail: 'Printer offline' }), 'Fallback'),
    'HTTP 500',
  );
  assert.equal(
    extractApiErrorMessage(makeAxiosError('HTTP 500', { detail: 'Printer offline' }), 'Fallback', {
      includeDetail: true,
    }),
    'Printer offline',
  );
  assert.equal(
    extractApiErrorMessage(makeAxiosError('Network Error'), 'Fallback'),
    'Network Error',
  );
  assert.equal(extractApiErrorMessage(new Error('Local failure'), 'Fallback'), 'Local failure');
  assert.equal(
    extractApiErrorMessage(new Error('Local failure'), 'Fallback', { includeErrorMessage: false }),
    'Fallback',
  );
  assert.equal(extractApiErrorMessage(null, 'Fallback'), 'Fallback');
  assert.equal(extractApiErrorMessage('raw string', 'Fallback'), 'Fallback');
});

test('printCashClosure forwards WebUSB bytes through printerService and shows success toast', async () => {
  const calls: Array<{ url: string; body: unknown }> = [];
  const printedPayloads: number[][] = [];
  const { printCashClosure, successToasts, errorToasts } = loadPrintCashClosureHarness({
    post: async (url, body) => {
      calls.push({ url, body });
      return { data: { webusb: true, bytes: [0x1b, 0x40, 0x41] } };
    },
    print: async (bytes) => {
      printedPayloads.push(Array.from(bytes));
    },
  });

  const ok = await printCashClosure(42, {
    isReprint: true,
    successMessage: 'Z reprinted',
    unknownErrorMessage: 'Something went wrong',
  });

  assert.equal(ok, true);
  assert.deepEqual(calls, [{ url: '/cash-closures/42/print', body: { isReprint: true } }]);
  assert.deepEqual(printedPayloads, [[0x1b, 0x40, 0x41]]);
  assert.deepEqual(successToasts, ['Z reprinted']);
  assert.deepEqual(errorToasts, []);
});

test('printCashClosure handles server-side print success and non-success responses', async () => {
  let printed = false;
  const serverSuccess = loadPrintCashClosureHarness({
    post: async () => ({ data: { success: true } }),
    print: async () => {
      printed = true;
    },
  });

  const ok = await serverSuccess.printCashClosure(7, {
    successMessage: 'Z printed',
    unknownErrorMessage: 'Something went wrong',
  });
  assert.equal(ok, true);
  assert.equal(printed, false);
  assert.deepEqual(serverSuccess.successToasts, ['Z printed']);
  assert.deepEqual(serverSuccess.errorToasts, []);

  const serverUnknown = loadPrintCashClosureHarness({
    post: async () => ({ data: { success: false } }),
    print: async () => undefined,
  });
  const notOk = await serverUnknown.printCashClosure(7, {
    successMessage: 'Z printed',
    unknownErrorMessage: 'Something went wrong',
  });
  assert.equal(notOk, false);
  assert.deepEqual(serverUnknown.successToasts, []);
  assert.deepEqual(serverUnknown.errorToasts, ['Something went wrong']);
});

test('printCashClosure extracts Axios detail, USB Error message, and non-Error fallback on failure', async () => {
  const axiosFail = loadPrintCashClosureHarness({
    post: async () => {
      throw makeAxiosError('Request failed', { detail: 'No default printer configured' }, 409);
    },
    print: async () => undefined,
  });
  assert.equal(
    await axiosFail.printCashClosure(9, {
      successMessage: 'Z printed',
      unknownErrorMessage: 'Something went wrong',
    }),
    false,
  );
  assert.deepEqual(axiosFail.errorToasts, ['No default printer configured']);

  const usbFail = loadPrintCashClosureHarness({
    post: async () => ({ data: { webusb: true, bytes: [1, 2] } }),
    print: async () => {
      throw new Error('USB device detached');
    },
  });
  assert.equal(
    await usbFail.printCashClosure(9, {
      successMessage: 'Z printed',
      unknownErrorMessage: 'Something went wrong',
    }),
    false,
  );
  assert.deepEqual(usbFail.errorToasts, ['USB device detached']);

  const unknownFail = loadPrintCashClosureHarness({
    post: async () => {
      throw 'unexpected rejection';
    },
    print: async () => undefined,
  });
  assert.equal(
    await unknownFail.printCashClosure(9, {
      successMessage: 'Z printed',
      unknownErrorMessage: 'Something went wrong',
    }),
    false,
  );
  assert.deepEqual(unknownFail.errorToasts, ['Print failed']);
});

/** Runs `printXReport` over real HTTP against the same strict JSON parser the API server uses. */
async function runXReportPrint(reply: Record<string, unknown>) {
  const requests: Array<{ body: unknown; query: unknown }> = [];
  const printedPayloads: number[][] = [];
  const app = express();
  app.use(rateLimit({ windowMs: 60_000, limit: 100 }));
  app.use(express.json());
  app.post('/api/reports/x-report/print', (req: any, res: any) => {
    requests.push({ body: req.body, query: { ...req.query } });
    res.json(reply);
  });
  app.use((_err: unknown, _req: unknown, res: any, _next: unknown) =>
    res.status(400).json({ error: 'Malformed JSON request body' }),
  );
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const client = (axios as any).create({
    baseURL: `http://127.0.0.1:${server.address().port}/api`,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
  });
  try {
    const harness = loadPrintCashClosureHarness({
      post: (url, body, config) => client.post(url, body, config),
      print: async (bytes) => {
        printedPayloads.push(Array.from(bytes));
      },
    });
    const ok = await harness.printXReport(
      { date: '2026-01-02', sessionId: 5 },
      { successMessage: 'X printed', unknownErrorMessage: 'Something went wrong' },
    );
    return { ok, requests, printedPayloads, ...harness };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('printXReport sends a body the JSON parser accepts, on server and WebUSB printers', async () => {
  const viaServer = await runXReportPrint({ success: true });
  assert.deepEqual(viaServer.errorToasts, []);
  assert.equal(viaServer.ok, true);
  assert.deepEqual(viaServer.requests, [
    { body: {}, query: { date: '2026-01-02', session_id: '5' } },
  ]);
  assert.deepEqual(viaServer.printedPayloads, []);

  const viaWebUsb = await runXReportPrint({ webusb: true, bytes: [0x1b, 0x40, 0x58] });
  assert.deepEqual(viaWebUsb.errorToasts, []);
  assert.equal(viaWebUsb.ok, true);
  assert.deepEqual(viaWebUsb.printedPayloads, [[0x1b, 0x40, 0x58]]);
});
