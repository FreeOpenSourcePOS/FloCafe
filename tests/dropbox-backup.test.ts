import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const Module = require('module');
const originalLoad = Module._load;
const http = require('node:http');
let openExternal = async (_url: string): Promise<void> => undefined;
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
      app: {
        isPackaged: true,
        getPath: () => testDir,
        getName: () => 'FloCafe',
        getVersion: () => '3.14.12',
      },
      ipcMain: { on: () => {}, handle: () => {} },
      dialog: {},
      BrowserWindow: class {},
      safeStorage: mockSafeStorage,
      shell: { openExternal: (url: string) => openExternal(url) },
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
  dropbox,
  getDropboxErrorCode,
  setDropboxClientFactoryForTests,
} = require('../main/services/dropbox');
const { activateDemoRuntime, deactivateDemoRuntime } = require('../main/demo/runtime');
const {
  shouldRunDriveAutomatically,
  startCloudBackup,
  stopCloudBackup,
} = require('../main/services/cloud-backup');
const { createPkcePair } = require('../main/services/google-drive');
const { emitDomainEvent } = require('../main/services/domain-events');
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

function setSetting(key: string, value: string): void {
  getDatabase()
    .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
    .run(key, value, now());
}

function bindAccount(tokenDir: string, expiresAt = Date.now() + 3_600_000): void {
  fs.mkdirSync(tokenDir, { recursive: true });
  fs.writeFileSync(
    path.join(tokenDir, 'tokens.enc'),
    mockSafeStorage.encryptString(
      JSON.stringify({
        access_token: 'access',
        refresh_token: 'refresh',
        expires_at: expiresAt,
        account_id: 'dbid:test',
      }),
    ),
    { mode: 0o600 },
  );
  setSetting('dropbox_warning_acknowledged', 'true');
  setSetting('dropbox_account_id', 'dbid:test');
  setSetting('dropbox_last_error_code', '');
}

async function failureCases(tokenDir: string): Promise<void> {
  assertEqualOrThrow(getDropboxErrorCode(new TypeError('fetch failed')), 'offline', 'fetch errors');
  assertEqualOrThrow(getDropboxErrorCode({ name: 'TimeoutError' }), 'offline', 'timeouts');

  bindAccount(tokenDir);
  const { upload, listFolder } = client;
  const sizeBefore = remote.size;
  client.upload = async (remotePath: string, data: Buffer) => {
    if (remotePath.endsWith('.manifest.json')) throw new Error('manifest refused');
    return upload.call(client, remotePath, data);
  };
  dropbox.startBackupJob('manual');
  assertEqualOrThrow((await waitForTerminalJob()).state, 'failed', 'manifest failure fails');
  assertEqualOrThrow(remote.size, sizeBefore, 'the database without a manifest is removed');

  const failures = dropbox.getStatus().consecutive_failures;
  client.upload = async (_remotePath: string, _data: Buffer) => {
    dropbox.suspendForOfflineMode();
    throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
  };
  dropbox.startBackupJob('manual');
  assertEqualOrThrow((await waitForTerminalJob()).state, 'cancelled', 'suspension cancels');
  assertEqualOrThrow(
    dropbox.getStatus().consecutive_failures,
    failures,
    'a cancelled backup is not a failure',
  );
  client.upload = upload;

  client.listFolder = async () => {
    throw new Error('listing refused');
  };
  dropbox.startBackupJob('automatic');
  assertEqualOrThrow(
    (await waitForTerminalJob()).state,
    'succeeded',
    'a retention failure does not fail an uploaded backup',
  );
  client.listFolder = listFolder;

  let release = () => {};
  let uploadStarted = () => {};
  const started = new Promise<void>((resolve) => {
    uploadStarted = resolve;
  });
  let finished = false;
  client.upload = async (remotePath: string, data: Buffer) => {
    client.upload = upload;
    await new Promise<void>((resolve) => {
      release = resolve;
      uploadStarted();
    });
    finished = true;
    return upload.call(client, remotePath, data);
  };
  dropbox.startBackupJob('manual');
  await started;
  const disconnecting = dropbox.disconnect();
  setTimeout(() => release(), 50);
  await disconnecting;
  assertOrThrow(finished, 'disconnect waits for the in-flight upload');
  assertEqualOrThrow(dropbox.getStatus().connected, false, 'and then disconnects');

  const originalFetch = global.fetch;
  try {
    bindAccount(tokenDir, 0);
    global.fetch = (async () =>
      new Response('{"error":"invalid_grant"}', { status: 400 })) as typeof fetch;
    dropbox.startBackupJob('manual');
    assertEqualOrThrow(
      (await waitForTerminalJob()).error_code,
      'reauth_required',
      'a revoked refresh token asks for reconnection',
    );
    assertEqualOrThrow(dropbox.getStatus().connected, false, 'the card offers to reconnect');
    await dropbox.disconnect();
    assertOrThrow(!fs.existsSync(path.join(tokenDir, 'tokens.enc')), 'revoked link disconnects');

    bindAccount(tokenDir, 0);
    global.fetch = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    await dropbox.disconnect();
    assertOrThrow(!fs.existsSync(path.join(tokenDir, 'tokens.enc')), 'offline disconnect works');
  } finally {
    global.fetch = originalFetch;
  }

  openExternal = async () => {
    const state = encodeURIComponent('é'.repeat(43));
    http.get(`http://127.0.0.1:53134/oauth2callback?code=x&state=${state}`, (res: any) =>
      res.resume(),
    );
  };
  const rejected = await dropbox.connect(undefined, true).then(
    () => null,
    (error: unknown) => getDropboxErrorCode(error),
  );
  assertEqualOrThrow(rejected, 'reauth_required', 'a multibyte state is refused, not thrown');
}

async function settingsRouteCases(): Promise<void> {
  const express = require('express');
  const { settingsRoutes } = require('../main/routes/settings');
  getDatabase()
    .prepare(
      `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
       VALUES ('dbx-staff', 'Staff', 'staff@example.test', 'unused', 'server', 1, ?, ?)`,
    )
    .run(now(), now());
  getDatabase()
    .prepare(
      `INSERT INTO user_permission_overrides
         (user_id, permission_id, effect, updated_by, created_at, updated_at)
       VALUES ('dbx-staff', 'dropbox.manage', 'allow', 'dbx-staff', ?, ?)`,
    )
    .run(now(), now());
  setSetting('dropbox_account_email', 'owner@example.test');

  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.user = { userId: 'dbx-staff', role: 'server', name: 'Staff' };
    next();
  });
  app.use('/api/settings', settingsRoutes);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/settings`;
  try {
    const all = (await (await fetch(base)).json()) as { settings: Record<string, string> };
    assertOrThrow(
      !Object.keys(all.settings).some((key) => key.startsWith('dropbox_')),
      'the settings list hides Dropbox state',
    );
    assertEqualOrThrow(
      (await fetch(`${base}/dropbox_account_email`)).status,
      403,
      'and a direct read is refused',
    );
    assertEqualOrThrow(
      (await fetch(`${base}/cloud-backup`)).status,
      200,
      'a Dropbox manager can read combined status',
    );
    assertEqualOrThrow(
      (
        await fetch(`${base}/cloud-backup`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: false }),
        })
      ).status,
      403,
      'but cannot change the schedule shared with Drive',
    );
  } finally {
    server.close();
  }
}

async function debounceCase(): Promise<void> {
  setSetting('cloud_backup_automatic_on_change', 'true');
  startCloudBackup();
  const originalSetTimeout = global.setTimeout;
  let timers = 0;
  global.setTimeout = ((handler: () => void, delay?: number) => {
    if (delay === 15 * 60_000) timers += 1;
    return originalSetTimeout(handler, delay);
  }) as typeof setTimeout;
  try {
    for (let index = 0; index < 2; index += 1) {
      emitDomainEvent('order.created', {});
      await new Promise((resolve) => originalSetTimeout(resolve, 50));
    }
    assertEqualOrThrow(timers, 1, 'later events do not postpone the pending change backup');
  } finally {
    global.setTimeout = originalSetTimeout;
    await stopCloudBackup();
  }
}

async function main() {
  console.log('FloCafe Dropbox backup tests');
  // A promise that never settles must not let the process exit green.
  process.exitCode = 1;
  initTestDb();
  setDropboxClientFactoryForTests(() => client);

  const pkce = createPkcePair();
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

  assertOrThrow(
    getDatabase()
      .prepare(
        "SELECT 1 FROM audit_log WHERE action = 'database.restored' AND details_json LIKE '%completed%'",
      )
      .get(),
    'a completed Dropbox restore is audited',
  );

  await failureCases(tokenDir);
  await settingsRouteCases();
  await debounceCase();

  setDropboxClientFactoryForTests(null);
  closeDatabase();
  fs.rmSync(testDir, { recursive: true, force: true });
  process.exitCode = 0;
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
