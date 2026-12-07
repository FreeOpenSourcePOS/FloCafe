/** Enrolling this store with a gateway, checking its domain, and disconnecting. */
import * as http from 'node:http';
import * as https from 'node:https';
import { app } from 'electron';
import {
  GATEWAY_CREDENTIAL_PREFIX,
  GATEWAY_ENROLL_PATH,
  GATEWAY_REVOKE_PATH,
  GATEWAY_STATUS_PATH,
  GATEWAY_VERIFY_PATH,
  normalizeStoreDomain,
  type DnsInstructions,
  type EnrollReply,
  type GatewayDomainStatus,
  type GatewayErrorCode,
  type GatewayStatus,
} from '../../../shared/gateway-protocol';
import { getSettingValue, withTxn } from '../../db';
import { isDemoMode } from '../../demo/runtime';
import { isLocalDevelopmentUrl, publicLookup } from '../../security/outbound-url';
import { recordAudit } from '../audit-log';
import { assertOnlineAllowed, getOfflineModeAbortSignal, isOfflineMode } from '../offline-mode';
import { gatewayConnector } from './connector';
import {
  deleteCredential,
  readCredential,
  saveCredential,
  secureStorageAvailable,
} from './credential';
import {
  clearEnrollment,
  normalizeGatewayUrl,
  readGatewaySettings,
  saveEnrollment,
  setExposeApi,
} from './settings';

export class GatewayServiceError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: GatewayErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'GatewayServiceError';
  }
}

const TIMEOUT_MS = 15_000;
const STORE_ID = /^[a-f0-9]{16}$/;
const MAX_REPLY_BYTES = 16 * 1024;

type Call = { status: number; body: unknown };

async function call(
  base: string,
  path: string,
  method: string,
  token: string,
  body?: unknown,
): Promise<Call> {
  const validBase = normalizeGatewayUrl(base);
  if (!validBase) {
    throw new GatewayServiceError(502, 'gateway_unreachable', 'The gateway could not be reached');
  }
  const target = new URL(path, validBase);
  const local = isLocalDevelopmentUrl(target, !app.isPackaged);
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const signal = AbortSignal.any([getOfflineModeAbortSignal(), AbortSignal.timeout(TIMEOUT_MS)]);

  const { status, text } = await new Promise<{ status: number; text: string }>(
    (resolve, reject) => {
      const request = (target.protocol === 'https:' ? https : http).request(
        target,
        {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            ...(payload === undefined
              ? {}
              : {
                  'Content-Type': 'application/json',
                  'Content-Length': String(Buffer.byteLength(payload)),
                }),
          },
          signal,
          agent: false,
          ...(local ? {} : { lookup: publicLookup }),
        },
        (response) => {
          const chunks: Buffer[] = [];
          let received = 0;
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            const raw = Buffer.concat(chunks, Math.min(received, MAX_REPLY_BYTES)).toString('utf8');
            resolve({ status: response.statusCode ?? 0, text: raw.slice(0, MAX_REPLY_BYTES) });
          };
          response.on('data', (chunk: Buffer) => {
            if (settled) return;
            const remaining = MAX_REPLY_BYTES - received;
            if (remaining > 0) {
              chunks.push(chunk.length > remaining ? chunk.subarray(0, remaining) : chunk);
            }
            received += chunk.length;
            if (received >= MAX_REPLY_BYTES) {
              finish();
              response.destroy();
            }
          });
          response.on('end', finish);
          response.on('error', () => {
            if (!settled) {
              settled = true;
              reject(new Error('gateway_response_error'));
            }
          });
        },
      );
      request.on('error', reject);
      if (payload !== undefined) request.write(payload);
      request.end();
    },
  ).catch(() => {
    throw new GatewayServiceError(502, 'gateway_unreachable', 'The gateway could not be reached');
  });

  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  return { status, body: parsed };
}

function requireOnline(): void {
  if (isDemoMode()) {
    throw new GatewayServiceError(403, 'offline_mode', 'Online ordering is off in Demo mode');
  }
  try {
    assertOnlineAllowed('Online ordering');
  } catch {
    throw new GatewayServiceError(409, 'offline_mode', 'Offline mode is on');
  }
}

function validDns(value: unknown): value is DnsInstructions {
  const dns = value as DnsInstructions | undefined;
  return [dns?.cname?.name, dns?.cname?.value, dns?.txt?.name, dns?.txt?.value].every(
    (entry) => typeof entry === 'string' && entry.length > 0 && entry.length < 300,
  );
}

function credentialOrThrow(): { url: string; credential: string } {
  const settings = readGatewaySettings();
  const stored = readCredential();
  if (!settings.url || !stored || stored.storeId !== settings.storeId) {
    throw new GatewayServiceError(409, 'not_configured', 'This store is not connected');
  }
  return { url: settings.url, credential: stored.credential };
}

export async function enrollGateway(input: {
  url: unknown;
  domain: unknown;
  setupCode: unknown;
}): Promise<GatewayStatus> {
  requireOnline();
  const url = normalizeGatewayUrl(input.url);
  if (!url)
    throw new GatewayServiceError(400, 'invalid_gateway_url', 'The gateway address is not valid');
  // No domain asks the gateway for a free name; it may refuse if it offers none.
  const asked = typeof input.domain === 'string' && input.domain.trim() !== '';
  const requested = asked ? normalizeStoreDomain(input.domain) : null;
  if (asked && !requested) {
    throw new GatewayServiceError(400, 'invalid_domain', 'The domain is not valid');
  }
  const code = typeof input.setupCode === 'string' ? input.setupCode.trim() : '';
  if (code.length > 200) {
    throw new GatewayServiceError(400, 'setup_code_required', 'The setup code is too long');
  }
  if (!secureStorageAvailable()) {
    throw new GatewayServiceError(
      409,
      'secure_storage_unavailable',
      'This computer has no secure storage for the gateway credential',
    );
  }

  const name = (getSettingValue('business_name') ?? '').slice(0, 60);
  const result = await call(url, GATEWAY_ENROLL_PATH, 'POST', code, {
    ...(requested ? { domain: requested } : {}),
    name,
  });
  if (result.status === 401) {
    throw new GatewayServiceError(502, 'gateway_rejected', 'The gateway refused the setup code');
  }
  const refusal = (result.body as { error?: { code?: string } } | null)?.error?.code;
  if (result.status === 400 && (refusal === 'invalid_domain' || refusal === 'domain_required')) {
    throw new GatewayServiceError(400, 'invalid_domain', 'The gateway refused the domain');
  }
  if (result.status === 409 && refusal === 'domain_taken') {
    throw new GatewayServiceError(409, 'domain_taken', 'That domain is already in use');
  }
  if (result.status === 503 && refusal === 'gateway_full') {
    throw new GatewayServiceError(503, 'gateway_full', 'The gateway is at free-plan capacity');
  }
  const reply = result.body as EnrollReply | null;
  if (
    result.status !== 201 ||
    !reply ||
    !STORE_ID.test(String(reply.store_id)) ||
    typeof reply.credential !== 'string' ||
    !reply.credential.startsWith(`${GATEWAY_CREDENTIAL_PREFIX}${reply.store_id}_`) ||
    !validDns(reply.dns)
  ) {
    throw new GatewayServiceError(502, 'enroll_failed', 'The gateway did not enroll this store');
  }
  const domain = normalizeStoreDomain(reply.domain);
  if (!domain || (requested && domain !== requested)) {
    throw new GatewayServiceError(502, 'enroll_failed', 'The gateway did not enroll this store');
  }

  const previous = readGatewaySettings();
  const previousCredential = readCredential();
  saveCredential({ storeId: reply.store_id, credential: reply.credential });
  try {
    withTxn(() => {
      saveEnrollment({ url, domain, storeId: reply.store_id, dns: reply.dns });
    });
  } catch (error) {
    if (previousCredential) saveCredential(previousCredential);
    else deleteCredential();
    throw error;
  }
  let previousRevoked: boolean | undefined;
  const distinctPrevious =
    previous.storeId &&
    previous.storeId !== reply.store_id &&
    (previous.domain !== domain || previous.url !== url);
  if (
    distinctPrevious &&
    previous.url &&
    previousCredential?.storeId === previous.storeId &&
    !isOfflineMode()
  ) {
    try {
      const revoked = await call(
        previous.url,
        GATEWAY_REVOKE_PATH,
        'DELETE',
        previousCredential.credential,
      );
      previousRevoked = revoked.status === 200;
    } catch {
      previousRevoked = false;
    }
  }
  try {
    withTxn(() => {
      recordAudit({
        action: 'gateway.connected',
        entityId: reply.store_id,
        entityName: domain,
        details: {
          domain,
          replaced: Boolean(previous.storeId),
          ...(previousRevoked === undefined ? {} : { previous_revoked: previousRevoked }),
        },
      });
    });
  } catch (error) {
    console.warn('[Gateway] Failed to record gateway.connected audit:', (error as Error)?.message);
  }
  gatewayConnector.resume();
  return await gatewayStatus(true);
}

async function remote(path: string, method: string): Promise<GatewayDomainStatus> {
  const { url, credential } = credentialOrThrow();
  const result = await call(url, path, method, credential);
  if (result.status === 401) {
    throw new GatewayServiceError(
      502,
      'gateway_rejected',
      'The gateway no longer knows this store',
    );
  }
  const refusal = (result.body as { error?: { code?: string } } | null)?.error?.code;
  if (result.status === 503 && refusal === 'gateway_full') {
    throw new GatewayServiceError(503, 'gateway_full', 'The gateway is at free-plan capacity');
  }
  if (
    result.status !== 200 ||
    typeof (result.body as { domain?: unknown } | null)?.domain !== 'string'
  ) {
    throw new GatewayServiceError(502, 'gateway_unreachable', 'The gateway did not report');
  }
  return result.body as GatewayDomainStatus;
}

export async function verifyGateway(): Promise<GatewayStatus> {
  requireOnline();
  try {
    await remote(GATEWAY_VERIFY_PATH, 'POST');
  } catch (error) {
    // Checks are paced by the gateway; the last result is still worth showing.
    if (!(error instanceof GatewayServiceError) || error.code !== 'gateway_unreachable') {
      throw error;
    }
  }
  return gatewayStatus(true);
}

export async function gatewayStatus(refresh: boolean): Promise<GatewayStatus> {
  const settings = readGatewaySettings();
  const local = gatewayConnector.status();
  let remoteStatus: GatewayDomainStatus | null = null;
  let remoteError: string | null = null;
  if (refresh && settings.storeId && !isOfflineMode() && secureStorageAvailable()) {
    try {
      remoteStatus = await remote(GATEWAY_STATUS_PATH, 'GET');
    } catch (error) {
      remoteError = error instanceof GatewayServiceError ? error.code : 'gateway_unreachable';
    }
  }
  return {
    ...local,
    gateway_url: settings.url,
    domain: settings.domain,
    dns_instructions: settings.dns,
    remote: remoteStatus,
    remote_error: remoteError,
    expose_api: settings.exposeApi,
  };
}

/** Revokes the credential at the gateway when it can be reached, and always on this computer. */
export async function disconnectGateway(): Promise<{ remote_revoked: boolean }> {
  const settings = readGatewaySettings();
  if (!settings.storeId) {
    throw new GatewayServiceError(409, 'not_configured', 'This store is not connected');
  }
  let revoked = false;
  const stored = readCredential();
  if (stored && settings.url && !isOfflineMode()) {
    try {
      const result = await call(settings.url, GATEWAY_REVOKE_PATH, 'DELETE', stored.credential);
      revoked = result.status === 200;
    } catch {
      revoked = false;
    }
  }
  withTxn(() => {
    clearEnrollment();
    setExposeApi(false);
    recordAudit({
      action: 'gateway.disconnected',
      entityId: settings.storeId,
      entityName: settings.domain,
      details: { domain: settings.domain, remote_revoked: revoked },
    });
  });
  deleteCredential();
  gatewayConnector.reconcile();
  return { remote_revoked: revoked };
}

export function updateApiAccess(enabled: unknown): void {
  if (typeof enabled !== 'boolean') {
    throw new GatewayServiceError(400, 'not_configured', 'enabled must be a boolean');
  }
  const before = readGatewaySettings().exposeApi;
  if (before === enabled) return;
  withTxn(() => {
    setExposeApi(enabled);
    recordAudit({
      action: 'gateway.updated',
      entityId: 'api_access',
      entityName: 'api_access',
      before: { api_access: before },
      after: { api_access: enabled },
    });
  });
  gatewayConnector.resume();
}
