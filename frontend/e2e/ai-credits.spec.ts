import { test, expect, type Page } from '@playwright/test';
import { MockCreditsGateway } from '../../tests/helpers/mock-credits-gateway';
import { CREDITS_PATHS } from '../../shared/credits-protocol';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken } from './helpers/test-auth';

/**
 * Needs a backend launched with FLO_CREDITS_BASE_URL (e.g. http://127.0.0.1:3994): the E2E server
 * then runs online with the mock gateway's identity. The gateway is started here on that port.
 */
const GATEWAY_URL = process.env.FLO_CREDITS_BASE_URL;
const headers = { Authorization: `Bearer ${getE2eToken()}` };

async function login(page: Page) {
  await page.goto(`${BASE}/auth/login`);
  await page.locator('#email').fill('owner@flo.local');
  await page.locator('#password').fill(E2E_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/(pos|orders|dashboard|settings)/, { timeout: 20000 });
  await page.evaluate(() => localStorage.setItem('flo-tour-offered', '1'));
}

async function openPanel(page: Page) {
  await page.goto(`${BASE}/orders`);
  const dialog = page.getByRole('dialog', { name: 'AI assistant' });
  await expect(async () => {
    if (!(await dialog.isVisible())) {
      await page.evaluate(() => window.dispatchEvent(new Event('flo:open-ai-assistant')));
    }
    await expect(dialog).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  return dialog;
}

test.describe('Flo Credits', () => {
  test.skip(!GATEWAY_URL, 'start the E2E server with FLO_CREDITS_BASE_URL to run this spec');
  test.describe.configure({ mode: 'serial' });

  let gateway: MockCreditsGateway;

  test.beforeAll(async () => {
    gateway = new MockCreditsGateway({
      port: Number(new URL(GATEWAY_URL!).port),
      redeemCodes: { WELCOME3: 3_000_000 },
    });
    await gateway.start();
  });

  test.afterAll(async () => {
    await gateway?.stop();
  });

  test('owner sees the balance, buys, redeems a code and uses credits in chat', async ({
    page,
    request,
  }) => {
    await login(page);
    await page.addInitScript(() => {
      (window as unknown as { __opened: string[] }).__opened = [];
      window.open = ((url?: string | URL) => {
        (window as unknown as { __opened: string[] }).__opened.push(String(url));
        return null;
      }) as typeof window.open;
    });
    await page.goto(`${BASE}/settings?tab=ai`);

    const card = page.getByTestId('ai-credits');
    await expect(card.getByTestId('ai-credits-balance')).toContainText('5 credits');
    await expect(card.getByTestId('ai-credits-balance')).toContainText('As of');
    await expect(card.getByTestId('ai-credits-expiring')).toContainText('1 credits expire');
    await expect(card.getByTestId('ai-credits-grant')).toContainText('already claimed');
    await expect(card.getByTestId('ai-credits-reason')).toHaveCount(0);

    // Flo Credits is a system provider: consent only, no key field, no removal.
    const providers = page.getByTestId('ai-providers');
    const consent = providers.getByLabel(/sent through Flo's service/);
    await expect(consent).not.toBeChecked();
    await expect(card.getByText(/Give consent for Flo Credits/)).toBeVisible();
    await consent.click();
    await expect(consent).toBeChecked();
    const entry = providers.locator('div', { has: consent }).last();
    await expect(entry.getByPlaceholder('API key')).toHaveCount(0);
    await expect(entry.getByRole('button', { name: 'Remove' })).toHaveCount(0);

    // Buy opens the hosted checkout through the window opener, never inside the app.
    await card.getByRole('button', { name: /Small: 10 credits for/ }).click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __opened: string[] }).__opened))
      .toEqual([expect.stringMatching(/^https:\/\/checkout\.example\.test\/session\//)]);

    await card.getByLabel('Redeem a code').fill('WELCOME3');
    await card.getByRole('button', { name: 'Redeem', exact: true }).click();
    await expect(card.getByTestId('ai-credits-balance')).toContainText('8 credits');
    await expect(card.getByTestId('ai-credits-charges')).toContainText('Promo code');
    await card.screenshot({ path: test.info().outputPath('ai-credits.png') });

    // Budget in credits round-trips through the settings API.
    const saveBudget = async () => {
      const done = page.waitForResponse(
        (res) => res.url().endsWith('/api/ai/settings') && res.request().method() === 'PUT',
      );
      await page
        .locator('#settings-section-ai-assistant')
        .getByRole('button', { name: 'Save AI settings' })
        .click();
      expect((await done).ok()).toBe(true);
    };
    const budget = page.getByTestId('ai-credits-budget');
    await budget.fill('2.5');
    await saveBudget();
    await page.reload();
    await expect(page.getByTestId('ai-credits-budget')).toHaveValue('2.5');
    const saved = await request.get(`${BASE}/api/ai/settings`, { headers });
    expect((await saved.json()).settings.ai_monthly_credits_budget_micro).toBe('2500000');
    await page.getByTestId('ai-credits-budget').fill('0');
    await saveBudget();

    // A chat through the gateway settles on the ledger.
    await request.post(`${BASE}/api/ai/providers/flo-credits/models/refresh`, { headers });
    const assign = await request.put(`${BASE}/api/ai/assignments/chat`, {
      headers,
      data: { providerId: 'flo-credits', model: 'flo-chat-small' },
    });
    expect(assign.ok()).toBe(true);
    const chat = await request.post(`${BASE}/api/ai/chat`, { headers, data: { message: 'Hi' } });
    expect(chat.ok()).toBe(true);
    await page.goto(`${BASE}/settings?tab=ai`);
    await expect(page.getByTestId('ai-credits-charges')).toContainText('AI use');
    expect(gateway.ledger.some((line) => line.type === 'settle')).toBe(true);
  });

  test('copilot shows a low-balance banner and the top-up prompt when credits run out', async ({
    page,
    request,
  }) => {
    gateway.balance = 400_000;
    // Each test sets up what it needs, so it also runs on its own on a fresh database.
    await request.post(`${BASE}/api/ai/providers/flo-credits/models/refresh`, { headers });
    const consented = await request.put(`${BASE}/api/ai/providers/flo-credits`, {
      headers,
      data: { consent: true },
    });
    expect(consented.ok()).toBe(true);
    const assigned = await request.put(`${BASE}/api/ai/assignments/chat`, {
      headers,
      data: { providerId: 'flo-credits', model: 'flo-chat-small' },
    });
    expect(assigned.ok()).toBe(true);
    // The panel reads the cached balance; a card refresh is what updates it.
    await request.get(`${BASE}/api/ai/credits`, { headers });
    await login(page);
    const dialog = await openPanel(page);
    await expect(dialog.getByTestId('ai-low-credits')).toContainText('running low');
    await expect(dialog.getByRole('button', { name: 'Top up or switch provider' })).toBeVisible();

    gateway.fail(CREDITS_PATHS.chat, 'insufficient_credits', {
      balance: 400_000,
      required: 900_000,
    });
    await dialog.getByRole('combobox', { name: 'Ask FloCafe assistant…' }).fill('Sales today');
    await dialog.getByRole('button', { name: 'Send', exact: true }).click();
    const notice = dialog.getByTestId('ai-error');
    await expect(notice).toHaveAttribute('data-code', 'insufficient_credits');
    await expect(notice).toContainText('Flo Credits are used up');
    await notice.getByRole('button', { name: 'Top up or switch provider' }).click();
    await page.waitForURL(/settings\/?\?tab=ai/);
    await expect(page.getByTestId('ai-credits')).toBeVisible();
  });

  test('the card explains why Flo Credits is hidden and never blocks the page', async ({
    page,
  }) => {
    gateway.enabled = false;
    await login(page);
    await page.goto(`${BASE}/settings?tab=ai`);
    const card = page.getByTestId('ai-credits');
    await expect(card.getByTestId('ai-credits-reason')).toHaveAttribute('data-reason', 'disabled');
    await expect(card.getByRole('button', { name: /Small: 10 credits for/ })).toHaveCount(0);
    // The provider list follows the server flag learned by that refresh on its next load.
    await page.reload();
    await expect(
      page.getByTestId('ai-providers').getByLabel(/sent through Flo's service/),
    ).toHaveCount(0);
    gateway.enabled = true;
  });
});

test('image generation shows the estimate in credits before running', async ({ page, request }) => {
  const created: string[] = [];
  try {
    const provider = await request.post(`${BASE}/api/ai/providers`, {
      headers,
      data: { name: 'Mock images', kind: 'mock', consent: true },
    });
    const { provider: made } = await provider.json();
    created.push(made.id);
    await request.put(`${BASE}/api/ai/assignments/image_generation`, {
      headers,
      data: { providerId: made.id, model: 'demo/flo-image', acknowledged: true },
    });
    let creditsMicro: number | null = 80_000;
    await page.route('**/api/ai/images/estimate', async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      await route.fulfill({
        response,
        json: {
          estimate: { ...json.estimate, costMicros: 0, basis: 'credits', creditsMicro },
        },
      });
    });
    await login(page);
    const dialog = await openPanel(page);
    await dialog.getByTestId('ai-images-toggle').click();
    const studio = dialog.getByTestId('ai-image-studio');
    await studio.getByLabel('Describe the image').fill('A plain white mug');
    const estimate = dialog.getByTestId('ai-image-estimate');
    await expect(estimate).toContainText('Estimated 0.08 credits');
    await expect(estimate).not.toContainText('$');
    await expect(studio.getByRole('button', { name: 'Generate', exact: true })).toBeEnabled();

    creditsMicro = null;
    await studio.getByLabel('Describe the image').fill('A plain white mug on a table');
    await expect(estimate).toContainText('Estimated credits: unknown');
  } finally {
    const response = await request.get(`${BASE}/api/ai/providers`, { headers });
    const { providers = [] } = response.ok() ? await response.json() : {};
    for (const item of providers) {
      await request.delete(`${BASE}/api/ai/providers/${item.id}?confirm=true`, { headers });
    }
  }
});
