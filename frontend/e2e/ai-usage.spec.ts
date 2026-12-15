import { test, expect } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD } from './helpers/test-auth';

const totals = (over: Record<string, number> = {}) => ({
  requests: 0,
  failed: 0,
  inputTokens: 0,
  outputTokens: 0,
  cachedTokens: 0,
  requestsWithoutTokens: 0,
  images: 0,
  toolCalls: 0,
  estimatedCostMicros: 0,
  reportedCostMicros: 0,
  ...over,
});

const REPORT = {
  from: '2026-12-01',
  to: '2026-12-15',
  days: 30,
  totals: totals({
    requests: 5,
    failed: 1,
    inputTokens: 4200,
    outputTokens: 610,
    estimatedCostMicros: 12_500,
    reportedCostMicros: 3_000,
  }),
  byProvider: [
    { key: 'openrouter', ...totals({ requests: 3, inputTokens: 3000, reportedCostMicros: 3_000 }) },
    { key: 'openai', ...totals({ requests: 2, inputTokens: 1200, estimatedCostMicros: 12_500 }) },
  ],
  byModel: [
    { key: 'openrouter / acme/chat', ...totals({ requests: 3, inputTokens: 3000 }) },
    { key: 'openai / gpt-demo', ...totals({ requests: 2, inputTokens: 1200 }) },
  ],
  byCapability: [{ key: 'chat', ...totals({ requests: 5 }) }],
  byUser: [{ key: 'u1', label: 'Owner', ...totals({ requests: 5 }) }],
  byDay: [{ key: '2026-12-15', ...totals({ requests: 5 }) }],
  failures: [
    {
      id: 'f1',
      createdAt: '2026-12-15T09:00:00.000Z',
      provider: 'openai',
      model: 'gpt-demo',
      capability: 'chat',
      errorCode: 'rate_limited',
      userName: 'Owner',
      durationMs: 800,
    },
  ],
  fallbacks: [
    {
      id: 'b1',
      createdAt: '2026-12-15T08:00:00.000Z',
      provider: 'openrouter',
      model: 'acme/spare',
      assignedModel: 'gpt-demo',
      capability: 'chat',
      failed: false,
      userName: 'Owner',
    },
  ],
  tools: [],
  monthlyBudgetMicros: 5_000_000,
  monthSpentMicros: 15_500,
};

test('owner reads usage, switches the grouping and saves a manual price', async ({ page }) => {
  const prices: Record<string, unknown>[] = [
    {
      providerKind: 'openrouter',
      modelId: 'acme/chat',
      source: 'catalogue',
      inputPerMillion: 1,
      outputPerMillion: 2,
      cachedInputPerMillion: null,
      imagePrice: null,
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
  ];
  await page.route('**/api/ai/usage**', (route) => route.fulfill({ json: REPORT }));
  await page.route('**/api/ai/pricing', async (route) => {
    const request = route.request();
    if (request.method() === 'PUT') {
      const saved = request.postDataJSON();
      const price = {
        providerKind: saved.providerKind,
        modelId: saved.modelId,
        source: 'manual',
        inputPerMillion: Number(saved.inputPerMillion),
        outputPerMillion: Number(saved.outputPerMillion),
        cachedInputPerMillion: null,
        imagePrice: null,
        updatedAt: '2026-12-15T10:00:00.000Z',
      };
      prices.push(price);
      return route.fulfill({ json: { price } });
    }
    return route.fulfill({ json: { prices } });
  });

  await page.goto(`${BASE}/auth/login`);
  await page.locator('#email').fill('owner@flo.local');
  await page.locator('#password').fill(E2E_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/(pos|orders|dashboard|settings)/, { timeout: 20000 });
  await page.goto(`${BASE}/settings?tab=ai`);

  const tiles = page.getByTestId('ai-usage-totals');
  await expect(tiles).toBeVisible();
  await expect(tiles).toContainText('Requests');
  await expect(tiles.getByText('5', { exact: true })).toBeVisible();
  await expect(tiles.getByText('4,200')).toBeVisible();
  // The estimate is labelled as an estimate, apart from what a provider reported.
  await expect(tiles.getByText('Estimated cost')).toBeVisible();
  await expect(tiles.getByText('Reported by provider')).toBeVisible();
  await expect(tiles.getByText('$0.0125')).toBeVisible();
  await expect(tiles.getByText('$0.003')).toBeVisible();
  await expect(page.getByText(/not a bill from your provider/)).toBeVisible();

  const table = page.getByTestId('ai-usage-table');
  await expect(table).toContainText('openai / gpt-demo');
  await page.getByTestId('ai-usage-group-byProvider').click();
  await expect(table).toContainText('openrouter');
  await expect(table).not.toContainText('gpt-demo');
  await page.getByTestId('ai-usage-group-byUser').click();
  await expect(table).toContainText('Owner');

  await expect(page.getByTestId('ai-usage-failures')).toContainText('rate_limited');
  await expect(page.getByTestId('ai-usage-fallbacks')).toContainText('acme/spare');
  await expect(page.getByTestId('ai-usage-fallbacks')).toContainText('gpt-demo');

  const editor = page.getByTestId('ai-price-editor');
  await expect(page.getByTestId('ai-price-table')).toContainText('Provider list');
  await editor.getByTestId('ai-price-providerKind').selectOption('openai');
  await editor.getByTestId('ai-price-modelId').fill('gpt-demo');
  await editor.getByTestId('ai-price-inputPerMillion').fill('2.5');
  await editor.getByTestId('ai-price-outputPerMillion').fill('10');
  const request = page.waitForRequest(
    (req) => req.url().includes('/api/ai/pricing') && req.method() === 'PUT',
  );
  await editor.getByRole('button', { name: 'Save price' }).click();
  const sent = (await request).postDataJSON();
  expect(sent).toMatchObject({
    providerKind: 'openai',
    modelId: 'gpt-demo',
    inputPerMillion: '2.5',
    outputPerMillion: '10',
  });
  await expect(page.getByTestId('ai-price-table')).toContainText('openai / gpt-demo');
  await expect(page.getByTestId('ai-price-table')).toContainText('Entered by you');
  await page
    .getByTestId('ai-usage-totals')
    .screenshot({ path: test.info().outputPath('usage.png') });
});
