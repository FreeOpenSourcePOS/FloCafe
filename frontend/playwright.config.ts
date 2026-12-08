import { defineConfig, devices } from '@playwright/test';
import { E2E_BASE_URL, E2E_KDS_BASE_URL, E2E_SERVER_APP_BASE_URL } from './e2e/helpers/urls';
import path from 'node:path';

// 100%-mocked API specs intercept every `/api/**` request and never touch the shared SQLite DB,
// so they can run safely in parallel under the `chromium-mocked` project.
const MOCKED_PARALLEL_SPECS = [/settings-request-budget\.spec\.ts$/];

export default defineConfig({
  testDir: './e2e',
  testMatch: /.*\.spec\.ts/,
  testIgnore: /.*\.(electron|demo)\.spec\.ts/,
  workers: 1, // Single shared backend server requires serial execution for live-DB specs
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['line'], ['html', { open: 'never' }]] : 'list',
  use: {
    headless: true,
    actionTimeout: 20_000,
    trace: 'on-first-retry', // Upload traces for debugging CI flakes
  },
  webServer:
    process.env.PLAYWRIGHT_SKIP_WEBSERVER === '1'
      ? undefined
      : {
          command: 'node tests/e2e-server.cjs',
          // The server app starts last, so its health endpoint is the browser
          // harness's all-services-ready barrier.
          url: `${E2E_SERVER_APP_BASE_URL}/api/health`,
          reuseExistingServer: !process.env.CI || process.env.PLAYWRIGHT_REUSE_SERVER === '1',
          timeout: 120_000,
          cwd: path.resolve(__dirname, '..'),
          env: {
            ...process.env,
            E2E_TASK_LOCAL_PORTS: '1',
            E2E_BASE_URL,
            E2E_KDS_BASE_URL,
            E2E_SERVER_APP_BASE_URL,
          },
        },
  projects: [
    {
      name: 'chromium',
      testIgnore: [/.*\.(electron|demo)\.spec\.ts/, ...MOCKED_PARALLEL_SPECS],
      use: { ...devices['Desktop Chrome'], baseURL: E2E_BASE_URL },
    },
    {
      name: 'chromium-mocked',
      testMatch: MOCKED_PARALLEL_SPECS,
      fullyParallel: true,
      use: { ...devices['Desktop Chrome'], baseURL: E2E_BASE_URL },
    },
  ],
});
