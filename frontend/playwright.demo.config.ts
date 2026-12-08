import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';
import { E2E_BASE_URL, E2E_KDS_BASE_URL, E2E_SERVER_APP_BASE_URL } from './e2e/helpers/urls';

/** Specs that need a server running in Demo mode, on its own sample database. */
export default defineConfig({
  ...base,
  testMatch: /.*\.demo\.spec\.ts/,
  testIgnore: [],
  outputDir: 'test-results/demo',
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], baseURL: E2E_BASE_URL } }],
  webServer: {
    ...(base.webServer as Extract<typeof base.webServer, { command: string }>),
    // A server already on these ports is a live-mode one, so it is never reused.
    reuseExistingServer: false,
    env: {
      ...(process.env as Record<string, string>),
      E2E_TASK_LOCAL_PORTS: '1',
      E2E_BASE_URL,
      E2E_KDS_BASE_URL,
      E2E_SERVER_APP_BASE_URL,
      E2E_DEMO: '1',
    },
  },
});
