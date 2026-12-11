/**
 * WhatsApp birthday rule: who is due today (consent, channel, phone, block list, once a year)
 * and what the sweep sends.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/birthday-messages.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-birthday-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};
process.env.JWT_SECRET = 'test-secret-birthday';

const { initDatabase, getDatabase, closeDatabase, now } = require('../main/db');
const bm = require('../main/services/birthday-messages');
const {
  normalizeWhatsAppAutomationConfig,
  DEFAULT_WHATSAPP_RULES,
} = require('../shared/whatsapp-automation');
const { assertOrThrow, assertEqualOrThrow } = require('./helpers/test-setup');

async function main() {
  initDatabase();
  const db = getDatabase();
  const ts = now();
  const todayMd = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC' }).format(new Date()).slice(5);
  const add = (
    id: string,
    phone: string,
    consent: number,
    channel: string | null,
    birthday: string | null,
  ) =>
    db
      .prepare(
        `INSERT INTO customers (id, name, phone, country_code, birthday, marketing_consent,
                                marketing_consent_channel, is_active, created_at, updated_at)
         VALUES (?, ?, ?, 'US', ?, ?, ?, 1, ?, ?)`,
      )
      .run(id, `Cust ${id}`, phone, birthday, consent, channel, ts, ts);
  add('ok', '+14155550101', 1, 'whatsapp', `--${todayMd}`);
  add('any', '+14155550102', 1, 'any', `1990-${todayMd}`);
  add('sms', '+14155550103', 1, 'sms', `--${todayMd}`);
  add('noconsent', '+14155550104', 0, null, `--${todayMd}`);
  add('nophone', '', 1, 'any', `--${todayMd}`);
  add('other', '+14155550105', 1, 'any', '--01-01' === `--${todayMd}` ? '--02-02' : '--01-01');
  add('blocked', '+14155550106', 1, 'any', `--${todayMd}`);
  db.prepare(
    "INSERT INTO whatsapp_blocklist (phone_e164, reason, blocked_at) VALUES ('+14155550106','t',?)",
  ).run(ts);

  let due = bm
    .dueBirthdayRecipients(db)
    .map((r: any) => r.id)
    .sort();
  assertEqualOrThrow(
    due.join(','),
    'any,ok',
    'only opted-in WhatsApp customers with a phone, not blocked',
  );

  db.prepare(
    `INSERT INTO whatsapp_messages (customer_id, phone_e164, direction, kind, status, body, created_by_user_id)
     VALUES ('ok', '+14155550101', 'outbound', 'auto_followup', 'sent', 'hi', 'rule:birthday')`,
  ).run();
  due = bm.dueBirthdayRecipients(db).map((r: any) => r.id);
  assertEqualOrThrow(due.join(','), 'any', 'a greeting already sent this year is not repeated');

  const config = normalizeWhatsAppAutomationConfig({
    rules: DEFAULT_WHATSAPP_RULES.map((r: any) =>
      r.trigger === 'birthday' ? { ...r, enabled: true } : r,
    ),
  });
  const sent: any[] = [];
  const deps = (cfg: any) => ({
    db,
    nowMs: Date.now(),
    config: cfg,
    send: async (req: any) => (sent.push(req), { ok: true }),
    buildContext: () => ({ customer_name: 'Ann', store_name: 'Cafe' }),
    isTerminal: () => false,
  });
  const count = await bm.sendBirthdayGreetings(deps(config));
  assertEqualOrThrow(count, 1, 'one greeting sent');
  assertEqualOrThrow(sent[0].userId, 'rule:birthday', 'attributed to the rule');
  assertOrThrow(sent[0].body.includes('Happy birthday'), 'the default template is used');

  sent.length = 0;
  const off = normalizeWhatsAppAutomationConfig({});
  assertEqualOrThrow(await bm.sendBirthdayGreetings(deps(off)), 0, 'a disabled rule sends nothing');
  assertEqualOrThrow(sent.length, 0, 'nothing queued when disabled');
  assertEqualOrThrow(bm.isSweepStopReason('quiet_hours'), true, 'quiet hours stop the sweep');
  assertEqualOrThrow(bm.isSweepStopReason('invalid'), false, 'other refusals do not');

  // Perk: off by default, validated, and only on the customer's birthday.
  const perk = require('../main/services/birthday-perk');
  const prof = require('../main/services/customer-profile');
  assertEqualOrThrow(prof.birthdayCashbackMultiplier(db, 'ok'), 1, 'no perk by default');
  for (const bad of [0.5, 6, 'x', undefined]) {
    let refused = false;
    try {
      perk.saveBirthdayPerk(db, { multiplier: bad });
    } catch (e: any) {
      refused = e.statusCode === 400;
    }
    assertOrThrow(refused, `multiplier ${String(bad)} is refused`);
  }
  perk.saveBirthdayPerk(db, { multiplier: 2 });
  assertEqualOrThrow(prof.birthdayCashbackMultiplier(db, 'ok'), 2, 'doubled on the birthday');
  assertEqualOrThrow(prof.birthdayCashbackMultiplier(db, 'other'), 1, 'normal on other days');
  assertEqualOrThrow(prof.birthdayCashbackMultiplier(db, null), 1, 'no customer, no perk');

  closeDatabase();
  console.log('birthday message checks passed');
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
