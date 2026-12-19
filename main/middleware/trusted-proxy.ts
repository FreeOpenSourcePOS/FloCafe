import { isIP } from 'node:net';
import type { Express } from 'express';

export function configureTrustedProxies(app: Express): void {
  const proxies = (process.env.FLO_TRUSTED_PROXIES ?? '')
    .split(',').map(value => value.trim()).filter(Boolean);
  if (!proxies.length) return;
  if (!proxies.every(value => isIP(value) !== 0)) {
    throw new Error('FLO_TRUSTED_PROXIES must contain only literal IP addresses');
  }
  app.set('trust proxy', proxies);
}
