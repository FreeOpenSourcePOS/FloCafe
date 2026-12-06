import { test, expect, type Page } from '@playwright/test';
import { DEMO_OWNER_EMAIL, DEMO_PASSWORD } from '../../shared/demo';
import { loginWithPassword } from './helpers/test-auth';
import { E2E_BASE_URL as BASE } from './helpers/urls';

async function signIn(page: Page): Promise<void> {
  await loginWithPassword(page, DEMO_OWNER_EMAIL, DEMO_PASSWORD);
  await page.evaluate(() => localStorage.setItem('flo-tour-offered', '1'));
  await page.goto(`${BASE}/pos`);
}

test.describe('Guided tour (Demo mode)', () => {
  test('the server under test is really in Demo mode', async ({ request }) => {
    const health = await request.get(`${BASE}/api/health`);
    expect((await health.json()).demo).toBe(true);
  });

  test('the training tour runs in Practice and its first task completes', async ({ page }) => {
    test.setTimeout(90_000);
    await signIn(page);
    const popover = page.locator('[data-tour="tour-popover"]');
    const task = page.locator('[data-tour="tour-practice-task"]');
    const next = popover.getByRole('button', { name: 'Next' });

    await page.locator('[data-slot="sidebar-footer"] [aria-haspopup="menu"]').click();
    await page.getByRole('menuitem', { name: 'Start training tour' }).click();
    await expect(popover).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('[data-tour="tour-blocker"]')).toHaveCount(0);

    for (let i = 0; i < 4 && !(await task.isVisible()); i += 1) {
      const counter = await popover.locator('p').first().innerText();
      await next.click();
      await expect(popover.locator('p').first()).not.toHaveText(counter);
    }
    await expect(task).toBeVisible();
    await expect(next).toBeDisabled();
    await page.locator('[data-tour="pos-order-types"] button:enabled').last().click();
    await expect(next).toBeEnabled();
  });
});
