import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

const Module = require('module');
const rootDir = path.resolve(__dirname, '..');
const pkgVersion = String(
  (JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')) as { version: string })
    .version,
);

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-touchpoints-api-devex-'));
const staticFixtureDir = path.join(testDir, 'frontend-out');
fs.mkdirSync(path.join(staticFixtureDir, 'kds-standalone'), { recursive: true });
fs.mkdirSync(path.join(staticFixtureDir, 'server-standalone'), { recursive: true });
fs.writeFileSync(path.join(staticFixtureDir, 'index.html'), '<html>root</html>');
fs.writeFileSync(
  path.join(staticFixtureDir, 'kds-standalone', 'index.html'),
  '<html>kds-spa</html>',
);
fs.writeFileSync(
  path.join(staticFixtureDir, 'server-standalone', 'index.html'),
  '<html>server-spa</html>',
);

Object.defineProperty(process, 'resourcesPath', { value: testDir, configurable: true });

const originalLoad = Module._load;
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: {
        isPackaged: true,
        getPath: () => testDir,
        getVersion: () => pkgVersion,
      },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const { assertEqualOrThrow, assertOrThrow } =
  require('./helpers/test-setup') as typeof import('./helpers/test-setup');

async function getFreeTcpPort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const addr = probe.address();
  assertOrThrow(Boolean(addr && typeof addr !== 'string'), 'probe bound to TCP port');
  const port = (addr as net.AddressInfo).port;
  await new Promise<void>((resolve, reject) =>
    probe.close((err) => (err ? reject(err) : resolve())),
  );
  return port;
}

async function rawRequest(
  port: number,
  method: string,
  reqPath: string,
  opts: { headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; contentType: string; text: string; json: any }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path: reqPath,
        headers: opts.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json: any = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
          resolve({
            status: res.statusCode || 0,
            contentType: String(res.headers['content-type'] || ''),
            text,
            json,
          });
        });
      },
    );
    req.on('error', reject);
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

async function run() {
  const { initDatabase, closeDatabase, getDatabase, now } = require('../main/db');
  const { startServer, stopServer, getServerPort } = require('../main/server');
  const { startKdsServer, stopKdsServer, getKdsPort } = require('../main/kds-server');
  const { startServerApp, stopServerApp, getServerAppPort } = require('../main/server-app');
  const { setupKdsWebSocket } = require('../main/services/kds');
  const { OpenAiCompatibleProvider } = require('../main/services/ai-provider');
  const { notifyOfflineModeEnabled } = require('../main/services/offline-mode');
  const bcrypt = require('bcryptjs');
  const jwt = require('jsonwebtoken');
  const { getJWTSecret } = require('../main/security/jwt-secret');

  let mainStarted = false;
  let kdsStarted = false;
  let serverAppStarted = false;
  let mockAiServer: http.Server | null = null;

  try {
    process.env.PORT = String(await getFreeTcpPort());
    process.env.KDS_PORT = String(await getFreeTcpPort());
    process.env.SERVER_APP_PORT = '0';

    initDatabase();
    const db = getDatabase();
    const ownerId = 'owner-touchpoints-1';
    const passwordHash = bcrypt.hashSync('TestPass123!', 4);
    db.prepare(
      `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
       VALUES (?, 'Owner', 'owner@touchpoints.test', ?, 'owner', 1, ?, ?)`,
    ).run(ownerId, passwordHash, now(), now());
    db.prepare(
      `INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('kds_enabled', 'true', ?)`,
    ).run(now());
    db.prepare(
      `INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('server_app_enabled', 'true', ?)`,
    ).run(now());
    db.prepare(
      `INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('country', 'US', ?), ('currency', 'USD', ?), ('timezone', 'UTC', ?)`,
    ).run(now(), now(), now());

    await startServer();
    mainStarted = true;
    await startKdsServer();
    kdsStarted = true;
    await startServerApp();
    serverAppStarted = true;

    const mainPort = getServerPort();
    const kdsPort = getKdsPort();
    const serverAppPort = getServerAppPort();

    // 1. Ephemeral port recording on Server App
    assertOrThrow(
      serverAppPort > 0,
      `Server App bound to SERVER_APP_PORT=0 records actual port (got ${serverAppPort})`,
    );

    // 2. /api/health reports real package version on all 3 servers
    for (const [label, port] of [
      ['Main API', mainPort],
      ['KDS Server', kdsPort],
      ['Server App', serverAppPort],
    ] as const) {
      const health = await rawRequest(port, 'GET', '/api/health');
      assertEqualOrThrow(health.status, 200, `${label} /api/health returns 200`);
      assertEqualOrThrow(
        health.json?.version,
        pkgVersion,
        `${label} /api/health reports current package.json version (${pkgVersion})`,
      );
    }

    const ownerToken = jwt.sign(
      {
        userId: ownerId,
        email: 'owner@touchpoints.test',
        role: 'owner',
        iat: Math.floor(Date.now() / 1000),
      },
      getJWTSecret(),
      { expiresIn: '1h' },
    );
    const authHeaders = {
      Authorization: `Bearer ${ownerToken}`,
      'Content-Type': 'application/json',
    };

    // 3. Unknown /api/* routes return JSON 404 (not HTML or 200 SPA fallback) on all 3 servers
    for (const [label, port, pathToProbe] of [
      ['Main API GET', mainPort, '/api/does-not-exist'],
      ['Main API POST', mainPort, '/api/does-not-exist'],
      ['KDS Server GET', kdsPort, '/api/does-not-exist'],
      ['KDS Server POST', kdsPort, '/api/does-not-exist'],
      ['Server App GET', serverAppPort, '/api/does-not-exist'],
      ['Server App POST', serverAppPort, '/api/does-not-exist'],
    ] as const) {
      const method = label.endsWith('POST') ? 'POST' : 'GET';
      const res = await rawRequest(port, method, pathToProbe, { headers: authHeaders });
      assertEqualOrThrow(res.status, 404, `${label} ${pathToProbe} returns 404`);
      assertOrThrow(
        res.contentType.includes('application/json'),
        `${label} ${pathToProbe} returns application/json (got ${res.contentType})`,
      );
      assertEqualOrThrow(
        res.json?.error,
        'Not found',
        `${label} ${pathToProbe} returns structured { error: 'Not found' }`,
      );
    }

    // 4. Malformed JSON returns 400 (never 500) on Main, KDS, and Server App
    for (const [label, port, endpoint] of [
      ['Main API', mainPort, '/api/auth/login'],
      ['KDS Server', kdsPort, '/api/auth/login'],
      ['Server App', serverAppPort, '/api/auth/login'],
    ] as const) {
      const res = await rawRequest(port, 'POST', endpoint, {
        headers: { 'Content-Type': 'application/json' },
        body: '{malformed-json',
      });
      assertEqualOrThrow(
        res.status,
        400,
        `${label} malformed JSON returns 400 (got ${res.status})`,
      );
      assertEqualOrThrow(
        res.json?.error,
        'Malformed JSON request body',
        `${label} malformed JSON returns clear error message`,
      );
    }

    // 4b. KDS Server oversized JSON body returns 413 (never 500)
    {
      const oversizedKdsRes = await rawRequest(kdsPort, 'POST', '/api/auth/login', {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'owner@touchpoints.test', password: 'x'.repeat(120 * 1024) }),
      });
      assertEqualOrThrow(
        oversizedKdsRes.status,
        413,
        `KDS Server oversized JSON returns 413 (got ${oversizedKdsRes.status}: ${oversizedKdsRes.text})`,
      );
      assertEqualOrThrow(
        oversizedKdsRes.json?.error,
        'Request body is too large.',
        'KDS Server oversized JSON returns clear error message',
      );
    }

    // 5. Non-string password on Main API, KDS Server, and Server App login returns 400 (never 500 or failed-login lockout)
    for (const [label, port] of [
      ['Main API', mainPort],
      ['KDS Server', kdsPort],
      ['Server App', serverAppPort],
    ] as const) {
      const res = await rawRequest(port, 'POST', '/api/auth/login', {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'owner@touchpoints.test', password: 12345 }),
      });
      assertEqualOrThrow(
        res.status,
        400,
        `${label} non-string password returns 400 (got ${res.status}: ${res.text})`,
      );
    }
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const res = await rawRequest(mainPort, 'POST', '/api/auth/login', {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'owner@touchpoints.test', password: 12345 }),
      });
      assertEqualOrThrow(
        res.status,
        400,
        `Main API repeated non-string password attempt ${attempt + 1} stays 400 without triggering 429 lockout`,
      );
    }

    // 6. Kitchen stations: boolean is_active on PUT and input validation on POST/PUT
    const badStationBlank = await rawRequest(mainPort, 'POST', '/api/kitchen-stations', {
      headers: authHeaders,
      body: JSON.stringify({ name: '   ' }),
    });
    assertEqualOrThrow(
      badStationBlank.status,
      400,
      'POST /api/kitchen-stations rejects blank whitespace name with 400',
    );

    const badStationPort = await rawRequest(mainPort, 'POST', '/api/kitchen-stations', {
      headers: authHeaders,
      body: JSON.stringify({ name: 'Grill', printer_port: 'not-a-port' }),
    });
    assertEqualOrThrow(
      badStationPort.status,
      400,
      'POST /api/kitchen-stations rejects invalid printer_port with 400',
    );

    const createdStation = await rawRequest(mainPort, 'POST', '/api/kitchen-stations', {
      headers: authHeaders,
      body: JSON.stringify({ name: 'Grill Station', sort_order: 1 }),
    });
    assertEqualOrThrow(
      createdStation.status,
      201,
      'POST /api/kitchen-stations creates valid station',
    );
    const stationId = createdStation.json?.kitchenStation?.id;
    assertOrThrow(typeof stationId === 'string' && stationId.length > 0, 'station has string id');

    const disableStation = await rawRequest(mainPort, 'PUT', `/api/kitchen-stations/${stationId}`, {
      headers: authHeaders,
      body: JSON.stringify({ is_active: false }),
    });
    assertEqualOrThrow(
      disableStation.status,
      200,
      `PUT /api/kitchen-stations/:id accepts boolean is_active=false (got ${disableStation.status}: ${disableStation.text})`,
    );
    assertEqualOrThrow(
      disableStation.json?.kitchenStation?.is_active,
      0,
      'station is_active updated to 0',
    );

    const enableStation = await rawRequest(mainPort, 'PUT', `/api/kitchen-stations/${stationId}`, {
      headers: authHeaders,
      body: JSON.stringify({ is_active: true }),
    });
    assertEqualOrThrow(
      enableStation.status,
      200,
      `PUT /api/kitchen-stations/:id accepts boolean is_active=true (got ${enableStation.status})`,
    );
    assertEqualOrThrow(
      enableStation.json?.kitchenStation?.is_active,
      1,
      'station is_active updated to 1',
    );

    const invalidActiveStation = await rawRequest(
      mainPort,
      'PUT',
      `/api/kitchen-stations/${stationId}`,
      {
        headers: authHeaders,
        body: JSON.stringify({ is_active: { nested: true } }),
      },
    );
    assertEqualOrThrow(
      invalidActiveStation.status,
      400,
      'PUT /api/kitchen-stations/:id rejects object is_active with 400',
    );

    // 7. Repeated query parameters return 400 (never 500 SQLite array bind crash)
    const repeatedQueryPaths = [
      '/api/tables?status=available&status=occupied',
      '/api/tables?floor=1&floor=2',
      '/api/tables?section=patio&section=main',
      '/api/tables?kitchen_station_id=a&kitchen_station_id=b',
      '/api/categories?parent_id=a&parent_id=b',
      '/api/products?category_id=a&category_id=b',
      '/api/products?search=tea&search=coffee',
      '/api/bills?status=paid&status=unpaid',
      '/api/bills?order_id=1&order_id=2',
      '/api/bills?customer_id=a&customer_id=b',
      '/api/refunds?bill_id=1&bill_id=2',
      '/api/orders?type=dine_in&type=takeaway',
      '/api/orders?table_id=t1&table_id=t2',
      '/api/kds/orders?station_id=s1&station_id=s2',
      '/api/kds/display?station_id=s1&station_id=s2',
    ];
    for (const qPath of repeatedQueryPaths) {
      const res = await rawRequest(mainPort, 'GET', qPath, { headers: authHeaders });
      assertEqualOrThrow(
        res.status,
        400,
        `GET ${qPath} returns 400 instead of 500 (got ${res.status}: ${res.text})`,
      );
    }

    // 8. KDS WebSocket handles invalid JSON and non-object JSON cleanly
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${kdsPort}/kds`);
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error('KDS WS malformed-message test timed out'));
      }, 5000);
      const received: any[] = [];
      let stage = 0;
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        received.push(msg);
        if (stage === 0 && msg.type === 'connected') {
          stage = 1;
          ws.send(JSON.stringify({ type: 'auth', token: ownerToken }));
        } else if (stage === 1 && msg.type === 'auth_success') {
          stage = 2;
          ws.send('{invalid-json');
        } else if (stage === 2 && msg.type === 'error') {
          stage = 3;
          ws.send('null');
        } else if (stage === 3 && msg.type === 'error') {
          clearTimeout(timer);
          ws.close();
          resolve();
        }
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    // 8a. Unauthenticated KDS WebSocket client sending invalid JSON or non-object payload gets auth_error + 1008
    for (const badFrame of ['{invalid-json', 'null']) {
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${kdsPort}/kds`);
        const timer = setTimeout(() => {
          ws.terminate();
          reject(new Error(`Unauthenticated KDS WS test timed out for ${badFrame}`));
        }, 5000);
        let sawAuthError = false;
        ws.on('message', (data) => {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'connected') {
            ws.send(badFrame);
          } else if (msg.type === 'auth_error' && msg.message === 'Authentication required') {
            sawAuthError = true;
          }
        });
        ws.on('close', (code) => {
          clearTimeout(timer);
          try {
            assertOrThrow(
              sawAuthError,
              `Unauthenticated KDS client receives auth_error for ${badFrame}`,
            );
            assertEqualOrThrow(
              code,
              1008,
              `Unauthenticated KDS client closes with 1008 for ${badFrame}`,
            );
            resolve();
          } catch (err) {
            reject(err);
          }
        });
        ws.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });
    }

    // 8b. KDS WebSocket contains synchronous send/DB errors inside ws.on('message')
    {
      const fakeWss = new EventEmitter() as any;
      let sendShouldThrow = false;
      let sendThrowCount = 0;
      const sentMessages: any[] = [];
      const createFakeSocket = () => {
        const sock = new EventEmitter() as any;
        sock.readyState = WebSocket.OPEN;
        sock.bufferedAmount = 0;
        sock.closeCalls = [] as Array<{ code?: number; reason?: string }>;
        sock.send = (raw: string) => {
          if (sendShouldThrow) {
            sendThrowCount += 1;
            throw new Error('simulated sync ws.send failure');
          }
          sentMessages.push(JSON.parse(raw));
        };
        sock.close = (code?: number, reason?: string) => {
          sock.closeCalls.push({ code, reason });
          sock.readyState = WebSocket.CLOSED;
        };
        sock.ping = () => {};
        sock.terminate = () => {
          sock.readyState = WebSocket.CLOSED;
        };
        return sock;
      };
      const fakeWs = createFakeSocket();
      const unauthFakeWs = createFakeSocket();

      setupKdsWebSocket(fakeWss);
      try {
        fakeWss.emit('connection', fakeWs, { headers: {}, socket: { remoteAddress: '127.0.0.1' } });
        fakeWs.emit('message', JSON.stringify({ type: 'auth', token: ownerToken }));
        assertOrThrow(
          sentMessages.some((m) => m.type === 'auth_success'),
          'fake KDS client authenticated before sync-throw checks',
        );
        sendShouldThrow = true;

        for (const payload of [
          JSON.stringify({ type: 'ping' }),
          JSON.stringify({ type: 'unknown_message_type' }),
          'null',
          '{invalid-json',
        ]) {
          const throwsBefore = sendThrowCount;
          let escapedError: unknown = null;
          try {
            fakeWs.emit('message', payload);
          } catch (err) {
            escapedError = err;
          }
          assertEqualOrThrow(
            escapedError,
            null,
            `KDS ws.on('message') contains sync send error for payload ${payload}`,
          );
          assertEqualOrThrow(
            sendThrowCount,
            throwsBefore + 1,
            `KDS ws.on('message') actually invoked throwing ws.send for payload ${payload}`,
          );
        }

        sendShouldThrow = false;

        // 8c. Slow authenticated clients (bufferedAmount > 1_000_000) are closed with 1013 across all reply paths
        for (const frame of [
          '{invalid-json',
          'null',
          JSON.stringify({ type: 'ping' }),
          JSON.stringify({ type: 'unknown_message_type' }),
          JSON.stringify({ type: 'status_update', order_item_id: 'missing', status: 'ready' }),
        ]) {
          const slowWs = createFakeSocket();
          fakeWss.emit('connection', slowWs, {
            headers: {},
            socket: { remoteAddress: '127.0.0.1' },
          });
          slowWs.emit('message', JSON.stringify({ type: 'auth', token: ownerToken }));
          const sentBefore = sentMessages.length;
          slowWs.bufferedAmount = 1_000_001;
          slowWs.emit('message', frame);
          assertEqualOrThrow(
            sentMessages.length,
            sentBefore,
            `slow KDS client does not queue reply for ${frame}`,
          );
          assertEqualOrThrow(
            slowWs.closeCalls.at(-1)?.code,
            1013,
            `slow KDS client is closed with 1013 on ${frame}`,
          );
          slowWs.emit('close');
        }

        // 8d. Closed/removed KDS client receiving stale malformed frames does not send or throw
        {
          const closedWs = createFakeSocket();
          fakeWss.emit('connection', closedWs, {
            headers: {},
            socket: { remoteAddress: '127.0.0.1' },
          });
          closedWs.emit('message', JSON.stringify({ type: 'auth', token: ownerToken }));
          closedWs.emit('close');
          const sentBefore = sentMessages.length;
          for (const frame of ['{invalid-json', 'null', JSON.stringify({ type: 'ping' })]) {
            closedWs.emit('message', frame);
          }
          assertEqualOrThrow(
            sentMessages.length,
            sentBefore,
            'removed KDS client sends no frames on late messages',
          );
        }

        fakeWss.emit('connection', unauthFakeWs, {
          headers: {},
          socket: { remoteAddress: '127.0.0.1' },
        });
        try {
          closeDatabase();
          for (const [label, sock, payload] of [
            [
              'status_update',
              fakeWs,
              JSON.stringify({ type: 'status_update', order_item_id: 'item-1', status: 'ready' }),
            ],
            ['auth', unauthFakeWs, JSON.stringify({ type: 'auth', token: ownerToken })],
          ] as const) {
            let dbClosedError: unknown = null;
            try {
              sock.emit('message', payload);
            } catch (err) {
              dbClosedError = err;
            }
            assertEqualOrThrow(
              dbClosedError,
              null,
              `KDS ws.on('message') contains sync DB error on closed database (${label})`,
            );
          }
        } finally {
          initDatabase();
        }
      } finally {
        fakeWs.emit('close');
        unauthFakeWs.emit('close');
        fakeWss.emit('close');
      }
    }

    // 9. AI provider timeout -> 504, offline abort -> 400, array content parts -> extracted, empty -> 502 (with usage recorded)
    let aiMode:
      | 'hang'
      | 'hang-body'
      | 'delayed-reply'
      | 'array-content'
      | 'empty-choices'
      | 'empty-choices-billed'
      | 'offline-midflight' = 'array-content';
    let bodyChunkFlushed = false;
    let bodyResponseClosed = false;
    mockAiServer = http.createServer((_req, res) => {
      if (aiMode === 'hang') {
        return; // deliberately never respond
      }
      if (aiMode === 'delayed-reply') {
        const timer = setTimeout(() => {
          if (res.writableEnded) return;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              model: 'delayed-model',
              choices: [{ message: { content: 'Late answer' } }],
              usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.001 },
            }),
          );
        }, 80);
        res.on('close', () => clearTimeout(timer));
        return;
      }
      if (aiMode === 'hang-body') {
        res.on('close', () => {
          bodyResponseClosed = true;
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.flushHeaders();
        res.write('{"choices":[', () => {
          bodyChunkFlushed = true;
        });
        return; // deliberately hang mid-body after headers + partial chunk flushed
      }
      if (aiMode === 'offline-midflight') {
        setTimeout(() => notifyOfflineModeEnabled(), 20);
        return;
      }
      if (aiMode === 'empty-choices') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [] }));
        return;
      }
      if (aiMode === 'empty-choices-billed') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: 'billed-empty-model',
            choices: [],
            usage: { prompt_tokens: 15, completion_tokens: 10, cost: 0.0025 },
          }),
        );
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          model: 'test-model',
          choices: [
            {
              message: {
                content: [
                  { type: 'text', text: 'First line' },
                  { type: 'text', text: 'Second line' },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 4, cost: 0 },
        }),
      );
    });
    await new Promise<void>((resolve) => mockAiServer!.listen(0, '127.0.0.1', resolve));
    const aiPort = (mockAiServer.address() as net.AddressInfo).port;
    const provider = new OpenAiCompatibleProvider('local', `http://127.0.0.1:${aiPort}/v1`, '');

    // 9a. Array content parts
    aiMode = 'array-content';
    const arrayReply = await provider.chat({
      messages: [{ role: 'user', content: 'Hello' }],
      model: 'test-model',
    });
    assertEqualOrThrow(
      arrayReply.text,
      'First line\nSecond line',
      'OpenAiCompatibleProvider extracts structured array content parts',
    );

    // 9b. Empty choices -> 502 AiError
    aiMode = 'empty-choices';
    let emptyErr: any = null;
    try {
      await provider.chat({
        messages: [{ role: 'user', content: 'Hello' }],
        model: 'test-model',
      });
    } catch (err) {
      emptyErr = err;
    }
    assertEqualOrThrow(
      emptyErr?.statusCode,
      502,
      'OpenAiCompatibleProvider rejects empty response with 502',
    );
    assertEqualOrThrow(
      emptyErr?.usage,
      undefined,
      'Zero-cost/zero-token empty response does not attach billable usage to AiError',
    );

    // 9c. Timeout before headers -> 504 (not 499 cancelled)
    aiMode = 'hang';
    let timeoutErr: any = null;
    try {
      await provider.chat({
        messages: [{ role: 'user', content: 'Hello' }],
        model: 'test-model',
        timeoutMs: 80,
      });
    } catch (err) {
      timeoutErr = err;
    }
    assertEqualOrThrow(
      timeoutErr?.statusCode,
      504,
      `Provider header timeout returns 504 (got ${timeoutErr?.statusCode}: ${timeoutErr?.message})`,
    );
    assertOrThrow(
      /timed out/i.test(String(timeoutErr?.message || '')),
      'Provider timeout error message mentions timeout',
    );

    // 9d. Timeout mid-body -> 504 (verified active response phase reached & closed)
    aiMode = 'hang-body';
    bodyChunkFlushed = false;
    bodyResponseClosed = false;
    let bodyTimeoutErr: any = null;
    try {
      await provider.chat({
        messages: [{ role: 'user', content: 'Hello' }],
        model: 'test-model',
        timeoutMs: 250,
      });
    } catch (err) {
      bodyTimeoutErr = err;
    }
    assertOrThrow(
      bodyChunkFlushed,
      'Mid-body timeout fixture flushed headers and partial chunk before deadline expired',
    );
    assertEqualOrThrow(
      bodyTimeoutErr?.statusCode,
      504,
      `Provider mid-body timeout returns 504 (got ${bodyTimeoutErr?.statusCode}: ${bodyTimeoutErr?.message})`,
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    assertOrThrow(bodyResponseClosed, 'Mid-body timeout closed the active upstream response');

    // 9e. Offline mode mid-flight -> 400 (not 499 cancelled)
    aiMode = 'offline-midflight';
    let offlineErr: any = null;
    try {
      await provider.chat({
        messages: [{ role: 'user', content: 'Hello' }],
        model: 'test-model',
        timeoutMs: 2000,
      });
    } catch (err) {
      offlineErr = err;
    }
    assertEqualOrThrow(
      offlineErr?.statusCode,
      400,
      `Offline mode mid-flight returns 400 (got ${offlineErr?.statusCode}: ${offlineErr?.message})`,
    );
    assertOrThrow(
      /offline mode/i.test(String(offlineErr?.message || '')),
      'Offline mode mid-flight error mentions offline mode',
    );

    // 9f. Explicit client cancellation still returns 499
    aiMode = 'hang';
    const clientAbort = new AbortController();
    setTimeout(() => clientAbort.abort(), 20);
    let cancelErr: any = null;
    try {
      await provider.chat({
        messages: [{ role: 'user', content: 'Hello' }],
        model: 'test-model',
        signal: clientAbort.signal,
        timeoutMs: 2000,
      });
    } catch (err) {
      cancelErr = err;
    }
    assertEqualOrThrow(
      cancelErr?.statusCode,
      499,
      `Client abort returns 499 (got ${cancelErr?.statusCode}: ${cancelErr?.message})`,
    );

    // 9g. Route /api/ai/chat records billable usage exactly once when upstream returns empty choices with nonzero cost
    {
      const saveSettings = await rawRequest(mainPort, 'PUT', '/api/ai/settings', {
        headers: authHeaders,
        body: JSON.stringify({
          ai_provider: 'local',
          ai_base_url: `http://127.0.0.1:${aiPort}/v1`,
          ai_chat_model: 'billed-empty-model',
          ai_consent: 'true',
          ai_monthly_budget_micros: '2500',
        }),
      });
      assertEqualOrThrow(
        saveSettings.status,
        200,
        `PUT /api/ai/settings configured local mock provider (got ${saveSettings.status}: ${saveSettings.text})`,
      );
      const usageBefore = getDatabase()
        .prepare('SELECT COUNT(*) AS count, COALESCE(SUM(cost_micros), 0) AS total FROM ai_usage')
        .get() as {
        count: number;
        total: number;
      };
      aiMode = 'empty-choices-billed';
      const emptyBilledRes = await rawRequest(mainPort, 'POST', '/api/ai/chat', {
        headers: authHeaders,
        body: JSON.stringify({ message: 'Billed empty reply test' }),
      });
      assertEqualOrThrow(
        emptyBilledRes.status,
        502,
        'POST /api/ai/chat returns 502 for empty choices with nonzero usage',
      );
      const usageAfter = getDatabase()
        .prepare('SELECT COUNT(*) AS count, COALESCE(SUM(cost_micros), 0) AS total FROM ai_usage')
        .get() as {
        count: number;
        total: number;
      };
      assertEqualOrThrow(
        usageAfter.count - usageBefore.count,
        1,
        'Billed empty AI reply records usage row exactly once',
      );
      assertEqualOrThrow(
        usageAfter.total - usageBefore.total,
        2500,
        'Billed empty AI reply persists exact cost_micros into ai_usage',
      );
      // Because monthly budget is 2500 micros, a subsequent chat is now blocked by budget enforcement.
      aiMode = 'array-content';
      const overBudgetRes = await rawRequest(mainPort, 'POST', '/api/ai/chat', {
        headers: authHeaders,
        body: JSON.stringify({ message: 'Should be blocked by budget' }),
      });
      assertEqualOrThrow(
        overBudgetRes.status,
        400,
        'Monthly budget enforcement accounts for billed empty-reply spend',
      );
      assertOrThrow(
        /monthly AI budget/i.test(String(overBudgetRes.json?.error || '')),
        'Monthly budget refusal reports clear budget message',
      );

      await rawRequest(mainPort, 'PUT', '/api/ai/settings', {
        headers: authHeaders,
        body: JSON.stringify({ ai_monthly_budget_micros: '0' }),
      });

      // Zero-cost/zero-token empty reply via /api/ai/chat returns 502 and leaves one failed, unbilled ai_usage row
      const usageBeforeZeroEmpty = getDatabase()
        .prepare('SELECT COUNT(*) AS count FROM ai_usage')
        .get() as { count: number };
      aiMode = 'empty-choices';
      const emptyZeroRes = await rawRequest(mainPort, 'POST', '/api/ai/chat', {
        headers: authHeaders,
        body: JSON.stringify({ message: 'Unbilled empty reply test' }),
      });
      assertEqualOrThrow(
        emptyZeroRes.status,
        502,
        'POST /api/ai/chat returns 502 for zero-usage empty choices',
      );
      const usageAfterZeroEmpty = getDatabase()
        .prepare('SELECT COUNT(*) AS count FROM ai_usage')
        .get() as { count: number };
      assertEqualOrThrow(
        usageAfterZeroEmpty.count,
        usageBeforeZeroEmpty.count + 1,
        'Zero-cost/zero-token empty AI reply leaves exactly one failed ai_usage row',
      );
      const failedRow = getDatabase()
        .prepare(
          'SELECT status, cost_micros, input_tokens, output_tokens FROM ai_usage ORDER BY rowid DESC LIMIT 1',
        )
        .get() as {
        status: string;
        cost_micros: number;
        input_tokens: number;
        output_tokens: number;
      };
      assertEqualOrThrow(failedRow.status, 'error', 'the failed request is recorded as an error');
      assertEqualOrThrow(
        failedRow.cost_micros + failedRow.input_tokens + failedRow.output_tokens,
        0,
        'the failed request carries no cost or tokens',
      );

      // Client-generated conversationId commits cleanly and exposes assistantMessageId for cancel reconciliation
      aiMode = 'array-content';
      const clientConvId = 'client-conv-reconcile-1';
      const chatRes = await rawRequest(mainPort, 'POST', '/api/ai/chat', {
        headers: authHeaders,
        body: JSON.stringify({ message: 'Reconcile turn', conversationId: clientConvId }),
      });
      assertEqualOrThrow(chatRes.status, 200, 'POST /api/ai/chat accepts client conversationId');
      assertEqualOrThrow(
        chatRes.json?.conversationId,
        clientConvId,
        'POST /api/ai/chat echoes client conversationId',
      );
      assertOrThrow(
        typeof chatRes.json?.assistantMessageId === 'string' &&
          chatRes.json.assistantMessageId.length > 0,
        'POST /api/ai/chat returns assistantMessageId',
      );
      const histRes = await rawRequest(
        mainPort,
        'GET',
        `/api/ai/history/${encodeURIComponent(clientConvId)}`,
        { headers: authHeaders },
      );
      assertEqualOrThrow(
        histRes.status,
        200,
        'GET /api/ai/history/:id finds client conversationId',
      );
      assertEqualOrThrow(
        histRes.json?.messages?.length,
        2,
        'Committed turn persists both user and assistant messages for reconciliation',
      );
      assertEqualOrThrow(
        histRes.json?.messages?.at(-1)?.id,
        chatRes.json?.assistantMessageId,
        'GET /api/ai/history/:id last message id matches assistantMessageId',
      );

      // 9h. Reconciliation by latest message id still detects new commits past the 200-message history window
      const longConvId = 'client-conv-over-200';
      const seedDb = getDatabase();
      const seedTs = now();
      seedDb
        .prepare(
          'INSERT INTO ai_conversations (id,user_id,title,created_at,updated_at) VALUES (?,?,?,?,?)',
        )
        .run(longConvId, ownerId, 'Long conversation', seedTs, seedTs);
      const insertMsg = seedDb.prepare(
        'INSERT INTO ai_messages (id,conversation_id,role,content,model_id,created_at) VALUES (?,?,?,?,?,?)',
      );
      for (let i = 0; i < 202; i += 1) {
        insertMsg.run(
          `seed-msg-${i}`,
          longConvId,
          i % 2 === 0 ? 'user' : 'assistant',
          `Message ${i}`,
          i % 2 === 0 ? null : 'test-model',
          seedTs,
        );
      }
      const histBeforeLong = await rawRequest(
        mainPort,
        'GET',
        `/api/ai/history/${encodeURIComponent(longConvId)}`,
        { headers: authHeaders },
      );
      assertEqualOrThrow(histBeforeLong.json?.messages?.length, 200, 'History window caps at 200');
      const lastIdBeforeLong = histBeforeLong.json?.messages?.at(-1)?.id;
      assertEqualOrThrow(lastIdBeforeLong, 'seed-msg-201', 'Latest message id before new turn');
      const longTurnRes = await rawRequest(mainPort, 'POST', '/api/ai/chat', {
        headers: authHeaders,
        body: JSON.stringify({ message: 'Turn 102', conversationId: longConvId }),
      });
      assertEqualOrThrow(longTurnRes.status, 200, 'POST /api/ai/chat succeeds past 200 messages');
      const histAfterLong = await rawRequest(
        mainPort,
        'GET',
        `/api/ai/history/${encodeURIComponent(longConvId)}`,
        { headers: authHeaders },
      );
      assertEqualOrThrow(
        histAfterLong.json?.messages?.length,
        200,
        'History length stays capped at 200 after new turn',
      );
      assertOrThrow(
        histAfterLong.json?.messages?.at(-1)?.id !== lastIdBeforeLong,
        'Latest message id advances even when history length stays 200',
      );
      assertEqualOrThrow(
        histAfterLong.json?.messages?.at(-1)?.id,
        longTurnRes.json?.assistantMessageId,
        'Latest message id matches assistantMessageId past 200 messages',
      );

      // 9i. Client disconnect during in-flight /api/ai/chat does not commit cancelled turn to ai_messages
      aiMode = 'delayed-reply';
      const abortedConvId = 'client-conv-aborted-1';
      await new Promise<void>((resolve) => {
        const req = http.request({
          hostname: '127.0.0.1',
          port: mainPort,
          method: 'POST',
          path: '/api/ai/chat',
          headers: authHeaders,
        });
        req.on('error', () => resolve());
        req.write(JSON.stringify({ message: 'Cancel me', conversationId: abortedConvId }));
        req.end();
        setTimeout(() => {
          req.destroy();
          resolve();
        }, 20);
      });
      await new Promise((resolve) => setTimeout(resolve, 150));
      const abortedHist = await rawRequest(
        mainPort,
        'GET',
        `/api/ai/history/${encodeURIComponent(abortedConvId)}`,
        { headers: authHeaders },
      );
      assertEqualOrThrow(
        abortedHist.status,
        404,
        'Cancelled in-flight /api/ai/chat turn does not persist conversation history',
      );
    }

    // 10. DevEx: dev-server.js gives actionable error when dist/ is missing
    const devServerFixture = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-dev-server-nodist-'));
    try {
      const copiedDevServer = path.join(devServerFixture, 'dev-server.js');
      fs.copyFileSync(path.join(rootDir, 'dev-server.js'), copiedDevServer);
      const res = spawnSync(process.execPath, [copiedDevServer], {
        cwd: devServerFixture,
        encoding: 'utf8',
      });
      assertEqualOrThrow(res.status, 1, 'dev-server.js exits 1 when dist/ is missing');
      assertOrThrow(
        /npm run build/i.test(res.stderr),
        `dev-server.js prints actionable npm run build hint (got: ${res.stderr})`,
      );
      assertOrThrow(
        !/MODULE_NOT_FOUND/.test(res.stderr),
        'dev-server.js does not dump raw MODULE_NOT_FOUND stack trace',
      );
    } finally {
      fs.rmSync(devServerFixture, { recursive: true, force: true });
    }

    // 11. DevEx: kill-ports.js executes valid Windows WMIC /value command and parses CommandLine
    {
      const childProcess = require('child_process');
      const osMod = require('os');
      const origPlatform = osMod.platform;
      const origExecSync = childProcess.execSync;
      const killPortsModulePath = require.resolve(path.join(rootDir, 'kill-ports.js'));
      const seenCommands: string[] = [];
      let mockExec = (cmd: string): string => {
        seenCommands.push(cmd);
        if (cmd.startsWith('netstat ')) {
          return '  TCP    0.0.0.0:3001           0.0.0.0:0              LISTENING       4242\r\n';
        }
        if (cmd.includes('/value')) {
          return 'CommandLine=node C:\\FloCafe\\dev-server.js\r\n';
        }
        throw new Error(`Unexpected Windows command syntax: ${cmd}`);
      };
      try {
        delete require.cache[killPortsModulePath];
        osMod.platform = () => 'win32';
        childProcess.execSync = (cmd: string) => mockExec(cmd);
        const { getProcessesOnPort, isFloProcess } = require(killPortsModulePath);
        const procs = getProcessesOnPort(3001);
        assertEqualOrThrow(procs.length, 1, 'Windows getProcessesOnPort finds listening PID');
        assertEqualOrThrow(procs[0].pid, '4242', 'Windows getProcessesOnPort extracts PID');
        assertEqualOrThrow(
          procs[0].cmdline,
          'node C:\\FloCafe\\dev-server.js',
          'Windows getProcessesOnPort parses CommandLine from wmic /value output',
        );
        assertOrThrow(
          seenCommands.some((c) => c.includes('get CommandLine /value')),
          'Windows getProcessesOnPort invokes wmic with /value (no space)',
        );
        for (const positive of [
          '"C:\\Program Files\\Flo Cafe\\Flo Cafe.exe" --flag',
          'C:\\Program Files\\Flo Cafe\\Flo Cafe.exe',
          'C:\\Program Files\\Flo Cafe\\Flo Cafe.exe --flag',
          'C:\\Program Files\\Flo Cafe\\Flo Cafe.exe --config D:\\data\\flo.json',
          'C:\\Program Files (x86)\\Flo Cafe\\Flo Cafe.exe --flag',
          'C:\\Users\\Jane Doe\\AppData\\Local\\Programs\\Flo Cafe\\Flo Cafe.exe',
          '"C:\\Program Files\\nodejs\\node.exe" C:\\FloCafe\\dev-server.js',
          '/Applications/Flo Cafe.app/Contents/MacOS/Flo Cafe',
          '/Users/Jane Doe/Applications/Flo Cafe.app/Contents/MacOS/Flo Cafe',
        ]) {
          assertEqualOrThrow(
            isFloProcess(positive),
            true,
            `isFloProcess accepts Flo executable: ${positive}`,
          );
        }
        for (const unrelated of [
          'python3 -m http.server --directory C:\\Users\\dev\\flocafe',
          '/usr/bin/python3 /tmp/Flo Cafe.exe',
          '/usr/bin/python3 /Applications/Flo Cafe.app/Contents/MacOS/Flo Cafe',
          '/Users/python3 /Applications/Flo Cafe.app/Contents/MacOS/Flo Cafe',
          'C:\\Python\\python.exe relative\\Flo Cafe.exe',
          'C:\\Users\\python.exe relative\\Flo Cafe.exe',
          'node other-app.js --target /Users/dev/FloCafe/dev-server.js',
          'node -e "console.log(1)" dev-server.js',
          'node --eval="console.log(1)" /Users/dev/FloCafe/dev-server.js',
          'node -p "1" dev-server.js',
          'node --print "1" /Users/dev/FloCafe/dev-server.js',
          'nginx -c /etc/flocafe/nginx.conf',
          '',
        ]) {
          assertEqualOrThrow(
            isFloProcess(unrelated),
            false,
            `isFloProcess rejects unrelated app with Flo argument: ${unrelated}`,
          );
        }

        // Repetitive path prefixes must classify in linear time without regex backtracking
        const adversarialInputs = [
          `/${'users/!/'.repeat(5000)}other`,
          `a:\\${'flocafe\\'.repeat(5000)}other.exe`,
        ];
        const redosStart = Date.now();
        for (const input of adversarialInputs) {
          assertEqualOrThrow(
            isFloProcess(input),
            false,
            `isFloProcess rejects repetitive non-Flo path cleanly (${input.slice(0, 24)}...)`,
          );
        }
        assertOrThrow(
          Date.now() - redosStart < 1000,
          'isFloProcess evaluates repetitive path inputs in linear time',
        );

        // Windows WMIC missing -> PowerShell Get-CimInstance fallback
        mockExec = (cmd: string) => {
          if (cmd.startsWith('netstat ')) {
            return '  TCP    0.0.0.0:3001           0.0.0.0:0              LISTENING       5151\r\n';
          }
          if (cmd.startsWith('wmic ')) {
            throw new Error('wmic not recognized');
          }
          if (cmd.startsWith('powershell.exe ')) {
            return 'C:\\Program Files\\Flo Cafe\\Flo Cafe.exe\r\n';
          }
          throw new Error(`Unexpected command: ${cmd}`);
        };
        const psProcs = getProcessesOnPort(3001);
        assertEqualOrThrow(psProcs.length, 1, 'PowerShell fallback finds listening PID');
        assertEqualOrThrow(
          psProcs[0].cmdline,
          'C:\\Program Files\\Flo Cafe\\Flo Cafe.exe',
          'PowerShell fallback extracts CommandLine when wmic fails',
        );
        assertEqualOrThrow(
          isFloProcess(psProcs[0].cmdline),
          true,
          'PowerShell fallback unquoted Windows Flo Cafe.exe is classified as Flo process',
        );

        // Both WMIC and PowerShell fail -> fail-closed empty cmdline
        mockExec = (cmd: string) => {
          if (cmd.startsWith('netstat ')) {
            return '  TCP    0.0.0.0:3001           0.0.0.0:0              LISTENING       6161\r\n';
          }
          throw new Error('process lookup unavailable');
        };
        const failedProcs = getProcessesOnPort(3001);
        assertEqualOrThrow(failedProcs.length, 1, 'Failed lookup still reports listening PID');
        assertEqualOrThrow(
          failedProcs[0].cmdline,
          '',
          'Failed wmic + PowerShell lookup returns empty cmdline',
        );
        assertEqualOrThrow(
          isFloProcess(failedProcs[0].cmdline),
          false,
          'Empty cmdline fails closed so unrelated processes are not killed',
        );
      } finally {
        osMod.platform = origPlatform;
        childProcess.execSync = origExecSync;
        delete require.cache[killPortsModulePath];
      }
    }

    console.log('✅ All touchpoints API & DevEx regression tests passed');
  } finally {
    if (mockAiServer) {
      await new Promise<void>((resolve) => mockAiServer!.close(() => resolve()));
    }
    if (serverAppStarted) await stopServerApp();
    if (kdsStarted) await stopKdsServer();
    if (mainStarted) await stopServer();
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('❌ Touchpoints API & DevEx test failed:', err);
  process.exit(1);
});
