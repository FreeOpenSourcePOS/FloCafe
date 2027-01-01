/** Every API route is offered to agents with its real permissions, or left out with a reason. */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-mcp-catalog-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test', on: () => {} },
      safeStorage: { isEncryptionAvailable: () => false },
      ipcMain: { handle: () => {}, on: () => {} },
      powerMonitor: { on: () => {} },
      BrowserWindow: class {},
      dialog: {},
      shell: {},
      net: {},
    };
  }
  return originalLoad.apply(this, arguments as any);
};
process.env.NODE_ENV = 'test';

const express = require('express');
const mounts = new WeakMap<object, string>();
const originalUse = express.Router.prototype.use;
express.Router.prototype.use = function (...args: any[]) {
  const before = this.stack.length;
  const result = originalUse.apply(this, args);
  for (const layer of this.stack.slice(before)) {
    mounts.set(layer, typeof args[0] === 'string' ? args[0] : '');
  }
  return result;
};

type Guard = { all: string[]; any: string[] };
type Route = { id: string; path: string; guards: Guard[] };

function walk(stack: any[], base: string, inherited: Guard[], out: Route[]) {
  const guards: (Guard & { under: string })[] = [];
  for (const layer of stack) {
    if (layer.route) {
      const own = layer.route.stack.map((entry: any) => entry.handle.permissionGuard);
      for (const address of [layer.route.path].flat()) {
        const full = (base + address).replace(/(.)\/$/, '$1');
        const active = guards.filter((guard) => full.startsWith(guard.under));
        for (const method of new Set(layer.route.stack.map((entry: any) => entry.method))) {
          out.push({
            id: `${String(method).toUpperCase()} ${full}`,
            path: full,
            guards: [...inherited, ...active, ...own.filter(Boolean)],
          });
        }
      }
    } else if (layer.handle?.permissionGuard) {
      guards.push({ ...layer.handle.permissionGuard, under: base + (mounts.get(layer) ?? '') });
    } else if (layer.handle?.stack) {
      const mount = base + (mounts.get(layer) ?? '');
      const active = guards.filter((guard) => mount.startsWith(guard.under));
      walk(layer.handle.stack, mount, [...inherited, ...active], out);
    }
  }
}

function main() {
  const { registerRoutes } = require('../main/routes');
  const app = express();
  registerRoutes(app);
  const routes: Route[] = [];
  walk((app.router ?? app._router).stack, '', [], routes);
  assert.ok(routes.length > 600, `found only ${routes.length} routes`);

  const {
    OPERATIONS,
    NOT_OFFERED_REASONS,
    operationById,
    shadowingRoute,
  } = require('../main/services/mcp/catalog');
  // Outside systems reach these with their own API key, through the remote package.
  const inside = routes.filter((route) => !route.path.startsWith('/api/integrations/v1/'));
  const live = new Set(inside.map((route) => route.id));

  const unclassified = [...live].filter((id) => !operationById(id) && !NOT_OFFERED_REASONS.has(id));
  assert.deepEqual(unclassified, [], 'routes without a class or a reason');
  const listed = [...OPERATIONS.map((op: any) => op.id), ...NOT_OFFERED_REASONS.keys()];
  assert.deepEqual(
    listed.filter((id: string) => !live.has(id)),
    [],
    'listed routes that do not exist',
  );
  assert.equal(new Set(listed).size, listed.length, 'a route is listed twice');
  for (const reason of NOT_OFFERED_REASONS.values()) assert.ok(reason.length > 5);

  const wrong: string[] = [];
  for (const route of inside) {
    const operation = operationById(route.id);
    if (!operation) continue;
    for (const guard of route.guards) {
      const lacking = guard.all.filter((id) => !operation.all.includes(id));
      if (lacking.length) wrong.push(`${route.id} also needs ${lacking.join('+')}`);
      if (
        guard.any.length &&
        !guard.any.some((id) => operation.all.includes(id)) &&
        (operation.any.length === 0 || !operation.any.every((id: string) => guard.any.includes(id)))
      ) {
        wrong.push(`${route.id} needs one of ${guard.any.join('/')}`);
      }
    }
    const guarded = new Set(route.guards.flatMap((guard) => [...guard.all, ...guard.any]));
    const extra = operation.all.filter((id: string) => !guarded.has(id));
    if (route.guards.length && extra.length) {
      wrong.push(`${route.id} does not ask for ${extra.join('+')}`);
    }
  }
  assert.deepEqual(wrong, [], 'permissions differ from the routes');

  for (const operation of OPERATIONS) {
    if (operation.method === 'GET') {
      assert.ok(['read', 'approve'].includes(operation.class), `${operation.id} is a GET`);
    }
    if (operation.method === 'DELETE') {
      assert.ok(['approve', 'screen'].includes(operation.class), `${operation.id} deletes`);
    }
    if (operation.id === 'POST /api/bills/:id/undo-split')
      assert.equal(operation.class, 'approve', 'undoing a split deletes checks');
    if (operation.class === 'write') {
      assert.doesNotMatch(
        operation.path,
        /^\/api\/(settings\/(?!.*(test|backup-now|cancel)$)|staff|authorization|refunds|integrations\/keys|online-payments|payment-methods)/,
        `${operation.id} may not run without a person`,
      );
    }
  }

  // A value that lands on another route is caught before the call.
  const setting = operationById('PUT /api/settings/:key');
  assert.equal(shadowingRoute(setting, '/api/settings/refunds'), 'PUT /api/settings/refunds');
  assert.equal(shadowingRoute(setting, '/api/settings/REFUNDS/'), 'PUT /api/settings/refunds');
  assert.equal(shadowingRoute(setting, '/api/settings/pos-sort'), null);
  // Discarding a held order cannot be undone, so a person approves it.
  assert.equal(operationById('POST /api/partners/mappings/pending/:id/discard').class, 'approve');
  console.log(`MCP catalog: ${OPERATIONS.length} offered, ${NOT_OFFERED_REASONS.size} left out`);
  process.exit(0);
}

main();
