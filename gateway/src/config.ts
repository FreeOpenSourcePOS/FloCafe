import fs from 'node:fs';
import path from 'node:path';
import { GATEWAY_LIMITS, normalizeStoreDomain } from '../../shared/gateway-protocol';
import { canonicalizeIpAddress } from '../../shared/public-address';

export type GatewayConfig = {
  /** The gateway's own host name. Store domains CNAME to it. */
  host: string;
  port: number;
  bind: string;
  dataDir: string;
  /** Lets an operator enroll a store. Empty disables enrollment. */
  enrollmentToken: string;
  /** Secret the TLS proxy presents when it asks whether to issue a certificate. */
  tlsAskKey: string;
  /** Read the client address from X-Forwarded-For, behind one trusted proxy. */
  trustProxy: boolean;
  /** Addresses a store domain may use instead of a CNAME. */
  publicIps: string[];
  /** Lets any store enroll without a setup code, on the free plan. */
  openEnrollment: boolean;
  /** Free names are `<name>.<this>`; the operator owns wildcard DNS and certificates for it. */
  freeDomain: string;
  /** Lets billing or an operator list stores and change a store's plan. Empty disables it. */
  adminToken: string;
  /** What a free store may do: orders an hour and requests a minute, for the whole store. */
  freeOrdersPerHour: number;
  freeRequestsPerMinute: number;
  /** Stores allowed on the free plan, so open enrollment cannot fill the disk. */
  maxFreeStores: number;
  /** Serves the signed-with-a-public-secret simulator checkout. For demos and development only. */
  allowSimulator: boolean;
  /** The ordering page: index.html, order.js, order.css and the language files. */
  siteDir: string;
};

function defaultSiteDir(): string {
  const candidates = [path.resolve(__dirname, '../site'), path.resolve(__dirname, '../../../site')];
  return candidates.find((dir) => fs.existsSync(path.join(dir, 'index.html'))) ?? candidates[0];
}

export const MIN_SECRET_LENGTH = 24;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const host = (env.GATEWAY_HOST ?? '').trim().toLowerCase();
  if (!host || /[/:\s]/.test(host)) {
    throw new Error('GATEWAY_HOST must be the gateway host name, for example gateway.example.com');
  }
  const port = Number(env.GATEWAY_PORT ?? 8787);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('GATEWAY_PORT must be a port number');
  }
  const enrollmentToken = env.GATEWAY_ENROLLMENT_TOKEN ?? '';
  if (enrollmentToken && enrollmentToken.length < MIN_SECRET_LENGTH) {
    throw new Error(`GATEWAY_ENROLLMENT_TOKEN must be at least ${MIN_SECRET_LENGTH} characters`);
  }
  const tlsAskKey = env.GATEWAY_TLS_ASK_KEY ?? '';
  if (tlsAskKey && tlsAskKey.length < MIN_SECRET_LENGTH) {
    throw new Error(`GATEWAY_TLS_ASK_KEY must be at least ${MIN_SECRET_LENGTH} characters`);
  }
  const adminToken = env.GATEWAY_ADMIN_TOKEN ?? '';
  if (adminToken && adminToken.length < MIN_SECRET_LENGTH) {
    throw new Error(`GATEWAY_ADMIN_TOKEN must be at least ${MIN_SECRET_LENGTH} characters`);
  }
  const rawFreeDomain = (env.GATEWAY_FREE_DOMAIN ?? '').trim();
  let freeDomain = '';
  if (rawFreeDomain) {
    const normalized = normalizeStoreDomain(rawFreeDomain);
    // Generated free names prepend up to 36 chars (`<30-char-base>-<4-hex>.`).
    if (!normalized || normalized.length > GATEWAY_LIMITS.domainLength - 36) {
      throw new Error('GATEWAY_FREE_DOMAIN must be a domain such as order.example.com');
    }
    freeDomain = normalized;
  }
  const whole = (name: string, fallback: number) => {
    const value = Number(env[name] ?? fallback);
    if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a whole number`);
    return value;
  };
  return {
    host,
    openEnrollment: env.GATEWAY_OPEN_ENROLLMENT === 'true',
    freeDomain,
    adminToken,
    freeOrdersPerHour: whole('GATEWAY_FREE_ORDERS_PER_HOUR', 60),
    freeRequestsPerMinute: whole('GATEWAY_FREE_REQUESTS_PER_MINUTE', 600),
    maxFreeStores: whole('GATEWAY_MAX_FREE_STORES', 5000),
    port,
    bind: env.GATEWAY_BIND ?? '127.0.0.1',
    dataDir: path.resolve(env.GATEWAY_DATA_DIR ?? './data'),
    enrollmentToken,
    tlsAskKey,
    trustProxy: env.GATEWAY_TRUST_PROXY === 'true',
    allowSimulator: env.GATEWAY_ALLOW_SIMULATOR === 'true',
    siteDir: env.GATEWAY_SITE_DIR ? path.resolve(env.GATEWAY_SITE_DIR) : defaultSiteDir(),
    publicIps: (env.GATEWAY_PUBLIC_IPS ?? '')
      .split(',')
      .map((entry) => canonicalizeIpAddress(entry))
      .filter(Boolean),
  };
}
