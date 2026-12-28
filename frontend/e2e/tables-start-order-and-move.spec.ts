/**
 * Starting an order from the Tables page, and bringing tables from other floors onto a floor plan.
 */
import { test, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';

test.use({ viewport: { width: 1280, height: 1000 } });

const PASSWORD = 'E2ePass123!';
const RUN = Date.now().toString(36).slice(-5);
const HALL = `Hall${RUN}`;
const PATIO = `Patio${RUN}`;

let auth: { Authorization: string };
let originalBusiness: Record<string, unknown>;
const created: string[] = [];

interface Row {
  id: string;
  name: string;
  floor: string | null;
  position_x: number | null;
  position_y: number | null;
  current_order?: { id: number; table_id: string; total: number; status: string } | null;
}

async function makeTable(request: APIRequestContext, data: Record<string, unknown>) {
  const res = await request.post(`${BASE}/api/tables`, {
    headers: auth,
    data: { capacity: 4, ...data },
  });
  expect(res.status(), await res.text()).toBe(201);
  const id = ((await res.json()) as { table: Row }).table.id;
  created.push(id);
  return id;
}

async function readTable(request: APIRequestContext, id: string): Promise<Row> {
  const res = await request.get(`${BASE}/api/tables/${id}`, { headers: auth });
  return ((await res.json()) as { table: Row }).table;
}

test.beforeAll(async ({ request }) => {
  const res = await request.post(`${BASE}/api/auth/login`, {
    data: { email: 'manager@flo.local', password: PASSWORD },
  });
  auth = { Authorization: `Bearer ${(await res.json()).access_token}` };
  originalBusiness = await (
    await request.get(`${BASE}/api/settings/business`, { headers: auth })
  ).json();
  const saved = await request.put(`${BASE}/api/settings/business`, {
    headers: auth,
    data: { ...originalBusiness, tables_required: true, billing_type: 'postpaid' },
  });
  expect(saved.ok(), await saved.text()).toBeTruthy();
});

test.afterAll(async ({ request }) => {
  await request.put(`${BASE}/api/settings/business`, { headers: auth, data: originalBusiness });
  await request.post(`${BASE}/api/removal/table/bulk`, {
    headers: auth,
    data: { ids: created, action: 'delete', confirmation: String(created.length) },
  });
});

async function openTables(page: Page, email = 'manager@flo.local') {
  await page.goto(`${BASE}/auth/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/auth/login'), { timeout: 20000 });
  await page.waitForFunction(() => !!localStorage.getItem('token'));
  await page.goto(`${BASE}/tables`);
  await expect(page.getByRole('heading', { name: 'Tables' })).toBeVisible();
}

const card = (page: Page, id: string) => page.getByTestId(`table-card-${id}`);
const selected = (page: Page, name: string) =>
  page.getByRole('button', { name: `Table: ${name}`, exact: true });

async function floorPlan(page: Page, floor: string) {
  await page.getByRole('button', { name: 'Floor plan' }).click();
  await page
    .getByTestId('floorplan-floor-tabs')
    .getByRole('button', { name: new RegExp(`^${floor}`) })
    .click();
}

async function dragTo(page: Page, source: Locator, x: number, y: number) {
  await source.scrollIntoViewIfNeeded();
  const box = (await source.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 8 });
  await page.mouse.up();
}

test('start an order from the list, keeping a cart in progress', async ({ page, request }) => {
  const a = await makeTable(request, { name: `A${RUN}`, floor: HALL });
  const b = await makeTable(request, { name: `B${RUN}`, floor: HALL });
  const dirty = await makeTable(request, { name: `C${RUN}`, floor: HALL });
  await request.patch(`${BASE}/api/tables/${dirty}/status`, {
    headers: auth,
    data: { status: 'cleaning' },
  });

  await openTables(page);
  await expect(card(page, dirty).getByRole('button', { name: 'Start order' })).toHaveCount(0);
  // Editing stays on the card next to the new action.
  await expect(card(page, a).getByRole('button', { name: 'Edit Table' })).toBeVisible();
  await card(page, a).getByRole('button', { name: 'Start order' }).click();

  await expect(page).toHaveURL(/\/pos\/?$/);
  await expect(selected(page, `A${RUN}`)).toBeVisible();
  await page.getByText('E2E Coffee').first().click();
  await expect(page.getByRole('button', { name: /Place Order/ }).first()).toBeEnabled();

  const toTables = async () => {
    await page.locator('[data-tour="nav-tables"]').click();
    await card(page, b).getByRole('button', { name: 'Start order' }).click();
    await expect(page.getByText('1 unsent items will be removed', { exact: false })).toBeVisible();
  };

  await toTables();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(selected(page, `A${RUN}`)).toBeVisible();
  await expect(page.getByRole('button', { name: /Place Order/ }).first()).toBeEnabled();

  await toTables();
  await page.getByRole('button', { name: 'Discard items' }).click();
  await expect(selected(page, `B${RUN}`)).toBeVisible();
  await expect(page.getByText('Cart is empty')).toBeVisible();
});

test('tapping an empty table on the floor plan starts an order', async ({ page, request }) => {
  await makeTable(request, { name: `D${RUN}`, floor: HALL, position_x: 30, position_y: 30 });

  // A manager also has editing actions, so the order is the first choice in the sheet.
  await openTables(page);
  await floorPlan(page, HALL);
  await page.getByTestId(`floorplan-chip-D${RUN}`).click();
  const sheet = page.getByRole('dialog', { name: `D${RUN}` });
  await expect(sheet.getByRole('button', { name: 'Edit Table' })).toBeVisible();
  await sheet.getByRole('button', { name: 'Start order' }).click();
  await expect(selected(page, `D${RUN}`)).toBeVisible();
});

test('Start order still opens the table when held orders cannot be read', async ({
  page,
  request,
}) => {
  const id = await makeTable(request, { name: `N${RUN}`, floor: HALL });
  await openTables(page);
  await page.route('**/api/held-orders', (route) => route.abort());
  await card(page, id).getByRole('button', { name: 'Start order' }).click();
  await expect(page).toHaveURL(/\/pos\/?$/);
  await expect(selected(page, `N${RUN}`)).toBeVisible();
});

test('a slow earlier table link does not replace a newer one', async ({ page, request }) => {
  const first = await makeTable(request, { name: `Q${RUN}`, floor: HALL });
  const second = await makeTable(request, { name: `R${RUN}`, floor: HALL });
  await openTables(page);
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  let slow = true;
  await page.route('**/api/held-orders', async (route) => {
    if (slow) await released;
    await route.fallback();
  });
  await card(page, first).getByRole('button', { name: 'Start order' }).click();
  await expect(page).toHaveURL(/\/pos\/?$/);
  await page.locator('[data-tour="nav-tables"]').click();
  slow = false;
  await card(page, second).getByRole('button', { name: 'Start order' }).click();
  await expect(selected(page, `R${RUN}`)).toBeVisible();
  const late = page.waitForResponse((r) => r.url().endsWith('/api/held-orders') && r.ok());
  release();
  await late;
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 300)));
  expect(await selected(page, `R${RUN}`).isVisible(), 'the newer table stays open').toBe(true);
});

async function overrideServer(request: APIRequestContext, overrides: Record<string, string>) {
  const owner = await request.post(`${BASE}/api/auth/login`, {
    data: { email: 'owner@flo.local', password: PASSWORD },
  });
  const headers = { Authorization: `Bearer ${(await owner.json()).access_token}` };
  const url = `${BASE}/api/authorization/users/e2e-server`;
  const revision = async () => (await (await request.get(url, { headers })).json()).revision;
  const saved = await request.put(url, {
    headers,
    data: {
      revision: await revision(),
      overrides: Object.entries(overrides).map(([permission_id, effect]) => ({
        permission_id,
        effect,
      })),
    },
  });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  return async () => {
    await request.delete(`${url}/overrides`, { headers, data: { revision: await revision() } });
  };
}

// The server role has no POS access by default; this grants it without table management.
test('without table management a tap goes straight to the order', async ({ page, request }) => {
  await makeTable(request, { name: `E${RUN}`, floor: HALL, position_x: 70, position_y: 30 });
  const restore = await overrideServer(request, { 'pos.use': 'allow' });
  try {
    await openTables(page, 'server@flo.local');
    await floorPlan(page, HALL);
    await page.getByTestId(`floorplan-chip-E${RUN}`).click();
    await expect(page).toHaveURL(/\/pos\/?$/);
    await expect(selected(page, `E${RUN}`)).toBeVisible();
  } finally {
    await restore();
  }
});

for (const [missing, overrides, label] of [
  ['orders.create', { 'pos.use': 'allow', 'orders.create': 'deny' }, 'F'],
  ['pos.use', { 'pos.use': 'deny' }, 'P'],
] as const) {
  test(`without ${missing} there is no way to start an order`, async ({ page, request }) => {
    const id = await makeTable(request, {
      name: `${label}${RUN}`,
      floor: HALL,
      position_x: label === 'F' ? 30 : 55,
      position_y: 70,
    });
    const restore = await overrideServer(request, overrides);
    try {
      await openTables(page, 'server@flo.local');
      await expect(card(page, id)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Start order' })).toHaveCount(0);
      await floorPlan(page, HALL);
      await page.getByTestId(`floorplan-chip-${label}${RUN}`).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page).toHaveURL(/\/tables\/?$/);
    } finally {
      await restore();
    }
  });
}

test('bring tables from another floor and from no floor, with cancel', async ({
  page,
  request,
}) => {
  await makeTable(request, { name: `G${RUN}`, floor: HALL, position_x: 50, position_y: 50 });
  const loose = await makeTable(request, { name: `H${RUN}` });
  const busy = await makeTable(request, {
    name: `I${RUN}`,
    floor: PATIO,
    position_x: 40,
    position_y: 40,
  });
  const order = await request.post(`${BASE}/api/orders`, {
    headers: auth,
    data: { type: 'dine_in', table_id: busy, items: [{ product_id: 'e2e-product', quantity: 1 }] },
  });
  expect(order.status(), await order.text()).toBe(201);
  const orderBefore = (await readTable(request, busy)).current_order!;

  await openTables(page);
  await floorPlan(page, HALL);
  await page.getByRole('button', { name: 'Edit layout' }).click();
  const tray = page.getByTestId('floorplan-tray');
  const fromPatio = tray.getByRole('group', { name: `On ${PATIO}` });
  const fromNowhere = tray.getByRole('group', { name: 'Unassigned' });
  const looseChip = fromNowhere.getByTestId(`floorplan-tray-H${RUN}`);
  const busyChip = fromPatio.getByTestId(`floorplan-tray-I${RUN}`);
  await expect(looseChip).toBeVisible();
  await expect(busyChip).toBeVisible();

  // Cancel changes nothing.
  await busyChip.click();
  await expect(page.getByTestId(`floorplan-chip-I${RUN}`)).toBeVisible();
  await expect(busyChip).toHaveCount(0);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(busyChip).toBeVisible();
  expect((await readTable(request, busy)).floor).toBe(PATIO);

  // A drag released away from the map leaves the table where it was.
  await dragTo(page, looseChip, 5, 990);
  await expect(looseChip).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel' })).toHaveCount(0);

  // One by drag, one by tap, one Save.
  // Tall enough that the canvas and a long tray are both on screen.
  await page.setViewportSize({ width: 1280, height: 2400 });
  await looseChip.scrollIntoViewIfNeeded();
  const box = (await page.getByTestId('floorplan-canvas').boundingBox())!;
  await dragTo(page, looseChip, box.x + box.width * 0.2, box.y + box.height * 0.3);
  await expect(page.getByTestId(`floorplan-chip-H${RUN}`)).toBeVisible();
  await busyChip.click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Floorplan saved')).toBeVisible();

  for (const id of [loose, busy]) {
    const row = await readTable(request, id);
    expect(row.floor).toBe(HALL);
    expect(row.position_x).not.toBeNull();
  }
  expect((await readTable(request, busy)).current_order).toEqual(orderBefore);

  await page.reload();
  await floorPlan(page, HALL);
  await expect(page.getByTestId(`floorplan-chip-H${RUN}`)).toBeVisible();
  await expect(page.getByTestId(`floorplan-chip-I${RUN}`)).toBeVisible();
});

test('a slow refresh from before the save does not undo the move', async ({ page, request }) => {
  await makeTable(request, { name: `L${RUN}`, floor: HALL, position_x: 20, position_y: 80 });
  await makeTable(request, { name: `M${RUN}`, floor: PATIO });
  await openTables(page);
  await floorPlan(page, HALL);
  await page.getByRole('button', { name: 'Edit layout' }).click();
  const chip = page.getByTestId(`floorplan-chip-M${RUN}`);
  const trayChip = page.getByTestId(`floorplan-tray-M${RUN}`);
  await trayChip.click();
  await expect(chip).toBeVisible();

  // The next refresh reads the old floor, then its reply arrives only after the save.
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  let held = false;
  const reading = new Promise<void>((resolve) =>
    page.route('**/api/tables', async (route) => {
      if (held || route.request().method() !== 'GET') return route.fallback();
      held = true;
      const response = await route.fetch();
      resolve();
      await released;
      await route.fulfill({ response });
    }),
  );
  await reading;
  const refreshed = page.waitForResponse((r) => r.url().endsWith('/api/tables') && r.ok());
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await refreshed;
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  const late = page.waitForResponse((r) => r.url().endsWith('/api/tables') && r.ok());
  release();
  await late;
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 300)));
  expect(await chip.isVisible(), 'the table stays on its new floor').toBe(true);
  await expect(trayChip).toHaveCount(0);
});

test('an unsaved move follows its floor through a rename', async ({ page, request }) => {
  const floor = `Deck${RUN}`;
  await makeTable(request, { name: `S${RUN}`, floor, position_x: 20, position_y: 20 });
  const moved = await makeTable(request, { name: `T${RUN}` });
  await openTables(page);
  await floorPlan(page, floor);
  await page.getByRole('button', { name: 'Edit layout' }).click();
  await page.getByTestId(`floorplan-tray-T${RUN}`).click();
  const chip = page.getByTestId(`floorplan-chip-T${RUN}`);
  await expect(chip).toBeVisible();

  await page.getByTestId(`floorplan-menu-${floor}`).click();
  await page.getByRole('menuitem', { name: 'Rename floor' }).click();
  await page.locator('#floorplan-rename-name').fill(`Roof${RUN}`);
  await page.locator('#floorplan-rename-name').press('Enter');
  await expect(page.getByTestId(`floorplan-menu-Roof${RUN}`)).toBeVisible();
  await expect(chip).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Floorplan saved')).toBeVisible();
  expect((await readTable(request, moved)).floor).toBe(`Roof${RUN}`);
});

test('a touch drag brings a table onto the floor', async ({ browser, request }) => {
  await makeTable(request, { name: `J${RUN}`, floor: HALL, position_x: 80, position_y: 80 });
  const id = await makeTable(request, { name: `K${RUN}` });
  const context = await browser.newContext({
    hasTouch: true,
    viewport: { width: 1280, height: 2400 },
  });
  const page = await context.newPage();
  await openTables(page);
  await floorPlan(page, HALL);
  await page.getByRole('button', { name: 'Edit layout' }).click();
  const chip = page.getByTestId(`floorplan-tray-K${RUN}`);
  await chip.scrollIntoViewIfNeeded();
  const from = (await chip.boundingBox())!;
  const to = (await page.getByTestId('floorplan-canvas').boundingBox())!;
  const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
  const end = { x: to.x + to.width / 2, y: to.y + to.height * 0.7 };

  const cdp = await context.newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
  for (let step = 1; step <= 8; step++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [
        {
          x: start.x + ((end.x - start.x) * step) / 8,
          y: start.y + ((end.y - start.y) * step) / 8,
        },
      ],
    });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

  await expect(page.getByTestId(`floorplan-chip-K${RUN}`)).toBeVisible();
  await expect(chip).toHaveCount(0);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Floorplan saved')).toBeVisible();
  await expect.poll(async () => (await readTable(request, id)).floor).toBe(HALL);
  await context.close();
});
