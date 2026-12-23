import { test, expect, type APIRequestContext } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken, loginWithPassword, setLanguage } from './helpers/test-auth';

const headers = () => ({ Authorization: `Bearer ${getE2eToken()}` });
const run = Date.now().toString(36);

async function callTool(
  request: APIRequestContext,
  connection: { url: string; token: string },
  name: string,
  args: object,
) {
  const response = await request.post(connection.url, {
    headers: {
      Authorization: `Bearer ${connection.token}`,
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2025-06-18',
    },
    data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
  });
  const { result } = await response.json();
  return (result.structuredContent ?? JSON.parse(result.content[0].text)).data;
}

test.afterEach(async ({ request }) => {
  const { keys } = await (
    await request.get(`${BASE}/api/integrations/keys`, { headers: headers() })
  ).json();
  for (const key of keys.filter((k: { label: string }) => k.label.endsWith(run))) {
    await request.delete(`${BASE}/api/integrations/keys/${key.id}`, { headers: headers() });
  }
  const { tokens } = await (
    await request.get(`${BASE}/api/ai/mcp/status`, { headers: headers() })
  ).json();
  for (const token of tokens) {
    await request.delete(`${BASE}/api/ai/mcp/tokens/${token.id}`, { headers: headers() });
  }
  await request.put(`${BASE}/api/ai/mcp/config`, { headers: headers(), data: { enabled: false } });
});

test('an agent prepares a key and a person approves it with their password', async ({
  page,
  request,
}) => {
  await loginWithPassword(page, 'owner@flo.local');
  await setLanguage(page, 'en');
  await page.goto(`${BASE}/settings?tab=ai`);
  await expect(page.locator('a[href^="/agent-requests"]')).toHaveCount(0);
  await page.getByTestId('ai-mcp-enabled-toggle').click();
  const command = page.getByTestId('ai-mcp-connect-command');
  await expect(command).toContainText('$FLOCAFE_MCP_TOKEN');

  await page.getByTestId('ai-mcp-token-label').fill(`Laptop ${run}`);
  await page.getByRole('radio', { name: 'Read and make changes' }).check();
  const permissions = page.getByRole('group', { name: 'Permissions' });
  await permissions.getByRole('button', { name: 'Select all' }).click();
  await permissions.locator('input[name="integrations.manage"]').check();
  const answered = page.waitForResponse((r) => r.url().endsWith('/ai/mcp/tokens'));
  await page.getByTestId('ai-mcp-create').click();
  const created = await (await answered).json();
  await expect(page.getByTestId('ai-mcp-revealed-token')).toHaveText(created.token);
  await expect(command).not.toContainText(created.token);
  await page.getByTestId('ai-mcp-token').first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('settings.png'), fullPage: true });

  const agent = { url: created.endpointUrl, token: created.token };
  const prepared = await callTool(request, agent, 'operations_prepare', {
    operation: 'POST /api/integrations/keys',
    body: { label: `Website ${run}`, external_system: 'website', scopes: ['menu:read'] },
    reason: 'Connect the website menu',
  });
  expect(prepared.status, JSON.stringify(prepared)).toBe('pending');

  await page.goto(`${BASE}/agent-requests`);
  await expect(page.getByTestId('sidebar-agent-requests-count')).toHaveText('1');
  const card = page.getByTestId('agent-request-pending');
  await expect(card).toContainText('Connect the website menu');
  await expect(card).toContainText(`Laptop ${run}`);
  await page.screenshot({ path: test.info().outputPath('request.png') });

  const secret = card.getByLabel('Your password or PIN');
  await secret.fill('not-it');
  await card.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Wrong password or PIN')).toBeVisible();
  await secret.fill(E2E_PASSWORD);
  await card.getByRole('button', { name: 'Approve' }).click();
  const key = await page.getByTestId('integration-secret').innerText();
  expect(key.length).toBeGreaterThan(20);
  await expect(page.getByTestId('agent-request-executed')).toBeVisible();
  await expect(page.getByTestId('sidebar-agent-requests-count')).toHaveCount(0);

  const seen = await callTool(request, agent, 'approvals_get', {
    request_id: prepared.request_id,
  });
  expect(seen.status).toBe('executed');
  expect(JSON.stringify(seen)).not.toContain(key);

  await page.goto(`${BASE}/settings?tab=ai`);
  await page
    .getByTestId('ai-mcp-token')
    .filter({ hasText: `Laptop ${run}` })
    .getByRole('button', { name: 'Revoke' })
    .click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByTestId('ai-mcp-token').filter({ hasText: `Laptop ${run}` })).toHaveCount(
    0,
  );
  const refused = await request.post(agent.url, {
    headers: { Authorization: `Bearer ${agent.token}` },
    data: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
  });
  expect(refused.status()).toBe(401);
});
