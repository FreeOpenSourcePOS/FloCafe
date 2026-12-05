import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs';
import { loginWithPassword, setLanguage } from './helpers/test-auth';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { PAGE_TOURS } from '../src/lib/tour/tours';
import { readSetting, writeSetting } from './helpers/kitchen-fixture';

const FEATURE_SETTING: Record<string, { key: string; fallback: string }> = {
  tables: { key: 'tables_required', fallback: 'false' },
  kds: { key: 'kds_enabled', fallback: 'true' },
};

// QR card previews use POST to carry the unsaved design; the route only draws them.
const RENDER_ONLY_POSTS = new Set(['/api/table-qr/render']);

const SCREENSHOTS_DIR =
  process.env.E2E_EVIDENCE_DIR || path.resolve(__dirname, '../test-results/guided-tour');

async function stepTitle(page: Page): Promise<string> {
  return (await page.locator('[data-tour="tour-popover"] h2').innerText()).trim();
}

test.describe('Guided tour (Explain mode)', () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
  });

  for (const tour of PAGE_TOURS) {
    test(`tour "${tour.id}" reaches every ungated step and writes nothing`, async ({
      page,
      request,
    }) => {
      // The Settings tour has dozens of steps, more than the default 30 s allows on CI.
      test.setTimeout(120_000);
      test.skip(
        tour.route === '/kds',
        'The browser server reserves /kds for the KDS WebSocket; the board page only loads inside Electron.',
      );
      const gated = [...new Set(tour.steps.map((step) => step.feature))]
        .map((feature) => (feature ? FEATURE_SETTING[feature] : undefined))
        .filter((setting): setting is { key: string; fallback: string } => Boolean(setting));
      const previous = new Map<string, string>();
      for (const { key, fallback } of gated) {
        previous.set(key, (await readSetting(request, key)) ?? fallback);
        await writeSetting(request, key, 'true');
      }
      try {
        const writes: string[] = [];
        const consoleErrors: string[] = [];

        await loginWithPassword(page, 'owner@flo.local');
        await setLanguage(page, 'en');
        await page.evaluate(() => localStorage.setItem('flo-tour-offered', '1'));
        await page.goto(`${BASE}${tour.route ?? '/pos'}`);

        page.on('request', (request) => {
          const url = new URL(request.url());
          if (request.method() === 'GET' || !url.pathname.startsWith('/api/')) return;
          if (!(request.method() === 'POST' && RENDER_ONLY_POSTS.has(url.pathname))) {
            writes.push(`${request.method()} ${url.pathname}`);
          }
        });
        page.on('console', (message) => {
          if (message.type() === 'error') consoleErrors.push(message.text());
        });

        const startPopover = page.locator('[data-tour="tour-popover"]');
        await expect(async () => {
          await page.evaluate(
            (id) =>
              window.dispatchEvent(
                new CustomEvent('flo:start-tour', {
                  detail: { id, mode: 'explain' },
                }),
              ),
            tour.id,
          );
          await expect(startPopover).toBeVisible({ timeout: 8_000 });
        }).toPass({ timeout: 40_000 });

        const expected = tour.steps
          .filter((step) => (!step.feature || step.feature in FEATURE_SETTING) && !step.device)
          .map((step) => step.title);
        const visited: string[] = [];

        const popover = page.locator('[data-tour="tour-popover"]');
        for (let index = 0; index < tour.steps.length; index += 1) {
          await expect(popover).toBeVisible({ timeout: 10_000 });
          const title = await stepTitle(page);
          visited.push(title);
          await page.screenshot({
            path: path.join(SCREENSHOTS_DIR, `${tour.id}-${String(index).padStart(2, '0')}.png`),
          });
          const counter = (await popover.locator('p').first().innerText()).trim();
          await popover.getByRole('button').last().click();
          const advanced = await expect(async () => {
            await expect(popover).toBeVisible();
            expect((await popover.locator('p').first().innerText()).trim()).not.toBe(counter);
          })
            .toPass({ timeout: 8_000 })
            .then(() => true)
            .catch(() => false);
          if (!advanced) break;
        }

        for (const title of expected) {
          expect(visited, `step "${title}" was skipped because its target is missing`).toContain(
            title,
          );
        }
        expect(writes, 'Explain mode must not send any non-GET API request').toEqual([]);
        expect(
          consoleErrors.filter((text) => !/favicon|Failed to load resource/i.test(text)),
        ).toEqual([]);
      } finally {
        for (const [key, value] of previous) await writeSetting(request, key, value);
      }
    });
  }

  test('keyboard shortcuts stay inert, typing keeps its arrows, and Back from the first step never strands', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await loginWithPassword(page, 'owner@flo.local');
    await setLanguage(page, 'en');
    await page.evaluate(() => localStorage.setItem('flo-tour-offered', '1'));
    await page.goto(`${BASE}/staff`);

    const popover = page.locator('[data-tour="tour-popover"]');
    const counter = async () => (await popover.locator('p').first().innerText()).trim();
    await expect(async () => {
      await page.evaluate(() =>
        window.dispatchEvent(
          new CustomEvent('flo:start-tour', { detail: { id: 'staff', mode: 'explain' } }),
        ),
      );
      await expect(popover).toBeVisible({ timeout: 8_000 });
    }).toPass({ timeout: 40_000 });

    await page.evaluate(() => {
      const w = window as unknown as { __keys: string[] };
      w.__keys = [];
      window.addEventListener('keydown', (event) => w.__keys.push(event.key));
      const input = document.createElement('input');
      input.id = 'tour-test-input';
      document.body.appendChild(input);
    });
    for (const key of ['F4', 'F8', '/', '+']) await page.keyboard.press(key);
    expect(
      await page.evaluate(() => (window as unknown as { __keys: string[] }).__keys),
      'no app shortcut may see a key during an Explain tour',
    ).toEqual([]);

    await page.evaluate(() => {
      const button = document.createElement('button');
      button.id = 'tour-test-button';
      button.addEventListener('click', () => (button.dataset.clicked = 'true'));
      document.body.appendChild(button);
      button.focus();
    });
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await expect(page.locator('#tour-test-button')).not.toHaveAttribute('data-clicked', 'true');

    const first = await counter();
    await page.locator('#tour-test-input').focus();
    await page.keyboard.press('ArrowRight');
    expect(await counter(), 'arrows belong to a focused field').toBe(first);
    await page.locator('#tour-test-input').evaluate((el) => el.blur());

    await page.keyboard.press('ArrowRight');
    await expect.poll(counter).not.toBe(first);
    const second = await counter();

    await page.evaluate(() => {
      for (const el of document.querySelectorAll<HTMLElement>('[data-tour="nav-staff"]')) {
        el.style.display = 'none';
      }
    });
    await popover.getByRole('button', { name: 'Back' }).click();
    await expect(popover).toBeVisible({ timeout: 10_000 });
    await expect.poll(counter, { timeout: 10_000 }).toBe(second);
  });
});
