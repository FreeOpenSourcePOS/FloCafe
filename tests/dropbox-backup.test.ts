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
const { remapListenPort } = require('./helpers/remap-listen-port');
const {
  DROPBOX_REDIRECT_PORT,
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
let callbackPort = 0;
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
    http.get(`http://127.0.0.1:${callbackPort}/oauth2callback?code=x&state=${state}`, (res: any) =>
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

async function hardeningCases(tokenDir: string): Promise<void> {
  const { updateCloudBackupSchedule } = require('../main/services/cloud-backup');
  const { upload, listFolder, revoke } = client;

  // Empty numeric settings must report null, not 0.
  bindAccount(tokenDir);
  setSetting('dropbox_used_bytes', '');
  setSetting('dropbox_allocated_bytes', '');
  assertEqualOrThrow(dropbox.getStatus().used_bytes, null, 'empty used_bytes is null');
  assertEqualOrThrow(dropbox.getStatus().allocated_bytes, null, 'empty allocated_bytes is null');

  // Unconfigured or unavailable secureStorage must report connected: false.
  const originalKey = process.env.DROPBOX_APP_KEY;
  delete process.env.DROPBOX_APP_KEY;
  assertEqualOrThrow(dropbox.getStatus().connected, false, 'unconfigured cannot be connected');
  assertEqualOrThrow(
    dropbox.getStatus().auth_state,
    'configuration_unavailable',
    'unconfigured auth_state matches connected: false',
  );
  process.env.DROPBOX_APP_KEY = originalKey;

  const originalEnc = mockSafeStorage.isEncryptionAvailable;
  mockSafeStorage.isEncryptionAvailable = () => false;
  assertEqualOrThrow(dropbox.getStatus().connected, false, 'missing storage cannot be connected');
  assertEqualOrThrow(
    dropbox.getStatus().auth_state,
    'storage_unavailable',
    'storage_unavailable auth_state matches connected: false',
  );
  mockSafeStorage.isEncryptionAvailable = originalEnc;

  // Brand-new App Folder (path/not_found 409) lists as empty instead of failing.
  client.listFolder = async () => {
    const err = new Error('{"error_summary":"path/not_found/..."}') as Error & { status: number };
    err.status = 409;
    throw err;
  };
  const emptyList = await dropbox.listRemoteBackupsPage();
  assertEqualOrThrow(emptyList.backups.length, 0, 'missing App Folder returns empty backup list');
  assertEqualOrThrow(emptyList.hasMore, false, 'empty list hasMore is false');
  client.listFolder = listFolder;

  // Orphan manifest without its .db file is skipped; case-insensitive path_lower is accepted.
  const orphanDb = '/FloCafe Backups/flo-manual-orphan.db';
  const orphanManifest = `${orphanDb}.manifest.json`;
  const validDb = '/FloCafe Backups/flo-manual-valid.db';
  const validManifest = `${validDb}.manifest.json`;
  const validManifestPayload = Buffer.from(
    JSON.stringify({
      version: 1,
      kind: 'manual',
      database_path: validDb,
      created_at: new Date().toISOString(),
      bytes: 123,
      sha256: 'a'.repeat(64),
      schema_version: 1,
      app_version: '3.14.12',
    }),
  );
  remote.clear();
  remote.set(
    orphanManifest,
    Buffer.from(
      JSON.stringify({
        version: 1,
        kind: 'manual',
        database_path: orphanDb,
        created_at: new Date().toISOString(),
        bytes: 123,
        sha256: 'b'.repeat(64),
        schema_version: 1,
        app_version: '3.14.12',
      }),
    ),
  );
  const conflictedManifest = '/FloCafe Backups/flo-manual-valid (conflicted copy).manifest.json';
  const mismatchedDb = '/FloCafe Backups/flo-manual-other.db';
  const mismatchedManifest = `${mismatchedDb}.manifest.json`;
  remote.set(validDb, Buffer.from('db-bytes'));
  remote.set(validManifest, validManifestPayload);
  remote.set(conflictedManifest, validManifestPayload);
  remote.set(mismatchedDb, Buffer.from('other-db'));
  remote.set(mismatchedManifest, validManifestPayload);
  client.listFolder = async () => [
    {
      '.tag': 'file',
      name: path.posix.basename(orphanManifest),
      path_lower: orphanManifest.toLowerCase(),
      size: 100,
      server_modified: new Date().toISOString(),
    },
    {
      '.tag': 'file',
      name: path.posix.basename(validDb),
      path_lower: validDb.toLowerCase(),
      size: 8,
      server_modified: new Date().toISOString(),
    },
    {
      '.tag': 'file',
      name: path.posix.basename(validManifest),
      path_lower: validManifest.toLowerCase(),
      size: validManifestPayload.byteLength,
      server_modified: new Date().toISOString(),
    },
    {
      '.tag': 'file',
      name: path.posix.basename(conflictedManifest),
      path_lower: conflictedManifest.toLowerCase(),
      size: validManifestPayload.byteLength,
      server_modified: new Date().toISOString(),
    },
    {
      '.tag': 'file',
      name: path.posix.basename(mismatchedDb),
      path_lower: mismatchedDb.toLowerCase(),
      size: 8,
      server_modified: new Date().toISOString(),
    },
    {
      '.tag': 'file',
      name: path.posix.basename(mismatchedManifest),
      path_lower: mismatchedManifest.toLowerCase(),
      size: validManifestPayload.byteLength,
      server_modified: new Date().toISOString(),
    },
  ];
  const originalDownload = client.download;
  client.download = async (remotePath: string) => {
    for (const [k, v] of remote.entries()) {
      if (k.toLowerCase() === remotePath.toLowerCase()) return Buffer.from(v);
    }
    throw Object.assign(new Error('missing'), { status: 404 });
  };
  const filteredList = await dropbox.listRemoteBackupsPage();
  assertEqualOrThrow(
    filteredList.backups.length,
    1,
    'orphan, conflicted, and path-mismatched manifests are filtered out',
  );
  assertEqualOrThrow(filteredList.backups[0].id, validDb, 'lowercase path_lower entry is matched');
  client.listFolder = listFolder;
  client.download = originalDownload;

  // Strict preference & schedule validation: non-numbers must be rejected.
  let threw = false;
  try {
    dropbox.updatePreferences({ retention_count: '' as unknown as number });
  } catch (e) {
    threw = getDropboxErrorCode(e) === 'preferences_invalid';
  }
  assertOrThrow(threw, 'empty string retention_count is rejected');

  threw = false;
  try {
    updateCloudBackupSchedule({ interval_hours: '' as unknown as number });
  } catch (e: any) {
    threw = e?.message === 'preferences_invalid';
  }
  assertOrThrow(threw, 'empty string interval_hours is rejected');

  threw = false;
  try {
    updateCloudBackupSchedule({ daily_time: 123 as unknown as string });
  } catch (e: any) {
    threw = e?.message === 'preferences_invalid';
  }
  assertOrThrow(threw, 'non-string daily_time is rejected');

  // Invalid updatePreferences with warning_acknowledged must not partially persist acknowledgement.
  setSetting('dropbox_warning_acknowledged', 'false');
  threw = false;
  try {
    dropbox.updatePreferences({ warning_acknowledged: true, retention_count: 999 });
  } catch (e) {
    threw = getDropboxErrorCode(e) === 'preferences_invalid';
  }
  assertOrThrow(threw, 'invalid retention_count throws');
  assertEqualOrThrow(
    dropbox.getStatus().warning_acknowledged,
    false,
    'failed updatePreferences does not persist warning_acknowledged',
  );

  // Automatic backup must not silently acknowledge the unencrypted warning.
  setSetting('dropbox_enabled', 'true');
  assertEqualOrThrow(
    await dropbox.runAutomaticBackup('schedule'),
    false,
    'automatic backup does not run before warning is acknowledged',
  );
  assertEqualOrThrow(
    dropbox.getStatus().warning_acknowledged,
    false,
    'automatic backup does not silently set warning_acknowledged',
  );

  // startBackupJob must not persist warning_acknowledged if rejected (e.g. disconnected).
  await dropbox.disconnect();
  setSetting('dropbox_warning_acknowledged', 'false');
  threw = false;
  try {
    dropbox.startBackupJob('manual', true);
  } catch (e) {
    threw = getDropboxErrorCode(e) === 'not_connected';
  }
  assertOrThrow(threw, 'disconnected backup throws not_connected');
  assertEqualOrThrow(
    dropbox.getStatus().warning_acknowledged,
    false,
    'rejected startBackupJob does not persist warning_acknowledged',
  );

  // startRestoreJob requires .db suffix, valid expectedSha256, and connected status.
  bindAccount(tokenDir);
  threw = false;
  try {
    dropbox.startRestoreJob({
      path: '/FloCafe Backups/not-a-db.manifest.json',
      confirmation: DROPBOX_RESTORE_CONFIRMATION,
    });
  } catch (e) {
    threw = getDropboxErrorCode(e) === 'restore_validation_failed';
  }
  assertOrThrow(threw, 'startRestoreJob rejects non-.db paths');

  threw = false;
  try {
    dropbox.startRestoreJob({
      path: '/FloCafe Backups/flo.db',
      expectedSha256: 'not-a-sha',
      confirmation: DROPBOX_RESTORE_CONFIRMATION,
    });
  } catch (e) {
    threw = getDropboxErrorCode(e) === 'restore_validation_failed';
  }
  assertOrThrow(threw, 'startRestoreJob rejects malformed expectedSha256');

  // Disconnect clears all stale telemetry/quota/failure settings and succeeds even if remote revoke 500s.
  setSetting('dropbox_used_bytes', '5000');
  setSetting('dropbox_allocated_bytes', '10000');
  setSetting('dropbox_last_backup_at', '2026-01-01T00:00:00.000Z');
  setSetting('dropbox_last_backup_status', 'error');
  setSetting('dropbox_consecutive_failures', '5');
  client.revoke = async () => {
    const err = new Error('internal_error') as Error & { status: number };
    err.status = 500;
    throw err;
  };
  const disconnectedStatus = await dropbox.disconnect();
  assertEqualOrThrow(disconnectedStatus.connected, false, 'disconnect succeeds even on 500 revoke');
  assertEqualOrThrow(disconnectedStatus.used_bytes, null, 'disconnect clears used_bytes');
  assertEqualOrThrow(disconnectedStatus.allocated_bytes, null, 'disconnect clears allocated_bytes');
  assertEqualOrThrow(disconnectedStatus.last_backup_at, null, 'disconnect clears last_backup_at');
  assertEqualOrThrow(
    disconnectedStatus.last_backup_status,
    null,
    'disconnect clears last_backup_status',
  );
  assertEqualOrThrow(
    disconnectedStatus.consecutive_failures,
    0,
    'disconnect resets consecutive_failures',
  );
  client.revoke = revoke;

  // shouldRunDriveAutomatically checks saved trigger setting for change and quit too.
  setSetting('cloud_backup_automatic_on_change', 'false');
  setSetting('cloud_backup_automatic_on_quit', 'false');
  assertEqualOrThrow(
    shouldRunDriveAutomatically('change'),
    false,
    'Drive does not join change trigger without saved choice',
  );
  assertEqualOrThrow(
    shouldRunDriveAutomatically('quit'),
    false,
    'Drive does not join quit trigger without saved choice',
  );

  // Concurrent token refresh coalesces into a single /oauth2/token network call.
  const originalFetch = global.fetch;
  try {
    bindAccount(tokenDir, 0);
    let tokenCalls = 0;
    global.fetch = (async () => {
      tokenCalls += 1;
      await new Promise((r) => setTimeout(r, 30));
      return new Response(
        JSON.stringify({ access_token: 'fresh-access', expires_in: 3600, account_id: 'dbid:test' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;
    remote.clear();
    await Promise.all([dropbox.listRemoteBackupsPage(), dropbox.listRemoteBackupsPage()]);
    assertEqualOrThrow(tokenCalls, 1, 'concurrent refreshes coalesce into one token exchange');

    // HttpDropboxClient.uploadSession handles <= 1 chunk via upload() and ASCII-escapes Dropbox-API-Arg.
    setDropboxClientFactoryForTests(null);
    const endpoints: Array<{ url: string; rawArg: string | undefined; arg: any; bodyLen: number }> =
      [];
    global.fetch = (async (input: any, init: any) => {
      const url = String(input);
      const argHeader = init?.headers?.['Dropbox-API-Arg'];
      endpoints.push({
        url,
        rawArg: argHeader,
        arg: argHeader ? JSON.parse(argHeader) : null,
        bodyLen: init?.body ? Buffer.byteLength(init.body) : 0,
      });
      if (url.endsWith('/upload_session/start')) {
        return new Response(JSON.stringify({ session_id: 'sess-1' }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          '.tag': 'file',
          name: 'café.db',
          path_display: '/FloCafe Backups/café.db',
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    const tempFile = path.join(testDir, 'single-chunk.db');
    fs.writeFileSync(tempFile, Buffer.from('small-payload'));
    const authClient = await (dropbox as any).authorizedClient();
    await authClient.uploadSession(
      '/FloCafe Backups/café.db',
      tempFile,
      13,
      new AbortController().signal,
      () => {},
    );
    assertEqualOrThrow(
      endpoints.map((e) => path.posix.basename(e.url)).join(','),
      'upload',
      'single-chunk uploadSession completes cleanly via upload',
    );
    assertOrThrow(
      /^[\x00-\x7f]*$/.test(endpoints[0].rawArg || '') &&
        (endpoints[0].rawArg || '').includes('\\u00e9'),
      'Dropbox-API-Arg header escapes non-ASCII characters',
    );
    assertEqualOrThrow(endpoints[0].bodyLen, 13, 'single-chunk upload sends full payload');

    // Multi-chunk uploadSession (> 8 MiB) runs start -> finish with exact offsets.
    endpoints.length = 0;
    const multiSize = 8 * 1024 * 1024 + 5;
    const multiFile = path.join(testDir, 'multi-chunk.db');
    fs.writeFileSync(multiFile, Buffer.alloc(multiSize, 0x41));
    await authClient.uploadSession(
      '/FloCafe Backups/multi.db',
      multiFile,
      multiSize,
      new AbortController().signal,
      () => {},
    );
    assertEqualOrThrow(
      endpoints.map((e) => path.posix.basename(e.url)).join(','),
      'start,finish',
      'two-chunk uploadSession calls start then finish',
    );
    assertEqualOrThrow(endpoints[0].bodyLen, 8 * 1024 * 1024, 'first chunk is 8 MiB');
    assertEqualOrThrow(
      endpoints[1].arg.cursor.offset,
      8 * 1024 * 1024,
      'finish chunk uses exact previous offset',
    );
    assertEqualOrThrow(endpoints[1].bodyLen, 5, 'finish chunk carries final 5 bytes');

    // Three-chunk uploadSession (> 16 MiB) handles empty 200 OK body on append_v2.
    endpoints.length = 0;
    const threeChunkSize = 16 * 1024 * 1024 + 7;
    const threeChunkFile = path.join(testDir, 'three-chunk.db');
    fs.writeFileSync(threeChunkFile, Buffer.alloc(threeChunkSize, 0x42));
    const progressMarks: number[] = [];
    global.fetch = (async (input: any, init: any) => {
      const url = String(input);
      const argHeader = init?.headers?.['Dropbox-API-Arg'];
      endpoints.push({
        url,
        rawArg: argHeader,
        arg: argHeader ? JSON.parse(argHeader) : null,
        bodyLen: init?.body ? Buffer.byteLength(init.body) : 0,
      });
      if (url.endsWith('/upload_session/start')) {
        return new Response(JSON.stringify({ session_id: 'sess-3' }), { status: 200 });
      }
      if (url.endsWith('/upload_session/append_v2')) {
        return new Response(null, { status: 200 });
      }
      return new Response(
        JSON.stringify({
          '.tag': 'file',
          name: 'three-chunk.db',
          path_display: '/FloCafe Backups/three-chunk.db',
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    const threeChunkEntry = await authClient.uploadSession(
      '/FloCafe Backups/three-chunk.db',
      threeChunkFile,
      threeChunkSize,
      new AbortController().signal,
      (sent: number) => progressMarks.push(sent),
    );
    assertEqualOrThrow(
      endpoints.map((e) => path.posix.basename(e.url)).join(','),
      'start,append_v2,finish',
      'three-chunk uploadSession calls start, append_v2, then finish',
    );
    assertEqualOrThrow(
      endpoints[1].arg.cursor.offset,
      8 * 1024 * 1024,
      'append_v2 uses 8 MiB offset',
    );
    assertEqualOrThrow(endpoints[1].bodyLen, 8 * 1024 * 1024, 'append_v2 sends 8 MiB chunk');
    assertEqualOrThrow(
      endpoints[2].arg.cursor.offset,
      16 * 1024 * 1024,
      'finish chunk uses 16 MiB offset',
    );
    assertEqualOrThrow(endpoints[2].bodyLen, 7, 'finish chunk carries final 7 bytes');
    assertEqualOrThrow(
      progressMarks.join(','),
      `${8 * 1024 * 1024},${16 * 1024 * 1024},${threeChunkSize}`,
      'three-chunk upload reports monotonic progress',
    );
    assertEqualOrThrow(
      threeChunkEntry.path_display,
      '/FloCafe Backups/three-chunk.db',
      'three-chunk upload returns finished DropboxEntry',
    );

    // Null JSON body from upload_session/start fails with typed upload_failed, not TypeError.
    global.fetch = (async () => new Response('null', { status: 200 })) as typeof fetch;
    const nullStartCode = await authClient
      .uploadSession(
        '/FloCafe Backups/null-start.db',
        multiFile,
        multiSize,
        new AbortController().signal,
        () => {},
      )
      .then(
        () => null,
        (error: unknown) => getDropboxErrorCode(error),
      );
    assertEqualOrThrow(
      nullStartCode,
      'upload_failed',
      'null JSON body on upload_session/start throws upload_failed',
    );

    // HttpDropboxClient.revoke succeeds on empty 200 OK body without spurious disconnect warnings.
    bindAccount(tokenDir);
    let revokeUrl = '';
    global.fetch = (async (input: any) => {
      revokeUrl = String(input);
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    const originalWarn = console.warn;
    const warnings: unknown[][] = [];
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };
    try {
      const revokedStatus = await dropbox.disconnect();
      assertEqualOrThrow(
        revokedStatus.connected,
        false,
        'disconnect succeeds with empty revoke body',
      );
      assertEqualOrThrow(
        revokeUrl,
        'https://api.dropboxapi.com/2/auth/token/revoke',
        'disconnect calls Dropbox auth/token/revoke endpoint',
      );
      assertEqualOrThrow(
        warnings.length,
        0,
        'empty 200 OK revoke response logs no remote revocation warning',
      );
    } finally {
      console.warn = originalWarn;
    }

    fs.rmSync(tempFile, { force: true });
    fs.rmSync(multiFile, { force: true });
    fs.rmSync(threeChunkFile, { force: true });
    setDropboxClientFactoryForTests(() => client);

    // basic_text safeStorage backend is rejected by authorizedClient callers without touching safeStorage or Dropbox.
    const originalBackend = mockSafeStorage.getSelectedStorageBackend;
    const originalDecrypt = mockSafeStorage.decryptString;
    const originalEncrypt = mockSafeStorage.encryptString;
    bindAccount(tokenDir, 0);
    let decryptCalls = 0;
    let encryptCalls = 0;
    let basicTextFetchCalls = 0;
    const callsBeforeBasicText = clientCalls;
    mockSafeStorage.getSelectedStorageBackend = () => 'basic_text';
    mockSafeStorage.decryptString = (value: Buffer) => {
      decryptCalls += 1;
      return originalDecrypt(value);
    };
    mockSafeStorage.encryptString = (value: string) => {
      encryptCalls += 1;
      return originalEncrypt(value);
    };
    global.fetch = (async () => {
      basicTextFetchCalls += 1;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    try {
      assertEqualOrThrow(
        dropbox.getStatus().auth_state,
        'storage_unavailable',
        'basic_text backend reports storage_unavailable',
      );
      const basicTextListCode = await dropbox.listRemoteBackupsPage().then(
        () => null,
        (error: unknown) => getDropboxErrorCode(error),
      );
      assertEqualOrThrow(
        basicTextListCode,
        'secure_storage_unavailable',
        'listRemoteBackupsPage rejects basic_text safeStorage',
      );
      const basicTextDeleteCode = await dropbox
        .deleteRemoteBackup('/FloCafe Backups/flo-manual.db')
        .then(
          () => null,
          (error: unknown) => getDropboxErrorCode(error),
        );
      assertEqualOrThrow(
        basicTextDeleteCode,
        'secure_storage_unavailable',
        'deleteRemoteBackup rejects basic_text safeStorage',
      );
      assertEqualOrThrow(decryptCalls, 0, 'basic_text never calls safeStorage.decryptString');
      assertEqualOrThrow(encryptCalls, 0, 'basic_text never calls safeStorage.encryptString');
      assertEqualOrThrow(basicTextFetchCalls, 0, 'basic_text never calls token refresh fetch');
      assertEqualOrThrow(
        clientCalls,
        callsBeforeBasicText,
        'basic_text never invokes Dropbox client',
      );
      const disconnectedUnderBasicText = await dropbox.disconnect();
      assertEqualOrThrow(
        disconnectedUnderBasicText.connected,
        false,
        'disconnect still clears local state under basic_text',
      );
      assertEqualOrThrow(
        fs.existsSync(path.join(tokenDir, 'tokens.enc')),
        false,
        'disconnect deletes tokens.enc under basic_text',
      );
      assertEqualOrThrow(decryptCalls, 0, 'disconnect under basic_text does not decrypt tokens');
    } finally {
      mockSafeStorage.getSelectedStorageBackend = originalBackend;
      mockSafeStorage.decryptString = originalDecrypt;
      mockSafeStorage.encryptString = originalEncrypt;
    }

    // Concurrent listRemoteBackupsPage and deleteRemoteBackup are rejected with conflict while disconnect is active.
    bindAccount(tokenDir);
    let revokeStarted!: () => void;
    let releaseRevoke!: () => void;
    const revokePending = new Promise<void>((resolve) => {
      revokeStarted = resolve;
    });
    const revokeGate = new Promise<void>((resolve) => {
      releaseRevoke = resolve;
    });
    client.revoke = async () => {
      revokeStarted();
      await revokeGate;
    };
    try {
      const disconnectPromise = dropbox.disconnect();
      await revokePending;
      const callsWhileDisconnecting = clientCalls;
      const concurrentListCode = await dropbox.listRemoteBackupsPage().then(
        () => null,
        (error: unknown) => getDropboxErrorCode(error),
      );
      const concurrentDeleteCode = await dropbox
        .deleteRemoteBackup('/FloCafe Backups/flo-manual.db')
        .then(
          () => null,
          (error: unknown) => getDropboxErrorCode(error),
        );
      assertEqualOrThrow(
        concurrentListCode,
        'conflict',
        'listRemoteBackupsPage rejects with conflict while disconnecting',
      );
      assertEqualOrThrow(
        concurrentDeleteCode,
        'conflict',
        'deleteRemoteBackup rejects with conflict while disconnecting',
      );
      assertEqualOrThrow(
        clientCalls,
        callsWhileDisconnecting,
        'concurrent operations during disconnect make no Dropbox client calls',
      );
      releaseRevoke();
      assertEqualOrThrow((await disconnectPromise).connected, false, 'disconnect finishes cleanly');
    } finally {
      client.revoke = revoke;
    }
  } finally {
    global.fetch = originalFetch;
    client.upload = upload;
  }

  const dueNow = (dropbox as any).scheduleDue({
    timezone: 'Invalid/Zone_Name',
    cloud_backup_schedule_type: 'daily',
    cloud_backup_daily_time: '00:00',
    dropbox_last_backup_at: new Date().toISOString(),
  });
  assertEqualOrThrow(
    dueNow,
    false,
    'invalid timezone falls back to UTC and respects daily cooldown for recent backup',
  );
  const dueOverdue = (dropbox as any).scheduleDue({
    timezone: 'Invalid/Zone_Name',
    cloud_backup_schedule_type: 'daily',
    cloud_backup_daily_time: '00:00',
    dropbox_last_backup_at: new Date(Date.now() - 25 * 60 * 60_000).toISOString(),
  });
  assertEqualOrThrow(
    dueOverdue,
    true,
    'invalid timezone falls back to UTC and marks backup older than 24h due',
  );

  // Detached refresh failure after disconnect must not write stale reauth_required.
  const prevFetch = global.fetch;
  try {
    bindAccount(tokenDir, 0);
    let releaseRefresh!: () => void;
    const refreshPending = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    global.fetch = (async () => {
      await refreshPending;
      return new Response('{"error":"invalid_grant"}', { status: 400 });
    }) as typeof fetch;
    const callerAbort = new AbortController();
    const listPromise = dropbox.listRemoteBackupsPage({}, callerAbort.signal);
    await new Promise((r) => setTimeout(r, 10));
    callerAbort.abort();
    const abortedCode = await listPromise.then(
      () => null,
      (error: unknown) => getDropboxErrorCode(error),
    );
    assertEqualOrThrow(abortedCode, 'cancelled', 'aborted caller detaches from refresh');
    const disconnectAbort = new AbortController();
    disconnectAbort.abort();
    await dropbox.disconnect(disconnectAbort.signal);
    releaseRefresh();
    await new Promise((r) => setTimeout(r, 20));
    assertEqualOrThrow(
      dropbox.getStatus().last_error,
      null,
      'detached refresh failure does not write stale reauth_required after disconnect',
    );
    assertEqualOrThrow(
      dropbox.getStatus().auth_state,
      'disconnected',
      'disconnected state stays disconnected after detached refresh fails',
    );

    // OAuth loopback callback flushes its 200 HTML response cleanly without resetting the socket.
    let callbackStatus = 0;
    let callbackBody = '';
    let callbackDone: Promise<void> = Promise.resolve();
    const prevOpenExternal = openExternal;
    try {
      openExternal = async (authUrl: string) => {
        const state = new URL(authUrl).searchParams.get('state') || '';
        callbackDone = (async () => {
          const callbackUrl = `http://127.0.0.1:${callbackPort}/oauth2callback?code=auth-code&state=${encodeURIComponent(state)}`;
          const response = await prevFetch(callbackUrl);
          callbackStatus = response.status;
          callbackBody = await response.text();
        })();
        await callbackDone;
      };
      global.fetch = (async () =>
        new Response(
          JSON.stringify({
            access_token: 'connected-access',
            refresh_token: 'connected-refresh',
            expires_in: 3600,
            account_id: 'dbid:test',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch;
      const connectedStatus = await dropbox.connect(undefined, true);
      await callbackDone;
      assertEqualOrThrow(connectedStatus.connected, true, 'OAuth loopback connect succeeds');
      assertEqualOrThrow(callbackStatus, 200, 'OAuth callback returns HTTP 200');
      assertOrThrow(
        callbackBody.includes('Dropbox connected'),
        'OAuth callback HTML response flushes intact to the browser',
      );
      await dropbox.disconnect();

      // Aborting connect while server.listen is pending must not open external URL or leak the callback port.
      let openedAfterAbort = false;
      openExternal = async () => {
        openedAfterAbort = true;
      };
      const connectAbort = new AbortController();
      const abortedConnect = dropbox.connect(connectAbort.signal, true).then(
        () => null,
        (error: unknown) => getDropboxErrorCode(error),
      );
      connectAbort.abort();
      assertEqualOrThrow(
        await abortedConnect,
        'cancelled',
        'aborting pending loopback connect rejects with cancelled',
      );
      await new Promise((r) => setTimeout(r, 20));
      assertEqualOrThrow(
        openedAfterAbort,
        false,
        'aborted loopback connect does not invoke openExternal',
      );

      // Verify the callback port is still free after the aborted connect.
      let rebindStatus = 0;
      let rebindDone: Promise<void> = Promise.resolve();
      openExternal = async () => {
        rebindDone = (async () => {
          const response = await prevFetch(
            `http://127.0.0.1:${callbackPort}/oauth2callback?code=x&state=bad`,
          );
          rebindStatus = response.status;
          await response.text();
        })();
        await rebindDone;
      };
      const badStateCode = await dropbox.connect(undefined, true).then(
        () => null,
        (error: unknown) => getDropboxErrorCode(error),
      );
      await rebindDone;
      assertEqualOrThrow(
        badStateCode,
        'reauth_required',
        'subsequent connect binds the callback port cleanly after aborted connect',
      );
      assertEqualOrThrow(rebindStatus, 200, 'error callback also flushes HTTP 200 cleanly');
    } finally {
      openExternal = prevOpenExternal;
    }
  } finally {
    global.fetch = prevFetch;
  }
}

async function codeRabbitRegressionCases(tokenDir: string): Promise<void> {
  // 1. Retention counts only validated backup pairs: a newer mismatched manifest must not displace an older valid automatic backup.
  bindAccount(tokenDir);
  dropbox.updatePreferences({ enabled: true, retention_count: 1 });
  remote.clear();
  const validOldDb = '/FloCafe Backups/flo-automatic-2026-01-01T00-00-00-000Z-valid-old.db';
  const validOldManifest = `${validOldDb}.manifest.json`;
  const invalidNewDb = '/FloCafe Backups/flo-automatic-2099-01-01T00-00-00-000Z-invalid-new.db';
  const invalidNewManifest = `${invalidNewDb}.manifest.json`;
  remote.set(validOldDb, Buffer.from('old-valid-db'));
  remote.set(
    validOldManifest,
    Buffer.from(
      JSON.stringify({
        version: 1,
        kind: 'automatic',
        database_path: validOldDb,
        created_at: '2026-01-01T00:00:00.000Z',
        bytes: 12,
        sha256: 'a'.repeat(64),
        schema_version: 1,
        app_version: '3.14.12',
      }),
    ),
  );
  remote.set(invalidNewDb, Buffer.from('corrupt-or-mismatched'));
  remote.set(
    invalidNewManifest,
    Buffer.from(
      JSON.stringify({
        version: 1,
        kind: 'automatic',
        database_path: '/FloCafe Backups/flo-automatic-other-file.db',
        created_at: '2099-01-01T00:00:00.000Z',
        bytes: 21,
        sha256: 'b'.repeat(64),
        schema_version: 1,
        app_version: '3.14.12',
      }),
    ),
  );
  await (dropbox as any).applyRetention(client, new AbortController().signal);
  assertOrThrow(
    remote.has(validOldDb) && remote.has(validOldManifest),
    'mismatched newer manifest does not displace the only valid automatic backup',
  );

  // When a second valid automatic pair exists, retention prunes the older valid pair.
  const validNewDb = '/FloCafe Backups/flo-automatic-2026-06-01T00-00-00-000Z-valid-new.db';
  const validNewManifest = `${validNewDb}.manifest.json`;
  remote.set(validNewDb, Buffer.from('new-valid-db'));
  remote.set(
    validNewManifest,
    Buffer.from(
      JSON.stringify({
        version: 1,
        kind: 'automatic',
        database_path: validNewDb,
        created_at: '2026-06-01T00:00:00.000Z',
        bytes: 12,
        sha256: 'c'.repeat(64),
        schema_version: 1,
        app_version: '3.14.12',
      }),
    ),
  );
  await (dropbox as any).applyRetention(client, new AbortController().signal);
  assertEqualOrThrow(
    remote.has(validOldDb),
    false,
    'older valid automatic backup is pruned once two valid pairs exist',
  );
  assertOrThrow(
    remote.has(validNewDb) && remote.has(validNewManifest),
    'newer valid automatic backup is retained',
  );

  // 2. Restore succeeds with stale reauth_required when the bound refresh token still works,
  // and refreshing clears the stale error code.
  const prevFetch = global.fetch;
  try {
    remote.clear();
    bindAccount(tokenDir);
    dropbox.startBackupJob('manual');
    assertEqualOrThrow((await waitForTerminalJob()).state, 'succeeded', 'seed backup for restore');
    const [backup] = (await dropbox.listRemoteBackupsPage()).backups;
    assertOrThrow(Boolean(backup), 'seeded backup listed');

    bindAccount(tokenDir, 0);
    setSetting('dropbox_last_error_code', 'reauth_required');
    assertEqualOrThrow(
      dropbox.getStatus().auth_state,
      'reauth_required',
      'stale error shows reauth_required before refresh',
    );
    global.fetch = (async () =>
      new Response(
        JSON.stringify({
          access_token: 'refreshed-access',
          expires_in: 3600,
          account_id: 'dbid:test',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;
    // Listing refreshes and clears stale reauth_required.
    const listedAfterRefresh = await dropbox.listRemoteBackupsPage();
    assertEqualOrThrow(listedAfterRefresh.backups.length, 1, 'refresh lists backups');
    assertEqualOrThrow(
      dropbox.getStatus().connected,
      true,
      'successful refresh clears stale reauth_required',
    );

    // Even when stale reauth_required is still stored, startRestoreJob permits refreshable restore.
    bindAccount(tokenDir, 0);
    setSetting('dropbox_last_error_code', 'reauth_required');
    dropbox.startRestoreJob({
      path: backup.id,
      expectedSha256: backup.sha256,
      confirmation: DROPBOX_RESTORE_CONFIRMATION,
    });
    assertEqualOrThrow(
      (await waitForTerminalJob()).state,
      'succeeded',
      'restore succeeds when stale reauth_required refreshes cleanly',
    );

    // An unbound account still refuses restore with not_connected.
    let unboundCode = '';
    try {
      dropbox.startRestoreJob({
        path: backup.id,
        expectedSha256: backup.sha256,
        confirmation: DROPBOX_RESTORE_CONFIRMATION,
      });
    } catch (e) {
      unboundCode = getDropboxErrorCode(e);
    }
    assertEqualOrThrow(unboundCode, 'not_connected', 'unbound account still refuses restore');
  } finally {
    global.fetch = prevFetch;
  }

  // 3. Failed post-restore cleanup persists across restarts, blocks credential use until retried,
  // and automatically recovers without locking out Dropbox once the filesystem error clears.
  const tokenFile = path.join(tokenDir, 'tokens.enc');
  const markerFile = path.join(tokenDir, 'restore-cleanup-pending');
  bindAccount(tokenDir);
  await dropbox.prepareForDatabaseRestore();
  // Replace tokens.enc with a directory so real fs.unlinkSync fails natively (EISDIR/EPERM).
  fs.unlinkSync(tokenFile);
  fs.mkdirSync(tokenFile);
  try {
    const failedCleanup = dropbox.completeDatabaseRestore();
    assertEqualOrThrow(
      failedCleanup.cleanupPending,
      true,
      'failed token deletion reports cleanupPending: true',
    );
    assertOrThrow(fs.existsSync(markerFile), 'failed cleanup writes durable pending marker');
    assertEqualOrThrow(
      dropbox.getStatus().connected,
      false,
      'connected stays false while cleanup is pending',
    );
    const blockedListCode = await dropbox.listRemoteBackupsPage().then(
      () => null,
      (error: unknown) => getDropboxErrorCode(error),
    );
    assertEqualOrThrow(
      blockedListCode,
      'conflict',
      'authorizedClient refuses credential use while post-restore cleanup is pending',
    );

    // Simulate restart (clear in-memory flag while marker + directory lock + binding remain).
    (dropbox as any).restoreCleanupPending = false;
    setSetting('dropbox_account_id', 'dbid:test');
    const stillBlockedAfterRestart = await dropbox.listRemoteBackupsPage().then(
      () => null,
      (error: unknown) => getDropboxErrorCode(error),
    );
    assertEqualOrThrow(
      stillBlockedAfterRestart,
      'conflict',
      'persisted marker keeps stale credentials blocked after restart while unlink still fails',
    );

    // Once the filesystem block clears and a stale token file remains, retry completes cleanup.
    fs.rmdirSync(tokenFile);
    bindAccount(tokenDir);
    dropbox.start();
    await dropbox.stop();
    assertEqualOrThrow(fs.existsSync(tokenFile), false, 'retry deletes stale tokens.enc');
    assertEqualOrThrow(fs.existsSync(markerFile), false, 'retry removes pending cleanup marker');
    assertEqualOrThrow(
      getDatabase().prepare("SELECT value FROM settings WHERE key = 'dropbox_account_id'").get(),
      undefined,
      'retry clears restored dropbox_account_id binding',
    );
    // Dropbox is unlocked (disconnect succeeds rather than rejecting with conflict).
    const postRecovery = await dropbox.disconnect();
    assertEqualOrThrow(
      postRecovery.connected,
      false,
      'Dropbox is no longer locked out once pending cleanup succeeds',
    );
  } finally {
    fs.rmSync(tokenFile, { recursive: true, force: true });
    fs.rmSync(markerFile, { force: true });
  }
}

async function main() {
  console.log('FloCafe Dropbox backup tests');
  // A promise that never settles must not let the process exit green.
  process.exitCode = 1;
  callbackPort = await remapListenPort(DROPBOX_REDIRECT_PORT);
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
  await hardeningCases(tokenDir);
  await codeRabbitRegressionCases(tokenDir);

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
