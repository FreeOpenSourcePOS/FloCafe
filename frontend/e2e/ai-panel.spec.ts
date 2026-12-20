import { test, expect, type Page, type Locator, type Route } from '@playwright/test';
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
  return showPanel(page);
}

async function showPanel(page: Page) {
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
    // No provider-reported cost means no price is shown.
    await expect(reply.getByTestId('ai-message-cost')).toHaveCount(0);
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
    {
      code: 'request_budget_exceeded',
      status: 400,
      text: /per-request AI budget/,
      action: 'Open AI settings',
    },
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

  test('conversation search filters by title and explains an empty result', async ({ page }) => {
    await page.route('**/api/ai/history', (route) =>
      route.fulfill({
        json: {
          conversations: [
            { id: 'c1', title: 'Weekend rush', context_kind: 'general', updated_at: '2026-01-02' },
            { id: 'c2', title: 'Menu gaps', context_kind: 'general', updated_at: '2026-01-01' },
          ],
        },
      }),
    );
    const dialog = await openPanel(page);
    await dialog.getByRole('button', { name: 'Conversations' }).click();
    const items = dialog.getByTestId('ai-conversation-item');
    await expect(items).toHaveCount(2);
    const search = dialog.getByTestId('ai-conversation-search');
    await search.fill('  MENU ');
    await expect(items).toHaveCount(1);
    await expect(items.first()).toContainText('Menu gaps');
    await search.fill('zzz');
    await expect(dialog.getByTestId('ai-conversation-no-match')).toContainText(
      'No conversations match your search.',
    );
    await search.fill('');
    await expect(items).toHaveCount(2);
  });

  test('a reply shows tokens and an estimated cost only when the provider reported one', async ({
    page,
  }) => {
    await page.route('**/api/ai/chat/stream', (route) =>
      fulfillSse(
        route,
        sse([
          ['delta', { text: 'Done.' }],
          ['usage', { inputTokens: 120, outputTokens: 30, costMicros: 4200, model: 'm' }],
          ['done', { conversationId: 'conv-1', assistantMessageId: 'a1', message: 'Done.' }],
        ]),
      ),
    );
    const dialog = await openPanel(page);
    await ask(dialog, 'Cost?');
    await expect(dialog.getByTestId('ai-message-cost')).toHaveText(/Estimated cost \$0\.0042/);
    await expect(dialog.getByTestId('ai-assistant-message')).toContainText('120 tokens in');
  });

  test('Offline mode is explained before anything is sent', async ({ page }) => {
    await page.route('**/api/ai/status', (route) =>
      route.fulfill({
        json: { demo: false, offline: true, provider: 'openrouter', capabilities: {} },
      }),
    );
    const dialog = await openPanel(page);
    await expect(dialog.getByTestId('ai-offline-notice')).toContainText('Offline mode');
  });

  test('panel stays inside its width and closes with Escape', async ({ page }) => {
    const dialog = await openPanel(page);
    expect(await dialog.evaluate((el) => el.scrollWidth > el.clientWidth + 1)).toBe(false);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  test('close button closes the panel and reopening is clean', async ({ page }) => {
    const dialog = await openPanel(page);
    await dialog.getByTestId('ai-images-toggle').click();
    await expect(dialog.getByTestId('ai-images-toggle')).toHaveAttribute('aria-pressed', 'true');
    const close = dialog.getByRole('button', { name: 'Close assistant' });
    expect((await close.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    await close.click();
    await expect(dialog).toBeHidden();
    const reopened = await showPanel(page);
    await expect(reopened.getByTestId('ai-images-toggle')).toHaveAttribute('aria-pressed', 'false');
  });

  test('shortcut toggle resets state like the close button', async ({ page }) => {
    const dialog = await openPanel(page);
    await dialog.getByTestId('ai-images-toggle').click();
    await page.keyboard.press('Control+Shift+A');
    await expect(dialog).toBeHidden();
    const reopened = await showPanel(page);
    await expect(reopened.getByTestId('ai-images-toggle')).toHaveAttribute('aria-pressed', 'false');
  });

  test('panel starts below the desktop title bar offset', async ({ page }) => {
    const dialog = await openPanel(page);
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--flo-sidebar-block-start', '40px');
    });
    expect((await dialog.boundingBox())?.y ?? 0).toBeGreaterThanOrEqual(40);
  });

  const richSpec = {
    root: 'main',
    elements: {
      main: { type: 'stack', props: {}, children: ['kpi', 'chart', 'tbl', 'note'] },
      kpi: {
        type: 'stat',
        props: { label: 'Net sales', value: { kind: 'money', value: 1842.5, bound: true } },
        actions: [{ type: 'open', label: 'Open reports', page: 'reports' }],
      },
      chart: {
        type: 'barChart',
        props: {
          title: 'Sales by day',
          points: [
            { label: 'Mon', value: { kind: 'money', value: 10, bound: true } },
            { label: 'Tue', value: { kind: 'money', value: 25, bound: true } },
          ],
        },
      },
      tbl: {
        type: 'table',
        props: {
          columns: [
            { key: 'd', label: 'Day' },
            { key: 'v', label: 'Orders' },
          ],
          rows: [
            {
              d: { kind: 'text', value: 'Mon', bound: true },
              v: { kind: 'number', value: 4, bound: true },
            },
          ],
        },
      },
      note: { type: 'text', props: { text: 'About 9,999 units' }, unverified: true },
    },
  };
  const richPatches = [
    { op: 'replace', path: '/root', value: richSpec.root },
    ...Object.entries(richSpec.elements).map(([id, value]) => ({
      op: 'add',
      path: `/elements/${id}`,
      value,
    })),
  ];

  test('rich answer: bound figures, SVG chart, table, unverified flag, keyboard, RTL, offline', async ({
    page,
    context,
  }) => {
    await page.route('**/api/ai/chat/stream', (route) =>
      fulfillSse(
        route,
        sse([
          ['delta', { text: 'Summary.\n```flo-ui\n{"root"' }],
          ...richPatches.map((patch): [string, unknown] => ['ui', patch]),
          [
            'done',
            {
              conversationId: 'conv-rich',
              assistantMessageId: 'a-rich',
              message: 'Summary.',
              ui: richSpec,
            },
          ],
        ]),
      ),
    );
    const dialog = await openPanel(page);
    await context.setOffline(true);
    await ask(dialog, 'Sales chart');
    const rich = dialog.getByTestId('ai-rich');
    await expect(rich.getByText('Net sales')).toBeVisible();
    await expect(dialog.getByTestId('ai-assistant-message')).not.toContainText('flo-ui');
    await expect(rich.getByRole('columnheader', { name: 'Orders' })).toBeVisible();
    await expect(rich.getByRole('cell', { name: '4' })).toBeVisible();
    await expect(rich.locator('svg rect')).toHaveCount(2);
    await expect(rich.getByText('Unverified')).toBeVisible();
    await expect(rich.locator('script, iframe')).toHaveCount(0);

    // Keyboard: a bar takes focus and its value is read out below the chart.
    await rich.locator('svg rect').first().focus();
    await expect(rich.getByTestId('ai-rich-chart').locator('p')).toContainText('Mon');

    // RTL: the chart stays an LTR island and the table headers flip to the end side.
    await page.evaluate(() => document.documentElement.setAttribute('dir', 'rtl'));
    await expect(rich.getByTestId('ai-rich-chart').locator('[dir="ltr"]')).toHaveCount(1);
    await expect(rich.getByRole('columnheader', { name: 'Day' })).toHaveCSS('direction', 'rtl');
    await context.setOffline(false);
  });

  test('rich answer: a partly streamed spec renders without errors', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/api/ai/chat/stream', (route) =>
      fulfillSse(
        route,
        sse([
          ['ui', richPatches[0]],
          ['ui', richPatches[1]],
          // The error ends the turn with only the first elements delivered.
          ['error', { code: 'timeout', message: 'slow', retryable: true, status: 504 }],
        ]),
      ),
    );
    const dialog = await openPanel(page);
    await ask(dialog, 'Partial');
    await expect(dialog.getByTestId('ai-error')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('rich answer: history re-renders the saved spec and its open action works', async ({
    page,
  }) => {
    await page.route('**/api/ai/history', (route) =>
      route.fulfill({
        json: {
          conversations: [
            { id: 'c9', title: 'Rich', context_kind: 'general', updated_at: '2026-01-02' },
          ],
        },
      }),
    );
    await page.route('**/api/ai/history/c9', (route) =>
      route.fulfill({
        json: {
          messages: [
            { id: 'u9', role: 'user', content: 'Show sales' },
            { id: 'a9', role: 'assistant', content: 'Here you go.', ui: richSpec },
          ],
        },
      }),
    );
    const reopened = await openPanel(page);
    await expect(reopened.getByTestId('ai-rich').getByText('Net sales')).toBeVisible();
    await reopened.getByRole('button', { name: 'Open reports' }).click();
    await expect(page).toHaveURL(/\/dashboard/);
  });

  const analysisTrace = {
    timezone: 'Asia/Kolkata',
    unverified: ['9999'],
    calls: [
      {
        tool: 'reports_sales_summary',
        params: { days: 7 },
        period: { from: '2026-12-08', to: '2026-12-14', timezone: 'Asia/Kolkata' },
        asOf: '2026-12-15T09:30:00.000Z',
        basis: 'actual',
      },
      {
        tool: 'sales_trend',
        params: {},
        asOf: '2026-12-15T09:30:00.000Z',
        basis: 'estimate',
        basisNote: 'Projected from the first 10 days.',
      },
    ],
  };

  const expectTrace = async (dialog: Locator) => {
    const trace = dialog.getByTestId('ai-trace');
    await expect(trace.getByTestId('ai-unverified-figures')).toContainText('9999');
    await expect(trace.getByTestId('ai-trace-call')).toHaveCount(2);
    await expect(trace.getByText('Sales summary')).toBeVisible();
    await expect(trace.getByText('days: 7')).toBeVisible();
    await expect(trace.getByText(/Asia\/Kolkata/).first()).toBeVisible();
    await expect(trace.getByTestId('ai-trace-basis-0')).toHaveText('Actual');
    await expect(trace.getByTestId('ai-trace-basis-1')).toHaveText('Estimate');
    await expect(trace.getByText('Projected from the first 10 days.')).toBeVisible();
    // The flag only annotates: the reply text is as the assistant wrote it.
    await expect(dialog.getByTestId('ai-assistant-message')).toContainText(
      'Sales were 9,999 last week.',
    );
  };

  test('analytical answer: traceability, actual or estimate labels and the unverified flag', async ({
    page,
  }) => {
    await page.route('**/api/ai/chat/stream', (route) =>
      fulfillSse(
        route,
        sse([
          [
            'done',
            {
              conversationId: 'c-trace',
              assistantMessageId: 'a-trace',
              message: 'Sales were 9,999 last week.',
              trace: analysisTrace,
            },
          ],
        ]),
      ),
    );
    const dialog = await openPanel(page);
    await ask(dialog, 'Sales last week?');
    await expectTrace(dialog);
  });

  test('analytical answer: the trace and the flag survive reopening the conversation', async ({
    page,
  }) => {
    await page.route('**/api/ai/history', (route) =>
      route.fulfill({
        json: {
          conversations: [
            { id: 'c-trace', title: 'Trace', context_kind: 'general', updated_at: '2026-12-15' },
          ],
        },
      }),
    );
    await page.route('**/api/ai/history/c-trace', (route) =>
      route.fulfill({
        json: {
          messages: [
            { id: 'u-trace', role: 'user', content: 'Sales last week?' },
            {
              id: 'a-trace',
              role: 'assistant',
              content: 'Sales were 9,999 last week.',
              trace: analysisTrace,
            },
          ],
        },
      }),
    );
    await expectTrace(await openPanel(page));
  });

  test('a proposed new product shows its fields, applies as one batch and undoes', async ({
    page,
  }) => {
    // The demo provider only edits a description, so the proposal routes are mocked
    // to drive the create diff, apply and undo UI without provider credentials.
    const change = {
      id: 'c1',
      tool: 'catalog.product.create',
      entityType: 'product',
      entityId: '',
      field: 'record',
      operation: 'create',
      before: null,
      after: null,
      expectedUpdatedAt: null,
      record: { name: 'Masala Chai', price: 3.5, description: 'Spiced tea', is_available: true },
    };
    let state: 'pending' | 'applied' | 'undone' = 'pending';
    const calls: string[] = [];
    await page.route(/\/api\/ai\/(proposals|batches)/, (route) => {
      const url = route.request().url();
      if (route.request().method() === 'GET') {
        return route.fulfill({
          json: {
            proposals:
              state === 'pending'
                ? [
                    {
                      id: 'p1',
                      modelId: 'm',
                      status: 'pending',
                      createdAt: '2026-01-02T00:00:00Z',
                      changes: [change],
                    },
                  ]
                : [],
            batches:
              state === 'applied'
                ? [
                    {
                      id: 'b1',
                      proposalId: 'p1',
                      modelId: 'm',
                      createdAt: '2026-01-02T00:00:00Z',
                      changes: [{ ...change, entityId: 'new-1' }],
                    },
                  ]
                : [],
          },
        });
      }
      calls.push(url.split('/api/ai/')[1]);
      state = url.includes('/apply') ? 'applied' : 'undone';
      return route.fulfill({ json: { ok: true, batchId: 'b1' } });
    });
    const dialog = await openPanel(page);
    const card = dialog.getByTestId('ai-proposal-card');
    await expect(card.getByTestId('ai-proposal-create')).toContainText('New');
    await expect(card).toContainText('Masala Chai');
    await expect(card).toContainText('Spiced tea');
    await expect(card).toContainText('3.50');

    await card.getByRole('button').nth(0).click();
    await expect(dialog.getByTestId('ai-batch-undo-card')).toBeVisible();
    await dialog.getByTestId('ai-batch-undo-card').getByRole('button', { name: 'Undo' }).click();
    await expect(dialog.getByTestId('ai-batch-undo-card')).toHaveCount(0);
    expect(calls).toEqual(['proposals/p1/apply', 'batches/b1/undo']);
  });

  test('a prepared stock change shows the server preview and confirms or cancels', async ({
    page,
  }) => {
    // The demo provider cannot call tier 2 tools, so the stream and confirmation routes are mocked
    // to drive the card: preview, waiting while the reply streams, confirm, cancel and reload.
    const card = (status: string, extra: Record<string, unknown> = {}) => ({
      id: 'cf1',
      toolId: 'inventory.adjust',
      status,
      conversationId: 'conv-1',
      messageId: 'a1',
      createdAt: '2026-01-02 10:00:00',
      expiresAt: '2099-01-02 10:10:00',
      decidedAt: null,
      available: status === 'pending',
      preview: {
        kind: 'inventory.adjust',
        itemType: 'product',
        itemName: 'Masala Chai',
        variantName: null,
        mode: 'increase',
        before: 20,
        after: 25,
        delta: 5,
        unit: null,
        reason: 'Delivery',
      },
      result: null,
      error: null,
      ...extra,
    });
    let state = 'pending';
    const posts: string[] = [];
    await page.route('**/api/ai/chat/stream', (route) =>
      fulfillSse(
        route,
        sse([
          ['confirmation.required', card('pending', { conversationId: null })],
          ['delta', { text: 'I prepared a stock change.' }],
          [
            'done',
            {
              conversationId: 'conv-1',
              assistantMessageId: 'a1',
              message: 'I prepared a stock change.',
              model: 'm',
              confirmations: [card('pending')],
            },
          ],
        ]),
      ),
    );
    await page.route(/\/api\/ai\/confirmations/, (route) => {
      const url = route.request().url();
      if (route.request().method() === 'GET') {
        return route.fulfill({ json: { confirmations: state === 'none' ? [] : [card(state)] } });
      }
      posts.push(url.split('/api/ai/')[1]);
      state = url.endsWith('/confirm') ? 'executed' : 'cancelled';
      return route.fulfill({
        json: {
          confirmation: card(
            state,
            state === 'executed' ? { result: { stockAfter: 25, unit: null } } : {},
          ),
        },
      });
    });
    await page.route('**/api/ai/history', (route) =>
      route.fulfill({
        json: {
          conversations: [
            { id: 'conv-1', title: 'Stock', context_kind: 'general', updated_at: '2026-01-02' },
          ],
        },
      }),
    );
    await page.route('**/api/ai/history/*', (route) =>
      route.fulfill({
        json: {
          messages: [
            { id: 'u1', role: 'user', content: 'Add five Masala Chai to stock' },
            { id: 'a1', role: 'assistant', content: 'I prepared a stock change.' },
          ],
        },
      }),
    );
    const dialog = await openPanel(page);
    await ask(dialog, 'Add five Masala Chai to stock');
    const cardEl = dialog.getByTestId('ai-confirmation-card');
    await expect(cardEl).toContainText('Adjust stock of Masala Chai');
    await expect(cardEl).toContainText('Stock goes from 20 to 25');
    await expect(cardEl).toContainText('Delivery');
    await expect(cardEl.getByRole('button', { name: 'Confirm' })).toBeEnabled();

    await cardEl.getByRole('button', { name: 'Confirm' }).focus();
    await page.keyboard.press('Enter');
    await expect(cardEl).toHaveAttribute('data-status', 'executed');
    await expect(cardEl).toContainText('Stock is now 25.');
    await expect(cardEl.getByRole('button', { name: 'Confirm' })).toHaveCount(0);

    state = 'pending';
    await page.reload();
    const reopened = page.getByRole('dialog', { name: 'AI assistant' });
    await expect(async () => {
      if (!(await reopened.isVisible())) {
        await page.evaluate(() => window.dispatchEvent(new Event('flo:open-ai-assistant')));
      }
      await expect(reopened).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    // A pending card comes back from the server after a reload.
    await expect(reopened.getByTestId('ai-confirmation-card')).toHaveAttribute(
      'data-status',
      'pending',
    );
    await reopened.getByTestId('ai-confirmation-cancel').click();
    await expect(reopened.getByTestId('ai-confirmation-card')).toHaveAttribute(
      'data-status',
      'cancelled',
    );
    expect(posts).toEqual(['confirmations/cf1/confirm', 'confirmations/cf1/cancel']);
  });
});
