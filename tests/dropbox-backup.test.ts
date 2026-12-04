import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const Module = require('module');
const originalLoad = Module._load;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-dropbox-'));
const mockSafeStorage = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'keychain',
  encryptString: (value: string) => Buffer.from(value),
  decryptString: (value: Buffer) => value.toString('utf8'),
};

Module._load = function (request: string) {
  if (request === 'electron') {
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => '3.14.12' },
      safeStorage: mockSafeStorage,
      shell: { openExternal: async () => undefined },
    };
  }
  return originalLoad.apply(this, arguments as unknown as Parameters<typeof originalLoad>);
};

process.env.DROPBOX_APP_KEY = 'test-app-key';

const {
  assertEqualOrThrow,
  assertOrThrow,
  closeDatabase,
  getDatabase,
  initTestDb,
  now,
} = require('./helpers/test-setup');
const {
  DROPBOX_RESTORE_CONFIRMATION,
  createDropboxPkcePair,
  dropbox,
  getDropboxErrorCode,
  setDropboxClientFactoryForTests,
} = require('../main/services/dropbox');
const { activateDemoRuntime, deactivateDemoRuntime } = require('../main/demo/runtime');
const { shouldRunDriveAutomatically } = require('../main/services/cloud-backup');
const { clearDropboxRestoreBinding } = require('../main/db');

type RemoteEntry = {
  '.tag': 'file';
  name: string;
  path_display: string;
  size: number;
  server_modified: string;
};

const remote = new Map<string, Buffer>();
let clientCalls = 0;
const client = {
  async getCurrentAccount() {
    clientCalls += 1;
    return { account_id: 'dbid:test', email: 'owner@example.test', name: 'Owner' };
  },
  async getSpaceUsage() {
    clientCalls += 1;
    return {
      used: [...remote.values()].reduce((sum, value) => sum + value.byteLength, 0),
      allocated: 1_000_000_000,
    };
  },
  async listFolder() {
    clientCalls += 1;
    return [...remote.entries()].map(([remotePath, value]): RemoteEntry => ({
      '.tag': 'file',
      name: path.posix.basename(remotePath),
      path_display: remotePath,
      size: value.byteLength,
      server_modified: new Date().toISOString(),
    }));
  },
  async upload(remotePath: string, data: Buffer) {
    clientCalls += 1;
    remote.set(remotePath, Buffer.from(data));
    return { '.tag': 'file', name: path.posix.basename(remotePath), path_display: remotePath };
  },
  async uploadSession(
    remotePath: string,
    filePath: string,
    _size: number,
    signal: AbortSignal,
    onProgress: (sent: number) => void,
  ) {
    clientCalls += 1;
    if (signal.aborted) throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
    const data = fs.readFileSync(filePath);
    remote.set(remotePath, data);
    onProgress(data.byteLength);
    return { '.tag': 'file', name: path.posix.basename(remotePath), path_display: remotePath };
  },
  async download(remotePath: string) {
    clientCalls += 1;
    const value = remote.get(remotePath);
    if (!value) throw Object.assign(new Error('missing'), { status: 404 });
    return Buffer.from(value);
  },
  async delete(remotePath: string) {
    clientCalls += 1;
    remote.delete(remotePath);
  },
  async revoke() {
    clientCalls += 1;
  },
};

async function waitForTerminalJob(): Promise<any> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const job = dropbox.getStatus().job;
    if (job && ['succeeded', 'failed', 'cancelled'].includes(job.state)) return job;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('Dropbox job did not finish');
}

async function main() {
  console.log('FloCafe Dropbox backup tests');
  initTestDb();
  setDropboxClientFactoryForTests(() => client);

  const pkce = createDropboxPkcePair();
  assertEqualOrThrow(pkce.challenge.length, 43, 'PKCE creates a SHA-256 base64url challenge');
  assertEqualOrThrow(
    getDropboxErrorCode({ status: 507 }),
    'quota_exceeded',
    'quota failures use a typed code',
  );

  const tokenDir = path.join(testDir, 'dropbox');
  fs.mkdirSync(tokenDir, { recursive: true });
  fs.writeFileSync(
    path.join(tokenDir, 'tokens.enc'),
    mockSafeStorage.encryptString(
      JSON.stringify({
        access_token: 'access',
        refresh_token: 'refresh',
        expires_at: Date.now() + 3_600_000,
        account_id: 'dbid:test',
      }),
    ),
    { mode: 0o600 },
  );
  getDatabase()
    .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
    .run('dropbox_warning_acknowledged', 'true', now());
  getDatabase()
    .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
    .run('dropbox_account_id', 'dbid:test', now());
  dropbox.updatePreferences({ enabled: true, retention_count: 1 });
  assertOrThrow(
    dropbox.getStatus().connected,
    'safeStorage token enables the bound Dropbox account',
  );

  dropbox.startBackupJob('automatic');
  assertEqualOrThrow(
    (await waitForTerminalJob()).state,
    'succeeded',
    'stubbed Dropbox upload succeeds',
  );
  dropbox.startBackupJob('automatic');
  assertEqualOrThrow((await waitForTerminalJob()).state, 'succeeded', 'a second upload succeeds');

  const listed = await dropbox.listRemoteBackupsPage();
  assertEqualOrThrow(
    listed.backups.length,
    1,
    'retention keeps one automatic backup and its manifest',
  );
  assertOrThrow(listed.backups[0].compatible, 'current schema and app version are restorable');
  assertEqualOrThrow(remote.size, 2, 'retention deletes both the old database and manifest');

  const upload = client.upload;
  client.upload = async () => {
    throw Object.assign(new Error('unreachable'), { code: 'ENOTFOUND' });
  };
  getDatabase().prepare("DELETE FROM settings WHERE key = 'dropbox_last_attempt_at'").run();
  getDatabase().prepare("DELETE FROM settings WHERE key = 'dropbox_last_backup_at'").run();
  assertOrThrow(await dropbox.runAutomaticBackup('schedule'), 'a due automatic backup starts');
  assertEqualOrThrow(dropbox.getStatus().job.state, 'failed', 'it is awaited to its outcome');
  assertEqualOrThrow(
    await dropbox.runAutomaticBackup('schedule'),
    false,
    'a failed automatic backup is not retried inside the minimum interval',
  );
  client.upload = upload;

  getDatabase()
    .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
    .run(
      'dropbox_job',
      JSON.stringify({ id: 'stale', operation: 'backup', state: 'uploading', updated_at: now() }),
      now(),
    );
  dropbox.start();
  assertEqualOrThrow(
    dropbox.getStatus().job.state,
    'failed',
    'a job interrupted by a crash is closed on start',
  );
  await dropbox.stop();

  dropbox.startBackupJob('manual');
  await dropbox.stop();
  assertOrThrow(
    ['cancelled', 'succeeded'].includes(dropbox.getStatus().job.state),
    'stop waits for the in-flight job',
  );

  clearDropboxRestoreBinding();
  assertEqualOrThrow(
    dropbox.getStatus().connected,
    false,
    'a restore from any source leaves the old token unusable',
  );
  getDatabase()
    .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
    .run('dropbox_account_id', 'dbid:test', now());

  assertEqualOrThrow(
    shouldRunDriveAutomatically('day_close'),
    false,
    'Drive does not join day close without a stored choice',
  );

  const callsBeforeDemo = clientCalls;
  activateDemoRuntime(testDir);
  dropbox.startBackupJob('manual');
  assertEqualOrThrow(
    (await waitForTerminalJob()).state,
    'failed',
    'Demo mode refuses a Dropbox backup',
  );
  assertEqualOrThrow(clientCalls, callsBeforeDemo, 'Demo mode makes no provider call');
  deactivateDemoRuntime();

  getDatabase()
    .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
    .run('dropbox_restore_probe', 'changed-after-backup', now());
  dropbox.startRestoreJob({
    path: listed.backups[0].id,
    expectedSha256: listed.backups[0].sha256,
    confirmation: DROPBOX_RESTORE_CONFIRMATION,
  });
  assertEqualOrThrow(
    (await waitForTerminalJob()).state,
    'succeeded',
    'manifest-verified Dropbox restore succeeds',
  );
  assertEqualOrThrow(
    getDatabase().prepare('SELECT value FROM settings WHERE key = ?').get('dropbox_restore_probe'),
    undefined,
    'restore replaces post-backup data',
  );
  assertOrThrow(
    !fs.existsSync(path.join(tokenDir, 'tokens.enc')),
    'restore invalidates Dropbox tokens',
  );

  setDropboxClientFactoryForTests(null);
  closeDatabase();
  fs.rmSync(testDir, { recursive: true, force: true });
  console.log('Dropbox backup tests passed');
}

main().catch((error) => {
  console.error(error);
  try {
    closeDatabase();
  } catch {}
  fs.rmSync(testDir, { recursive: true, force: true });
  process.exitCode = 1;
});
