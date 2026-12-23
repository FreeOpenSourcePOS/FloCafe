/**
 * Runs one catalog operation through the store's own API, so every permission
 * check, limit and rule a screen meets also applies here. A one-time header made
 * in this process stands in for a sign-in; it is worth nothing after one request.
 */
import { randomBytes } from 'node:crypto';
import type { Request } from 'express';
import type { PermissionId } from '../../../shared/permissions';
import type { DatabaseAdmissionReservation } from '../../db';
import { getServerPort } from '../../server-state';

export const AGENT_CALL_HEADER = 'x-flo-agent-call';
const TIMEOUT_MS = 50_000;
const MAX_REPLY_BYTES = 8 * 1024 * 1024;
// These wait for every other request to end, including the one that carries this call.
const EXCLUSIVE =
  /^POST \/api\/(db\/backup|diagnostics\/doctor\/actions\/create_local_backup)\/?$/i;

export type AgentActor = {
  userId: string;
  permissions: ReadonlySet<PermissionId>;
  /** Ties the audit rows of the change to the request that asked for it. */
  correlationId: string;
};

type PendingCall = AgentActor & { method: string; path: string };
const pending = new Map<string, PendingCall>();

/** Undefined without the header; null when it does not match this exact request. */
export function claimAgentCall(req: Request): AgentActor | null | undefined {
  const nonce = req.headers[AGENT_CALL_HEADER];
  if (nonce === undefined) return undefined;
  if (typeof nonce !== 'string') return null;
  const call = pending.get(nonce);
  pending.delete(nonce);
  return call && call.method === req.method && call.path === req.path ? call : null;
}

export type StoreReply = { status: number; body: unknown };

export async function callStoreApi(
  actor: AgentActor,
  request: {
    method: string;
    path: string;
    query?: Record<string, string>;
    body?: Record<string, unknown>;
  },
  slot?: DatabaseAdmissionReservation,
): Promise<StoreReply> {
  const { method, path } = request;
  const url = new URL(path, `http://127.0.0.1:${getServerPort()}`);
  for (const [key, value] of Object.entries(request.query ?? {})) url.searchParams.set(key, value);
  const nonce = randomBytes(32).toString('hex');
  pending.set(nonce, { ...actor, method, path: url.pathname });
  if (EXCLUSIVE.test(`${method} ${path}`)) slot?.release();
  try {
    const response = await fetch(url, {
      method,
      headers: { [AGENT_CALL_HEADER]: nonce, 'Content-Type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(request.body ?? {}),
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return { status: response.status, body: await readBody(response) };
  } catch (error) {
    console.error(
      '[AI-MCP] Store API call failed:',
      error instanceof Error ? error.name : 'unknown',
    );
    // The change may have been saved, so this is not reported as a refusal.
    return {
      status: 504,
      body: {
        code: 'outcome_unknown',
        error: 'The store did not answer in time. Read the record before trying again.',
      },
    };
  } finally {
    pending.delete(nonce);
  }
}

async function readBody(response: Response): Promise<unknown> {
  const type = response.headers.get('content-type') ?? '';
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0) return null;
  if (bytes.length > MAX_REPLY_BYTES) {
    return { code: 'reply_too_large', error: 'The reply is too large. Narrow the request.' };
  }
  if (type.includes('json')) return JSON.parse(bytes.toString('utf8')) as unknown;
  if (/^text\/(csv|plain)/.test(type)) {
    return {
      lines: bytes
        .toString('utf8')
        .replace(/^\uFEFF/, '')
        .split(/\r?\n/),
    };
  }
  return { code: 'not_text', error: 'This reply is a file. Ask for CSV, or open it in the app.' };
}
