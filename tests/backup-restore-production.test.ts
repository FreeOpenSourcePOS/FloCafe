import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import Database from 'better-sqlite3';

const nativeFs = require('node:fs') as typeof import('node:fs');

const Module = require('module');
const originalLoad = Module._load;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-production-restore-'));

let safeStorageAvailable = false;

Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: {
        isPackaged: true,
        getPath: () => testDir,
        getVersion: () => 'test',
      },
      safeStorage: {
        isEncryptionAvailable: () => safeStorageAvailable,
        encryptString: (value: string) =>
          Buffer.from('enc:' + Buffer.from(value, 'utf8').toString('base64')),
        decryptString: (value: Buffer) => {
          const text = value.toString();
          if (!text.startsWith('enc:')) throw new Error('not decryptable');
          return Buffer.from(text.slice(4), 'base64').toString('utf8');
        },
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};

const {
  autoRepairSchemaDrift,
  getSchemaVersionFromBackup,
  closeDatabase,
  createBackup,
  beginDatabaseReplacementJournal,
  abortDatabaseReplacementJournal,
  getCurrentSchemaVersion,
  getDatabase,
  getDbPath,
  initDatabase,
  listBackups,
  restoreBackup,
  validateInventoryLedgerDatabase,
  buildIdealSchemaDb,
} = require('../main/db') as typeof import('../main/db');
const { adjustProductStock } =
  require('../main/services/inventory') as typeof import('../main/services/inventory');
const { clearJWTSecretCache, getJWTSecret, JWT_SECRET_SAFE_STORAGE_MARKER } =
  require('../main/security/jwt-secret') as typeof import('../main/security/jwt-secret');

function assertNoRestoreAttachment(): void {
  const attached = getDatabase().prepare('PRAGMA database_list').all() as { name: string }[];
  assert.equal(
    attached.some((entry) => entry.name === '_restore_src'),
    false,
    'restore source is detached',
  );
}

function seedLinkedData(): void {
  const db = getDatabase();
  db.prepare('INSERT INTO categories (id, name) VALUES (?, ?)').run(
    'restore-category',
    'Restore Category',
  );
  db.prepare('INSERT INTO products (id, category_id, name, price) VALUES (?, ?, ?, ?)').run(
    'restore-product',
    'restore-category',
    'Restore Product',
    12.5,
  );
  db.prepare(`
    INSERT INTO orders (order_number, type, status, subtotal, total, created_at, updated_at)
    VALUES (?, 'takeaway', 'pending', ?, ?, datetime('now'), datetime('now'))
  `).run('RESTORE-001', 12.5, 12.5);
  const order = db.prepare('SELECT id FROM orders WHERE order_number = ?').get('RESTORE-001') as {
    id: number;
  };
  db.prepare(`
    INSERT INTO order_items
      (order_id, product_id, product_name, unit_price, quantity, subtotal, total, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, 1, ?, ?, 'pending', datetime('now'), datetime('now'))
  `).run(order.id, 'restore-product', 'Restore Product', 12.5, 12.5, 12.5);
}

function clearLinkedData(): void {
  const db = getDatabase();
  db.exec(
    'DELETE FROM order_items; DELETE FROM bills; DELETE FROM orders; DELETE FROM inventory_movements; DELETE FROM products; DELETE FROM categories;',
  );
}

function copyAndStamp(sourcePath: string, destinationPath: string, schemaVersion: number): void {
  fs.copyFileSync(sourcePath, destinationPath);
  const backupDb = new Database(destinationPath);
  backupDb.pragma('foreign_keys = OFF');
  backupDb
    .prepare("UPDATE _flo_meta SET value = ? WHERE key = 'schema_version'")
    .run(String(schemaVersion));
  backupDb.pragma(`user_version = ${schemaVersion}`);
  backupDb.close();
}

async function run() {
  console.log('Testing production database restore safety...');
  initDatabase();

  try {
    seedLinkedData();
    const db = getDatabase();
    db.prepare(`INSERT INTO kitchen_stations (id, name, category_ids, is_active, created_at, updated_at)
      VALUES ('restore-station-current', 'Current Station', '[]', 1, datetime('now'), datetime('now'))`).run();
    db.prepare(`INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
      VALUES ('restore-station-chef', 'Station Chef', 'restore-station-chef@flo.local', 'test-hash', 'chef', 1, datetime('now'), datetime('now'))`).run();
    db.prepare(
      "INSERT INTO station_users (user_id, station_id, created_at) VALUES (?, ?, datetime('now'))",
    ).run('restore-station-chef', 'restore-station-current');
    db.prepare(`
      INSERT INTO settings (key, value, updated_at) VALUES ('kds_enabled', 'false', datetime('now'))
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run();
    for (const [key, value] of [
      ['jwt_secret', 'current-jwt'],
      ['cloud_api_key', 'current-cloud-key'],
      ['cloud_device_secret', 'current-device-secret'],
      ['cloud_pos_hash', 'current-pos-hash'],
      ['telemetry_enabled', 'false'],
      ['diagnostics_consent', 'false'],
    ]) {
      db.prepare(`
        INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
      `).run(key, value);
    }
    const currentVersion = getCurrentSchemaVersion();
    const { path: sameSchemaBackup } = await createBackup();

    for (const missing of ['table', 'row'] as const) {
      const legacyPath = path.join(testDir, `same-schema-without-meta-${missing}.db`);
      fs.copyFileSync(sameSchemaBackup, legacyPath);
      const legacyDb = new Database(legacyPath);
      if (missing === 'table') legacyDb.exec('DROP TABLE _flo_meta');
      else legacyDb.prepare("DELETE FROM _flo_meta WHERE key = 'schema_version'").run();
      legacyDb.close();
      const originalBytes = fs.readFileSync(legacyPath);
      assert.equal(
        getSchemaVersionFromBackup(legacyPath),
        currentVersion,
        'SQLite user_version identifies a backup without a metadata stamp',
      );
      const restoredLegacy = restoreBackup(legacyPath, true);
      assert.equal(
        restoredLegacy.success,
        true,
        `same-version backup without metadata ${missing} restores`,
      );
      assert.ok(
        getDatabase().prepare("SELECT id FROM products WHERE id = 'restore-product'").get(),
        'restored business data survives',
      );
      assert.deepEqual(
        fs.readFileSync(legacyPath),
        originalBytes,
        'the selected backup is not modified',
      );
    }

    const malformedMetadata = path.join(testDir, 'malformed-schema-metadata.db');
    fs.copyFileSync(sameSchemaBackup, malformedMetadata);
    {
      const malformedDb = new Database(malformedMetadata);
      malformedDb
        .prepare("UPDATE _flo_meta SET value = ? WHERE key = 'schema_version'")
        .run(`${currentVersion}invalid`);
      malformedDb.close();
    }
    assert.equal(
      getSchemaVersionFromBackup(malformedMetadata),
      null,
      'malformed metadata is not replaced by the SQLite version',
    );
    assert.equal(
      restoreBackup(malformedMetadata, true).success,
      false,
      'malformed metadata cannot be restored',
    );

    const zeroMetadata = path.join(testDir, 'zero-schema-metadata.db');
    fs.copyFileSync(sameSchemaBackup, zeroMetadata);
    {
      const zeroDb = new Database(zeroMetadata);
      zeroDb.prepare("UPDATE _flo_meta SET value = '0' WHERE key = 'schema_version'").run();
      zeroDb.close();
    }
    assert.equal(
      getSchemaVersionFromBackup(zeroMetadata),
      null,
      'zero metadata version is rejected instead of passing preflight or falling back',
    );
    assert.equal(
      restoreBackup(zeroMetadata, true).success,
      false,
      'zero metadata version cannot be restored',
    );

    const conflictingMetadata = path.join(testDir, 'conflicting-schema-metadata.db');
    fs.copyFileSync(sameSchemaBackup, conflictingMetadata);
    {
      const conflictingDb = new Database(conflictingMetadata);
      conflictingDb.pragma(`user_version = ${currentVersion - 1}`);
      conflictingDb.close();
    }
    assert.equal(
      restoreBackup(conflictingMetadata, false).success,
      false,
      'conflicting metadata and header versions cannot be restored',
    );

    const newerWithoutMetadata = path.join(testDir, 'newer-without-metadata.db');
    fs.copyFileSync(sameSchemaBackup, newerWithoutMetadata);
    {
      const newerDb = new Database(newerWithoutMetadata);
      newerDb.exec('DROP TABLE _flo_meta');
      newerDb.pragma(`user_version = ${currentVersion + 1}`);
      newerDb.close();
    }
    assert.equal(
      getSchemaVersionFromBackup(newerWithoutMetadata),
      currentVersion + 1,
      'the newer SQLite version is detected without metadata',
    );
    assert.equal(
      restoreBackup(newerWithoutMetadata, true).success,
      false,
      'a newer backup is not restored',
    );
    const unrelatedDatabase = path.join(testDir, 'unrelated-database.db');
    {
      const unrelatedDb = new Database(unrelatedDatabase);
      unrelatedDb.pragma(`user_version = ${currentVersion}`);
      unrelatedDb.exec('CREATE TABLE unrelated (id INTEGER PRIMARY KEY)');
      unrelatedDb.close();
    }
    assert.equal(
      getSchemaVersionFromBackup(unrelatedDatabase),
      currentVersion,
      'a positive SQLite version can be read before full validation',
    );
    assert.equal(
      restoreBackup(unrelatedDatabase, true).success,
      false,
      'a versioned non-Flo database fails the existing schema checks',
    );
    assert.ok(
      getDatabase().prepare("SELECT id FROM products WHERE id = 'restore-product'").get(),
      'rejected backups do not replace the live database',
    );

    const walLegacyDir = path.join(testDir, 'wal-legacy-source');
    fs.mkdirSync(walLegacyDir, { recursive: true });
    const walLegacyPath = path.join(walLegacyDir, 'wal-legacy.db');
    fs.copyFileSync(sameSchemaBackup, walLegacyPath);
    {
      const walLegacyDb = new Database(walLegacyPath);
      walLegacyDb.pragma('journal_mode = WAL');
      walLegacyDb.exec('DROP TABLE _flo_meta');
      walLegacyDb.pragma('wal_checkpoint(TRUNCATE)');
      walLegacyDb.close();
    }
    assert.equal(
      fs.existsSync(`${walLegacyPath}-wal`),
      false,
      'WAL legacy fixture has no WAL file',
    );
    assert.equal(
      fs.existsSync(`${walLegacyPath}-shm`),
      false,
      'WAL legacy fixture has no SHM file',
    );
    const walLegacyBytes = fs.readFileSync(walLegacyPath);
    fs.chmodSync(walLegacyDir, 0o500);
    try {
      assert.equal(
        getSchemaVersionFromBackup(walLegacyPath),
        currentVersion,
        'probing a WAL-mode backup without _flo_meta reads positive user_version',
      );
      assert.equal(
        fs.existsSync(`${walLegacyPath}-wal`),
        false,
        'probing WAL-mode backup leaves no WAL sidecar',
      );
      assert.equal(
        fs.existsSync(`${walLegacyPath}-shm`),
        false,
        'probing WAL-mode backup leaves no SHM sidecar',
      );
      assert.deepEqual(
        fs.readFileSync(walLegacyPath),
        walLegacyBytes,
        'probing WAL-mode backup does not mutate source bytes',
      );
      assert.equal(
        restoreBackup(walLegacyPath, true).success,
        true,
        'restoring a WAL-mode backup without _flo_meta succeeds from read-only dir',
      );
      assert.equal(
        fs.existsSync(`${walLegacyPath}-wal`),
        false,
        'restoring WAL-mode backup leaves no WAL sidecar',
      );
      assert.equal(
        fs.existsSync(`${walLegacyPath}-shm`),
        false,
        'restoring WAL-mode backup leaves no SHM sidecar',
      );
    } finally {
      fs.chmodSync(walLegacyDir, 0o700);
    }

    const managedWalLegacyName = 'flo-backup-2026-08-15T00-00-00-000Z-wallegacy.db';
    const managedWalLegacyPath = path.join(testDir, 'backups', managedWalLegacyName);
    fs.copyFileSync(walLegacyPath, managedWalLegacyPath);
    const listedWalLegacy = listBackups().find((entry) => entry.fileName === managedWalLegacyName);
    assert.equal(
      listedWalLegacy?.schemaVersion,
      currentVersion,
      'listBackups reads positive user_version for managed WAL-mode backups without _flo_meta',
    );
    assert.equal(
      fs.existsSync(`${managedWalLegacyPath}-wal`),
      false,
      'listing a managed WAL-mode backup creates no WAL sidecar',
    );
    assert.equal(
      fs.existsSync(`${managedWalLegacyPath}-shm`),
      false,
      'listing a managed WAL-mode backup creates no SHM sidecar',
    );
    assert.equal(
      restoreBackup(managedWalLegacyPath, true).success,
      true,
      'managed WAL-mode backup remains restorable after listing',
    );
    fs.unlinkSync(managedWalLegacyPath);

    const walSidecarSource = path.join(testDir, 'wal-sidecar-source.db');
    const walSidecarTarget = path.join(testDir, 'wal-sidecar-probed.db');
    fs.copyFileSync(sameSchemaBackup, walSidecarSource);
    const walSourceDb = new Database(walSidecarSource);
    try {
      walSourceDb.pragma('journal_mode = WAL');
      walSourceDb.pragma('wal_autocheckpoint = 0');
      walSourceDb.exec('DROP TABLE _flo_meta');
      walSourceDb.pragma(`user_version = ${currentVersion - 1}`);
      fs.copyFileSync(walSidecarSource, walSidecarTarget);
      fs.copyFileSync(`${walSidecarSource}-wal`, `${walSidecarTarget}-wal`);
    } finally {
      walSourceDb.close();
    }
    const walTargetBytes = fs.readFileSync(walSidecarTarget);
    const walTargetSidecarBytes = fs.readFileSync(`${walSidecarTarget}-wal`);
    assert.equal(
      getSchemaVersionFromBackup(walSidecarTarget),
      currentVersion - 1,
      'probing a WAL-mode backup with an uncheckpointed -wal sidecar reads committed version',
    );
    assert.equal(
      fs.existsSync(`${walSidecarTarget}-shm`),
      false,
      'probing a -wal sidecar source creates no -shm sidecar beside the source',
    );
    assert.deepEqual(
      fs.readFileSync(walSidecarTarget),
      walTargetBytes,
      'probing a -wal sidecar source leaves the .db bytes untouched',
    );
    assert.deepEqual(
      fs.readFileSync(`${walSidecarTarget}-wal`),
      walTargetSidecarBytes,
      'probing a -wal sidecar source leaves the -wal bytes untouched',
    );

    const preLedgerLegacyPath = path.join(testDir, 'pre-v85-stocked-legacy.db');
    fs.copyFileSync(
      path.join(__dirname, 'fixtures/upgrade-snapshots/schema-v56-pre-tax-registration-rename.db'),
      preLedgerLegacyPath,
    );
    {
      const preLedgerDb = new Database(preLedgerLegacyPath);
      preLedgerDb
        .prepare(
          "INSERT INTO users (id, name, email, password, role) VALUES ('pre-v85-owner', 'Legacy Owner', 'pre-v85@test.local', 'test-hash', 'owner')",
        )
        .run();
      preLedgerDb
        .prepare("INSERT INTO categories (id, name) VALUES ('pre-v85-cat', 'Pre-v85 Category')")
        .run();
      preLedgerDb
        .prepare(
          "INSERT INTO products (id, category_id, name, price, track_inventory, stock_quantity) VALUES ('pre-v85-stocked', 'pre-v85-cat', 'Pre-v85 Stocked', 120, 1, 7)",
        )
        .run();
      preLedgerDb.close();
    }
    const preLedgerRestore = restoreBackup(preLedgerLegacyPath, false);
    assert.equal(
      preLedgerRestore.success,
      true,
      `metadata-free pre-v85 backup with positive stock_quantity restores (${preLedgerRestore.error || ''})`,
    );
    assert.equal(
      (
        getDatabase()
          .prepare("SELECT stock_quantity FROM products WHERE id = 'pre-v85-stocked'")
          .get() as { stock_quantity: number } | undefined
      )?.stock_quantity,
      7,
      'pre-v85 stocked product survives forward migration',
    );
    assert.ok(
      getDatabase()
        .prepare("SELECT id FROM inventory_movements WHERE product_id = 'pre-v85-stocked'")
        .get(),
      'forward migration backfills inventory_movements for pre-v85 stocked product',
    );

    // The selected source directory may be read-only (USB/image/network
    // mounts). Restore stages bytes in an application-owned temp directory and
    // must not require write access beside the backup itself.
    const readOnlySourceDir = path.join(testDir, 'read-only-source');
    fs.mkdirSync(readOnlySourceDir, { recursive: true });
    const readOnlySource = path.join(readOnlySourceDir, 'backup.db');
    fs.copyFileSync(sameSchemaBackup, readOnlySource);
    fs.chmodSync(readOnlySourceDir, 0o500);
    try {
      const readOnlyRestore = restoreBackup(readOnlySource, true);
      assert.equal(
        readOnlyRestore.success,
        true,
        'restore reads a backup from a read-only source directory',
      );
    } finally {
      fs.chmodSync(readOnlySourceDir, 0o700);
    }

    const uninitializedBackup = path.join(testDir, 'uninitialized-backup.db');
    {
      const blank = new Database(uninitializedBackup);
      blank.exec('CREATE TABLE _flo_meta (key TEXT PRIMARY KEY, value TEXT)');
      blank.close();
    }
    const uninitializedRestore = restoreBackup(uninitializedBackup, true);
    assert.equal(uninitializedRestore.success, false, 'uninitialized backup is rejected');
    assert.match(uninitializedRestore.error ?? '', /initialized/);

    const enabledKdsBackup = path.join(testDir, 'enabled-kds-backup.db');
    copyAndStamp(sameSchemaBackup, enabledKdsBackup, currentVersion);
    const enabledKdsDb = new Database(enabledKdsBackup);
    enabledKdsDb.pragma('foreign_keys = OFF');
    enabledKdsDb.prepare("UPDATE settings SET value = 'true' WHERE key = 'kds_enabled'").run();
    enabledKdsDb.prepare("UPDATE settings SET value = 'backup-jwt' WHERE key = 'jwt_secret'").run();
    enabledKdsDb
      .prepare("UPDATE settings SET value = 'backup-cloud-key' WHERE key = 'cloud_api_key'")
      .run();
    enabledKdsDb
      .prepare(
        "UPDATE settings SET value = 'backup-device-secret' WHERE key = 'cloud_device_secret'",
      )
      .run();
    enabledKdsDb
      .prepare("UPDATE settings SET value = 'backup-pos-hash' WHERE key = 'cloud_pos_hash'")
      .run();
    enabledKdsDb
      .prepare(
        "UPDATE settings SET value = 'true' WHERE key IN ('telemetry_enabled', 'diagnostics_consent')",
      )
      .run();
    enabledKdsDb
      .prepare(
        "INSERT INTO settings (key, value, updated_at) VALUES ('mobile_pairing_code', 'backup-pairing-code', datetime('now'))",
      )
      .run();
    enabledKdsDb
      .prepare(
        "INSERT INTO settings (key, value, updated_at) VALUES ('mobile_pairing_code_expires_at', '2099-01-01T00:00:00.000Z', datetime('now'))",
      )
      .run();
    enabledKdsDb
      .prepare(
        "INSERT INTO kds_pairing_tokens (id, token, station_id, expires_at, created_at) VALUES ('backup-kds-token', 'backup-token-value', NULL, '2099-01-01 00:00:00', datetime('now'))",
      )
      .run();
    enabledKdsDb
      .prepare(
        "INSERT INTO settings (key, value, updated_at) VALUES ('fel_installation_id', 'bkpinst1', datetime('now'))",
      )
      .run();
    enabledKdsDb.close();
    const enabledKdsRestore = restoreBackup(enabledKdsBackup, true);
    assert.equal(enabledKdsRestore.success, true, 'restore succeeds when backup enables KDS');
    assert.equal(
      (
        getDatabase().prepare('SELECT value FROM settings WHERE key = ?').get('kds_enabled') as {
          value: string;
        }
      ).value,
      'true',
      'direct restore uses the KDS setting from the selected backup',
    );
    const felSetting = (key: string) =>
      (
        getDatabase().prepare('SELECT value FROM settings WHERE key = ?').get(key) as
          | { value: string }
          | undefined
      )?.value;
    assert.equal(
      felSetting('fel_installation_id'),
      undefined,
      'direct restore drops the backup FEL installation id so new Referencias cannot repeat',
    );
    assert.equal(
      felSetting('fel_access_range_needs_review'),
      'true',
      'direct restore holds contingency until the access range is confirmed',
    );
    const rotatedJwtAfterRestore = (
      getDatabase().prepare('SELECT value FROM settings WHERE key = ?').get('jwt_secret') as {
        value: string;
      }
    ).value;
    assert.match(
      rotatedJwtAfterRestore,
      /^[0-9a-f]{64}$/,
      'direct restore rotates jwt_secret to a fresh 32-byte hex secret',
    );
    assert.notEqual(rotatedJwtAfterRestore, 'backup-jwt');
    assert.notEqual(rotatedJwtAfterRestore, 'current-jwt');
    for (const [key, expected] of [
      ['cloud_api_key', 'backup-cloud-key'],
      ['cloud_device_secret', 'backup-device-secret'],
      ['cloud_pos_hash', 'backup-pos-hash'],
      ['telemetry_enabled', 'true'],
      ['diagnostics_consent', 'true'],
    ]) {
      assert.equal(
        (
          getDatabase().prepare('SELECT value FROM settings WHERE key = ?').get(key) as {
            value: string;
          }
        ).value,
        expected,
        `direct restore uses backup ${key}`,
      );
    }

    const safeStorageMarkerBackup = path.join(testDir, 'safe-storage-marker-backup.db');
    copyAndStamp(sameSchemaBackup, safeStorageMarkerBackup, currentVersion);
    const safeStorageMarkerDb = new Database(safeStorageMarkerBackup);
    safeStorageMarkerDb.pragma('foreign_keys = OFF');
    safeStorageMarkerDb
      .prepare("UPDATE settings SET value = ? WHERE key = 'jwt_secret'")
      .run(JWT_SECRET_SAFE_STORAGE_MARKER);
    safeStorageMarkerDb.close();
    const safeStorageMarkerRestore = restoreBackup(safeStorageMarkerBackup, true);
    assert.equal(
      safeStorageMarkerRestore.success,
      true,
      'restore succeeds when backup stores safe-storage:v1 marker',
    );
    const rotatedFromMarker = (
      getDatabase().prepare('SELECT value FROM settings WHERE key = ?').get('jwt_secret') as {
        value: string;
      }
    ).value;
    assert.match(
      rotatedFromMarker,
      /^[0-9a-f]{64}$/,
      'restore rotates safe-storage:v1 marker to a fresh 64-char hex secret',
    );
    clearJWTSecretCache();
    assert.equal(
      getJWTSecret(),
      rotatedFromMarker,
      'getJWTSecret succeeds after restoring a safe-storage:v1 backup without OS safeStorage',
    );

    const preRestoreEncryptedSecret = 'f'.repeat(64);
    fs.writeFileSync(
      path.join(testDir, 'jwt-secret.enc'),
      Buffer.from('enc:' + Buffer.from(preRestoreEncryptedSecret, 'utf8').toString('base64')),
      { mode: 0o600 },
    );
    safeStorageAvailable = true;
    try {
      const safeStorageEnabledRestore = restoreBackup(safeStorageMarkerBackup, true);
      assert.equal(
        safeStorageEnabledRestore.success,
        true,
        'restore succeeds when OS safeStorage is available',
      );
      clearJWTSecretCache();
      const postRestoreSecret = getJWTSecret();
      assert.match(postRestoreSecret, /^[0-9a-f]{64}$/);
      assert.notEqual(
        postRestoreSecret,
        preRestoreEncryptedSecret,
        'restore rotates jwt_secret instead of reusing pre-restore jwt-secret.enc when OS safeStorage is available',
      );
      assert.equal(
        (
          getDatabase().prepare('SELECT value FROM settings WHERE key = ?').get('jwt_secret') as {
            value: string;
          }
        ).value,
        JWT_SECRET_SAFE_STORAGE_MARKER,
        'getJWTSecret migrates rotated secret into OS safeStorage',
      );
    } finally {
      safeStorageAvailable = false;
      fs.rmSync(path.join(testDir, 'jwt-secret.enc'), { force: true });
    }

    assert.equal(
      getDatabase().prepare("SELECT value FROM settings WHERE key = 'mobile_pairing_code'").get(),
      undefined,
      'restore discards backup mobile pairing codes',
    );
    assert.equal(
      (
        getDatabase().prepare('SELECT COUNT(*) AS count FROM kds_pairing_tokens').get() as {
          count: number;
        }
      ).count,
      0,
      'restore invalidates backup KDS pairing tokens',
    );
    getDatabase()
      .prepare(`INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
      VALUES ('restore-current-only-user', 'Current Only', 'restore-current-only@flo.local', 'test-hash', 'chef', 1, datetime('now'), datetime('now'))`)
      .run();
    const currentOnlyRestore = restoreBackup(enabledKdsBackup, true);
    assert.equal(currentOnlyRestore.success, true, 'restore succeeds with a current-only user');
    assert.equal(
      getDatabase()
        .prepare('SELECT is_active FROM users WHERE id = ?')
        .get('restore-current-only-user'),
      undefined,
      'current-only users do not override the selected backup',
    );

    const missingStationBackup = path.join(testDir, 'missing-current-station.db');
    copyAndStamp(sameSchemaBackup, missingStationBackup, currentVersion);
    const missingStationDb = new Database(missingStationBackup);
    missingStationDb.pragma('foreign_keys = OFF');
    missingStationDb
      .prepare('DELETE FROM station_users WHERE station_id = ?')
      .run('restore-station-current');
    missingStationDb
      .prepare('DELETE FROM kitchen_stations WHERE id = ?')
      .run('restore-station-current');
    missingStationDb.close();
    const missingStationRestore = restoreBackup(missingStationBackup, true);
    assert.equal(
      missingStationRestore.success,
      true,
      'restore accepts a valid backup without the current kitchen station',
    );
    assert.equal(
      getDatabase()
        .prepare('SELECT station_id FROM station_users WHERE user_id = ?')
        .get('restore-station-chef'),
      undefined,
      'station assignments absent from the backup remain absent',
    );
    assert.equal(
      getDatabase()
        .prepare('SELECT id FROM kitchen_stations WHERE id = ?')
        .get('restore-station-current'),
      undefined,
      'kitchen stations absent from the backup remain absent',
    );

    const changedStationBackup = path.join(testDir, 'changed-station-security.db');
    copyAndStamp(sameSchemaBackup, changedStationBackup, currentVersion);
    const changedStationDb = new Database(changedStationBackup);
    changedStationDb.pragma('foreign_keys = OFF');
    changedStationDb
      .prepare('UPDATE kitchen_stations SET is_active = 0, category_ids = ? WHERE id = ?')
      .run('["different-category"]', 'restore-station-current');
    changedStationDb.close();
    const changedStationRestore = restoreBackup(changedStationBackup, true);
    assert.equal(
      changedStationRestore.success,
      true,
      'restore accepts the station security configuration from the backup',
    );
    const restoredStationSecurity = getDatabase()
      .prepare('SELECT is_active, category_ids FROM kitchen_stations WHERE id = ?')
      .get('restore-station-current') as { is_active: number; category_ids: string };
    assert.equal(
      restoredStationSecurity.is_active,
      0,
      'restore uses the station active state from the backup',
    );
    assert.equal(
      restoredStationSecurity.category_ids,
      '["different-category"]',
      'restore uses the station categories from the backup',
    );

    const backupOnlyUserBackup = path.join(testDir, 'backup-only-user.db');
    copyAndStamp(sameSchemaBackup, backupOnlyUserBackup, currentVersion);
    const backupOnlyUserDb = new Database(backupOnlyUserBackup);
    backupOnlyUserDb.pragma('foreign_keys = OFF');
    backupOnlyUserDb
      .prepare(`
      INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
      VALUES ('restore-backup-only-chef', 'Backup Only Chef', 'backup-only-chef@flo.local', 'test-hash', 'chef', 1, datetime('now'), datetime('now'))
    `)
      .run();
    backupOnlyUserDb.close();
    const backupOnlyUserRestore = restoreBackup(backupOnlyUserBackup, true);
    assert.equal(backupOnlyUserRestore.success, true, 'restore succeeds with a backup-only user');
    assert.equal(
      (
        getDatabase()
          .prepare('SELECT is_active FROM users WHERE id = ?')
          .get('restore-backup-only-chef') as { is_active: number }
      ).is_active,
      1,
      'backup-only users keep their backed-up active state',
    );

    // An older-schema (data-only) restore must not abort because the live database has a
    // kitchen station, or a station assignment, that the backup never knew about.
    const liveOnlyStationBackup = path.join(testDir, 'older-without-live-station.db');
    copyAndStamp(sameSchemaBackup, liveOnlyStationBackup, currentVersion - 1);
    getDatabase()
      .prepare(
        `INSERT OR REPLACE INTO kitchen_stations (id, name, category_ids, is_active, created_at, updated_at)
         VALUES ('restore-station-live-only', 'Live Only Station', '[]', 1, datetime('now'), datetime('now'))`,
      )
      .run();
    getDatabase()
      .prepare(
        "INSERT OR REPLACE INTO station_users (user_id, station_id, created_at) VALUES ('restore-station-chef', 'restore-station-live-only', datetime('now'))",
      )
      .run();
    const liveOnlyStationRestore = restoreBackup(liveOnlyStationBackup, false);
    assert.equal(
      liveOnlyStationRestore.success,
      true,
      `data-only restore accepts a backup without a live-only station: ${liveOnlyStationRestore.error}`,
    );
    assert.equal(
      getDatabase()
        .prepare('SELECT id FROM kitchen_stations WHERE id = ?')
        .get('restore-station-live-only'),
      undefined,
      'a station absent from the backup stays absent',
    );
    assert.equal(
      getDatabase()
        .prepare('SELECT 1 FROM station_users WHERE station_id = ?')
        .get('restore-station-live-only'),
      undefined,
      'assignments to an absent station are dropped',
    );

    // Make the backup appear to be an older schema while retaining real linked data.
    const olderBackup = path.join(testDir, 'older-schema.db');
    copyAndStamp(sameSchemaBackup, olderBackup, currentVersion - 1);

    const inconsistentLedgerBackup = path.join(testDir, 'inconsistent-ledger.db');
    copyAndStamp(sameSchemaBackup, inconsistentLedgerBackup, currentVersion - 1);
    const inconsistentLedgerDb = new Database(inconsistentLedgerBackup);
    inconsistentLedgerDb
      .prepare('UPDATE products SET stock_quantity = ? WHERE id = ?')
      .run(7, 'restore-product');
    inconsistentLedgerDb.exec('DROP TABLE inventory_movements');
    inconsistentLedgerDb.close();
    const inconsistentRestore = restoreBackup(inconsistentLedgerBackup, false);
    assert.equal(
      inconsistentRestore.success,
      false,
      'data-only restore rejects stock without matching movement history',
    );
    assert.equal(
      (
        getDatabase()
          .prepare('SELECT stock_quantity FROM products WHERE id = ?')
          .get('restore-product') as { stock_quantity: number }
      ).stock_quantity,
      0,
      'rejected inconsistent restore leaves the live stock cache unchanged',
    );

    getDatabase()
      .prepare('UPDATE products SET stock_quantity = ? WHERE id = ?')
      .run(5, 'restore-product');
    getDatabase()
      .prepare(`
      INSERT INTO inventory_movements (
        product_id, quantity_delta, movement_type, reference_type, reference_id,
        reason, actor_user_id, stock_after, created_at
      ) VALUES (?, ?, 'adjustment', 'opening_balance', ?, ?, ?, ?, datetime('now'))
    `)
      .run(
        'restore-product',
        5,
        'restore-product',
        'Current opening balance',
        'restore-station-chef',
        5,
      );
    const zeroResetRestore = restoreBackup(olderBackup, false);
    assert.equal(
      zeroResetRestore.success,
      true,
      'restore accepts the internally consistent inventory state from the selected backup',
    );
    assert.equal(
      (
        getDatabase()
          .prepare('SELECT stock_quantity FROM products WHERE id = ?')
          .get('restore-product') as { stock_quantity: number }
      ).stock_quantity,
      0,
      'restore uses the stock quantity from the selected backup',
    );
    assert.equal(
      (
        getDatabase()
          .prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE product_id = ?')
          .get('restore-product') as { count: number }
      ).count,
      0,
      'restore removes movement history that is absent from the selected backup',
    );

    getDatabase()
      .prepare('UPDATE products SET stock_quantity = 0 WHERE id = ?')
      .run('restore-product');
    getDatabase()
      .prepare(`
      INSERT INTO inventory_movements (
        product_id, quantity_delta, movement_type, reference_type, reference_id,
        reason, actor_user_id, stock_after, created_at
      ) VALUES (?, ?, 'sale', 'order_item', ?, ?, ?, ?, datetime('now'))
    `)
      .run(
        'restore-product',
        -5,
        'partial-restore',
        'Partial restore fixture',
        'restore-station-chef',
        0,
      );
    const partialRestoreBackup = path.join(testDir, 'partial-ledger-restore.db');
    copyAndStamp(sameSchemaBackup, partialRestoreBackup, currentVersion - 1);
    const partialRestoreDb = new Database(partialRestoreBackup);
    partialRestoreDb.pragma('foreign_keys = OFF');
    partialRestoreDb.exec('DROP TABLE products');
    partialRestoreDb.close();
    const partialRestore = restoreBackup(partialRestoreBackup, false);
    assert.equal(
      partialRestore.success,
      false,
      'data-only restore rejects movement history without products',
    );
    assert.equal(
      (
        getDatabase()
          .prepare('SELECT stock_quantity FROM products WHERE id = ?')
          .get('restore-product') as { stock_quantity: number }
      ).stock_quantity,
      0,
      'rejected partial restore leaves the zero stock cache unchanged',
    );
    assert.equal(
      (
        getDatabase()
          .prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE product_id = ?')
          .get('restore-product') as { count: number }
      ).count,
      1,
      'rejected partial restore preserves zero-ending movement history',
    );
    getDatabase()
      .prepare('DELETE FROM inventory_movements WHERE product_id = ? AND reference_id = ?')
      .run('restore-product', 'partial-restore');
    getDatabase()
      .prepare('UPDATE products SET stock_quantity = ? WHERE id = ?')
      .run(5, 'restore-product');

    const staleLedgerBackup = path.join(testDir, 'stale-ledger.db');
    copyAndStamp(sameSchemaBackup, staleLedgerBackup, currentVersion - 1);
    const staleLedgerDb = new Database(staleLedgerBackup);
    staleLedgerDb.pragma('foreign_keys = OFF');
    staleLedgerDb.exec('DROP TABLE inventory_movements');
    staleLedgerDb.close();
    const staleLedgerRestore = restoreBackup(staleLedgerBackup, false);
    assert.equal(
      staleLedgerRestore.success,
      false,
      'data-only restore rejects a merged stock and ledger mismatch',
    );
    assert.equal(
      (
        getDatabase()
          .prepare('SELECT stock_quantity FROM products WHERE id = ?')
          .get('restore-product') as { stock_quantity: number }
      ).stock_quantity,
      5,
      'rejected merged-state restore leaves the live stock cache unchanged',
    );
    assert.equal(
      (
        getDatabase()
          .prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE product_id = ?')
          .get('restore-product') as { count: number }
      ).count,
      0,
      'rejected merged-state restore leaves the live movement history unchanged',
    );

    const legacyPreLedgerBackup = path.join(testDir, 'legacy-pre-ledger.db');
    copyAndStamp(sameSchemaBackup, legacyPreLedgerBackup, currentVersion - 1);
    const legacyPreLedgerDb = new Database(legacyPreLedgerBackup);
    legacyPreLedgerDb.pragma('foreign_keys = OFF');
    legacyPreLedgerDb
      .prepare('UPDATE products SET stock_quantity = ? WHERE id = ?')
      .run(5, 'restore-product');
    legacyPreLedgerDb.exec('DROP TABLE inventory_movements');
    legacyPreLedgerDb.close();
    const legacyPreLedgerRestore = restoreBackup(legacyPreLedgerBackup, false);
    assert.equal(
      legacyPreLedgerRestore.success,
      false,
      'pre-ledger backups with stock are rejected without movement history',
    );
    assert.equal(
      (
        getDatabase()
          .prepare('SELECT stock_quantity FROM products WHERE id = ?')
          .get('restore-product') as { stock_quantity: number }
      ).stock_quantity,
      5,
      'pre-ledger restore preserves the migrated stock cache',
    );

    clearLinkedData();
    const restored = restoreBackup(olderBackup, false);
    assert.equal(restored.success, true, 'foreign-key-linked data-only restore succeeds');
    assert.equal(
      (
        getDatabase().prepare('SELECT name FROM products WHERE id = ?').get('restore-product') as {
          name: string;
        }
      ).name,
      'Restore Product',
      'child data is restored after parent data',
    );
    assert.equal(
      getDatabase().pragma('foreign_keys', { simple: true }),
      1,
      'foreign keys are re-enabled after restore',
    );
    assert.equal(
      (
        getDatabase().prepare('SELECT value FROM settings WHERE key = ?').get('kds_enabled') as {
          value: string;
        }
      ).value,
      'false',
      'older-backup restore uses the backed-up KDS setting',
    );
    assertNoRestoreAttachment();

    // A failed restore must roll back and leave the connection reusable.
    const invalidBackup = path.join(testDir, 'invalid-fk-backup.db');
    copyAndStamp(sameSchemaBackup, invalidBackup, currentVersion - 1);
    const invalidDb = new Database(invalidBackup);
    invalidDb.pragma('foreign_keys = OFF');
    invalidDb.prepare('DELETE FROM categories WHERE id = ?').run('restore-category');
    invalidDb.close();

    const marker = 'keep-after-failed-restore';
    getDatabase().prepare('INSERT INTO categories (id, name) VALUES (?, ?)').run(marker, 'Keep Me');
    const failed = restoreBackup(invalidBackup, false);
    assert.equal(failed.success, false, 'invalid foreign-key source is rejected');
    assert.equal(
      (
        getDatabase().prepare('SELECT name FROM categories WHERE id = ?').get(marker) as {
          name: string;
        }
      ).name,
      'Keep Me',
      'failed restore leaves existing data unchanged',
    );
    assertNoRestoreAttachment();

    const retry = restoreBackup(olderBackup, false);
    assert.equal(retry.success, true, 'a valid restore succeeds after a failed restore');
    assertNoRestoreAttachment();

    // A same-version file that is missing current-schema tables must also be
    // rejected before it can replace the live database.
    const incompleteBackup = path.join(testDir, 'incomplete-schema.db');
    copyAndStamp(sameSchemaBackup, incompleteBackup, currentVersion);
    const incompleteDb = new Database(incompleteBackup);
    incompleteDb.pragma('foreign_keys = OFF');
    incompleteDb.exec('DROP TABLE categories');
    incompleteDb.close();
    const incomplete = restoreBackup(incompleteBackup, true);
    assert.equal(
      incomplete.success,
      false,
      'direct restore rejects a same-version backup missing required tables',
    );
    assert.equal(
      (
        getDatabase()
          .prepare('SELECT name FROM categories WHERE id = ?')
          .get('restore-category') as { name: string }
      ).name,
      'Restore Category',
      'live data remains unchanged after incomplete-schema rejection',
    );

    // Upgraded installs carry rebuilt/ALTERed tables whose CREATE text differs
    // from a fresh install while the structure is identical.
    const rebuiltTextBackup = path.join(testDir, 'rebuilt-text-schema.db');
    copyAndStamp(sameSchemaBackup, rebuiltTextBackup, currentVersion);
    const rebuiltTextDb = new Database(rebuiltTextBackup);
    rebuiltTextDb.pragma('foreign_keys = OFF');
    rebuiltTextDb.exec(
      'ALTER TABLE categories RENAME TO categories_rebuilt; ALTER TABLE categories_rebuilt RENAME TO categories;',
    );
    rebuiltTextDb.close();
    const rebuiltText = restoreBackup(rebuiltTextBackup, true);
    assert.equal(
      rebuiltText.success,
      true,
      `direct restore accepts a structurally identical backup with different CREATE text: ${rebuiltText.error}`,
    );

    // A backup stamped with the current version but missing pieces a skipped
    // migration should have added is repaired in the staged copy and restores.
    const driftedBackup = path.join(testDir, 'drifted-schema.db');
    copyAndStamp(sameSchemaBackup, driftedBackup, currentVersion);
    const driftedDb = new Database(driftedBackup);
    driftedDb.pragma('foreign_keys = OFF');
    driftedDb.exec(
      'DROP TRIGGER clear_table_reservation_customer_on_status_change; ALTER TABLE tables DROP COLUMN reservation_customer_id;',
    );
    driftedDb.close();
    const drifted = restoreBackup(driftedBackup, true);
    assert.equal(
      drifted.success,
      true,
      `direct restore repairs a drifted same-version backup: ${drifted.error}`,
    );
    const repairedDb = getDatabase();
    assert.ok(
      (repairedDb.prepare('PRAGMA table_info(tables)').all() as { name: string }[]).some(
        (column) => column.name === 'reservation_customer_id',
      ),
      'the missing column was added back',
    );
    assert.ok(
      repairedDb
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = ?")
        .get('clear_table_reservation_customer_on_status_change'),
      'the missing trigger was added back',
    );
    assert.equal(
      (
        repairedDb.prepare('SELECT name FROM categories WHERE id = ?').get('restore-category') as {
          name: string;
        }
      ).name,
      'Restore Category',
      'repair kept the backup data',
    );

    // An older-version backup that migrates forward to currentVersion and has additive
    // schema drift from an earlier skipped migration is repaired after forward migration.
    const driftedOlderBackup = path.join(testDir, 'drifted-older-schema.db');
    copyAndStamp(sameSchemaBackup, driftedOlderBackup, currentVersion - 1);
    const driftedOlderDb = new Database(driftedOlderBackup);
    driftedOlderDb.pragma('foreign_keys = OFF');
    driftedOlderDb.exec(
      'DROP TRIGGER clear_table_reservation_customer_on_status_change; ALTER TABLE tables DROP COLUMN reservation_customer_id;',
    );
    driftedOlderDb.close();
    const driftedOlder = restoreBackup(driftedOlderBackup, true);
    assert.equal(
      driftedOlder.success,
      true,
      `direct restore repairs a drifted older-version backup after forward migration: ${driftedOlder.error}`,
    );
    const repairedOlderDb = getDatabase();
    assert.ok(
      (repairedOlderDb.prepare('PRAGMA table_info(tables)').all() as { name: string }[]).some(
        (column) => column.name === 'reservation_customer_id',
      ),
      'the missing column was added back after forward migration',
    );

    // A drifted live database yields clean backups, and is healed silently on the next start.
    const liveDriftDb = getDatabase();
    liveDriftDb.pragma('foreign_keys = OFF');
    liveDriftDb.exec(
      'DROP TRIGGER IF EXISTS clear_table_reservation_customer_on_status_change; ALTER TABLE tables DROP COLUMN reservation_customer_id;',
    );
    const cleanBackup = await createBackup();
    const cleanBackupDb = new Database(cleanBackup.path, { readonly: true });
    assert.ok(
      (cleanBackupDb.prepare('PRAGMA table_info(tables)').all() as { name: string }[]).some(
        (column) => column.name === 'reservation_customer_id',
      ),
      'a backup of a drifted database carries the repaired column',
    );
    cleanBackupDb.close();
    autoRepairSchemaDrift();
    assert.ok(
      (getDatabase().prepare('PRAGMA table_info(tables)').all() as { name: string }[]).some(
        (column) => column.name === 'reservation_customer_id',
      ),
      'startup silently restores the missing column',
    );
    const repairSnapshots = fs
      .readdirSync(path.join(testDir, 'backups'))
      .filter((name) => name.endsWith('-schema-repair.db'));
    assert.ok(
      repairSnapshots.length > 0,
      'startup repair keeps a snapshot of what it started from',
    );
    assert.equal(
      getSchemaVersionFromBackup(path.join(testDir, 'backups', repairSnapshots[0])),
      currentVersion,
      'the repair snapshot is stamped, so it can be restored',
    );

    // A backup that lost a UNIQUE constraint must not pass as the same structure.
    const looseUniqueBackup = path.join(testDir, 'loose-unique-schema.db');
    copyAndStamp(sameSchemaBackup, looseUniqueBackup, currentVersion);
    const looseUniqueDb = new Database(looseUniqueBackup);
    looseUniqueDb.pragma('foreign_keys = OFF');
    const tablesSql = (
      looseUniqueDb.prepare("SELECT sql FROM sqlite_master WHERE name = 'tables'").get() as {
        sql: string;
      }
    ).sql;
    assert.ok(tablesSql.includes('number TEXT NOT NULL UNIQUE'), 'fixture has the UNIQUE column');
    looseUniqueDb.exec(
      tablesSql
        .replace('number TEXT NOT NULL UNIQUE', 'number TEXT NOT NULL')
        .replace(/CREATE TABLE\s+"?tables"?/, 'CREATE TABLE tables_rebuilt'),
    );
    looseUniqueDb.exec(
      'INSERT INTO tables_rebuilt SELECT * FROM tables; DROP TABLE tables; ALTER TABLE tables_rebuilt RENAME TO tables;',
    );
    looseUniqueDb.close();
    assert.equal(
      restoreBackup(looseUniqueBackup, true).success,
      false,
      'direct restore rejects a backup that dropped a UNIQUE constraint',
    );

    const extraColumnBackup = path.join(testDir, 'extra-column-schema.db');
    copyAndStamp(sameSchemaBackup, extraColumnBackup, currentVersion);
    const extraColumnDb = new Database(extraColumnBackup);
    extraColumnDb.exec('ALTER TABLE categories ADD COLUMN unexpected_column TEXT');
    extraColumnDb.close();
    assert.equal(
      restoreBackup(extraColumnBackup, true).success,
      false,
      'direct restore rejects a backup whose table structure differs',
    );

    // forceDirect must reject a newer backup before closing or replacing the live DB.
    const newerBackup = path.join(testDir, 'newer-schema.db');
    copyAndStamp(sameSchemaBackup, newerBackup, currentVersion + 1);
    const rejected = restoreBackup(newerBackup, true);
    assert.equal(rejected.success, false, 'forceDirect rejects a newer-schema backup');
    assert.equal(
      getCurrentSchemaVersion(),
      currentVersion,
      'live schema remains current after rejection',
    );
    assert.equal(
      (
        getDatabase()
          .prepare('SELECT name FROM categories WHERE id = ?')
          .get('restore-category') as { name: string }
      ).name,
      'Restore Category',
      'live data remains unchanged after newer-schema rejection',
    );

    const direct = restoreBackup(sameSchemaBackup, true);
    assert.equal(direct.success, true, 'same-schema direct restore still succeeds');
    assertNoRestoreAttachment();

    const recoveryArtifactsBeforeJournalTest = new Set(
      fs.readdirSync(path.join(testDir, 'backups')).filter((name) => /recovery-/.test(name)),
    );
    const mutableFs = nativeFs as unknown as {
      copyFileSync: typeof fs.copyFileSync;
      unlinkSync: typeof fs.unlinkSync;
    };
    const originalCopyFileSync = nativeFs.copyFileSync;
    mutableFs.copyFileSync = ((source, target, mode) => {
      originalCopyFileSync(source, target, mode);
      if (String(source) === sameSchemaBackup) throw new Error('injected recovery copy failure');
    }) as typeof fs.copyFileSync;
    assert.throws(
      () => beginDatabaseReplacementJournal(sameSchemaBackup, 'restore'),
      /injected recovery copy failure/,
      'failed recovery journal preparation propagates the copy failure',
    );
    mutableFs.copyFileSync = originalCopyFileSync;
    const orphanedRecoveryArtifacts = fs
      .readdirSync(path.join(testDir, 'backups'))
      .filter((name) => /recovery-/.test(name) && !recoveryArtifactsBeforeJournalTest.has(name));
    assert.deepEqual(
      orphanedRecoveryArtifacts,
      [],
      'failed journal preparation removes partial recovery artifacts',
    );

    const recoveryArtifactsBeforeDirectRestoreTest = new Set(
      fs.readdirSync(path.join(testDir, 'backups')).filter((name) => /recovery-/.test(name)),
    );
    mutableFs.copyFileSync = ((source, target, mode) => {
      originalCopyFileSync(source, target, mode);
      if (String(source) === getDbPath() && String(target).includes('flo-restore-recovery-'))
        throw new Error('injected direct recovery copy failure');
    }) as typeof fs.copyFileSync;
    assert.throws(
      () => restoreBackup(sameSchemaBackup, true),
      /injected direct recovery copy failure/,
      'same-schema restore propagates a pre-journal recovery copy failure',
    );
    mutableFs.copyFileSync = originalCopyFileSync;
    const orphanedDirectRecoveryArtifacts = fs
      .readdirSync(path.join(testDir, 'backups'))
      .filter(
        (name) => /recovery-/.test(name) && !recoveryArtifactsBeforeDirectRestoreTest.has(name),
      );
    assert.deepEqual(
      orphanedDirectRecoveryArtifacts,
      [],
      'same-schema restore removes a partial pre-journal recovery copy',
    );

    const abortHandle = beginDatabaseReplacementJournal(sameSchemaBackup, 'restore');
    const originalUnlinkSync = nativeFs.unlinkSync;
    mutableFs.unlinkSync = ((target) => {
      if (String(target) === abortHandle.recoveryPath)
        throw new Error('injected recovery cleanup failure');
      return originalUnlinkSync(target);
    }) as typeof fs.unlinkSync;
    assert.throws(
      () => abortDatabaseReplacementJournal(abortHandle),
      /injected recovery cleanup failure/,
      'prepared journal cleanup propagates artifact deletion failure',
    );
    mutableFs.unlinkSync = originalUnlinkSync;
    assert.equal(
      fs.existsSync(abortHandle.journalPath),
      true,
      'failed cleanup preserves the prepared journal',
    );
    assert.equal(
      fs.existsSync(abortHandle.recoveryPath),
      true,
      'failed cleanup preserves the recovery database',
    );
    abortDatabaseReplacementJournal(abortHandle);

    const cleanupCopyHandle = beginDatabaseReplacementJournal(sameSchemaBackup, 'restore');
    const cleanupUnlinkSync = nativeFs.unlinkSync;
    mutableFs.unlinkSync = ((target) => {
      if (String(target).includes('.cleanup-'))
        throw new Error('injected cleanup-copy deletion failure');
      return cleanupUnlinkSync(target);
    }) as typeof fs.unlinkSync;
    assert.throws(
      () => abortDatabaseReplacementJournal(cleanupCopyHandle),
      /injected cleanup-copy deletion failure/,
      'cleanup-copy deletion failures remain visible to the replacement boundary',
    );
    mutableFs.unlinkSync = cleanupUnlinkSync;
    assert.equal(
      fs.existsSync(cleanupCopyHandle.journalPath),
      true,
      'cleanup-copy failure preserves the journal',
    );
    assert.equal(
      fs.existsSync(cleanupCopyHandle.recoveryPath),
      true,
      'cleanup-copy failure preserves the recovery database',
    );
    assert.ok(
      fs
        .readdirSync(path.dirname(cleanupCopyHandle.journalPath))
        .some((name) =>
          name.startsWith(`${path.basename(cleanupCopyHandle.recoveryPath)}.cleanup-`),
        ),
      'cleanup-copy failure retains durable recovery evidence',
    );
    fs.unlinkSync(cleanupCopyHandle.journalPath);
    fs.unlinkSync(cleanupCopyHandle.recoveryPath);
    closeDatabase();
    initDatabase();
    assert.equal(
      fs.existsSync(cleanupCopyHandle.journalPath),
      false,
      'startup consumes restored cleanup journal evidence',
    );
    assert.equal(
      fs.existsSync(cleanupCopyHandle.recoveryPath),
      false,
      'startup consumes restored cleanup database evidence',
    );
    assert.equal(
      fs
        .readdirSync(path.dirname(cleanupCopyHandle.journalPath))
        .some((name) => name.includes('.cleanup-')),
      false,
      'startup removes consumed cleanup evidence copies',
    );

    const interruptedRecoverySource = (await createBackup()).path;
    const recoveryMarker = path.join(testDir, 'backups', 'flo-restore-recovery-test.db');
    const recoveryJournal = path.join(testDir, 'backups', 'flo-restore-recovery-test.json');
    fs.copyFileSync(interruptedRecoverySource, recoveryMarker);
    fs.writeFileSync(
      recoveryJournal,
      JSON.stringify({ phase: 'prepared', recoveryPath: recoveryMarker, dbPath: getDbPath() }),
    );
    closeDatabase();
    fs.unlinkSync(getDbPath());
    initDatabase();
    assert.equal(
      (
        getDatabase().prepare('SELECT name FROM products WHERE id = ?').get('restore-product') as {
          name: string;
        }
      ).name,
      'Restore Product',
      'startup recovers a durable interrupted-restore snapshot',
    );
    assert.equal(
      fs.existsSync(recoveryMarker),
      false,
      'startup removes the consumed recovery marker',
    );
    assert.equal(
      fs.existsSync(recoveryJournal),
      false,
      'startup removes the consumed recovery journal',
    );

    // A variant owns a stock pool of its own while its ledger row names the
    // owning product, so the chain check must be per pool: a stocked variant
    // used to make every later restore of this store fail.
    getDatabase()
      .prepare(`INSERT INTO product_variants (
        id, product_id, name, price, track_inventory, stock_quantity, is_active, created_at, updated_at
      ) VALUES ('restore-variant', 'restore-product', 'Large', 14, 1, 0, 1, datetime('now'), datetime('now'))`)
      .run();
    adjustProductStock(getDatabase(), {
      productId: 'restore-product',
      variantId: 'restore-variant',
      quantityDelta: 5,
      movementType: 'adjustment',
      referenceType: 'manual_adjustment',
      referenceId: 'restore-variant',
      reason: 'Variant opening balance',
      actorUserId: 'restore-station-chef',
    });
    assert.equal(
      validateInventoryLedgerDatabase(getDatabase()),
      null,
      'a stocked variant passes the live inventory ledger pre-check',
    );
    const variantBackup = (await createBackup()).path;
    const variantRestore = restoreBackup(variantBackup, true);
    assert.equal(
      variantRestore.success,
      true,
      `a backup carrying a stocked variant restores (got ${JSON.stringify(variantRestore)})`,
    );
    assert.equal(
      (
        getDatabase()
          .prepare('SELECT stock_quantity FROM product_variants WHERE id = ?')
          .get('restore-variant') as { stock_quantity: number }
      ).stock_quantity,
      5,
      'the restored variant keeps its own stock',
    );
    assert.equal(
      (
        getDatabase()
          .prepare(
            'SELECT variant_id FROM inventory_movements WHERE product_id = ? AND variant_id IS NOT NULL',
          )
          .get('restore-product') as { variant_id: string }
      ).variant_id,
      'restore-variant',
      'the restored ledger row keeps its pool attribution',
    );

    // Regression test for Issue #1175: Cross-version restore creates duplicate uncompressed snapshots
    // and leaks temporary files on failed materialization.
    const originalMkdtempSync = nativeFs.mkdtempSync;
    const trackedRestoreDirs: string[] = [];
    (nativeFs as any).mkdtempSync = (prefix: string, options?: any) => {
      const created = originalMkdtempSync(prefix, options);
      if (typeof prefix === 'string' && prefix.includes('flo-restore-source-')) {
        trackedRestoreDirs.push(created);
      }
      return created;
    };

    try {
      // 1. Direct restore (matching version): exactly 1 staged snapshot, cleaned up on return
      const directStart = trackedRestoreDirs.length;
      const directResult = restoreBackup(variantBackup, true);
      assert.equal(directResult.success, true, 'direct restore succeeds');
      const directDirs = trackedRestoreDirs.slice(directStart);
      assert.equal(directDirs.length, 1, 'direct restore stages exactly 1 snapshot');
      assert.equal(
        fs.existsSync(directDirs[0]),
        false,
        'direct restore snapshot is cleaned up upon return',
      );

      // 2. Data-only restore (supported mismatched version): exactly 1 staged snapshot (no duplicate), cleaned up on return
      const olderVariantBackup = path.join(testDir, 'older-variant-schema.db');
      copyAndStamp(variantBackup, olderVariantBackup, currentVersion - 1);
      const mismatchStart = trackedRestoreDirs.length;
      const mismatchResult = restoreBackup(olderVariantBackup, false);
      assert.equal(mismatchResult.success, true, 'mismatched-version data-only restore succeeds');
      const mismatchDirs = trackedRestoreDirs.slice(mismatchStart);
      assert.equal(
        mismatchDirs.length,
        1,
        'data-only restore stages exactly 1 snapshot (no duplicate)',
      );
      assert.equal(
        fs.existsSync(mismatchDirs[0]),
        false,
        'data-only restore snapshot is cleaned up upon return',
      );

      // 3. Data-only restore with safe rejection (e.g. invalid FK): exactly 1 snapshot, cleaned up on return
      const rejectedStart = trackedRestoreDirs.length;
      const rejectedResult = restoreBackup(invalidBackup, false);
      assert.equal(rejectedResult.success, false, 'invalid foreign key backup is safely rejected');
      const rejectedDirs = trackedRestoreDirs.slice(rejectedStart);
      assert.equal(rejectedDirs.length, 1, 'safely rejected restore stages exactly 1 snapshot');
      assert.equal(
        fs.existsSync(rejectedDirs[0]),
        false,
        'safely rejected restore snapshot is cleaned up upon return',
      );

      // 4. Failed materialization (e.g. write error): temp dir is cleaned up immediately, no leak
      const originalWriteFileSync = nativeFs.writeFileSync;
      const failedMaterializeStart = trackedRestoreDirs.length;
      (nativeFs as any).writeFileSync = (target: any, data: any, options: any) => {
        if (typeof target === 'string' && target.includes('flo-restore-source-')) {
          throw new Error('injected snapshot write failure');
        }
        return originalWriteFileSync(target, data, options);
      };
      try {
        const failedMaterialize = restoreBackup(sameSchemaBackup, true);
        assert.equal(
          failedMaterialize.success,
          false,
          'restore fails gracefully on materialization write failure',
        );
        assert.equal(failedMaterialize.error, 'injected snapshot write failure');
        const failedDirs = trackedRestoreDirs.slice(failedMaterializeStart);
        assert.equal(failedDirs.length, 1, 'materialize created a temp directory before failure');
        assert.equal(
          fs.existsSync(failedDirs[0]),
          false,
          'failed materialization cleaned up its temp directory',
        );
      } finally {
        (nativeFs as any).writeFileSync = originalWriteFileSync;
      }

      // 5. Failed materialization descriptor close (e.g. closeSync error): temp dir is cleaned up immediately, no leak
      const originalCloseSync = nativeFs.closeSync;
      const failedCloseStart = trackedRestoreDirs.length;
      let injectCloseSyncFailure = false;
      (nativeFs as any).closeSync = (fd: any) => {
        if (injectCloseSyncFailure) {
          originalCloseSync(fd);
          throw new Error('injected snapshot closeSync failure');
        }
        return originalCloseSync(fd);
      };
      try {
        injectCloseSyncFailure = true;
        const failedClose = restoreBackup(sameSchemaBackup, true);
        assert.equal(
          failedClose.success,
          false,
          'restore fails gracefully on materialization closeSync failure',
        );
        assert.match(
          failedClose.error ?? '',
          /injected snapshot closeSync failure/,
          'error matches injected failure',
        );
        const failedDirs = trackedRestoreDirs.slice(failedCloseStart);
        assert.equal(
          failedDirs.length,
          1,
          'materialize created a temp directory before closeSync failure',
        );
        assert.equal(
          fs.existsSync(failedDirs[0]),
          false,
          'failed materialization closeSync cleaned up its temp directory',
        );
      } finally {
        injectCloseSyncFailure = false;
        (nativeFs as any).closeSync = originalCloseSync;
      }
    } finally {
      (nativeFs as any).mkdtempSync = originalMkdtempSync;
    }

    // ── 6. Interrupted restore recovery across schema versions ───────────
    console.log('Testing interrupted restore recovery across historical schema versions...');
    closeDatabase();

    const historicalRecoveryId = 'hist-v114-recovery';
    const backupDir = path.join(testDir, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });

    const v114DbPath = path.join(backupDir, `flo-restore-recovery-${historicalRecoveryId}.db`);
    const v114IdealDb = buildIdealSchemaDb(114);
    try {
      await v114IdealDb.backup(v114DbPath);
    } finally {
      v114IdealDb.close();
    }

    const journalPath = path.join(backupDir, `flo-restore-recovery-${historicalRecoveryId}.json`);
    const liveDbPath = getDbPath();
    const journalData = {
      phase: 'prepared',
      recoveryPath: v114DbPath,
      dbPath: liveDbPath,
    };
    fs.writeFileSync(journalPath, JSON.stringify(journalData));
    fs.writeFileSync(liveDbPath, 'corrupted data from interrupted write');

    initDatabase();
    assert.equal(
      getCurrentSchemaVersion(),
      currentVersion,
      'interrupted v114 replacement recovered and migrated to the current schema',
    );
    assert.equal(
      fs.existsSync(journalPath),
      false,
      'recovery journal cleaned up after successful recovery',
    );
    assert.equal(
      fs.existsSync(v114DbPath),
      false,
      'recovery snapshot cleaned up after successful recovery',
    );

    console.log('✅ Production database restore tests passed');
  } finally {
    closeDatabase();
    Module._load = originalLoad;
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

run().catch((error) => {
  try {
    closeDatabase();
  } catch {}
  Module._load = originalLoad;
  fs.rmSync(testDir, { recursive: true, force: true });
  console.error(error);
  process.exit(1);
});
