/** A throwaway store with the real API and MCP servers running, for agent tests. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const Module = require('module');
const originalLoad = Module._load;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-mcp-store-'));
/** `isPackaged = false` lets a webhook reach a receiver on this computer. */
export const electronApp = {
  isPackaged: true,
  getPath: () => testDir,
  getVersion: () => 'test',
};
Module._load = function (name: string, parent: unknown, isMain: boolean) {
  if (name === 'electron') {
    return {
      app: electronApp,
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value),
        decryptString: (value: Buffer) => value.toString(),
      },
    };
  }
  return originalLoad.apply(this, [name, parent, isMain]);
};
process.env.NODE_ENV = 'test';
process.env.PORT = String(20_000 + Math.floor(Math.random() * 20_000));
delete process.env.JWT_SECRET;
// An unpackaged app opens flo.db in the working folder, so the path is always set here.
process.env.FLO_E2E_DB_PATH = path.join(testDir, 'flo.db');
delete process.env.FLO_E2E_SKIP_OPTIONAL_NETWORK;

const { initTestDb, seedOwnerUser, seedCategory, seedProduct } = require('./test-setup');
const { getDatabase } = require('../../main/db');
const { startServer, stopServer } = require('../../main/server');
const { getServerPort } = require('../../main/server-state');
const {
  applyAiMcpConfig,
  getAiMcpServerAddress,
  resetAiMcpRateLimitersForTests,
} = require('../../main/ai-mcp-http-server');
const { createMcpToken } = require('../../main/services/mcp/tokens');
const { getJWTSecret } = require('../../main/security/jwt-secret');

export type Reply = { status: number; body: any };
export type ToolReply = { ok: boolean; data?: any; page?: any; code?: string; [key: string]: any };

export async function openStore() {
  initTestDb();
  const db = getDatabase();
  const owner = seedOwnerUser(db);
  seedCategory(db, 'cat-1', 'Drinks');
  seedProduct(db, 'p1', 'cat-1', 'Coffee', 100);
  await startServer();
  await applyAiMcpConfig(owner.userId, { enabled: true });
  resetAiMcpRateLimitersForTests({ outerLimit: 5000, callLimit: 5000 });
  const base = `http://127.0.0.1:${getServerPort()}`;

  const request = async (
    method: string,
    url: string,
    headers: Record<string, string>,
    body?: unknown,
  ): Promise<Reply> => {
    const response = await fetch(url, {
      method,
      // A pooled connection can be dropped as idle while the test blocks the event loop.
      headers: { 'Content-Type': 'application/json', Connection: 'close', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    try {
      return { status: response.status, body: JSON.parse(text) };
    } catch {
      return { status: response.status, body: text };
    }
  };

  const signIn = (userId: string, role: string): string =>
    require('jsonwebtoken').sign({ userId, role, tenantId: 1 }, getJWTSecret(), {
      expiresIn: '1h',
    });

  return {
    db,
    base,
    ownerId: owner.userId as string,
    request,
    signIn,
    /** Calls the app's API as a signed-in person. */
    app: (session: string, method: string, url: string, body?: unknown) =>
      request(method, `${base}${url}`, { Authorization: `Bearer ${session}` }, body),
    token: (userId: string, access: string, permissions: string[]) =>
      createMcpToken(userId, { label: `Agent ${access}`, access, permissions }) as {
        summary: { id: string };
        token: string;
      },
    rpc: (token: string, method: string, params?: unknown) =>
      request(
        'POST',
        `http://127.0.0.1:${getAiMcpServerAddress().port}/mcp`,
        { Authorization: `Bearer ${token}` },
        { jsonrpc: '2.0', id: 1, method, params },
      ),
    async tool(
      token: string,
      name: string,
      args: Record<string, unknown> = {},
    ): Promise<ToolReply> {
      const reply = await this.rpc(token, 'tools/call', { name, arguments: args });
      if (!reply.body?.result) return { ok: false, code: 'rpc_error', error: reply.body };
      return JSON.parse(reply.body.result.content[0].text);
    },
    async close() {
      await applyAiMcpConfig(owner.userId, { enabled: false });
      await stopServer();
    },
  };
}
