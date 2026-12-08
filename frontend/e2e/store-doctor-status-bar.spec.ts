import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { injectElectronFixture } from './helpers/electron-fixture';

const EVIDENCE_DIR = process.env.STORE_DOCTOR_EVIDENCE_DIR || '';

async function saveScreenshot(page: Page, fileName: string): Promise<void> {
  if (!EVIDENCE_DIR) return;
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, fileName) });
}

function saveJsonEvidence(fileName: string, payload: unknown): void {
  if (!EVIDENCE_DIR) return;
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  fs.writeFileSync(path.join(EVIDENCE_DIR, fileName), `${JSON.stringify(payload, null, 2)}\n`);
}

async function login(page: Page, email: string, password: string, expectedUrl: RegExp) {
  await page.goto(`${BASE}/auth/login`);
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(expectedUrl, { timeout: 20_000 });
}

test.describe('Store Doctor & Multi-Service Status Bar / Attention Strip', () => {
  test('priority-capped attention strip snooze, dismiss, and navigation persist across reload', async ({
    page,
  }) => {
    await injectElectronFixture(page, { api: true, platform: 'darwin' });

    await page.route('**/api/diagnostics/runtime-summary', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          generatedAt: new Date().toISOString(),
          overallStatus: 'warn',
          services: [
            {
              id: 'api',
              running: true,
              enabled: true,
              port: 3001,
              httpsPort: null,
              connectedClients: null,
            },
            {
              id: 'kds',
              running: true,
              enabled: true,
              port: 3002,
              httpsPort: null,
              connectedClients: 0,
            },
            {
              id: 'server_app',
              running: true,
              enabled: true,
              port: 3003,
              httpsPort: null,
              connectedClients: 0,
            },
          ],
          attention: {
            offlineMode: true,
            backupOverdue: true,
            backupFailed: false,
            lanIpChanged: false,
            lanTlsAttention: false,
            lanTlsSeverity: null,
            servicesDegraded: false,
            integrationAttention: [],
          },
        }),
      }),
    );

    await login(page, 'owner@flo.local', 'E2ePass123!', /\/pos/);
    await page.goto(`${BASE}/dashboard`);
    await page.waitForURL(/\/dashboard/, { timeout: 20_000 });

    // 1. GlobalNotifications shows at most 1 banner (backup_overdue beats offline_mode).
    const attentionStrip = page.getByTestId('global-attention-strip');
    await expect(attentionStrip).toHaveCount(1);
    await expect(attentionStrip).toHaveAttribute('data-attention-id', 'backup_overdue');

    // Status bar shows 1 compact attention pill (offline mode) without clutter.
    const attentionPill = page.getByTestId('status-bar-attention-pill');
    await expect(attentionPill).toHaveCount(1);
    await expect(attentionPill).toHaveAttribute('data-attention-kind', 'offline');
    await saveScreenshot(page, '01-attention-strip-priority-and-pill.png');

    // 2. Snoozing top banner persists across reload and promotes offline_mode banner.
    await page.getByTestId('btn-attention-snooze').click();
    await expect(attentionStrip).toHaveAttribute('data-attention-id', 'offline_mode');
    await saveScreenshot(page, '02-attention-strip-snooze-promoted.png');

    await page.reload();
    await page.waitForURL(/\/dashboard/, { timeout: 20_000 });
    await expect(attentionStrip).toHaveAttribute('data-attention-id', 'offline_mode');

    // Primary action on offline_mode navigates to Privacy settings.
    await page.getByTestId('btn-attention-primary-action').click();
    await page.waitForURL(/\/settings\/?\?tab=privacy/, { timeout: 15_000 });

    // Dismissing offline_mode hides the strip completely.
    await page.getByTestId('btn-attention-dismiss').click();
    await expect(attentionStrip).toHaveCount(0);

    // Clear sessionStorage dismissals so backup_overdue returns on /dashboard.
    await page.evaluate(() => sessionStorage.clear());
    await page.goto(`${BASE}/dashboard`);
    await page.waitForURL(/\/dashboard/, { timeout: 20_000 });
    await expect(attentionStrip).toHaveAttribute('data-attention-id', 'backup_overdue');
  });

  test('telemetry drawer services, Store Doctor checkup, live backup remediation, and Diagnostics trigger', async ({
    page,
  }) => {
    await injectElectronFixture(page, { api: true, platform: 'darwin' });
    await login(page, 'owner@flo.local', 'E2ePass123!', /\/pos/);

    const token = await page.evaluate(() => localStorage.getItem('token'));
    expect(token).toBeTruthy();
    const authHeaders = { Authorization: `Bearer ${token}` };

    await page.goto(`${BASE}/dashboard`);
    await page.waitForURL(/\/dashboard/, { timeout: 20_000 });

    // 1. Open Telemetry & Services slide-up drawer and verify all 3 live services.
    const drawerToggleBtn = page.getByTestId('btn-toggle-telemetry-drawer');
    await expect(drawerToggleBtn).toHaveAttribute('data-services-status', 'healthy');
    await drawerToggleBtn.click();

    const drawer = page.getByTestId('telemetry-drawer');
    await expect(drawer).toHaveClass(/translate-y-0/);
    await drawer.evaluate((el) =>
      Promise.all(el.getAnimations().map((animation) => animation.finished)),
    );

    const servicesCard = page.getByTestId('telemetry-services-card');
    await expect(servicesCard).toBeVisible();
    await expect(page.getByTestId('telemetry-service-api')).toContainText(/running/i);
    await expect(page.getByTestId('telemetry-service-kds')).toContainText(/running/i);
    await expect(page.getByTestId('telemetry-service-server_app')).toContainText(/running/i);
    await saveScreenshot(page, '03-telemetry-drawer-services.png');

    // 2. Open Store Doctor from Telemetry drawer and verify all 5 groups + backup remediation button.
    await page.getByTestId('btn-telemetry-run-store-doctor').click();
    const doctorDialog = page.getByTestId('store-doctor-dialog');
    await expect(doctorDialog).toBeVisible();
    await expect(page.getByTestId('store-doctor-overall')).toBeVisible({ timeout: 15_000 });

    for (const group of ['runtime', 'printers', 'database', 'lan', 'integrations']) {
      await expect(page.getByTestId(`store-doctor-group-${group}`)).toBeVisible();
    }
    const backupCheck = page.getByTestId('store-doctor-check-database.backups');
    await expect(backupCheck).toBeVisible();
    const createBackupBtn = page.getByTestId('btn-remediate-create_local_backup');
    await expect(createBackupBtn).toBeVisible();
    await saveScreenshot(page, '04-store-doctor-backup-check.png');

    // 3. Execute real one-click remediation: create_local_backup -> toast -> auto re-run -> pass.
    const actionResPromise = page.waitForResponse(
      (res) =>
        res.url().includes('/api/diagnostics/doctor/actions/create_local_backup') &&
        res.request().method() === 'POST',
    );
    const rerunResPromise = page.waitForResponse(
      (res) =>
        res.url().includes('/api/diagnostics/doctor') &&
        !res.url().includes('/actions/') &&
        res.request().method() === 'GET',
    );
    await createBackupBtn.click();
    const actionRes = await actionResPromise;
    expect(actionRes.status()).toBe(200);
    const actionBody = await actionRes.json();
    expect(actionBody.ok).toBe(true);
    expect(actionBody.details?.fileName).toMatch(/^flo-backup-.*\.db$/);

    const rerunRes = await rerunResPromise;
    expect(rerunRes.status()).toBe(200);
    const doctorReportAfter = await rerunRes.json();
    saveJsonEvidence('doctor-report-after-backup.json', doctorReportAfter);

    await expect(page.getByText(/Local database backup created/i)).toBeVisible();
    await expect(backupCheck).toContainText(/Local automatic backups are current/i);
    await expect(createBackupBtn).toHaveCount(0);
    await saveScreenshot(page, '05-store-doctor-remediated-pass.png');

    // Close Store Doctor -> backup_overdue is cleared; runtime summary confirms backupOverdue=false.
    await page.keyboard.press('Escape');
    await expect(doctorDialog).toHaveCount(0);
    const attentionStrip = page.getByTestId('global-attention-strip');
    await expect(attentionStrip).toHaveAttribute('data-attention-id', 'offline_mode');
    await expect(drawerToggleBtn).toHaveAttribute('data-services-status', 'healthy');

    const summaryRes = await page.request.get(`${BASE}/api/diagnostics/runtime-summary`, {
      headers: authHeaders,
    });
    expect(summaryRes.status()).toBe(200);
    const summaryJson = await summaryRes.json();
    expect(summaryJson.attention.backupOverdue).toBe(false);
    expect(summaryJson.attention.servicesDegraded).toBe(false);
    saveJsonEvidence('runtime-summary-after-backup.json', summaryJson);

    // 4. Verify Diagnostics screen trigger also opens Store Doctor.
    await page.goto(`${BASE}/support?tab=diagnostics`);
    const diagDoctorBtn = page.getByTestId('btn-diagnostics-run-store-doctor');
    await expect(diagDoctorBtn).toBeVisible({ timeout: 15_000 });
    await diagDoctorBtn.click();
    await expect(page.getByTestId('store-doctor-dialog')).toBeVisible();
    await expect(page.getByTestId('store-doctor-overall')).toBeVisible({ timeout: 15_000 });
  });

  test('clean healthy runtime summary keeps frontline Status Bar and GlobalNotifications uncluttered', async ({
    page,
  }) => {
    await injectElectronFixture(page, { api: true, platform: 'darwin' });

    await page.route('**/api/diagnostics/runtime-summary', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          generatedAt: new Date().toISOString(),
          overallStatus: 'pass',
          services: [
            {
              id: 'api',
              running: true,
              enabled: true,
              port: 3001,
              httpsPort: null,
              connectedClients: null,
            },
            {
              id: 'kds',
              running: true,
              enabled: true,
              port: 3002,
              httpsPort: null,
              connectedClients: 1,
            },
            {
              id: 'server_app',
              running: true,
              enabled: true,
              port: 3003,
              httpsPort: null,
              connectedClients: 1,
            },
          ],
          attention: {
            offlineMode: false,
            backupOverdue: false,
            backupFailed: false,
            lanIpChanged: false,
            lanTlsAttention: false,
            lanTlsSeverity: null,
            servicesDegraded: false,
            integrationAttention: [],
          },
        }),
      }),
    );

    await login(page, 'owner@flo.local', 'E2ePass123!', /\/pos/);
    await page.goto(`${BASE}/dashboard`);
    await page.waitForURL(/\/dashboard/, { timeout: 20_000 });

    await expect(page.getByTestId('btn-toggle-telemetry-drawer')).toHaveAttribute(
      'data-services-status',
      'healthy',
    );
    await expect(page.getByTestId('status-bar-attention-pill')).toHaveCount(0);
    await expect(page.getByTestId('global-attention-strip')).toHaveCount(0);
    await saveScreenshot(page, '06-status-bar-clean-healthy.png');
  });

  test('LAN TLS fail severity propagates across Status Bar, Telemetry Drawer, and Attention Strip', async ({
    page,
  }) => {
    await injectElectronFixture(page, { api: true, platform: 'darwin' });

    await page.route('**/api/diagnostics/runtime-summary', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          generatedAt: new Date().toISOString(),
          overallStatus: 'fail',
          services: [
            {
              id: 'api',
              running: true,
              enabled: true,
              port: 3001,
              httpsPort: null,
              connectedClients: null,
            },
            {
              id: 'kds',
              running: true,
              enabled: true,
              port: 3002,
              httpsPort: null,
              connectedClients: 2,
            },
            {
              id: 'server_app',
              running: true,
              enabled: true,
              port: 3003,
              httpsPort: null,
              connectedClients: 1,
            },
          ],
          attention: {
            offlineMode: false,
            backupOverdue: false,
            backupFailed: false,
            lanIpChanged: true,
            lanTlsAttention: true,
            lanTlsSeverity: 'fail',
            servicesDegraded: false,
            integrationAttention: [],
          },
        }),
      }),
    );

    await login(page, 'owner@flo.local', 'E2ePass123!', /\/pos/);
    await page.goto(`${BASE}/dashboard`);
    await page.waitForURL(/\/dashboard/, { timeout: 20_000 });

    // Status bar trigger reflects fail severity even while HTTP services remain running.
    const drawerToggleBtn = page.getByTestId('btn-toggle-telemetry-drawer');
    await expect(drawerToggleBtn).toHaveAttribute('data-services-status', 'fail');

    // GlobalNotifications keeps fail-level lan_tls_attention (not downgraded to lan_ip_changed warn).
    const attentionStrip = page.getByTestId('global-attention-strip');
    await expect(attentionStrip).toHaveAttribute('data-attention-id', 'lan_tls_attention');
    await expect(attentionStrip).toHaveClass(/bg-red-50/);

    // Telemetry drawer LAN TLS badge renders fail styling and label ("Issue").
    await drawerToggleBtn.click();
    const drawer = page.getByTestId('telemetry-drawer');
    await drawer.evaluate((el) =>
      Promise.all(el.getAnimations().map((animation) => animation.finished)),
    );
    const lanBadge = page.getByTestId('telemetry-lan-tls-badge');
    await expect(lanBadge).toBeVisible();
    await expect(lanBadge).toHaveClass(/bg-red-50/);
    await expect(lanBadge).toContainText(/Issue/i);
    await saveScreenshot(page, '07-lan-tls-fail-severity.png');
  });

  test('RBAC & validation guardrails block unauthenticated, unknown, and unauthorized Store Doctor access', async ({
    browser,
    request,
  }) => {
    // 1. Unauthenticated API calls fail closed with 401.
    const unauthSummary = await request.get(`${BASE}/api/diagnostics/runtime-summary`);
    const unauthDoctor = await request.get(`${BASE}/api/diagnostics/doctor`);
    const unauthAction = await request.post(
      `${BASE}/api/diagnostics/doctor/actions/create_local_backup`,
    );
    expect(unauthSummary.status()).toBe(401);
    expect(unauthDoctor.status()).toBe(401);
    expect(unauthAction.status()).toBe(401);

    // Log in owner and server via API.
    const ownerLogin = await request.post(`${BASE}/api/auth/login`, {
      data: { email: 'owner@flo.local', password: 'E2ePass123!' },
    });
    expect(ownerLogin.ok()).toBeTruthy();
    const ownerToken = (await ownerLogin.json()).access_token;
    expect(ownerToken).toBeTruthy();
    const ownerHeaders = { Authorization: `Bearer ${ownerToken}` };

    const serverLogin = await request.post(`${BASE}/api/auth/login`, {
      data: { email: 'server@flo.local', password: 'E2ePass123!' },
    });
    expect(serverLogin.ok()).toBeTruthy();
    const serverToken = (await serverLogin.json()).access_token;
    expect(serverToken).toBeTruthy();
    const serverHeaders = { Authorization: `Bearer ${serverToken}` };

    // 2. Unknown action returns 400.
    const unknownAction = await request.post(
      `${BASE}/api/diagnostics/doctor/actions/drop_database`,
      { headers: ownerHeaders },
    );
    expect(unknownAction.status()).toBe(400);

    // 3. Server role lacks database.manage and settings.manage -> 403 on privileged actions.
    const serverBackupDenied = await request.post(
      `${BASE}/api/diagnostics/doctor/actions/create_local_backup`,
      { headers: serverHeaders },
    );
    const serverDbFixDenied = await request.post(
      `${BASE}/api/diagnostics/doctor/actions/apply_safe_db_fixes`,
      { headers: serverHeaders },
    );
    const serverTlsDenied = await request.post(
      `${BASE}/api/diagnostics/doctor/actions/reissue_lan_tls_cert`,
      { headers: serverHeaders },
    );
    expect(serverBackupDenied.status()).toBe(403);
    expect(serverDbFixDenied.status()).toBe(403);
    expect(serverTlsDenied.status()).toBe(403);
    const serverBackupDeniedBody = await serverBackupDenied.json();
    expect(serverBackupDeniedBody.code).toBe('permission_denied');

    // 4. Revoke support.use from server role -> API returns 403 and UI neither polls nor exposes Store Doctor.
    const rolesRes = await request.get(`${BASE}/api/authorization/roles`, {
      headers: ownerHeaders,
    });
    expect(rolesRes.ok()).toBeTruthy();
    const rolesJson = await rolesRes.json();
    const serverRole = rolesJson.roles.find((r: { role: string }) => r.role === 'server');
    expect(serverRole).toBeTruthy();
    const originalOverrides = serverRole.overrides || [];

    const revokeRes = await request.put(`${BASE}/api/authorization/roles/server`, {
      headers: ownerHeaders,
      data: {
        revision: serverRole.revision,
        overrides: [
          ...originalOverrides.filter(
            (o: { permission_id: string }) => o.permission_id !== 'support.use',
          ),
          { permission_id: 'support.use', effect: 'deny' },
        ],
      },
    });
    expect(revokeRes.ok()).toBeTruthy();

    try {
      const revokedSummary = await request.get(`${BASE}/api/diagnostics/runtime-summary`, {
        headers: serverHeaders,
      });
      const revokedDoctor = await request.get(`${BASE}/api/diagnostics/doctor`, {
        headers: serverHeaders,
      });
      expect(revokedSummary.status()).toBe(403);
      expect(revokedDoctor.status()).toBe(403);

      saveJsonEvidence('rbac-checks.json', {
        unauthenticated: {
          runtimeSummary: unauthSummary.status(),
          doctor: unauthDoctor.status(),
          createLocalBackup: unauthAction.status(),
        },
        unknownActionStatus: unknownAction.status(),
        serverRoleDefault: {
          createLocalBackup: serverBackupDenied.status(),
          applySafeDbFixes: serverDbFixDenied.status(),
          reissueLanTlsCert: serverTlsDenied.status(),
        },
        serverRoleWithoutSupportUse: {
          runtimeSummary: revokedSummary.status(),
          doctor: revokedDoctor.status(),
        },
      });

      const serverContext = await browser.newContext();
      const serverPage = await serverContext.newPage();
      let runtimeSummaryCalls = 0;
      serverPage.on('request', (req) => {
        if (req.url().includes('/api/diagnostics/runtime-summary')) {
          runtimeSummaryCalls += 1;
        }
      });

      await injectElectronFixture(serverPage, { api: true, platform: 'darwin' });
      await login(serverPage, 'server@flo.local', 'E2ePass123!', /\/orders/);
      await serverPage.waitForTimeout(1000);
      expect(runtimeSummaryCalls).toBe(0);

      await serverPage.getByTestId('btn-toggle-telemetry-drawer').click();
      const drawer = serverPage.getByTestId('telemetry-drawer');
      await drawer.evaluate((el) =>
        Promise.all(el.getAnimations().map((animation) => animation.finished)),
      );
      await expect(serverPage.getByTestId('btn-telemetry-run-store-doctor')).toHaveCount(0);
      await expect(serverPage.getByTestId('global-attention-strip')).toHaveCount(0);
      await saveScreenshot(serverPage, '08-rbac-support-revoked-drawer.png');
      await serverContext.close();
    } finally {
      const latestRolesRes = await request.get(`${BASE}/api/authorization/roles`, {
        headers: ownerHeaders,
      });
      if (latestRolesRes.ok()) {
        const latestRolesJson = await latestRolesRes.json();
        const latestServer = latestRolesJson.roles.find(
          (r: { role: string }) => r.role === 'server',
        );
        if (latestServer) {
          await request
            .put(`${BASE}/api/authorization/roles/server`, {
              headers: ownerHeaders,
              data: {
                revision: latestServer.revision,
                overrides: originalOverrides,
              },
            })
            .catch(() => {});
        }
      }
    }
  });
});
