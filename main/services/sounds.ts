import { createHash, randomUUID } from 'crypto';
import {
  SOUND_ALERTS,
  SOUND_ALERT_KEYS,
  SOUND_LIBRARY_MAX_BYTES,
  SOUND_MAX_BYTES,
  SOUND_MAX_COUNT,
  SOUND_MAX_SECONDS,
  SOUND_MIME_TYPES,
  SOUND_NAME_MAX_LENGTH,
  normalizeSoundConfig,
  type SoundAlert,
  type SoundAlertConfig,
  type SoundAlertKey,
  type SoundRecord,
  type SoundSurface,
} from '../../shared/sound-alerts';
import type { PermissionId } from '../../shared/permissions';
import { getDatabase, getSettingValue, now, withTxn } from '../db';
import { inspectAudio } from '../lib/audio-inspect';
import { recordAudit } from './audit-log';
import { hasPermission } from './authorization';
import { auditedSettings } from './settings-audit';

export const SOUND_CONFIG_SETTING = 'sound_alert_config';

export class SoundError extends Error {
  constructor(
    readonly code:
      | 'sound_invalid'
      | 'sound_too_large'
      | 'sound_too_long'
      | 'sound_library_full'
      | 'sound_name_required'
      | 'sound_not_found'
      | 'sound_in_use',
    message: string,
    readonly statusCode = 400,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const RECORD_COLUMNS =
  'id, name, mime_type, size_bytes, sha256, duration_ms, created_by, created_at, updated_at';

export function listSounds(): SoundRecord[] {
  return getDatabase()
    .prepare(`SELECT ${RECORD_COLUMNS} FROM notification_sounds ORDER BY name COLLATE NOCASE, id`)
    .all() as SoundRecord[];
}

function getSoundRecord(id: string): SoundRecord {
  const record = getDatabase()
    .prepare(`SELECT ${RECORD_COLUMNS} FROM notification_sounds WHERE id = ?`)
    .get(id) as SoundRecord | undefined;
  if (!record) throw new SoundError('sound_not_found', 'Sound not found', 404);
  return record;
}

export function getSoundData(id: string): { data: Buffer; mimeType: string; sha256: string } {
  const row = getDatabase()
    .prepare('SELECT data_base64, mime_type, sha256 FROM notification_sounds WHERE id = ?')
    .get(id) as { data_base64: string; mime_type: string; sha256: string } | undefined;
  // An imported row cannot choose an arbitrary response type.
  if (!row || !(SOUND_MIME_TYPES as readonly string[]).includes(row.mime_type)) {
    throw new SoundError('sound_not_found', 'Sound not found', 404);
  }
  return {
    data: Buffer.from(row.data_base64, 'base64'),
    mimeType: row.mime_type,
    sha256: row.sha256,
  };
}

export function getSoundConfig(): SoundAlertConfig {
  const stored = getSettingValue(SOUND_CONFIG_SETTING);
  let parsed: unknown = null;
  if (stored) {
    try {
      parsed = JSON.parse(stored);
    } catch {
      parsed = null;
    }
  }
  return normalizeSoundConfig(parsed);
}

function writeConfig(config: SoundAlertConfig): void {
  getDatabase()
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .run(SOUND_CONFIG_SETTING, JSON.stringify(config), now());
}

export function saveSoundConfig(raw: unknown): SoundAlertConfig {
  return auditedSettings('sound_alerts', () => {
    const config = normalizeSoundConfig(raw, new Set(listSounds().map((sound) => sound.id)));
    writeConfig(config);
    return config;
  });
}

function normalizeName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!name || name.length > SOUND_NAME_MAX_LENGTH) {
    throw new SoundError(
      'sound_name_required',
      `Name must be between 1 and ${SOUND_NAME_MAX_LENGTH} characters`,
    );
  }
  return name;
}

function decodeUpload(value: unknown) {
  if (typeof value !== 'string' || !value || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new SoundError('sound_invalid', 'The file is empty or not readable');
  }
  const data = Buffer.from(value, 'base64');
  if (data.length > SOUND_MAX_BYTES) {
    throw new SoundError('sound_too_large', 'The sound file is larger than 1 MB', 413);
  }
  const info = inspectAudio(data);
  if (!info) {
    throw new SoundError('sound_invalid', 'The file is not a complete MP3, WAV or Ogg sound');
  }
  if (info.durationMs > SOUND_MAX_SECONDS * 1000) {
    throw new SoundError('sound_too_long', `Sounds can be at most ${SOUND_MAX_SECONDS} seconds`);
  }
  return {
    base64: data.toString('base64'),
    size: data.length,
    sha256: createHash('sha256').update(data).digest('hex'),
    ...info,
  };
}

function assertLibraryCapacity(addedBytes: number, replacingId: string | null): void {
  const usage = getDatabase()
    .prepare(
      `SELECT COUNT(*) AS count, COALESCE(SUM(size_bytes), 0) AS bytes
       FROM notification_sounds WHERE id <> ?`,
    )
    .get(replacingId ?? '') as { count: number; bytes: number };
  if (
    (!replacingId && usage.count >= SOUND_MAX_COUNT) ||
    usage.bytes + addedBytes > SOUND_LIBRARY_MAX_BYTES
  ) {
    throw new SoundError(
      'sound_library_full',
      `The sound library holds at most ${SOUND_MAX_COUNT} sounds and 10 MB`,
      409,
    );
  }
}

export function createSound(
  input: { name?: unknown; data?: unknown },
  userId: string | null,
): SoundRecord {
  const name = normalizeName(input.name);
  const upload = decodeUpload(input.data);
  const id = randomUUID();
  return withTxn(() => {
    assertLibraryCapacity(upload.size, null);
    const timestamp = now();
    getDatabase()
      .prepare(
        `INSERT INTO notification_sounds
           (id, name, mime_type, size_bytes, sha256, duration_ms, data_base64, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        name,
        upload.mimeType,
        upload.size,
        upload.sha256,
        upload.durationMs,
        upload.base64,
        userId,
        timestamp,
        timestamp,
      );
    recordAudit({
      action: 'sound.created',
      entityId: id,
      entityName: name,
      details: { size_bytes: upload.size, duration_ms: upload.durationMs },
    });
    return getSoundRecord(id);
  });
}

export function updateSound(id: string, input: { name?: unknown; data?: unknown }): SoundRecord {
  return withTxn(() => {
    const before = getSoundRecord(id);
    const name = input.name === undefined ? before.name : normalizeName(input.name);
    const upload = input.data === undefined ? null : decodeUpload(input.data);
    if (upload) assertLibraryCapacity(upload.size, id);
    const db = getDatabase();
    db.prepare('UPDATE notification_sounds SET name = ?, updated_at = ? WHERE id = ?').run(
      name,
      now(),
      id,
    );
    if (upload) {
      db.prepare(
        `UPDATE notification_sounds
         SET mime_type = ?, size_bytes = ?, sha256 = ?, duration_ms = ?, data_base64 = ?
         WHERE id = ?`,
      ).run(upload.mimeType, upload.size, upload.sha256, upload.durationMs, upload.base64, id);
    }
    const after = getSoundRecord(id);
    recordAudit({
      action: upload ? 'sound.replaced' : 'sound.updated',
      entityId: id,
      entityName: after.name,
      before: { ...before },
      after: { ...after },
    });
    return after;
  });
}

export function soundUsage(id: string): SoundAlertKey[] {
  const config = getSoundConfig();
  return SOUND_ALERT_KEYS.filter((key) => config[key].sound === `custom:${id}`);
}

/** Deleting an assigned sound needs `confirmed`, and reverts those alerts to their preset. */
export function deleteSound(id: string, confirmed: boolean): { reverted: SoundAlertKey[] } {
  return withTxn(() => {
    const record = getSoundRecord(id);
    const usedBy = soundUsage(id);
    if (usedBy.length > 0 && !confirmed) {
      throw new SoundError('sound_in_use', 'This sound is assigned to alerts', 409, {
        used_by: usedBy,
      });
    }
    getDatabase().prepare('DELETE FROM notification_sounds WHERE id = ?').run(id);
    if (usedBy.length > 0) {
      const config = getSoundConfig();
      for (const key of usedBy) config[key].sound = `preset:${SOUND_ALERTS[key].preset}`;
      writeConfig(config);
    }
    recordAudit({
      action: 'sound.deleted',
      entityId: id,
      entityName: record.name,
      details: { reverted_alerts: usedBy },
    });
    return { reverted: usedBy };
  });
}

export function audibleAlerts(userId: string, surface?: SoundSurface): SoundAlertKey[] {
  return SOUND_ALERT_KEYS.filter((key) => {
    const definition = SOUND_ALERTS[key];
    if (surface && definition.surface !== surface) return false;
    return definition.permissions.some((permission) =>
      hasPermission(userId, permission as PermissionId),
    );
  });
}

const EVENT_ALERTS: Readonly<
  Record<string, (data: Record<string, unknown>) => SoundAlertKey | null>
> = {
  'channel_order.received': () => 'channel_order',
  'order.status_changed': (data) => (data.to === 'ready' ? 'order_ready' : null),
  'order.item.status_changed': (data) => (data.to === 'ready' ? 'order_ready' : null),
  'bill.payment_recorded': () => 'payment_received',
  'payment.online.succeeded': () => 'payment_received',
  'inventory.low_stock': () => 'low_stock',
  'printer.failed': () => 'printer_failed',
  'backup.failed': () => 'backup_failed',
  'gateway.disconnected': () => 'gateway_disconnected',
  'table.assist_requested': () => 'table_assist',
};

const FEED_LIMIT = 100;

/**
 * Alerts raised since `after`, limited to what this user may hear. Without
 * `after` it returns only the current position, so a page load or a reconnect
 * never replays earlier alerts. No record contents leave the server.
 */
export function readAlertFeed(
  userId: string,
  after: number | null,
): { latest_seq: number; alerts: SoundAlert[] } {
  const db = getDatabase();
  const latest = (
    db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM integration_events').get() as {
      seq: number;
    }
  ).seq;
  // A position ahead of the table means the database was replaced.
  if (after === null || after > latest) return { latest_seq: latest, alerts: [] };
  const allowed = new Set(audibleAlerts(userId, 'pos'));
  const types = Object.keys(EVENT_ALERTS);
  const rows = db
    .prepare(
      `SELECT seq, type, actor_id, data_json FROM integration_events
       WHERE seq > ? AND seq <= ? AND type IN (${types.map(() => '?').join(', ')})
       ORDER BY seq DESC LIMIT ?`,
    )
    .all(after, latest, ...types, FEED_LIMIT) as {
    seq: number;
    type: string;
    actor_id: string | null;
    data_json: string;
  }[];
  const alerts: SoundAlert[] = [];
  for (const row of rows.reverse()) {
    const data = JSON.parse(row.data_json) as Record<string, unknown>;
    const key = EVENT_ALERTS[row.type](data);
    if (!key || !allowed.has(key)) continue;
    // Nobody needs to be told about the payment they just took.
    if (key === 'payment_received' && row.actor_id === userId) continue;
    const subject = data.order_id ?? data.entity_id ?? data.document ?? null;
    alerts.push({ seq: row.seq, key, subject: subject === null ? null : String(subject) });
  }
  return { latest_seq: latest, alerts };
}
