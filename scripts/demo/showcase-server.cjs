'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { createServer } = require('node:net');

const testDir = path.join(os.tmpdir(), 'flo-showcase-env');
if (fs.existsSync(testDir)) {
  fs.rmSync(testDir, { recursive: true, force: true });
}
fs.mkdirSync(testDir, { recursive: true });

process.env.PORT = process.env.PORT || '3001';
process.env.KDS_PORT = process.env.KDS_PORT || '3002';
process.env.SERVER_APP_PORT = process.env.SERVER_APP_PORT || '3003';
process.env.JWT_SECRET = 'showcase-secret-key-123';
process.env.FLO_AUTH_RATE_LIMIT_MAX = '10000';
process.env.FLO_SETTINGS_READ_RATE_LIMIT_MAX = '100000';
process.env.FLO_SETTINGS_WRITE_RATE_LIMIT_MAX = '10000';
process.env.FLO_WHATSAPP_SOCKET_DISABLED = '1';
process.env.NODE_ENV = 'test';

class RasterSurfaceStub {
  destroyed = false;
  webContents = {
    on: () => {},
    removeListener: () => {},
    send: () => {},
    loadURL: async () => {},
  };
  isDestroyed() {
    return this.destroyed;
  }
  close() {
    this.destroyed = true;
  }
  on() {}
  removeListener() {}
}

const originalLoad = Module._load;
Module._load = function (request, _parent, _isMain) {
  if (request === 'electron') {
    return {
      app: {
        isPackaged: true,
        getPath: () => testDir,
        getVersion: () => require('../../package.json').version,
      },
      ipcMain: { on: () => {}, removeListener: () => {}, handle: () => {} },
      BrowserWindow: RasterSurfaceStub,
    };
  }
  return originalLoad.apply(this, arguments);
};

const http = require('http');
const originalCreateServer = http.createServer;
http.createServer = function (listener) {
  if (typeof listener !== 'function') {
    return originalCreateServer.apply(this, arguments);
  }
  return originalCreateServer.call(this, (req, res) => {
    const match =
      req.method === 'GET' && req.url && req.url.match(/^\/api\/products\/([^/?]+)\/image/);
    if (match) {
      const assetPath = path.join(__dirname, 'assets', `${decodeURIComponent(match[1])}.webp`);
      if (fs.existsSync(assetPath)) {
        const buf = fs.readFileSync(assetPath);
        res.writeHead(200, {
          'Content-Type': 'image/webp',
          'Content-Length': buf.length,
          'Cache-Control': 'public, max-age=3600',
        });
        res.end(buf);
        return;
      }
    }
    return listener(req, res);
  });
};

const {
  initDatabase,
  getDatabase,
  closeDatabase,
  beginDatabaseShutdown,
  waitForDatabaseRequests,
} = require('../../dist/main/db');
const { startServer, stopServer, getServerPort } = require('../../dist/main/server');
const { startKdsServer, stopKdsServer, getKdsPort } = require('../../dist/main/kds-server');
const { startServerApp, stopServerApp, getServerAppPort } = require('../../dist/main/server-app');
const { startStandaloneServers } = require('../../dist/main/standalone-startup');
const { seedHarborBean } = require('./seed-harbor-bean.cjs');

async function seedActiveOrders() {
  const jwt = require('jsonwebtoken');
  const token = jwt.sign(
    { userId: 'user-manager', email: 'manager@harborbean.local', role: 'manager' },
    process.env.JWT_SECRET,
    { expiresIn: '2h' },
  );

  function postOrder(body) {
    return new Promise((resolve, reject) => {
      const data = JSON.stringify(body);
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: Number(process.env.PORT),
          path: '/api/orders',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(data),
            Authorization: `Bearer ${token}`,
          },
        },
        (res) => {
          let resBody = '';
          res.on('data', (c) => (resBody += c));
          res.on('end', () => {
            if (res.statusCode < 200 || res.statusCode >= 300) {
              reject(new Error(`POST /api/orders ${res.statusCode}: ${resBody}`));
              return;
            }
            resolve({ status: res.statusCode, data: JSON.parse(resBody || '{}') });
          });
        },
      );
      req.on('error', reject);
      req.write(data);
      req.end();
    });
  }

  try {
    // 1. Order for Table T2 (Occupied in Main Dining, for table management & split demo)
    await postOrder({
      type: 'dine_in',
      table_id: 'tab-2',
      guest_count: 2,
      items: [
        { product_id: 'prod-cold-brew', quantity: 2 },
        { product_id: 'prod-toast', quantity: 1 },
      ],
    });

    // Mark Table T2 items as served so guests have already received their order and can settle the bill
    const db = getDatabase();
    db.prepare(`
      UPDATE order_items
      SET status = 'served'
      WHERE order_id IN (SELECT id FROM orders WHERE table_id = 'tab-2')
    `).run();

    // 2. Order for KDS display in Waiting state (with Flat White to demonstrate recipe depletion!)
    await postOrder({
      type: 'dine_in',
      table_id: 'tab-1',
      guest_count: 2,
      special_instructions: 'Extra hot Flat White',
      items: [
        { product_id: 'prod-flat-white', quantity: 2, addons: [{ id: 'add-whole', quantity: 1 }] },
        { product_id: 'prod-croissant', quantity: 2 },
      ],
    });

    // 3. Order for KDS display in Preparing state (Table T5)
    const prepRes = await postOrder({
      type: 'dine_in',
      table_id: 'tab-5',
      guest_count: 2,
      items: [
        { product_id: 'prod-matcha', quantity: 1, addons: [{ id: 'add-oat', quantity: 1 }] },
        { product_id: 'prod-sandwich', quantity: 1 },
      ],
    });
    const prepId = prepRes.data?.order?.id ?? prepRes.data?.id;
    if (prepId) {
      db.prepare(`UPDATE order_items SET status = 'preparing' WHERE order_id = ?`).run(prepId);
      db.prepare(`UPDATE orders SET status = 'preparing' WHERE id = ?`).run(prepId);
    }

    // 4. Takeaway order in Ready state on KDS
    const readyRes = await postOrder({
      type: 'takeaway',
      items: [
        { product_id: 'prod-cold-brew', quantity: 1 },
        { product_id: 'prod-scone', quantity: 1 },
      ],
    });
    const readyId = readyRes.data?.order?.id ?? readyRes.data?.id;
    if (readyId) {
      db.prepare(`UPDATE order_items SET status = 'ready' WHERE order_id = ?`).run(readyId);
      db.prepare(`UPDATE orders SET status = 'ready' WHERE id = ?`).run(readyId);
    }

    // 5. Seed incoming Online / Table QR Channel Orders + Table Assist request
    const { receiveChannelOrder } = require('../../dist/main/services/channel-orders');
    const { receiveAssist } = require('../../dist/main/services/table-assist');

    await receiveChannelOrder({
      gateway_order_id: 'qr-showcase-101',
      source: 'qr',
      order_type: 'dine_in',
      table_id: 'tab-3',
      customer: { name: 'Hannah Brooks' },
      note: 'Oat milk for the matcha, please',
      items: [
        { product_id: 'prod-matcha', quantity: 1, addons: [{ id: 'add-oat', quantity: 1 }] },
        { product_id: 'prod-croissant', quantity: 2 },
      ],
      payment_intent: 'pay_later',
    });

    await receiveChannelOrder({
      gateway_order_id: 'web-showcase-102',
      source: 'api:web',
      order_type: 'takeaway',
      customer: { name: 'Daniel Morales', phone: '+15550174' },
      note: 'Pickup in 10 mins',
      items: [
        {
          product_id: 'prod-latte',
          variant_id: 'var-latte-lg',
          quantity: 1,
          addons: [{ id: 'add-oat', quantity: 1 }],
        },
        { product_id: 'prod-toast', quantity: 1 },
      ],
      payment_intent: 'pay_later',
    });

    receiveAssist({
      request_id: 'assist-showcase-t2',
      kind: 'call_waiter',
      table_id: 'tab-2',
    });

    console.log('[Showcase Server] Seeded active dining, KDS & online channel orders.');
  } catch (err) {
    console.warn('[Showcase Server] Notice: Could not pre-seed orders via API:', err.message);
  }
}

let shutdownRequested = false;
let virtualPrinterServer = null;

function startVirtualPrinter() {
  return new Promise((resolve) => {
    virtualPrinterServer = createServer((socket) => {
      socket.on('data', () => {});
      socket.on('error', () => {});
    });
    virtualPrinterServer.listen(9123, '127.0.0.1', () => {
      console.log('[Showcase Server] Virtual thermal printer listening on 127.0.0.1:9123');
      resolve();
    });
  });
}

async function start() {
  await startVirtualPrinter();

  await startStandaloneServers({
    initializeDatabase: () => {
      initDatabase();
      seedHarborBean(getDatabase());
    },
    prepare: () => {},
    startServer,
    startKdsServer,
    startServerApp,
    isShutdownRequested: () => shutdownRequested,
  });

  console.log(`[Showcase Server] Main API listening at http://127.0.0.1:${getServerPort()}`);
  console.log(`[Showcase Server] KDS listening at http://127.0.0.1:${getKdsPort()}`);
  console.log(`[Showcase Server] Server App listening at http://127.0.0.1:${getServerAppPort()}`);

  await seedActiveOrders();
  console.log('[Showcase Server] All services ready for capture.');
}

async function stop() {
  if (shutdownRequested) return;
  shutdownRequested = true;
  console.log('[Showcase Server] Shutting down...');
  if (virtualPrinterServer) {
    try {
      virtualPrinterServer.close();
    } catch {}
  }
  try {
    await stopServerApp();
  } catch {}
  try {
    await stopServer();
  } catch {}
  try {
    await stopKdsServer();
  } catch {}
  try {
    beginDatabaseShutdown();
    await waitForDatabaseRequests();
  } catch {}
  try {
    closeDatabase();
  } catch {}
  process.exit(0);
}

process.on('SIGINT', stop);
process.on('SIGTERM', stop);

if (require.main === module) {
  start().catch((err) => {
    console.error('[Showcase Server] Failed to start:', err);
    process.exit(1);
  });
}

module.exports = { start, stop };
