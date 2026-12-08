import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import type { AinnovaAuth } from './ainnova-client';
import { getFelSettings } from './fel-settings';

/** Each environment keeps its own credentials. */
function credentialPath(): string {
  const file =
    getFelSettings().environment === 'produccion'
      ? 'fel-credentials-produccion.enc'
      : 'fel-credentials.enc';
  return path.join(app.getPath('userData'), file);
}

export function saveFelCredentials(c: AinnovaAuth): void {
  if (!safeStorage.isEncryptionAvailable())
    throw new Error('Secure credential storage is unavailable');
  const value: AinnovaAuth = {
    basicUser: c.basicUser.trim(),
    basicPass: c.basicPass.trim(),
    wsUser: c.wsUser.trim(),
    wsPass: c.wsPass.trim(),
  };
  for (const field of Object.values(value))
    if (!field || field.length > 500) throw new Error('Enter valid FEL credentials');
  const target = credentialPath();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.tmp`;
  fs.writeFileSync(temp, safeStorage.encryptString(JSON.stringify(value)), {
    mode: 0o600,
  });
  fs.renameSync(temp, target);
}

export function readFelCredentials(): AinnovaAuth | null {
  const target = credentialPath();
  if (!fs.existsSync(target) || !safeStorage.isEncryptionAvailable()) return null;
  try {
    const parsed = JSON.parse(safeStorage.decryptString(fs.readFileSync(target))) as AinnovaAuth;
    return [parsed.basicUser, parsed.basicPass, parsed.wsUser, parsed.wsPass].every(
      (v) => typeof v === 'string' && v.length > 0,
    )
      ? parsed
      : null;
  } catch {
    return null;
  }
}

export function felCredentialHints(): {
  basicUser: string;
  wsUser: string;
  wsPassLast4: string;
} | null {
  const c = readFelCredentials();
  return c
    ? {
        basicUser: c.basicUser,
        wsUser: c.wsUser,
        wsPassLast4: c.wsPass.slice(-4),
      }
    : null;
}
