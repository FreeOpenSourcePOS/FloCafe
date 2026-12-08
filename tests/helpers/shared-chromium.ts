/**
 * Connects to the shared Chromium BrowserServer launched by `scripts/run-release-regressions.cjs`
 * when `FLO_SHARED_CHROMIUM_WS_ENDPOINT` is set, or launches a local headless Chromium instance
 * when a test file is executed standalone.
 *
 * Callers create an isolated BrowserContext (`browser.newContext(...)` or `browser.newPage(...)`)
 * and call `browser.close()` in `finally`; for shared connections Playwright disconnects only the
 * client and tears down its contexts while keeping the shared server alive for subsequent files.
 */
import path from 'node:path';

const PLAYWRIGHT_MODULE_PATH = path.resolve(
  __dirname,
  '../../frontend/node_modules/@playwright/test',
);

export async function acquireSharedChromium(
  launchOptions: Record<string, unknown> = {},
): Promise<any> {
  const { chromium } = require(PLAYWRIGHT_MODULE_PATH);
  const wsEndpoint = process.env.FLO_SHARED_CHROMIUM_WS_ENDPOINT;
  if (wsEndpoint) {
    return chromium.connect(wsEndpoint);
  }
  return chromium.launch({ headless: true, ...launchOptions });
}
