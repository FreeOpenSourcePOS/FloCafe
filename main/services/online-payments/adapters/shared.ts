import { createHmac, timingSafeEqual } from 'node:crypto';
import { PAYMENT_PROVIDERS } from '../../../../shared/payment-providers';
import type { ProviderCapabilities } from '../types';

export type AdapterConfig = {
  secretKey: string;
  webhookSecret: string;
  fetch?: typeof fetch;
  now?: () => number;
  baseUrl?: string;
  merchantAccount?: string;
  locationId?: string;
  processingChannelId?: string;
  notificationUrl?: string;
  webhookUrl?: string;
};

export const WEBHOOK_TOLERANCE_SECONDS = 300;

export function hmac(
  algorithm: 'sha256' | 'sha512',
  key: string | Buffer,
  data: string | Buffer,
  encoding: 'hex' | 'base64' = 'hex',
): string {
  return createHmac(algorithm, key).update(data).digest(encoding);
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function header(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
  }
  return '';
}

export function requireSignature(valid: boolean): void {
  if (!valid) throw new Error('invalid_signature');
}

export function requireFresh(epochSeconds: number, now: number): void {
  if (
    !Number.isFinite(epochSeconds) ||
    Math.abs(now / 1000 - epochSeconds) > WEBHOOK_TOLERANCE_SECONDS
  ) {
    throw new Error('stale_webhook');
  }
}

/** JSON over the configured fetch. Errors carry the HTTP status only, never a provider body. */
export async function callJson<T = any>(
  cfg: AdapterConfig,
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<T> {
  const response = await (cfg.fetch ?? fetch)(url, {
    method: init.method ?? 'GET',
    headers: init.headers,
    body: init.body,
  });
  if (!response.ok) throw new Error(`provider_http_${response.status}`);
  const text = await response.text();
  return (text ? JSON.parse(text) : {}) as T;
}

export const jsonHeaders = (authorization: string): Record<string, string> => ({
  Authorization: authorization,
  'Content-Type': 'application/json',
});

export function capabilitiesFor(id: string): () => ProviderCapabilities {
  const entry = PAYMENT_PROVIDERS.find((provider) => provider.id === id);
  if (!entry) throw new Error(`unknown provider ${id}`);
  return () => ({
    currencies: entry.currencies,
    countries: entry.countries,
    refunds: entry.capabilities.refunds,
    partialRefunds: entry.capabilities.partialRefunds,
  });
}

export const unixSeconds = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);
