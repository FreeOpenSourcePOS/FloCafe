# Data and migrations

FloCafe stores everything in one SQLite file managed with `better-sqlite3`. Schema change is
append-only and versioned. This page covers where the file lives, how a version becomes a
migration, what protects customer data on the way, and how to verify all of it.

The code is [`main/db.ts`](../../main/db.ts). It is large and owns more than the schema; the
sections below are the parts a contributor needs in order to change it safely.

## Database location

In [Demo mode](demo-mode.md) the file is `flo.db` in the demo folder, which is `userData` for that
process. Otherwise `getDbPath()` resolves the file in this order:

1. `FLO_E2E_DB_PATH`, resolved to an absolute path, when set. The native Playwright suites use this
   to point at a disposable database; it has no effect on a normal install.
2. `app.getPath('userData')` in a packaged build.
3. The project root in an unpackaged run, computed from the compiled output location.

The file is named `flo.db`. The backup directory is `backups/` under `userData`, and the
first-start marker is `.flo-db-initialized` under `userData`.

## Connection pragmas

`initDatabase()` opens the file and sets, in order:

| Pragma | Value | Why |
| --- | --- | --- |
| `journal_mode` | `WAL` | readers do not block the writer, which matters because three servers read concurrently. |
| `synchronous` | `NORMAL` | the durability trade that WAL mode is chosen for. |
| `busy_timeout` | `5000` | wait rather than fail when another connection holds a write lock. |
| `foreign_keys` | `OFF`, then `ON` | disabled across the migration batch, re-enabled immediately after. |

A WAL database has sidecar `-wal` and `-shm` files. Anything that copies the live database, including
the pre-migration backup, checkpoints with `wal_checkpoint(TRUNCATE)` first so the copy is
self-contained.

## The migration registry

`MIGRATIONS` in [`main/db.ts`](../../main/db.ts) is the exported, append-only array of
`{ version, name, up }` entries. Its order and version numbers are the persisted schema contract
for installed databases. The registry is the source for the current entry count, latest version,
and migration names.

Two rules follow from the array being the registry:

- **Never renumber, reorder, or remove an entry.** The version number is the persisted contract with
  every install that has already run it.
- **Never edit a shipped `up`.** It has already run on real databases. A new entry is the only way
  to change the schema.

`getCurrentSchemaVersion()` reads `PRAGMA user_version`, and that pragma is the single source of
truth. It is not inferred from the tables, and it is not tracked in a separate settings row.

```mermaid
flowchart TB
  A["initDatabase()"] --> B{"interrupted replacement journal?"}
  B -->|"yes"| C["recover journal:<br/>restore or commit staged file"]
  B -->|"no"| D
  C --> D
  D{"packaged start and<br/>flo.db missing but<br/>.flo-db-initialized present?"}
  D -->|"yes"| E["THROW: database missing<br/>refuse silent recreation"]
  D -->|"no"| P{"non-mutating preflight:<br/>user_version or _flo_meta ><br/>highest MIGRATIONS?"}
  P -->|"newer than build"| H["THROW SchemaVersionMismatchError<br/>enter downgrade recovery flow"]
  P -->|"supported"| F["open flo.db<br/>WAL, synchronous NORMAL,<br/>busy_timeout 5000,<br/>foreign_keys OFF"]
  F --> G{"user_version or _flo_meta ><br/>highest MIGRATIONS?"}
  G -->|"newer than build"| H
  G -->|"equal"| J["integrity checks and repairs"]
  G -->|"older"| I["checkpoint WAL, copy to backups/<br/>flo-backup-...-pre-vA-to-vB.db"]
  I --> K["for each pending migration:<br/>transaction { up(); user_version = n }"]
  K --> J
  J --> L["foreign_keys ON"]
  L --> M["write .flo-db-initialized marker"]
```

## The two fail-closed rules

Startup refuses to open the database directly in two situations, and both exist to protect customer
data:

1. **A missing database on a previously initialized install.** If this is a packaged start, the
   database file is absent, and `.flo-db-initialized` exists, `initDatabase` throws rather than
   creating a fresh empty file. A silently recreated empty database would look like a working POS
   with no orders. The error tells the user to restore from a backup. A genuinely fresh install has
   no marker and proceeds normally.
2. **A database newer than the build.** Before opening `flo.db` read-write, `initDatabase` reads the
   SQLite header (including committed page-1 `user_version` frames in any active `-wal`) and inspects
   both `user_version` and any canonical `_flo_meta.schema_version` stamp without mutating `flo.db`
   or creating sidecar files in `userData` (probing sidecar-free databases read-only in place, staging
   databases with active `-wal`, `-shm`, or `-journal` sidecars in `os.tmpdir()` with fallback to a
   private `.flo-db-stage-*` directory on the database volume when `os.tmpdir()` cannot be written,
   and falling back to in-place read-only probing without a `-journal` sidecar if both staging volumes
   encounter a storage error while the effective header is supported), and `runMigrations` enforces
   the same guard. When either `user_version` or canonical `_flo_meta.schema_version` exceeds
   `getLatestSupportedSchemaVersion()`, `SchemaVersionMismatchError` is thrown. An older build never
   reverse-migrates or opens a newer schema directly.

   `initialize()` in [`main/index.ts`](../../main/index.ts) intercepts `SchemaVersionMismatchError`
   before the generic startup-error dialog, quiesces database access, and runs
   `runDowngradeRecoveryFlow` ([`main/downgrade-recovery.ts`](../../main/downgrade-recovery.ts)). The
   recovery flow compares the database schema version (and recorded app version when available)
   against the running build and offers four actions:

   - **Get Latest Version** - opens `FLOCAFE_RELEASES_URL` in the system browser and exits with code
     `0` without modifying any files; if the browser cannot open, shows the URL in an error dialog
     and stays in recovery.
   - **Open Backups Folder** - opens `backups/` (or the database parent folder when `backups/` does
     not exist yet) in the file manager via `shell.openPath`, shows the path if opening fails, and
     returns to the recovery dialog.
   - **Restore Compatible Backup** - calls `discoverDowngradeBackupsAsync()`, which skips internal
     recovery, preserved-archive, and `.flo-db-stage-*` entries (`flo-restore-recovery-*.db`,
     `flo-reset-recovery-*.db`, `flo-preserved-newer-*.db`) and live-database aliases, prefilters
     non-SQLite, sidecar-bearing, and header-newer standalone files via `readSqliteHeaderInfo` and
     filesystem metadata before staging, yields to the event loop between candidates, validates
     candidate `.db` files by SQLite content (`PRAGMA integrity_check`, `PRAGMA user_version`,
     `_flo_meta`, core tables, foreign keys, and the inventory ledger or pre-v85 stock snapshot)
     rather than trusting filenames, and lists all candidates with
     `schemaVersion <= getLatestSupportedSchemaVersion()`. When no compatible valid backup exists,
     the dialog reports whether backups are missing, require a newer FloCafe version, or failed
     validation, while keeping update, folder-open, and exit actions available. Restoring a selected
     backup requires explicit confirmation warning that orders, payments, inventory changes, and
     settings recorded after that backup are absent from the restored database and stating the
     archive path (`backups/flo-preserved-newer-v<version>-<timestamp>.db`, with `-<n>` appended on
     collision).
     Cancelling aborts without touching any files. On confirmation,
     `restoreCompatibleBackupForDowngrade` refuses an active `flo.db-journal` rollback journal before
     archiving, writing a replacement journal, or modifying any files so uncommitted journal state is
     neither lost nor replayed into the backup, advising recovery through a compatible newer build.
     When no active rollback journal is present, it re-validates the staged backup under the
     maintenance lock, preserves `flo.db` and any `-wal` and `-shm` sidecars in `backups/`, records a
     replacement journal, clears active database and sidecar files, migrates an older compatible
     backup forward to the supported schema without writing a duplicate pre-migration auto-backup,
     updates `_flo_meta`, rotates the JWT signing secret, clears pairing tokens/codes, deletes
     integration API keys and webhook secrets, clears Google Drive, Dropbox, local AI, and local
     online payment credentials and in-memory auth/JWT caches, repairs sequences, and resumes normal
     `initialize()` startup. If validation or replacement fails, it rolls `flo.db` and its sidecars
     back from the
     journal while keeping the preserved archive in `backups/` and presents an error dialog returning
     to recovery options, opening `backups/`, or exiting.
   - **Exit** - runs cleanup and exits with code `0` without modifying any files.

## The automatic pre-migration backup

Before any pending batch runs, `syncBackupBeforeMigration` writes a snapshot into
`backups/flo-backup-<timestamp>-pre-v<from>-to-v<to>.db`. On a brand-new install, where no source
file exists yet, it still creates the file so the backup contract holds, and stamps it with the
pre-migration version.

The snapshot is a real SQLite file, not a raw copy alone. It is reopened, switched to
`journal_mode = DELETE` so it is portable away from WAL, and given an `_flo_meta` table recording
`schema_version`, `backup_created_at`, and `app_version`, with `user_version` set to the
pre-migration value.

`getBackupDir()` always points at `userData`, even in an unpackaged run, so backups never accumulate
inside the repository.

## Startup integrity work

After migrations and with `foreign_keys` re-enabled, startup runs:

- `runStartupIntegrityCheck` - `PRAGMA integrity_check` and `PRAGMA foreign_key_check`. A failed
  integrity check is recorded in `dbHealthError`, which is what the health endpoints report; it
  does not by itself abort startup.
- `repairSequences` - verifies sequence counters to prevent unique-constraint numbering collisions.
  Ordinary boots skip scanning historical orders and bills when sequences are already initialized;
  when repair is pending (such as after migration or restore) or sequences are missing, in-database
  SQL aggregation re-seeds high-water counters for canonical daily formats (`ORD-YYYYMMDD-NNNN` and
  `INV-YYYYMMDD-NNNN`) without materializing historical rows in memory. Custom numbering prefixes and
  non-daily reset periods are tracked dynamically.
- `autoRepairPaymentDetails` and `autoRepairDefaultPrinter` - the two targeted data repairs.

## Order and bill numbers

`generateOrderNumber` and `generateBillNumber` in `main/db.ts` draw from the `sequences` table
(`name`, `date` bucket) and format `[prefix-][date-or-period-]NNNN`. `orders.order_number` and
`bills.bill_number` are `UNIQUE`, so two rules keep every number issuable:

- A series that resets (daily orders; daily, monthly, or financial-year bills) always carries its
  date or period, whatever the include toggle says; only a non-resetting series may omit it. The
  `PUT /api/settings/order-numbering` route stores the effective flag, and `GET` reports it, so the
  settings screen shows the include toggle only for a non-resetting series.
- A candidate that is already issued (a mid-day setting change, a reused prefix, restored or
  imported rows) lifts the counter past the highest number issued under the same head instead of
  failing the sale. The allocation throws only if three attempts cannot find a free number.

## Audit, event, and sound tables

| Table                 | Migration                 | Contents and constraints                                                                                                                                             |
| --------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `audit_log`           | `add_audit_log`           | Append-only audit rows. Triggers refuse update, replacement, and deletion outside `audit_prune_window`.                                                              |
| `audit_prune_window`  | `add_audit_log`           | At most one row, present only inside the prune transaction.                                                                                                          |
| `audit_log_fts`       | `add_audit_log`           | FTS5 trigram index over `audit_log.search_text`. When SQLite cannot create it, startup continues with a warning and search scans the column.                         |
| `integration_events`  | `add_integration_events`  | Domain events, kept to at most 20,000 rows and 14 days. See [System overview](overview.md#domain-events).                                                            |
| `notification_sounds` | `add_notification_sounds` | Uploaded alert sounds. Audio is base64 text, so it travels with database backups and JSON exports. The alert configuration is the `sound_alert_config` setting. |

The same migration adds time-ordered indexes to `order_audit_log`, `auth_audit_log`, and
`tax_config_audit` for the combined audit view.

A JSON export includes `audit_log` and `notification_sounds` and leaves out `integration_events` and
`audit_prune_window`. A JSON import never writes `audit_log`. A backup restore replaces the audit
history with the history in the backup. See
[Audit attribution](authentication-and-authorization.md#audit-attribution).

## Integration tables

The `add_integration_api` migration adds these tables and the `trg_menu_change_*` triggers on
`products` and `product_variants`. See
[the integration API](cloud-integrations.md#integration-api).

| Table                       | Contents                                                       | In a JSON export |
| --------------------------- | -------------------------------------------------------------- | ---------------- |
| `api_keys`                  | Key hashes, scopes and the accountable user                    | No               |
| `integration_idempotency`   | Answers to API writes, for one day                             | No               |
| `webhook_endpoints`         | Webhook addresses, event choices and encrypted signing secrets | No               |
| `webhook_deliveries`        | The delivery outbox and log                                    | No               |
| `integration_mappings`      | Links between POS records and external ids                     | Yes              |
| `menu_field_changes`        | When each menu field group last changed                        | Yes              |
| `integration_order_origins` | Which external system and key created an integration order     | Yes              |

A JSON import never writes the four excluded tables. A backup restore and a JSON import delete keys,
stored answers and deliveries, and keep webhooks switched off without a secret.

The `add_channel_orders` migration adds `channel_orders` for the incoming channel-order inbox
(`pending_review`, `accepted`, `rejected`, `expired`), keyed by unique `(source, gateway_order_id)`
and included in JSON exports. Customer contact fields on decided orders and held partner orders are
scrubbed after retention.

The `add_channel_order_gateway_tracking` migration adds `via_gateway` (default `0`) and
`gateway_synced_status`, the status the [ordering gateway](cloud-integrations.md#ordering-gateway)
last acknowledged for the order. Existing rows keep `0`. A restore or import deletes every `gateway_*`
setting, so the store is no longer enrolled with a gateway; the credential itself is in secure storage,
not in the database.

The `add_table_qr_codes` migration adds `table_qr_codes` (one row per table and one for the counter:
the token, whether the code is on, when it was made and replaced) and `table_assists` (customers
asking for the waiter or the bill, with the gateway's request id, which is unique). A code row is
created the first time codes are listed or sent, for every active table. Both tables are part of
backups and JSON exports, and a restore or import leaves them alone: the printed codes are physical.
Deleting a table removes its code and first copies its name to `orders.table_name` and
`channel_orders.table_name`, which history shows once the table is gone. Archiving it replaces the
token and switches the code off.

The `add_kot_print_failures` migration adds `kot_print_failures`: kitchen tickets that did not print,
with their station and item ids. Rows are deleted when the ticket prints, when staff dismiss it, or
after 12 hours, and with their order. See
[missed kitchen tickets](printing.md#missed-kitchen-tickets).

## Archived and anonymized records

| Record                                               | Archived when                      |
| ---------------------------------------------------- | ---------------------------------- |
| Products, categories, supplies                       | `deleted_at` is set                |
| Add-on groups, add-ons, tables, kitchen stations, staff, payment methods, expense categories | `is_active` is `0` |
| Product variants                                     | `archived_at` is set; an inactive variant without it stays editable |

The `add_removal_columns` migration adds `product_variants.archived_at`,
`customers.anonymized_at`, and `customers.import_batch_id`. A CSV import stamps its customers with one
batch id. The rules are in
[product invariants](../reference/product-invariants.md#deleting-and-archiving-records).

## Backup and restore

| Operation | Entry point | Notes |
| --- | --- | --- |
| Create a backup | `createBackup(targetPath?, signal?, options?)` | Runs under the database maintenance lock, so it cannot overlap another backup, restore, or wipe. Returns the path and the schema version. |
| List backups | `listBackups(options?)` | Reports file name, path, size, creation time, `manual` or `auto` kind, and the schema version when readable. Supports cursor pagination (`limit`, `cursor`) via `listBackupsPage()`. |
| Discover downgrade backups | `discoverDowngradeBackupsAsync(options?)` | Prefilters SQLite headers and validates `.db` files in `backups/` by SQLite content and integrity (yielding to the event loop between candidates and honoring `options?.signal`), classifying compatible (`<= getLatestSupportedSchemaVersion()`), newer-incompatible, and corrupt/invalid candidates. |
| Restore a backup | `restoreBackup(backupPath, forceDirect?, signal?)` | Also under the maintenance lock. |
| Restore compatible backup on downgrade | `restoreCompatibleBackupForDowngrade(backupPath, options?)` | Under the maintenance lock; refuses an active `flo.db-journal` rollback journal without mutating files, otherwise preserves the newer database and `-wal`/`-shm` sidecars in `backups/` and replaces `flo.db` via the replacement journal. |

Backup, restore, and wipe are serialised by one lock. Two of them running at once is the failure
mode that corrupts a database, so any new entry point in this area must take the same lock.

`restoreBackup` reads the `_flo_meta` stamp and the `user_version` pragma from the backup. When the
stamp is absent, a positive SQLite `user_version` identifies the schema; malformed or conflicting
stamps and files without a usable version are rejected. A supported backup replaces the live
database as the authoritative store state; an older backup is
migrated forward through the normal migration registry after replacement. Restore does not merge
staff, kitchen stations, assignments, settings, inventory history, or other operational state from
the database being replaced. An unreadable or newer source returns a structured failure with both
versions rather than changing the live database.

Restore validates SQLite integrity, foreign keys, inventory ledger consistency (or pre-v85 stock
snapshot before forward migration), and the resulting current schema. It rotates the JWT signing
secret, invalidates user sessions and temporary KDS,
customer-display, and mobile pairing credentials, deletes integration API keys and webhook secrets,
clears the Google Drive and Dropbox device bindings and local AI and online payment credentials,
runs `executeSequenceRepair` to re-align sequence counters with restored orders and bills, and marks
repair complete. Both same-version and migrated-forward restores
compare tables structurally against the schema the current version defines and repair the
staged copy, never the operator's file, with the schema-health safe fixes: missing tables, columns
(with their foreign keys), indexes, and triggers are added; nothing is dropped or rewritten. The
same fixes run silently on the live database at every startup
(`autoRepairSchemaDrift`, which keeps a `-schema-repair` snapshot first) and on every backup file
as `createBackup` writes it, so drift neither lingers nor travels into backups. The Database Health
Check remains available for manual review.

### Entry points

Three entry points reach `restoreBackup`, and they differ only in how the operator is authorised:

| Route | Authorisation | Use |
| --- | --- | --- |
| `POST /api/db/restore` | Session holding `database.manage`, the typed phrase `RESTORE BACKUP`, and a file the operator picked in the native dialog | Restore from a backup file anywhere on disk. The settings screen and the application menu both land here. |
| `POST /api/auth/setup/restore` | Request from the POS computer, the typed phrase, a picked file, and no user account in the database yet | Restore onto a brand-new install before the first sign-in. Refused with 403 as soon as any account exists. Reached from the setup wizard's top restore callout across all steps, `CmdOrCtrl+Shift+R`, and File → Restore Backup when nobody is signed in. |
| `restore-backup` IPC | Master PIN, and for a caller-supplied path a managed-backup check | Restore a managed backup from Backup History. |

The HTTP route never accepts a path the renderer invented. `pick-restore-file` shows the native
dialog in the main process and hands the chosen path to `main/services/restore-file-selection.ts`,
which pairs it with a single-use token (`peekRestoreFileSelection` validates the token during
preflight file-existence and schema-version checks, and `consumeRestoreFileSelection` consumes it
only once those checks pass). A request with no matching outstanding selection is refused, so a
compromised renderer cannot aim the restore at a file of its choosing.

A successful restore keeps the snapshot of what it replaced. `retainRestoreSafetyCopy` stamps
`_flo_meta` onto the replacement-journal snapshot, copies it to
`flo-backup-<timestamp>-pre-restore-v<version>.db`, and prunes to `MAX_RETAINED_RESTORE_SAFETY_COPIES`
(3). It copies rather than renames so the journal keeps pointing at a real file, which is what lets a
crash between the committed journal and cleanup still roll the live database back. Because the copy
carries the `flo-backup-` prefix, it appears in `listBackups()` and is restorable through the same
preset path as any other managed backup, so a restore of the wrong file is an undo rather than data
loss. Retention failure is logged and never fails the committed restore.

### Daily local backup

`main/services/local-backup.ts` writes one backup a day to `Documents/FloCafe/Backups`, outside
`userData`, so it survives a data wipe, a reinstall, and an uninstall. In Demo mode it writes to
`FloCafe/Backups` inside the demo folder instead, and restore and import are refused. Automatic
scheduling is on unless `local_backup_enabled` is `'false'`; an operator can also trigger an
immediate manual copy via `localBackup.createManualBackup()` (used by Store Doctor's
`create_local_backup` action under the database maintenance lock), which writes and prunes to
`LOCAL_BACKUP_RETENTION` even when automatic local backups are off. A check runs two minutes after startup and then hourly; it calls
`createBackup()` when the newest file is at least 24 hours old, and skips a database with
no orders, products, or customers so an empty install cannot push real backups out of retention.
The app also takes one at startup (after the database check) and one during shutdown, each skipped when
the newest file is under `SESSION_BACKUP_MIN_AGE_MS` (one hour) old, bounded by a timeout, and never
fatal. The startup and shutdown windows tell the operator what is happening.
Files are named `flo-backup-<UTC timestamp with milliseconds>Z.db`; names from older releases
without milliseconds are still recognized. Each file is staged and then hard-linked in under the
first free millisecond name, so a snapshot never replaces an existing backup. Only names matching that pattern are listed or pruned. Files dated
ahead of the clock rank below every other file because their time cannot be trusted; the file just
written is always kept, and the newest `LOCAL_BACKUP_RETENTION` (5) are kept in total. Failures are
logged and retried on the next check. These files are plain SQLite and unencrypted. They are not part
of `listBackups()`; restore one through `POST /api/db/restore` with the file picker.
`POST /api/db-tools/initialize`, `POST /api/db-tools/currency-reset`, and the `db-initialize` IPC
channel preserve `local_backup_enabled` across the reset and copy their pre-reset backup here
(`retainBackupLocally`) when the setting is on. A database restore uses the setting stored in the
selected backup. `POST /api/db-tools/purge-transactions` copies its recovery backup here in the same
way.

### Clearing test transactions

`main/services/test-data-purge.ts` deletes practice sales before a store opens, without touching its
setup. `PURGED_TABLES` lists every cleared table, children before parents; a new table must be added
there or to the kept list in `tests/purge-test-data.test.ts`, which fails on an unlisted table. Stock
counts stay, so each nonzero count gets one `opening_balance` movement: a restore validates stock
against the ledger. `audit_log` is kept and records the purge as `database.cleared`, and row ids are
never reused, so an old audit entry cannot point at a new order.

Sales events and their queued webhook deliveries are deleted too, so an integration never receives a
sale that no longer exists; menu, customer and staff events stay. Table reservations are cleared
with the table status, and paired customer displays stay paired. The purge answers 409 while an
online payment or refund is still in progress, because the provider's later report needs the local
row.

### Durability

Replacement is journalled, not best-effort. `writeReplacementJournal` writes a temporary file,
`fsync`s it through a writable handle, renames it into place, and then `fsync`s the containing
directory. The journal records a `prepared` or `committed` phase (plus `downgradeRecovery` and
`recoverySidecars` when replacing a newer database), and `recoverInterruptedDatabaseReplacement`
replays it on the next start: an interrupted replacement clears active `-wal`, `-shm`, and
`-journal` sidecars before restoring the snapshot (with recorded `-wal`/`-shm` sidecars on a
downgrade journal, falling back to in-place read-only snapshot verification when staging encounters
storage errors), using `.cleanup-<id>` copies during artifact removal, and startup removes any
stranded `.flo-db-stage-*` directories. If a `committed` journal is retained for Google Drive
invalidation while `flo.db` has a schema newer than the running build, replay leaves `flo.db` and
the journal untouched so the preflight raises `SchemaVersionMismatchError` rather than rolling back
the newer database. `isLiveDatabaseTarget` prevents a replacement from overwriting the live database
or a hard link to it.

`syncFile` uses `fs.openSync(path, 'r+')` plus `fs.fsyncSync` so the flush is portable to Windows.
Directory syncing is skipped on Windows, which does not support it.

## Verification commands

| Command | Covers |
| --- | --- |
| `npm run audit:db` | The database audit: schema, data, and consistency checks over the repository's expectations. |
| `npm run test:upgrade-path` | Migration from historical snapshots up to the current version. |
| `npm run test:upgrade-regression` | Regression cover for past migration defects. |
| `npm run test:upgrade-matrix-harness` | The harness the CI upgrade matrix drives. |
| `npm run test:schema-health` | Schema shape, index health, and recovery reference caching. |
| `npm run test:schema-reference-cache` | Recovery schema reference caching and migration registry invalidation. |
| `npm run test:backup` | Backup and restore behaviour. |
| `npm run test:local-backup` | The daily local backup: naming, due logic, retention (including future-dated files), opt-out, empty-database skip, and the Initialize copy warning. |
| `npm run test:sequence` | Order and bill sequence generation, repair performance, and no-reuse invariants. |
| `npm run test:issue-278-fail-closed-db` | The missing-database guard. |
| `npm run test:newer-db-recovery` | Newer-database startup interception, content-based backup discovery, sidecar preservation, journaled downgrade restore, and rollback. |

`isHealthyDatabaseFile` is the predicate that decides whether a candidate file is usable at all. It
probes legacy rollback-journal files read-only in place and stages WAL-mode or sidecar-accompanied
files in `os.tmpdir()` (falling back to `.flo-db-stage-*` on the database volume when `os.tmpdir()`
cannot be written, with in-place read-only fallback when staging encounters storage errors on files
without a `-journal` sidecar) so probing never leaves orphaned `-wal` or `-shm` files behind. It requires a
clean `integrity_check`, no foreign-key violations outside an explicit allowlist, a schema version
above zero and within the supported range, an `_flo_meta` stamp that matches the pragma, and a table
and column set, plus structural table definitions and normalised index, trigger, and view
definitions (`getSchemaDefinitions`), that match the ideal schema built by running the whole
migration pipeline in memory (`getRecoverySchemaReference`, cached across health checks and direct
restores and invalidated on migration registry changes; runtime-ensured indexes in
`RUNTIME_ENSURED_SCHEMA_OBJECTS` such as `idx_order_items_active_kds` at schema v121+ may be absent
on an unopened file or direct-restore backup and are created on writable open by
`ensureRuntimeIndexes()`, while mismatched definitions or unknown extra objects are still rejected).
`runHealthCheck()` in [`main/services/schema-health.ts`](../../main/services/schema-health.ts)
likewise caches its ideal `DbSchemaSnapshot` in memory and invalidates it when the `MIGRATIONS`
registry identity changes.

## Adding a migration

1. Append a new entry to `MIGRATIONS` with the next version number, a `snake_case` name, and an
   `up` that is safe to run once against a database that has data.
2. Never touch an existing entry.
3. If the change adds a table, a column, or an index that the recovery path needs, verify the
   change is reflected in the expected-schema reference the health predicate uses.
4. Add test vectors that exercise the migration from a populated database, not from empty.
5. Run `npm run test:upgrade-path`, `npm run test:upgrade-regression`, and `npm run test:backup`, and
   run `npm run audit:db`.

## Timestamps

`now()` returns the SQLite `CURRENT_TIMESTAMP` format, `YYYY-MM-DD HH:MM:SS`, in UTC. Read a stored
timestamp with `parseDbTimestamp`, never with a bare `new Date(string)`. See
[Business time](business-time.md).
