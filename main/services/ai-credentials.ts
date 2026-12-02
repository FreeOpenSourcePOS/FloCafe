import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';

type StoredAiCredential = { provider: string; apiKey: string };

function credentialPath(): string {
  return path.join(app.getPath('userData'), 'ai-provider-key.enc');
}

export function saveAiCredential(provider: string, apiKey: string): string {
  if (!safeStorage.isEncryptionAvailable())
    throw new Error('Secure credential storage is unavailable');
  const value = apiKey.trim();
  if (!value || value.length > 500) throw new Error('Enter a valid API key');
  const target = credentialPath();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.tmp`;
  fs.writeFileSync(temp, safeStorage.encryptString(JSON.stringify({ provider, apiKey: value })), {
    mode: 0o600,
  });
  fs.renameSync(temp, target);
  return value.slice(-4);
}

export function readAiCredential(): StoredAiCredential | null {
  const target = credentialPath();
  if (!fs.existsSync(target) || !safeStorage.isEncryptionAvailable()) return null;
  try {
    const parsed = JSON.parse(
      safeStorage.decryptString(fs.readFileSync(target)),
    ) as StoredAiCredential;
    return typeof parsed.provider === 'string' && typeof parsed.apiKey === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

export function clearAiCredential(): void {
  try {
    fs.rmSync(credentialPath(), { force: true });
  } catch {
    /* best effort */
  }
}
