'use strict';

// Captures 2880x1800 App Store screenshots from a freshly started scripts/appstore/server.cjs.
// Usage: node scripts/appstore/capture.cjs [output-dir] [shot-name ...]

const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const { chromium } = require('../../frontend/node_modules/@playwright/test');

const API = `http://127.0.0.1:${process.env.PORT || '3201'}`;
const KDS = `http://127.0.0.1:${process.env.KDS_PORT || '3202'}`;
const OUT = path.resolve(process.argv[2] || 'release/appstore-screenshots');
const ONLY = process.argv.slice(3);

async function openPage(browser, url, { theme = 'light' } = {}) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    colorScheme: theme,
    locale: 'en-US',
    reducedMotion: 'reduce',
  });
  const token = jwt.sign(
    { userId: 'user-owner', email: 'owner@harborbean.local', role: 'owner' },
    'showcase-secret-key-123',
    { expiresIn: '2h' },
  );
  await context.addInitScript((tok) => {
    localStorage.setItem('token', tok);
    localStorage.setItem('flo-tour-offered', 'true');
    localStorage.setItem('flo:feature-tips-dismissed:v1:user-owner:3.17', '1');
    localStorage.setItem('flo-sound-device', JSON.stringify({ muted: true, volume: 100 }));
    localStorage.setItem(
      'flo-onboarding-live-v1',
      JSON.stringify({ dismissed: true, collapsed: true, completedSteps: [] }),
    );
  }, token);
  const page = await context.newPage();
  await page.goto(url.startsWith('http') ? url : `${API}${url}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1200);
  return page;
}

const button = (page, name) => page.getByRole('button', { name }).first();

async function fillCart(page) {
  for (const name of [
    /Nitro Cold Brew/,
    /Almond Croissant/,
    /Blueberry Scone/,
    /Avocado Sourdough Toast/,
  ]) {
    await button(page, name).click();
    await page.waitForTimeout(250);
  }
}

const SHOTS = [
  ['01-point-of-sale', '/pos', fillCart],
  [
    '02-customise-order',
    '/pos',
    async (page) => {
      await button(page, /Vanilla Bean Latte/).click();
      await page.getByText('Large (20oz)', { exact: true }).first().click();
      for (const addon of ['Oat Milk', 'Single Extra Shot']) {
        await page
          .locator(`div:has(> div > span:text-is("${addon}"))`)
          .last()
          .locator('button')
          .last()
          .click();
      }
    },
  ],
  [
    '03-checkout',
    '/pos',
    async (page) => {
      await fillCart(page);
      await button(page, 'Place Order').click();
      await page.getByRole('button', { name: 'Exact due', exact: true }).last().click();
    },
  ],
  ['04-tables', '/tables'],
  ['05-kitchen-display', `${KDS}/kds-standalone`, (page) => button(page, 'Kanban').click()],
  [
    '06-orders',
    '/orders',
    (page) =>
      page
        .getByText(/^#?ORD-\d+-\d+$/)
        .nth(1)
        .click(),
  ],
  ['07-sales-dashboard', '/dashboard'],
  ['08-menu-management', '/products'],
  ['09-inventory', '/inventory'],
  ['10-customers', '/customers'],
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({
    args: [
      '--autoplay-policy=no-user-gesture-required',
      '--lang=en-US',
      '-AppleLocale',
      'en_US',
      '-AppleLanguages',
      '(en-US)',
    ],
  });
  let failed = 0;
  for (const [name, url, prepare] of SHOTS) {
    if (ONLY.length && !ONLY.includes(name)) continue;
    const page = await openPage(browser, url);
    try {
      if (prepare) await prepare(page);
      await page.waitForTimeout(1200);
      await page.mouse.move(0, 0);
      await page.screenshot({ path: path.join(OUT, `${name}.png`) });
      console.log(`saved ${name}`);
    } catch (err) {
      failed++;
      console.error(`FAILED ${name}: ${err.message.split('\n')[0]}`);
    }
    await page.context().close();
  }
  await browser.close();
  process.exit(failed ? 1 : 0);
})();
