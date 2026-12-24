/**
 * An exception carries `screen`: the route pattern it happened on, never a URL, query, or id.
 *
 * Usage: npm run test:telemetry
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-exception-screen-'));

Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  }
  return originalLoad.apply(this, arguments as any);
};

const { assertEqualOrThrow, assertOrThrow } = require('./helpers/test-setup');
const { scrubPostHogEvent } = require('../shared/posthog-scrub');

const { withRejectedRequest } = require('../frontend/src/lib/posthog-client');

const on = { telemetryEnabled: true, accountLinked: true, allowExceptions: true };

function scrubException(properties: Record<string, unknown>, options = on) {
  return scrubPostHogEvent({ event: '$exception', properties }, options);
}

function run() {
  console.log('Testing the screen on exceptions...');

  const fromUrl = scrubException({
    capture_point: 'uncaughtException',
    $current_url: 'http://host:3000/orders/42?x=1#y',
    $exception_list: [{ type: 'TypeError', value: 'boom' }],
  });
  assertEqualOrThrow(fromUrl.properties.screen, '/orders/:id', 'the screen is a route pattern');
  const json = JSON.stringify(fromUrl);
  assertEqualOrThrow(json.includes('?'), false, 'no query string leaves the machine');
  assertEqualOrThrow(json.includes('#'), false, 'no hash leaves the machine');
  assertEqualOrThrow(json.includes('host'), false, 'no host leaves the machine');

  // A malformed source must not hide a good one: each is tried in turn.
  const mixedSources = scrubException({
    capture_point: 'uncaughtException',
    screen: 'not a path',
    $pathname: '/pos/orders/42',
    $current_url: 'http://host:3000/settings',
    $exception_list: [{ type: 'Error', value: 'boom' }],
  });
  assertEqualOrThrow(
    mixedSources.properties.screen,
    '/pos/orders/:id',
    'the first usable path becomes the screen',
  );

  // A local API 5xx has no renderer URL, so the route it failed on is the screen.
  const fromRoute = scrubException({
    capture_point: 'api-5xx',
    http_route: '/api/orders/:id',
    http_status: 500,
    $exception_list: [{ type: 'Error', value: '/api/orders/:id' }],
  });
  assertEqualOrThrow(fromRoute.properties.screen, '/api/orders/:id', 'the route is the screen');

  // `<unmatched>` is not a path, so an exception with no matched route keeps no screen.
  const unmatched = scrubException({
    capture_point: 'api-5xx',
    http_route: '<unmatched>',
    http_status: 500,
    $exception_list: [{ type: 'Error', value: 'unmatched' }],
  });
  assertOrThrow(!('screen' in unmatched.properties), 'no route, no screen');

  const screenless = scrubException({
    capture_point: 'uncaughtException',
    $exception_list: [{ type: 'Error', value: 'no path' }],
  });
  assertOrThrow(
    !('screen' in screenless.properties),
    'an exception without a path keeps no screen key at all',
  );

  assertEqualOrThrow(
    scrubException(
      {
        capture_point: 'uncaughtException',
        $pathname: '/pos',
        $exception_list: [{ type: 'Error', value: 'boom' }],
      },
      { ...on, allowExceptions: false },
    ),
    null,
    'a screen does not make an exception leave with diagnostics off',
  );

  // An autocaptured axios rejection has only node_modules frames: the request is the clue.
  const event = { event: '$exception', properties: { $exception_list: [{ type: 'AxiosError' }] } };
  const reason = {
    isAxiosError: true,
    config: { method: 'get', url: 'http://192.168.1.20:3001/customers/Ada/4471?phone=5550100' },
    response: { status: 503 },
  };
  const rejected = scrubPostHogEvent(withRejectedRequest(event, { reason }), {
    ...on,
    defaultCapturePoint: 'renderer-autocapture',
  });
  assertEqualOrThrow(rejected.properties.http_method, 'GET', 'the method is kept');
  assertEqualOrThrow(rejected.properties.http_route, '/customers/*', 'one segment only');
  assertEqualOrThrow(rejected.properties.http_status, 503, 'the status is kept');
  for (const leak of ['Ada', '4471', '5550100', '192.168', '?']) {
    assertOrThrow(!JSON.stringify(rejected).includes(leak), `no ${leak} leaves the machine`);
  }
  assertEqualOrThrow(
    scrubPostHogEvent(withRejectedRequest(event, { reason }), {
      ...on,
      allowExceptions: false,
      defaultCapturePoint: 'renderer-autocapture',
    }),
    null,
    'the request does not leave with diagnostics off',
  );

  // Only an autocaptured exception takes the request of the event being handled.
  const boundary = { event: '$exception', properties: { capture_point: 'react-error-boundary' } };
  assertEqualOrThrow(withRejectedRequest(boundary, { reason }), boundary, 'own capture untouched');
  const pageview = { event: '$pageview', properties: {} };
  assertEqualOrThrow(withRejectedRequest(pageview, { reason }), pageview, 'pageview untouched');

  console.log('✅ Exception screen checks passed');
}

/** Boots the real component with a stub SDK, then asks its `before_send` about a rejection. */
async function bootstrapSendsTheRejectedRequest() {
  let beforeSend: ((event: unknown) => any) | undefined;
  const stubs: Record<string, unknown> = {
    react: {
      useEffect: (effect: () => unknown) => effect(),
      useRef: (current: unknown) => ({ current }),
      useState: (value: unknown) => [value, () => {}],
    },
    'next/navigation': { usePathname: () => null, useSearchParams: () => new URLSearchParams() },
    '@/store/auth': { useAuthStore: () => undefined },
    'posthog-js': {
      __esModule: true,
      default: {
        init: (_token: string, config: { before_send: typeof beforeSend }) => {
          beforeSend = config.before_send;
        },
        register: () => {},
        unregister: () => {},
      },
    },
    'posthog-js/dist/exception-autocapture': {},
  };
  Module._load = function (request: string, parent: unknown, isMain: boolean) {
    // The dynamic imports arrive as resolved paths, the static ones as written.
    const stub = /posthog-js.*exception-autocapture/.test(request)
      ? 'posthog-js/dist/exception-autocapture'
      : /[\\/]posthog-js[\\/]/.test(request)
        ? 'posthog-js'
        : request;
    return stub in stubs ? stubs[stub] : originalLoad.apply(this, arguments as any);
  };
  const bootstrap = { enabled: true, diagnosticsEnabled: true, distinctId: '', token: 'phc_test' };
  let refocus = () => {};
  (globalThis as any).window = {
    electronAPI: { getPostHogBootstrap: async () => bootstrap },
    location: { pathname: '/pos' },
    setInterval: () => 0,
    addEventListener: (name: string, listener: () => void) => {
      if (name === 'focus') refocus = listener;
    },
    event: { reason: { isAxiosError: true, config: { method: 'get', url: '/orders/4471' } } },
  };
  const { PostHogBootstrap } = require('../frontend/src/components/analytics/PostHogBootstrap');
  PostHogBootstrap();
  for (let turn = 0; turn < 50 && !beforeSend; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assertOrThrow(beforeSend, 'the component starts posthog-js');
  const rejection = () => ({
    event: '$exception',
    properties: { $exception_list: [{ type: 'AxiosError' }] },
  });
  const sent = beforeSend!(rejection());
  assertEqualOrThrow(sent.properties.http_route, '/orders/*', 'before_send adds the request');

  // The component reads consent again on focus, and its own setting must reach the scrubber.
  bootstrap.diagnosticsEnabled = false;
  refocus();
  await new Promise((resolve) => setImmediate(resolve));
  assertEqualOrThrow(beforeSend!(rejection()), null, 'nothing leaves with diagnostics off');
}

async function main() {
  try {
    run();
    await bootstrapSendsTheRejectedRequest();
  } finally {
    Module._load = originalLoad;
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
