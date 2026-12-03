import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import Database from 'better-sqlite3';

const Module = require('module');
const originalLoad = Module._load;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-restore-managed-'));

const ipcHandlers = new Map<string, Function>();
const messageBoxCalls: Array<Record<string, unknown>> = [];
const mainFrame = { frameToken: 'frame-main', detached: false };
const mainWin = { isDestroyed: () => false };

Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' },
      BrowserWindow: {
        fromWebContents: (sender: any) => sender?.ownerWindow ?? null,
      },
      ipcMain: {
        on: () => {},
        handle: (channel: string, handler: Function) => {
          ipcHandlers.set(channel, handler);
        },
        removeHandler: (channel: string) => {
          ipcHandlers.delete(channel);
        },
      },
      dialog: {
        showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
        showSaveDialog: async () => ({ canceled: true, filePath: '' }),
        showMessageBox: async (options: Record<string, unknown>) => {
          messageBoxCalls.push(options);
          return { response: 0 };
        },
      },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value),
        decryptString: (value: Buffer) => value.toString(),
      },
      shell: { openExternal: () => Promise.resolve() },
    };
  }
  return originalLoad.apply(this, arguments as any);
};

const { closeDatabase, createBackup, getCurrentSchemaVersion, initDatabase, isManagedBackupFile } =
  require('../main/db') as typeof import('../main/db');
const { registerIpcHandlers } = require('../main/ipc') as typeof import('../main/ipc');
const { setMasterPin } =
  require('../main/services/master-pin') as typeof import('../main/services/master-pin');

async function run(): Promise<void> {
  setMasterPin('1234');
  delete process.env.GOOGLE_DRIVE_CLIENT_ID;
  delete process.env.GOOGLE_DRIVE_CLIENT_SECRET;
  const backupDir = path.join(testDir, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });

  const managed = path.join(backupDir, 'flo-backup-2026-08-15T00-00-00-000Z-abc123.db');
  fs.writeFileSync(managed, 'sqlite-bytes');
  assert.equal(isManagedBackupFile(managed), true, 'managed backup file is accepted');

  const outside = path.join(testDir, 'outside.db');
  fs.writeFileSync(outside, 'sqlite-bytes');
  assert.equal(isManagedBackupFile(outside), false, 'file outside backups/ is rejected');

  const wrongName = path.join(backupDir, 'evil.db');
  fs.writeFileSync(wrongName, 'sqlite-bytes');
  assert.equal(
    isManagedBackupFile(wrongName),
    false,
    'non-backup-named file inside backups/ is rejected',
  );

  if (process.platform !== 'win32') {
    const link = path.join(backupDir, 'flo-backup-link.db');
    fs.symlinkSync(outside, link);
    assert.equal(isManagedBackupFile(link), false, 'symlink escaping backups/ is rejected');
  }

  assert.equal(
    isManagedBackupFile(path.join(backupDir, 'flo-backup-missing.db')),
    false,
    'missing file is rejected',
  );
  assert.equal(isManagedBackupFile(''), false, 'empty path is rejected');
  assert.equal(isManagedBackupFile(123 as unknown as string), false, 'non-string path is rejected');

  // Verify IPC 'restore-backup' handler enforces the boundary on renderer-preset paths
  registerIpcHandlers(undefined, () => mainWin as any);
  const restoreHandler = ipcHandlers.get('restore-backup');
  assert.ok(restoreHandler, 'restore-backup IPC handler registered');
  // 'restore-backup' is origin-checked, so these boundary cases are driven as the
  // trusted localhost renderer the real caller is.
  const trustedSender = {
    sender: {
      ownerWindow: mainWin,
      mainFrame,
      getURL: () => 'http://localhost:3001/',
    },
    senderFrame: mainFrame,
  };

  // Attempt to restore unmanaged external database path
  const unmanagedResult = await restoreHandler(trustedSender, '1234', outside);
  assert.deepEqual(
    unmanagedResult,
    {
      success: false,
      error: 'Restore source must be a Comida a la Vista-managed backup file',
    },
    'IPC rejects unmanaged external database path',
  );

  // Attempt to restore file with invalid name inside backup dir
  const invalidNameResult = await restoreHandler(trustedSender, '1234', wrongName);
  assert.deepEqual(
    invalidNameResult,
    {
      success: false,
      error: 'Restore source must be a Comida a la Vista-managed backup file',
    },
    'IPC rejects unmanaged filename inside backups directory',
  );

  // Attempt to restore symlink escaping backup dir
  if (process.platform !== 'win32') {
    const symlinkResult = await restoreHandler(
      trustedSender,
      '1234',
      path.join(backupDir, 'flo-backup-link.db'),
    );
    assert.deepEqual(
      symlinkResult,
      {
        success: false,
        error: 'Restore source must be a Comida a la Vista-managed backup file',
      },
      'IPC rejects symlink escaping backups directory',
    );
  }

  // Attempt to restore missing file
  const missingResult = await restoreHandler(
    trustedSender,
    '1234',
    path.join(backupDir, 'flo-backup-missing.db'),
  );
  assert.deepEqual(
    missingResult,
    {
      success: false,
      error: 'Backup file no longer exists',
    },
    'IPC rejects missing preset file',
  );

  // Attempt to restore managed file (passes boundary check and reaches schema validation)
  const managedResult = await restoreHandler(trustedSender, '1234', managed);
  assert.deepEqual(
    managedResult,
    {
      success: false,
      error:
        'Invalid backup file: missing schema version metadata. This backup may have been created with an older version of FloDesktop.',
    },
    'IPC allows managed backup path past the boundary to schema inspection',
  );

  initDatabase();
  const validManaged = path.join(backupDir, 'flo-backup-2026-08-15T00-00-00-000Z-valid123.db');
  await createBackup(validManaged);

  const cleanUnconfiguredRestore = await restoreHandler(trustedSender, '1234', validManaged);
  assert.equal(
    cleanUnconfiguredRestore.success,
    true,
    'unconfigured Drive still permits a clean local restore',
  );
  assert.equal(
    cleanUnconfiguredRestore.message,
    'Database restored successfully',
    'same-version IPC restore reports authoritative restore message',
  );

  const olderManaged = path.join(backupDir, 'flo-backup-2026-08-15T00-00-00-000Z-older123.db');
  fs.copyFileSync(validManaged, olderManaged);
  const olderVersion = getCurrentSchemaVersion() - 1;
  {
    const olderDb = new Database(olderManaged);
    olderDb
      .prepare("UPDATE _flo_meta SET value = ? WHERE key = 'schema_version'")
      .run(String(olderVersion));
    olderDb.pragma(`user_version = ${olderVersion}`);
    olderDb.close();
  }
  messageBoxCalls.length = 0;
  const olderRestore = await restoreHandler(trustedSender, '1234', olderManaged);
  assert.equal(olderRestore.success, true, 'older-schema IPC restore succeeds');
  assert.equal(olderRestore.mode, 'direct', 'older-schema IPC restore uses direct mode');
  assert.equal(
    olderRestore.message,
    'Database restored successfully',
    'older-schema IPC restore returns authoritative restore message instead of stale data-only copy',
  );
  assert.equal(messageBoxCalls.length, 1, 'older-schema IPC restore shows schema mismatch dialog');
  assert.doesNotMatch(
    String(messageBoxCalls[0].detail ?? ''),
    /data only/i,
    'schema mismatch dialog does not claim data-only restore',
  );
  assert.match(
    String(messageBoxCalls[0].detail ?? ''),
    /migrate/i,
    'schema mismatch dialog explains forward schema migration',
  );

  const legacyManaged = path.join(backupDir, 'flo-backup-2026-08-15T00-00-00-000Z-legacy123.db');
  fs.copyFileSync(validManaged, legacyManaged);
  {
    const legacyDb = new Database(legacyManaged);
    legacyDb.exec('DROP TABLE _flo_meta');
    legacyDb.pragma(`user_version = ${olderVersion}`);
    legacyDb.close();
  }
  messageBoxCalls.length = 0;
  const legacyRestore = await restoreHandler(trustedSender, '1234', legacyManaged);
  assert.equal(legacyRestore.success, true, 'IPC restores an older backup without Flo metadata');
  assert.equal(
    messageBoxCalls.length,
    1,
    'IPC confirms the detected older version before migration',
  );

  const zeroMetaManaged = path.join(backupDir, 'flo-backup-2026-08-15T00-00-00-000Z-zero123.db');
  fs.copyFileSync(validManaged, zeroMetaManaged);
  {
    const zeroMetaDb = new Database(zeroMetaManaged);
    zeroMetaDb.prepare("UPDATE _flo_meta SET value = '0' WHERE key = 'schema_version'").run();
    zeroMetaDb.close();
  }
  messageBoxCalls.length = 0;
  const zeroMetaRestore = await restoreHandler(trustedSender, '1234', zeroMetaManaged);
  assert.deepEqual(
    zeroMetaRestore,
    {
      success: false,
      error:
        'Invalid backup file: missing schema version metadata. This backup may have been created with an older version of FloDesktop.',
    },
    'IPC rejects zero metadata schema_version at preflight',
  );
  assert.equal(
    messageBoxCalls.length,
    0,
    'IPC does not show a schema migration confirmation dialog for zero metadata schema_version',
  );

  const restoreIntentPath = path.join(testDir, 'google-drive-restore.pending');
  const tokenPath = path.join(testDir, 'google-drive-token.enc');
  fs.writeFileSync(
    restoreIntentPath,
    JSON.stringify({ phase: 'prepared', database_account_subject: null }),
    { mode: 0o600 },
  );
  fs.writeFileSync(tokenPath, 'unreadable-token', { mode: 0o600 });
  const ambiguousRestore = await restoreHandler(trustedSender, '1234', validManaged);
  assert.deepEqual(
    ambiguousRestore,
    { success: false, error: 'conflict' },
    'ambiguous restore state blocks an unconfigured local restore',
  );
  assert.equal(fs.existsSync(restoreIntentPath), true, 'ambiguous restore state remains protected');

  console.log('✅ Restore managed-path boundary and IPC tests passed');
}

run()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    Module._load = originalLoad;
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  });
