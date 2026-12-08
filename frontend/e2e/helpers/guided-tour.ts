import { expect, type APIRequestContext, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import type { Tour } from '../../src/lib/tour/types';
import { readSetting, writeSetting } from './kitchen-fixture';
import { loginWithPassword, setLanguage } from './test-auth';
import { E2E_BASE_URL as BASE } from './urls';

const FEATURE_SETTING: Record<string, { key: string; fallback: string }> = {
  tables: { key: 'tables_required', fallback: 'false' },
  kds: { key: 'kds_enabled', fallback: 'true' },
};

// QR card previews use POST to carry the unsaved design; the route only draws them.
const RENDER_ONLY_POSTS = new Set(['/api/table-qr/render']);

const EVIDENCE_DIR = process.env.E2E_EVIDENCE_DIR || '';

export async function stepTitle(page: Page): Promise<string> {
  return (await page.locator('[data-tour="tour-popover"] h2').innerText()).trim();
}

export async function runExplainTour(
  page: Page,
  request: APIRequestContext,
  tour: Tour,
): Promise<void> {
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

    page.on('request', (req) => {
      const url = new URL(req.url());
      if (req.method() === 'GET' || !url.pathname.startsWith('/api/')) return;
      if (!(req.method() === 'POST' && RENDER_ONLY_POSTS.has(url.pathname))) {
        writes.push(`${req.method()} ${url.pathname}`);
      }
    });
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });

    const popover = page.locator('[data-tour="tour-popover"]');
    const spotlight = page.locator('[data-tour="tour-spotlight"]');
    await expect(page.locator('[data-tour="page-content"]')).toBeVisible({ timeout: 20_000 });
    await expect(async () => {
      if ((await spotlight.count()) === 0) {
        await page.evaluate(
          (id) =>
            window.dispatchEvent(
              new CustomEvent('flo:start-tour', {
                detail: { id, mode: 'explain' },
              }),
            ),
          tour.id,
        );
      }
      await expect(spotlight).toHaveCount(1, { timeout: 1_000 });
    }).toPass({ timeout: 20_000 });
    await expect(popover).toBeVisible({ timeout: 20_000 });

    const expected = tour.steps
      .filter(
        (step) =>
          (!step.feature || step.feature in FEATURE_SETTING) && !step.device && !step.practiceOnly,
      )
      .map((step) => step.title);
    const visited: string[] = [];

    if (EVIDENCE_DIR) {
      fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    }

    for (let index = 0; index < tour.steps.length; index += 1) {
      await expect(popover).toBeVisible({ timeout: 10_000 });
      const title = await stepTitle(page);
      visited.push(title);
      if (EVIDENCE_DIR) {
        await page.screenshot({
          path: path.join(EVIDENCE_DIR, `${tour.id}-${String(index).padStart(2, '0')}.png`),
        });
      }
      const counter = (await popover.locator('p').first().innerText()).trim();
      const primaryButton = popover.getByRole('button').last();
      const isFinalStep = (await primaryButton.innerText()).trim() === 'Done';
      await primaryButton.click();

      if (isFinalStep) {
        await expect(spotlight).toHaveCount(0, { timeout: 5_000 });
        break;
      }

      let outcome: 'advanced' | 'ended' = 'ended';
      await expect(async () => {
        if ((await spotlight.count()) === 0) {
          outcome = 'ended';
          return;
        }
        await expect(popover).toBeVisible();
        expect((await popover.locator('p').first().innerText()).trim()).not.toBe(counter);
        outcome = 'advanced';
      }).toPass({ timeout: 10_000 });
      if (outcome === 'ended') break;
    }

    for (const title of expected) {
      expect(visited, `step "${title}" was skipped because its target is missing`).toContain(title);
    }
    expect(writes, 'Explain mode must not send any non-GET API request').toEqual([]);
    expect(consoleErrors.filter((text) => !/favicon|Failed to load resource/i.test(text))).toEqual(
      [],
    );
  } finally {
    for (const [key, value] of previous) await writeSetting(request, key, value);
  }
}
