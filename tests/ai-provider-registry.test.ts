/** Run: node tests/run-electron-node-test.cjs tests/ai-provider-registry.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-registry-'));
Module._load = function (requestName: string, _parent: unknown, _isMain: boolean) {
  if (requestName === 'electron') {
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => '1.0.0' },
      safeStorage: {
        isEncryptionAvailable: () => true,
        getSelectedStorageBackend: () => 'gnome_libsecret',
        encryptString: (value: string) => Buffer.from(value, 'utf8').reverse(),
        decryptString: (value: Buffer) => Buffer.from(value).reverse().toString('utf8'),
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};
process.env.NODE_ENV = 'test';

const {
  initTestDb,
  assertOrThrow,
  assertEqualOrThrow,
  closeDatabase,
  now,
} = require('./helpers/test-setup');

function throws(fn: () => unknown, pattern: RegExp, label: string): void {
  try {
    fn();
  } catch (error) {
    assertOrThrow(pattern.test((error as Error).message), `${label}: ${(error as Error).message}`);
    return;
  }
  throw new Error(`${label}: expected a failure`);
}

async function main(): Promise<void> {
  initTestDb();
  const { getDatabase, clearAiPrivateDataForBackup } = require('../main/db');
  const registry = require('../main/services/ai/registry');
  const assignments = require('../main/services/ai/assignments');
  const vault = require('../main/services/ai/vault');
  const credentials = require('../main/services/ai-credentials');
  const db = getDatabase();
  const setSetting = (key: string, value: string) =>
    db
      .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
      .run(key, value, now());

  throws(
    () => assignments.resolveAiCapability('chat'),
    /capability_unavailable.*unassigned/,
    'nothing assigned',
  );

  // Legacy single-provider settings become configuration one, once.
  assertEqualOrThrow(registry.adoptLegacyAiProvider(), null, 'untouched install adopts nothing');
  setSetting('ai_provider', 'openrouter');
  setSetting('ai_chat_model', 'vendor/model-a');
  setSetting('ai_credential_id', 'cred-1');
  credentials.saveAiCredential('openrouter', 'sk-legacy-123456', '', 'cred-1');
  const first = registry.adoptLegacyAiProvider();
  assertOrThrow(first?.hasKey, 'legacy key carried into the vault');
  assertEqualOrThrow(first.keyLastFour, '3456', 'only the last four characters are exposed');
  assertEqualOrThrow(
    assignments
      .listAiAssignments()
      .map((a: any) => a.capability)
      .sort()
      .join(),
    'chat,reasoning',
    'only chat and reasoning are assigned',
  );
  assertEqualOrThrow(registry.adoptLegacyAiProvider(), null, 'adoption runs once');
  assertEqualOrThrow(
    assignments.resolveAiCapability('chat').model,
    'vendor/model-a',
    'chat keeps its model',
  );
  throws(
    () => assignments.resolveAiCapability('vision'),
    /vision \(unassigned\)/,
    'a chat model is never reused for vision',
  );

  // Secrets stay out of the database and the vault file is not plain text.
  const dump = JSON.stringify([
    db.prepare('SELECT * FROM ai_providers').all(),
    db.prepare('SELECT * FROM settings').all(),
  ]);
  assertOrThrow(!dump.includes('sk-legacy'), 'no key in the database');
  const vaultFile = path.join(testDir, 'ai-provider-vault.enc');
  assertOrThrow(!fs.readFileSync(vaultFile, 'utf8').includes('sk-legacy'), 'vault is encrypted');

  // Clearing the legacy credential leaves the vault alone.
  credentials.clearAiCredential();
  assertOrThrow(registry.getAiProviderConfig(first.id).hasKey, 'vault survives legacy cleanup');

  throws(
    () =>
      registry.createAiProviderConfig({
        name: 'x',
        kind: 'openai',
        headers: { Authorization: 'a' },
      }),
    /cannot be overridden/,
    'reserved header refused',
  );
  throws(
    () => registry.createAiProviderConfig({ name: 'x', kind: 'openai-compatible' }),
    /web address/,
    'compatible needs an address',
  );
  throws(
    () => registry.createAiProviderConfig({ name: 'x', kind: 'openai', apiKey: 'bad key' }),
    /valid API key/,
    'bad key refused',
  );
  assertEqualOrThrow(registry.listAiProviderConfigs().length, 1, 'refused providers are not saved');

  // A key never follows a provider to a new address.
  const custom = registry.createAiProviderConfig({
    name: 'Mine',
    kind: 'openai-compatible',
    baseUrl: 'https://one.example.com/v1',
    apiKey: 'sk-custom-999999',
  });
  const moved = registry.updateAiProviderConfig(custom.id, {
    baseUrl: 'https://two.example.com/v1',
  });
  assertOrThrow(!moved.hasKey, 'key dropped on address change');
  assertEqualOrThrow(
    vault.readAiSecret(custom.id, { kind: 'openai-compatible', baseUrl: custom.baseUrl }),
    null,
    'old address cannot read it either',
  );

  const openai = registry.createAiProviderConfig({ name: 'OpenAI', kind: 'openai' });
  assignments.setAiAssignment('vision', { providerId: openai.id, model: 'v1' });
  throws(() => assignments.resolveAiCapability('vision'), /no_key/, 'keyless cloud provider');
  assignments.setAiAssignment('vision', { providerId: openai.id, model: 'v1', enabled: false });
  throws(() => assignments.resolveAiCapability('vision'), /disabled/, 'disabled capability');
  assignments.setAiAssignment('chat', {
    providerId: first.id,
    model: 'vendor/model-a',
    fallbacks: [
      { providerId: openai.id, model: 'keyless' },
      { providerId: custom.id, model: 'ok' },
    ],
  });
  assertEqualOrThrow(
    assignments
      .resolveAiCapability('chat')
      .fallbacks.map((f: any) => f.model)
      .join(),
    'ok',
    'unusable fallbacks are skipped',
  );

  throws(() => registry.removeAiProviderConfig(first.id), /Confirm/, 'assigned provider warns');
  registry.removeAiProviderConfig(first.id, { confirmed: true });
  throws(() => assignments.resolveAiCapability('chat'), /unassigned/, 'assignment cleared');
  assertEqualOrThrow(registry.adoptLegacyAiProvider(), null, 'a removed provider stays removed');

  // Backups and database replacement drop providers and secrets.
  clearAiPrivateDataForBackup(db);
  assertEqualOrThrow(db.prepare('SELECT COUNT(*) c FROM ai_providers').get().c, 0, 'rows erased');
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) c FROM ai_capability_assignments').get().c,
    0,
    'assignments erased',
  );
  vault.saveAiSecret('p', { kind: 'openai', baseUrl: '' }, { apiKey: 'sk-zzzzzzzzzz' });
  credentials.tryClearAiCredential();
  assertOrThrow(!fs.existsSync(vaultFile), 'vault removed with the database');

  console.log('✓ AI provider registry');
}

main()
  .then(() => {
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
    process.exit(0);
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
