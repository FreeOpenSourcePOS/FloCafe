/**
 * Sound alerts: upload validation by content, library limits, deletion fallback,
 * backups, the alert feed and who may hear what.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/sound-alerts.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-sound-alerts-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'sound-alert-test-secret';

const request = require('supertest');
const express = require('express');
const jwt = require('jsonwebtoken');
const Database = require('better-sqlite3');
const {
  initTestDb,
  seedOwnerUser,
  seedManagerUser,
  assertOrThrow,
  assertEqualOrThrow,
  now,
} = require('./helpers/test-setup');
const { getDatabase, createBackup, withTxn, closeDatabase } = require('../main/db');
const { requireAuth } = require('../main/server');
const { registerRoutes } = require('../main/routes');
const { changeContextMiddleware } = require('../main/services/change-context');
const { emitDomainEvent } = require('../main/services/domain-events');
const { inspectAudio } = require('../main/lib/audio-inspect');

function wav(seconds: number, sampleRate = 8000): Buffer {
  const dataBytes = Math.round(seconds * sampleRate);
  const buffer = Buffer.alloc(44 + dataBytes, 128);
  buffer.write('RIFF', 0, 'latin1');
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVEfmt ', 8, 'latin1');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate, 28);
  buffer.writeUInt16LE(1, 32);
  buffer.writeUInt16LE(8, 34);
  buffer.write('data', 36, 'latin1');
  buffer.writeUInt32LE(dataBytes, 40);
  return buffer;
}

/** MPEG-1 layer III, 128 kbit/s, 44.1 kHz: 417-byte frames of 1152 samples. */
function mp3(frames: number): Buffer {
  const frame = Buffer.alloc(417);
  frame.writeUInt32BE(0xfffb9000, 0);
  return Buffer.concat(Array.from({ length: frames }, () => frame));
}

function oggPage(granule: number, body: Buffer): Buffer {
  const header = Buffer.alloc(28);
  header.write('OggS', 0, 'latin1');
  header.writeBigUInt64LE(BigInt(granule), 6);
  header[26] = 1;
  header[27] = body.length;
  return Buffer.concat([header, body]);
}

function ogg(seconds: number): Buffer {
  const identification = Buffer.alloc(30);
  identification.write('\x01vorbis', 0, 'latin1');
  identification.writeUInt32LE(44100, 12);
  return Buffer.concat([
    oggPage(0, identification),
    oggPage(Math.round(seconds * 44100), Buffer.alloc(100, 1)),
  ]);
}

async function main() {
  console.log('Sound alerts test');
  console.log('='.repeat(50));
  const db = initTestDb();
  const owner = seedOwnerUser(db);
  const manager = seedManagerUser(db);
  const role = (id: string, name: string) => {
    db.prepare(
      `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 'unused', ?, 1, ?, ?)`,
    ).run(id, name, `${id}@test.local`, name, now(), now());
    return {
      Authorization: `Bearer ${jwt.sign({ userId: id, role: name }, process.env.JWT_SECRET)}`,
    };
  };
  const cashier = role('sound-cashier', 'cashier');
  const chef = role('sound-chef', 'chef');

  const app = express();
  app.use('/api/sounds', express.json({ limit: '1500kb' }));
  app.use(express.json());
  app.use(requireAuth);
  app.use(changeContextMiddleware('pos'));
  registerRoutes(app);
  app.use((error: any, _req: any, res: any, _next: any) =>
    res.status(error.status || 500).json({ error: error.message }),
  );

  // ── Content inspection ────────────────────────────────────────────────────
  assertEqualOrThrow(inspectAudio(wav(1))?.mimeType, 'audio/wav', 'WAV is recognised');
  assertEqualOrThrow(inspectAudio(wav(1))?.durationMs, 1000, 'WAV length is measured');
  assertEqualOrThrow(inspectAudio(mp3(40))?.mimeType, 'audio/mpeg', 'MP3 is recognised');
  assertEqualOrThrow(inspectAudio(mp3(40))?.durationMs, 1045, 'MP3 length is measured');
  assertEqualOrThrow(inspectAudio(ogg(2))?.mimeType, 'audio/ogg', 'Ogg is recognised');
  assertEqualOrThrow(inspectAudio(ogg(2))?.durationMs, 2000, 'Ogg length is measured');
  for (const [label, data] of [
    ['empty input', Buffer.alloc(0)],
    ['text pretending to be audio', Buffer.from('<script>alert(1)</script>'.repeat(50))],
    ['a truncated WAV', wav(1).subarray(0, 500)],
    ['a truncated Ogg', ogg(2).subarray(0, 90)],
    [
      'an ID3 tag with no audio',
      Buffer.concat([Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00'), Buffer.alloc(400)]),
    ],
    ['two stray MP3 frames in junk', Buffer.concat([mp3(2), Buffer.alloc(9000, 7)])],
  ] as [string, Buffer][]) {
    assertEqualOrThrow(inspectAudio(data), null, `${label} is rejected`);
  }

  // ── Upload ────────────────────────────────────────────────────────────────
  const upload = (headers: any, name: string, data: Buffer, extra = {}) =>
    request(app)
      .post('/api/sounds')
      .set(headers)
      .send({ name, data: data.toString('base64'), ...extra });

  assertEqualOrThrow((await upload(cashier, 'No', wav(1))).status, 403, 'a cashier cannot upload');
  const spoofed = await upload(owner.authHeader, 'Spoof', Buffer.from('not audio at all'), {
    fileName: 'bell.mp3',
    mimeType: 'audio/mpeg',
  });
  assertEqualOrThrow(spoofed.body.code, 'sound_invalid', 'a spoofed extension is rejected');
  assertEqualOrThrow(
    (await upload(owner.authHeader, 'Broken', wav(1).subarray(0, 300))).body.code,
    'sound_invalid',
    'a corrupt file is rejected',
  );
  assertEqualOrThrow(
    (await upload(owner.authHeader, 'Empty', Buffer.alloc(0))).body.code,
    'sound_invalid',
    'an empty file is rejected',
  );
  const big = await upload(owner.authHeader, 'Big', wav(9, 130_000));
  assertEqualOrThrow(big.status, 413, 'a file over 1 MB is rejected');
  assertEqualOrThrow(
    (await upload(owner.authHeader, 'Huge', Buffer.alloc(1_300_000))).status,
    413,
    'the route body limit applies',
  );
  assertEqualOrThrow(
    (await upload(owner.authHeader, 'Long', wav(11))).body.code,
    'sound_too_long',
    'a sound over 10 seconds is rejected',
  );

  const created = await upload(manager.authHeader, 'Shop bell', wav(1), {
    mimeType: 'audio/mpeg',
  });
  assertEqualOrThrow(created.status, 201, 'a manager uploads a sound');
  const sound = created.body.sound;
  assertEqualOrThrow(sound.mime_type, 'audio/wav', 'the stored type comes from the content');
  assertEqualOrThrow(sound.data_base64, undefined, 'audio bytes are not listed');

  const served = await request(app).get(`/api/sounds/${sound.id}/data`).set(chef);
  assertEqualOrThrow(served.status, 200, 'kitchen staff can fetch a sound');
  assertEqualOrThrow(served.headers['content-type'], 'audio/wav', 'with the validated type');
  assertEqualOrThrow(served.headers['x-content-type-options'], 'nosniff', 'and nosniff');
  assertEqualOrThrow(served.headers.etag, `"${sound.sha256}"`, 'and a content ETag');
  assertEqualOrThrow(
    (
      await request(app)
        .get(`/api/sounds/${sound.id}/data`)
        .set(chef)
        .set('If-None-Match', served.headers.etag)
    ).status,
    304,
    'an unchanged sound is not sent again',
  );
  assertEqualOrThrow(
    (await request(app).get(`/api/sounds/${sound.id}/data`)).status,
    401,
    'sounds need a signed-in user',
  );

  // ── Assignment, replacement, deletion ─────────────────────────────────────
  const library = await request(app).get('/api/sounds').set(owner.authHeader);
  const config = library.body.config;
  assertEqualOrThrow(config.payment_received.enabled, false, 'payment received is off by default');
  config.low_stock = { enabled: true, sound: `custom:${sound.id}`, volume: 55, repeat: 3 };
  config.printer_failed = { enabled: true, sound: 'custom:missing', volume: 500, repeat: 99 };
  const saved = await request(app).put('/api/sounds/config').set(owner.authHeader).send({ config });
  assertEqualOrThrow(saved.body.config.low_stock.sound, `custom:${sound.id}`, 'assignment saves');
  assertEqualOrThrow(
    JSON.stringify(saved.body.config.printer_failed),
    JSON.stringify({ enabled: true, sound: 'preset:alert', volume: 80, repeat: 1 }),
    'invalid values fall back to the defaults',
  );

  const replaced = await request(app)
    .put(`/api/sounds/${sound.id}`)
    .set(owner.authHeader)
    .send({ name: 'New bell', data: mp3(40).toString('base64') });
  assertEqualOrThrow(replaced.body.sound.mime_type, 'audio/mpeg', 'a sound can be replaced');

  const backup = await createBackup();
  const copy = new Database(backup.path, { readonly: true });
  assertEqualOrThrow(
    copy.prepare('SELECT name FROM notification_sounds WHERE id = ?').get(sound.id)?.name,
    'New bell',
    'uploaded sounds travel with backups',
  );
  copy.close();

  const blocked = await request(app).delete(`/api/sounds/${sound.id}`).set(owner.authHeader);
  assertEqualOrThrow(blocked.status, 409, 'deleting an assigned sound asks first');
  assertEqualOrThrow(blocked.body.used_by.join(), 'low_stock', 'and names the alerts');
  const deleted = await request(app)
    .delete(`/api/sounds/${sound.id}?confirm=1`)
    .set(owner.authHeader);
  assertEqualOrThrow(deleted.body.reverted.join(), 'low_stock', 'confirmed deletion proceeds');
  assertEqualOrThrow(
    (await request(app).get('/api/sounds').set(owner.authHeader)).body.config.low_stock.sound,
    'preset:pop',
    'the alert falls back to its built-in sound',
  );

  const actions = db
    .prepare("SELECT action FROM audit_log WHERE entity_type = 'sound' ORDER BY id")
    .all()
    .map((row: any) => row.action)
    .join(',');
  assertEqualOrThrow(
    actions,
    'sound.created,sound.replaced,sound.deleted',
    'uploads, replacements and deletions are audited',
  );

  for (let index = 0; index < 20; index += 1) {
    assertEqualOrThrow(
      (await upload(owner.authHeader, `Sound ${index}`, wav(0.1))).status,
      201,
      `library accepts sound ${index + 1}`,
    );
  }
  assertEqualOrThrow(
    (await upload(owner.authHeader, 'One too many', wav(0.1))).body.code,
    'sound_library_full',
    'the library is capped at 20 sounds',
  );

  // ── Alert feed ────────────────────────────────────────────────────────────
  const feed = (headers: any, after?: number) =>
    request(app)
      .get(`/api/sounds/alerts${after === undefined ? '' : `?after=${after}`}`)
      .set(headers);
  withTxn(() => emitDomainEvent('printer.failed', { document: 'kot' }));
  const baseline = await feed(owner.authHeader);
  assertEqualOrThrow(baseline.body.alerts.length, 0, 'a fresh page replays nothing');
  const start = baseline.body.latest_seq;

  withTxn(() => {
    emitDomainEvent('order.item.status_changed', { order_id: '7', to: 'ready' });
    emitDomainEvent('order.item.status_changed', { order_id: '7', to: 'preparing' });
    emitDomainEvent(
      'bill.payment_recorded',
      { order_id: '7' },
      { actor: { type: 'staff', id: 'sound-cashier', role: 'cashier' } },
    );
    emitDomainEvent('inventory.low_stock', { entity_id: 'p1', name: 'Milk' });
    emitDomainEvent('backup.failed', {});
  });
  const keys = async (headers: any) =>
    (await feed(headers, start)).body.alerts.map((alert: any) => alert.key).join(',');
  assertEqualOrThrow(
    await keys(owner.authHeader),
    'order_ready,payment_received,low_stock,backup_failed',
    'an owner hears store and order alerts',
  );
  assertEqualOrThrow(
    await keys(cashier),
    'order_ready',
    'a cashier hears order alerts and not their own payment',
  );
  assertEqualOrThrow(await keys(chef), '', 'kitchen staff get no counter alerts from the feed');
  const full = await feed(owner.authHeader, start);
  assertOrThrow(!JSON.stringify(full.body).includes('Milk'), 'the feed carries no record contents');
  assertEqualOrThrow(
    (await feed(owner.authHeader, full.body.latest_seq)).body.alerts.length,
    0,
    'nothing is delivered twice',
  );
  assertEqualOrThrow(
    (await feed(owner.authHeader, full.body.latest_seq + 999)).body.alerts.length,
    0,
    'a position from a replaced database resynchronises silently',
  );
  assertEqualOrThrow((await feed(owner.authHeader, -1)).status, 400, 'a bad position is refused');

  closeDatabase();
  console.log('\nSound alerts test passed');
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
