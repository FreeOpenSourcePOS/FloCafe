import { app } from 'electron';
import { normalizeStoreDomain, type DnsInstructions } from '../../../shared/gateway-protocol';
import { getSettingValue, upsertSettings } from '../../db';
import { parseOutboundUrl } from '../../security/outbound-url';

const KEYS = {
  url: 'gateway_url',
  domain: 'gateway_domain',
  storeId: 'gateway_store_id',
  dns: 'gateway_dns',
  exposeApi: 'gateway_expose_api',
} as const;

export type GatewaySettings = {
  url: string | null;
  domain: string | null;
  storeId: string | null;
  dns: DnsInstructions | null;
  exposeApi: boolean;
};

/**
 * The address of the gateway. It must be a public HTTPS origin (or loopback HTTP
 * in unpackaged development/test builds) with no credentials, path, query, or fragment.
 */
export function normalizeGatewayUrl(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 200) return null;
  let url: URL;
  try {
    url = parseOutboundUrl(input.trim(), !app.isPackaged);
  } catch {
    return null;
  }
  if (url.search || url.hash) return null;
  if (url.pathname !== '/' && url.pathname !== '') return null;
  return `${url.protocol}//${url.host}`;
}

export function readGatewaySettings(): GatewaySettings {
  let dns: DnsInstructions | null = null;
  try {
    const parsed = JSON.parse(getSettingValue(KEYS.dns) || 'null');
    if (parsed?.cname?.value && parsed?.txt?.value) dns = parsed as DnsInstructions;
  } catch {
    dns = null;
  }
  const domain = getSettingValue(KEYS.domain);
  return {
    url: getSettingValue(KEYS.url) || null,
    domain: domain ? normalizeStoreDomain(domain) : null,
    storeId: getSettingValue(KEYS.storeId) || null,
    dns,
    exposeApi: getSettingValue(KEYS.exposeApi) === '1',
  };
}

export function saveEnrollment(input: {
  url: string;
  domain: string;
  storeId: string;
  dns: DnsInstructions;
}): void {
  upsertSettings({
    [KEYS.url]: input.url,
    [KEYS.domain]: input.domain,
    [KEYS.storeId]: input.storeId,
    [KEYS.dns]: JSON.stringify(input.dns),
  });
}

export function clearEnrollment(): void {
  upsertSettings({ [KEYS.url]: '', [KEYS.domain]: '', [KEYS.storeId]: '', [KEYS.dns]: '' });
}

export function setExposeApi(value: boolean): void {
  upsertSettings({ [KEYS.exposeApi]: value ? '1' : '0' });
}
