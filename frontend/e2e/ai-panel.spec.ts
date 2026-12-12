import { test, expect, type Page, type Route } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD } from './helpers/test-auth';

const sse = (events: [string, unknown][]) =>
  events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('');

const TABLE_REPLY = [
  '## Sales',
  '',
  '| Item | Qty |',
  '| :-- | --: |',
  '| Tea | 2 |',
  '| Cake | 1 |',
  '',
  'See [docs](https://example.com/docs) and [bad](javascript:alert(1)).',
  '',
  '<script>window.__xss = 1</script>',
].join('\n');

const okStream = (message: string, extra: Record<string, unknown> = {}) =>
  sse([
    ['tool.start', { id: 't1', name: 'reports_sales_summary' }],
    ['tool.result', { id: 't1', name: 'reports_sales_summary', ok: true }],
    ['delta', { text: message.slice(0, 10) }],
    ['delta', { text: message.slice(10) }],
    ['usage', { inputTokens: 12, outputTokens: 34, costMicros: 0, model: 'm' }],
    [
      'done',
      {
        conversationId: 'conv-1',
        assistantMessageId: 'a1',
        message,
        model: 'm',
        sentPreview: { provider: 'Back office', model: 'm', message: 'hi', attachments: [] },
        ...extra,
      },
    ],
  ]);

const fulfillSse = (route: Route, body: string) =>
  route.fulfill({ status: 200, contentType: 'text/event-stream', body });

async function openPanel(page: Page) {
  await page.goto(`${BASE}/auth/login`);
  await page.locator('#email').fill('owner@flo.local');
  await page.locator('#password').fill(E2E_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/(pos|orders|dashboard|settings)/, { timeout: 20000 });
  await page.evaluate(() => localStorage.setItem('flo-tour-offered', '1'));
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

async function ask(dialog: ReturnType<Page['getByRole']>, text: string) {
  await dialog.getByRole('combobox', { name: 'Ask FloCafe assistant…' }).fill(text);
  await dialog.getByRole('button', { name: 'Send', exact: true }).click();
}

test.describe('Copilot panel', () => {
  test('streams a reply with tool chip, safe markdown table, usage and sent preview', async ({
    page,
  }) => {
    const bodies: Record<string, unknown>[] = [];
    await page.route('**/api/ai/chat/stream', (route) => {
      bodies.push(route.request().postDataJSON());
      return fulfillSse(route, okStream(TABLE_REPLY));
    });
    const dialog = await openPanel(page);
    await ask(dialog, 'Sales today');

    const reply = dialog.getByTestId('ai-assistant-message');
    await expect(reply.getByRole('table')).toBeVisible();
    await expect(reply.getByRole('columnheader', { name: 'Qty' })).toHaveCSS('text-align', 'end');
    await expect(reply.getByRole('cell', { name: 'Cake' })).toBeVisible();
    await expect(dialog.getByTestId('ai-tool-chips').locator('li')).toHaveAttribute(
      'data-status',
      'done',
    );
    await expect(reply.getByRole('link', { name: 'docs' })).toHaveAttribute(
      'href',
      'https://example.com/docs',
    );
    // An unsafe link target is dropped and raw HTML stays literal text.
    await expect(reply.locator('a[href^="javascript"]')).toHaveCount(0);
    await expect(reply).toContainText('and bad.');
    await expect(reply).not.toContainText('bad).');
    await expect(dialog.getByTestId('ai-tool-chips')).toContainText('Sales summary');
    await expect(dialog.getByTestId('ai-tool-chips')).not.toContainText('reports_sales_summary');
    await expect(reply.locator('script')).toHaveCount(0);
    await expect(reply).toContainText('<script>window.__xss = 1</script>');
    expect(await page.evaluate(() => (window as { __xss?: number }).__xss)).toBeUndefined();
    await expect(reply).toContainText('12 tokens in, 34 tokens out');
    await reply.getByText('What was sent to Back office').click();

    expect(bodies[0].message).toBe('Sales today');
    await expect(dialog.getByRole('combobox', { name: 'Ask FloCafe assistant…' })).toHaveValue('');
  });

  test('page context: kind defaults from the page, can be switched and turned off', async ({
    page,
  }) => {
    const bodies: Record<string, unknown>[] = [];
    await page.route('**/api/ai/chat/stream', (route) => {
      bodies.push(route.request().postDataJSON());
      return fulfillSse(
        route,
        okStream('All finished', {
          sentPreview: {
            provider: 'Back office',
            model: 'm',
            message: 'hi',
            attachments: [],
            context: { kind: 'sales', text: 'page: /orders\nview: sales' },
          },
        }),
      );
    });
    const dialog = await openPanel(page);
    await expect(dialog.getByTestId('ai-context-kind-sales')).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await ask(dialog, 'First');
    await expect(dialog.getByText('All finished')).toBeVisible();
    expect(bodies[0]).toMatchObject({
      contextKind: 'sales',
      pageContext: { route: '/orders', kind: 'sales' },
    });
    await dialog.getByText('What was sent to Back office').click();
    await expect(dialog.getByTestId('ai-sent-context')).toContainText('page: /orders');

    // Switching the topic applies to the next message; turning context off omits the descriptor.
    await dialog.getByTestId('ai-context-kind-inventory').click();
    await dialog.getByTestId('ai-context-toggle').uncheck();
    await ask(dialog, 'Second');
    await expect.poll(() => bodies.length).toBe(2);
    expect(bodies[1]).toMatchObject({ contextKind: 'inventory' });
    expect(bodies[1]).not.toHaveProperty('pageContext');
  });

  test('Retry sends retryOf and Copy confirms', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
    const bodies: Record<string, unknown>[] = [];
    await page.route('**/api/ai/chat/stream', (route) => {
      bodies.push(route.request().postDataJSON());
      return fulfillSse(route, okStream(bodies.length === 1 ? 'First answer' : 'Second answer'));
    });
    const dialog = await openPanel(page);
    await ask(dialog, 'Hello');
    await expect(dialog.getByText('First answer')).toBeVisible();

    await dialog.getByRole('button', { name: 'Copy' }).click();
    await expect(dialog.getByText('Copied')).toBeVisible();

    await dialog.getByRole('button', { name: 'Retry' }).click();
    await expect(dialog.getByText('Second answer')).toBeVisible();
    await expect(dialog.getByText('First answer')).toHaveCount(0);
    expect(bodies[1]).toMatchObject({ retryOf: 'a1' });
    expect(bodies[1]).not.toHaveProperty('message');
  });

  test('Stop aborts the request and Try again resends the message', async ({ page }) => {
    const bodies: Record<string, unknown>[] = [];
    let held = true;
    await page.route('**/api/ai/chat/stream', (route) => {
      bodies.push(route.request().postDataJSON());
      if (held) return; // never answered: the turn stays in flight until aborted
      return fulfillSse(route, okStream('Recovered'));
    });
    const dialog = await openPanel(page);
    await ask(dialog, 'Slow question');
    const stop = dialog.getByRole('button', { name: 'Stop' });
    await expect(stop).toBeVisible();
    await stop.click();
    await expect(dialog.getByTestId('ai-stopped')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
    // The unsent draft returns to the composer so it can be edited.
    await expect(dialog.getByRole('combobox', { name: 'Ask FloCafe assistant…' })).toHaveValue(
      'Slow question',
    );

    held = false;
    await dialog.getByRole('button', { name: 'Try again' }).click();
    await expect(dialog.getByText('Recovered')).toBeVisible();
    expect(bodies.map((b) => b.message)).toEqual(['Slow question', 'Slow question']);
    await expect(dialog.locator('.bg-brand')).toHaveCount(1);
  });

  const errorCases: {
    code: string;
    status: number;
    text: RegExp;
    action?: string;
    retryable?: boolean;
  }[] = [
    {
      code: 'consent_required',
      status: 403,
      text: /not agreed to send store data/,
      action: 'Open AI settings',
    },
    {
      code: 'context_limit',
      status: 400,
      text: /too long for the model/,
      action: 'Start a new conversation',
    },
    { code: 'offline', status: 503, text: /Offline mode/ },
    { code: 'rate_limited', status: 429, text: /rate limit/, retryable: true },
    {
      code: 'budget_exceeded',
      status: 402,
      text: /budget or credit balance/,
      action: 'Open AI settings',
    },
  ];
  for (const item of errorCases) {
    test(`error ${item.code} explains itself and offers the next step`, async ({ page }) => {
      await page.route('**/api/ai/chat/stream', (route) =>
        route.fulfill({
          status: item.status,
          contentType: 'application/json',
          body: JSON.stringify({
            error: 'x',
            code: item.code,
            message: 'x',
            retryable: item.retryable ?? false,
            status: item.status,
          }),
        }),
      );
      const dialog = await openPanel(page);
      await ask(dialog, 'Hi');
      const alert = dialog.getByTestId('ai-error');
      await expect(alert).toHaveAttribute('data-code', item.code);
      await expect(alert).toContainText(item.text);
      if (item.action) {
        await expect(alert.getByRole('button', { name: item.action })).toBeVisible();
      }
      await expect(alert.getByRole('button', { name: 'Try again' })).toHaveCount(
        item.retryable ? 1 : 0,
      );
    });
  }

  test('error event mid-stream discards partial text; settings button navigates', async ({
    page,
  }) => {
    await page.route('**/api/ai/chat/stream', (route) =>
      fulfillSse(
        route,
        sse([
          ['delta', { text: 'partial words' }],
          ['error', { code: 'invalid_credentials', message: 'x', retryable: false, status: 401 }],
        ]),
      ),
    );
    const dialog = await openPanel(page);
    await ask(dialog, 'Hi');
    await expect(dialog.getByTestId('ai-error')).toContainText('rejected the API key');
    await expect(dialog.getByText('partial words')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Open AI settings' }).click();
    await page.waitForURL(/settings.*tab=ai/);
  });

  test('conversation list: open, rename, delete one, new, keyboard reachable', async ({ page }) => {
    let conversations = [
      { id: 'c1', title: 'Weekend rush', context_kind: 'general', updated_at: '2026-01-02' },
      { id: 'c2', title: 'Menu gaps', context_kind: 'general', updated_at: '2026-01-01' },
    ];
    const requests: string[] = [];
    await page.route('**/api/ai/history', (route) => route.fulfill({ json: { conversations } }));
    await page.route('**/api/ai/history/*', async (route) => {
      const request = route.request();
      const id = request.url().split('/').pop() as string;
      requests.push(`${request.method()} ${id}`);
      if (request.method() === 'PATCH') {
        const { title } = request.postDataJSON() as { title: string };
        conversations = conversations.map((c) => (c.id === id ? { ...c, title } : c));
        return route.fulfill({ json: { conversation: { id, title } } });
      }
      if (request.method() === 'DELETE') {
        conversations = conversations.filter((c) => c.id !== id);
        return route.fulfill({ json: { ok: true } });
      }
      return route.fulfill({
        json: { messages: [{ id: `${id}-m1`, role: 'user', content: `Question in ${id}` }] },
      });
    });
    const dialog = await openPanel(page);
    // The latest conversation is loaded when the panel opens.
    await expect(dialog.getByText('Question in c1')).toBeVisible();

    await dialog.getByRole('button', { name: 'Conversations' }).click();
    const items = dialog.getByTestId('ai-conversation-item');
    await expect(items).toHaveCount(2);

    await dialog.getByRole('button', { name: 'Rename conversation: Menu gaps' }).click();
    const input = dialog.getByRole('textbox', { name: 'Rename conversation' });
    await input.fill('Allergen audit');
    await input.press('Enter');
    await expect(dialog.getByRole('button', { name: 'Allergen audit', exact: true })).toBeVisible();
    expect(requests).toContain('PATCH c2');

    await dialog.getByRole('button', { name: 'Delete conversation: Allergen audit' }).click();
    await dialog.getByRole('button', { name: 'Confirm delete' }).click();
    await expect(items).toHaveCount(1);
    expect(requests).toContain('DELETE c2');

    await dialog.getByRole('button', { name: 'Weekend rush', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(dialog.getByText('Question in c1')).toBeVisible();

    await dialog.getByRole('button', { name: 'Conversations' }).click();
    await dialog.getByRole('button', { name: 'New conversation' }).click();
    await expect(dialog.getByText('Question in c1')).toHaveCount(0);
    await expect(dialog.getByTestId('ai-starter-chips')).toBeVisible();
  });

  test('panel stays inside its width and closes with Escape', async ({ page }) => {
    const dialog = await openPanel(page);
    expect(await dialog.evaluate((el) => el.scrollWidth > el.clientWidth + 1)).toBe(false);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });
});
