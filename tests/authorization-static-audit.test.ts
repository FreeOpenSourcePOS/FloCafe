/** Guards against reintroducing role-group authorization after the permission migration. */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { toPosixPath } from './helpers/posix-path';

const root = path.resolve(__dirname, '..');

function filesUnder(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name);
    return entry.isDirectory()
      ? filesUnder(fullPath)
      : entry.name.endsWith('.ts')
        ? [fullPath]
        : [];
  });
}

/** Forward slashes are canonical here, so these entries are never path.join output. */
export const allowedRolePolicyFiles: ReadonlySet<string> = new Set([
  'main/routes/kds.ts',
  'main/routes/kitchen.ts',
  'main/routes/order-items.ts',
  'main/routes/orders.ts',
  'main/routes/bills.ts',
  'main/routes/index.ts',
  'main/routes/staff.ts',
  'main/services/kds.ts',
  'main/services/refund.ts',
  // The target account's owner role governs last-owner protection and registration email sync.
  'main/services/removal/people.ts',
  // Counter removal enforces the same owner-only rule as counter configuration.
  'main/services/removal/store.ts',
  'main/kds-server.ts',
]);

/**
 * The single boundary where a host-native separator is normalised. `path.relative`
 * yields backslashes on Windows, so an unconverted comparison missed every entry
 * above there and reported a reviewed file as unreviewed.
 */
export function isReviewedRolePolicyFile(relativePath: string): boolean {
  return allowedRolePolicyFiles.has(toPosixPath(relativePath));
}

function run(): void {
  const runtimeFiles = [
    ...filesUnder(path.join(root, 'main', 'routes')),
    ...filesUnder(path.join(root, 'main', 'services')),
    path.join(root, 'main', 'kds-server.ts'),
    path.join(root, 'main', 'server-app.ts'),
  ];

  for (const file of runtimeFiles) {
    const source = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(
      source,
      /\brequireRole\s*\(/,
      `${toPosixPath(path.relative(root, file))} must authorize with permissions`,
    );
  }

  for (const file of runtimeFiles) {
    const relative = path.relative(root, file);
    if (isReviewedRolePolicyFile(relative)) continue;
    const source = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(
      source,
      /\bhasRole\s*\(/,
      `${toPosixPath(relative)} contains an unreviewed direct role check`,
    );
  }

  // The order card used to take one `isOwnerOrManager` prop and gate the refund
  // button, the voided-items list, and item restoration with it, which let one
  // permission quietly govern three others in both directions.
  const ordersPage = fs.readFileSync(
    path.join(root, 'frontend/src/app/(dashboard)/orders/page.tsx'),
    'utf8',
  );
  const orderCard = fs.readFileSync(
    path.join(root, 'frontend/src/components/orders/OrderCard.tsx'),
    'utf8',
  );

  for (const permissionId of ['orders.item.cancel', 'orders.item.restore', 'refunds.initiate']) {
    assert.ok(
      ordersPage.includes(`tenantCan(currentTenant, '${permissionId}')`),
      `the orders page reads ${permissionId} for itself`,
    );
  }
  for (const capability of ['canCancelItems', 'canRestoreItems', 'canRefund']) {
    assert.ok(
      orderCard.includes(`${capability}: boolean;`),
      `OrderCard takes ${capability} as its own capability`,
    );
    assert.ok(
      ordersPage.includes(`${capability}={${capability}}`),
      `the orders page passes ${capability} through unchanged`,
    );
  }
  assert.doesNotMatch(
    orderCard,
    /isOwnerOrManager/,
    'the order card no longer collapses three permissions into one flag',
  );
  assert.match(
    orderCard,
    /\{\s*canCancelItems\s*&&\s*!isPaid/,
    'item cancellation is gated on orders.item.cancel',
  );
  assert.match(
    orderCard,
    /\{\s*inactiveItems\.length\s*>\s*0\s*&&\s*canRestoreItems\s*&&\s*\(/,
    'viewing voided items is gated on orders.item.restore',
  );
  assert.match(
    orderCard,
    /\{\s*showVoidedItems\s*&&\s*inactiveItems\.length\s*>\s*0\s*&&\s*canRestoreItems\s*&&\s*\(/,
    'restoring voided items is gated on orders.item.restore',
  );
  assert.match(
    orderCard,
    /\{\s*canRefund\s*&&\s*hasEligibleRefund\s*&&\s*\(/,
    'the refund button is gated on refunds.initiate',
  );

  console.log('Authorization static enforcement audit passed');
}

if (require.main === module) {
  run();
}
