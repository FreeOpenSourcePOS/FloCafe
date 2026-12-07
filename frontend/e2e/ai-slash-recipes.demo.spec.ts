import { test, expect, type Page } from '@playwright/test';
import { DEMO_OWNER_EMAIL, DEMO_PASSWORD } from '../../shared/demo';
import { loginWithPassword } from './helpers/test-auth';
import { E2E_BASE_URL as BASE } from './helpers/urls';

async function signIn(page: Page): Promise<void> {
  await loginWithPassword(page, DEMO_OWNER_EMAIL, DEMO_PASSWORD);
  await page.evaluate(() => localStorage.setItem('flo-tour-offered', '1'));
}

async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.emulateMedia({ colorScheme: theme });
  await page.evaluate((mode) => {
    localStorage.setItem('flo-theme-resolved', mode);
    document.documentElement.classList.toggle('dark', mode === 'dark');
  }, theme);
}

async function openAiPanel(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog', { name: 'AI assistant' });
  await expect(async () => {
    if (!(await dialog.isVisible())) {
      await page.evaluate(() => window.dispatchEvent(new Event('flo:open-ai-assistant')));
    }
    await expect(dialog).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
}

async function clearAiHistoryIfVisible(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog', { name: 'AI assistant' });
  const clearBtn = dialog.getByRole('button', { name: 'Clear history' });
  if (await clearBtn.isVisible()) {
    await clearBtn.click();
    await expect(dialog.getByTestId('ai-starter-chips')).toBeVisible({ timeout: 10_000 });
  }
}

test.describe('AI slash recipes, route starter chips, and discernment cue (Demo mode)', () => {
  for (const theme of ['light', 'dark'] as const) {
    test(`verifies route chips, slash popover keyboard flow, and proposal discernment cue in ${theme} mode`, async ({
      page,
    }) => {
      test.setTimeout(90_000);
      await signIn(page);

      // 1. Route-aware starter chips on /products
      await page.goto(`${BASE}/products`);
      await setTheme(page, theme);
      await openAiPanel(page);
      await clearAiHistoryIfVisible(page);

      const dialog = page.getByRole('dialog', { name: 'AI assistant' });
      const starterChips = dialog.getByTestId('ai-starter-chips');
      await expect(starterChips).toBeVisible();
      await expect(dialog.getByTestId('ai-starter-chip-recipe:describe-items')).toBeVisible();
      await expect(dialog.getByTestId('ai-starter-chip-recipe:check-menu-gaps')).toBeVisible();
      await expect(dialog.getByTestId('ai-starter-chip-recipe:audit-allergens')).toBeVisible();
      await expect(dialog.getByTestId('ai-starter-chip-orders:review-order-notes')).toHaveCount(0);

      // 2. Route-aware starter chips on /orders
      await page.goto(`${BASE}/orders`);
      await setTheme(page, theme);
      await openAiPanel(page);
      await clearAiHistoryIfVisible(page);

      await expect(dialog.getByTestId('ai-starter-chip-recipe:summarize-sales')).toBeVisible();
      await expect(dialog.getByTestId('ai-starter-chip-orders:review-order-notes')).toBeVisible();
      await expect(dialog.getByTestId('ai-starter-chip-orders:draft-delay-update')).toBeVisible();
      await expect(dialog.getByTestId('ai-starter-chip-recipe:describe-items')).toHaveCount(0);

      // Navigate back to /products for slash-command + proposal flow
      await page.goto(`${BASE}/products`);
      await setTheme(page, theme);
      await openAiPanel(page);

      const composer = dialog.getByRole('combobox', { name: 'Ask FloCafe assistant…' });
      await expect(composer).toBeVisible();

      // 3. Slash-command popover keyboard navigation: ArrowDown, ArrowUp, Escape, Tab, Enter
      await composer.fill('/');
      const popover = dialog.getByTestId('ai-slash-popover');
      await expect(popover).toBeVisible();
      await expect(popover).toHaveAttribute('role', 'listbox');
      await expect(popover.getByRole('option')).toHaveCount(5);
      await expect(popover.getByRole('option').nth(0)).toHaveAttribute('aria-selected', 'true');

      await composer.press('ArrowDown');
      await expect(popover.getByRole('option').nth(1)).toHaveAttribute('aria-selected', 'true');

      await composer.press('ArrowUp');
      await expect(popover.getByRole('option').nth(0)).toHaveAttribute('aria-selected', 'true');

      // Escape dismisses ONLY the popover, keeping the AI drawer open
      await composer.press('Escape');
      await expect(popover).toHaveCount(0);
      await expect(dialog).toBeVisible();

      // Filter and select via Tab
      await composer.fill('/draft-receipt');
      await expect(popover).toBeVisible();
      await expect(popover.getByRole('option')).toHaveCount(1);
      await composer.press('Tab');
      await expect(popover).toHaveCount(0);
      await expect(composer).toHaveValue(/^\[Recipe: \/draft-receipt-footer\]/);

      // 4. Plain text reply renders WITHOUT discernment cue
      await composer.fill('Hello assistant');
      await dialog.getByRole('button', { name: 'Send' }).click();
      await expect(
        dialog.getByText('Demo assistant response. No data left this device.'),
      ).toBeVisible();
      await expect(dialog.getByTestId('ai-proposal-discernment')).toHaveCount(0);

      // 5. Select /describe-items via Enter and send -> verifies user-turn payload stability + proposal discernment cue
      const chatPayloads: Record<string, unknown>[] = [];
      page.on('request', (req) => {
        if (req.method() === 'POST' && req.url().includes('/api/ai/chat')) {
          try {
            chatPayloads.push(req.postDataJSON() as Record<string, unknown>);
          } catch {
            /* ignore non-json */
          }
        }
      });

      await composer.fill('/desc');
      await expect(popover).toBeVisible();
      await composer.press('Enter');
      await expect(popover).toHaveCount(0);
      await expect(composer).toHaveValue(/^\[Recipe: \/describe-items\]/);

      await dialog.getByRole('button', { name: 'Send' }).click();

      const proposalCard = dialog.getByTestId('ai-proposal-card').first();
      await expect(proposalCard).toBeVisible({ timeout: 15_000 });

      const discernmentCue = proposalCard.getByTestId('ai-proposal-discernment');
      await expect(discernmentCue).toBeVisible();
      await expect(discernmentCue).toContainText('Review before applying');
      await expect(discernmentCue).toContainText(
        'Confirm prices, availability, and tax categories.',
      );
      await expect(discernmentCue).toContainText(
        'Verify allergen and dietary claims against store records.',
      );

      // Verify discernment cue is positioned right above the Apply button
      const applyButton = proposalCard.getByRole('button', { name: 'Apply' });
      const cueBox = await discernmentCue.boundingBox();
      const applyBox = await applyButton.boundingBox();
      expect(cueBox).not.toBeNull();
      expect(applyBox).not.toBeNull();
      expect(cueBox!.y + cueBox!.height).toBeLessThanOrEqual(applyBox!.y + 2);

      // Verify prompt-cache stability: recipe guidance sent in user turn, no system prompt mutation
      expect(chatPayloads.length).toBeGreaterThanOrEqual(1);
      const lastPayload = chatPayloads.at(-1)!;
      expect(String(lastPayload.message)).toMatch(/^\[Recipe: \/describe-items\]/);
      expect('systemPrompt' in lastPayload).toBe(false);
      expect('system' in lastPayload).toBe(false);

      // Verify no horizontal overflow in the AI drawer in either light or dark theme
      const hasOverflow = await dialog.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
      expect(hasOverflow).toBe(false);

      await clearAiHistoryIfVisible(page);
    });
  }
});
