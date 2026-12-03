/**
 * FEL settings, encrypted credentials, installation id and access ranges.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/fel-settings.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-fel-settings-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return {
      app: {
        isPackaged: true,
        getPath: () => userData,
        getVersion: () => 'test',
      },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) =>
          Buffer.from(`sealed:${Buffer.from(value).toString('base64')}`),
        decryptString: (value: Buffer) =>
          Buffer.from(value.toString('utf8').slice('sealed:'.length), 'base64').toString('utf8'),
      },
    };
  return originalLoad.apply(this, [request, parent, isMain]);
};
process.env.NODE_ENV = 'test';
process.env.FLO_E2E_DB_PATH = path.join(userData, 'flo.db');

const { assertOrThrow, assertEqualOrThrow } = require('./helpers/test-setup');
const dbModule = require('../main/db');
const settings = require('../main/services/fel/fel-settings');
const credentials = require('../main/services/fel/credentials');

const DEFAULT_LEGEND =
  'Emisión en contingencia, obtenga su DTE certificado en: https://portal.sat.gob.gt/portal/verificador-integrado/';

function throwsMessage(fn: () => void): string | null {
  try {
    fn();
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

function run() {
  dbModule.initDatabase();

  const defaults = settings.getFelSettings();
  assertEqualOrThrow(defaults.enabled, false, 'disabled by default');
  assertEqualOrThrow(defaults.enabledAt, null, 'enabledAt null by default');
  assertEqualOrThrow(defaults.environment, 'pruebas', 'environment');
  assertEqualOrThrow(defaults.maquina, '1', 'maquina default');
  assertEqualOrThrow(defaults.contingencyLegend, DEFAULT_LEGEND, 'default legend');
  console.log('ok - defaults');

  const id = settings.getInstallationId();
  assertOrThrow(/^[a-z0-9]{8}$/.test(id), 'installation id is 8 chars [a-z0-9]');
  assertEqualOrThrow(settings.getInstallationId(), id, 'installation id is stable');
  console.log('ok - installation id');

  const first = settings.updateFelSettings({
    enabled: true,
    nitEmisor: '1234567',
    establecimiento: 2,
  });
  assertEqualOrThrow(first.enabled, true, 'enabled');
  assertOrThrow(typeof first.enabledAt === 'string', 'enabledAt set on transition');
  assertEqualOrThrow(first.nitEmisor, '1234567', 'nit persisted');
  assertEqualOrThrow(first.establecimiento, 2, 'establecimiento persisted');
  const stamp = first.enabledAt;
  const again = settings.updateFelSettings({
    enabled: true,
    razonSocial: 'Cafe SA',
  });
  assertEqualOrThrow(again.enabledAt, stamp, 'enabledAt not rewritten when already enabled');
  assertEqualOrThrow(again.razonSocial, 'Cafe SA', 'razonSocial persisted');
  console.log('ok - enabledAt transition');

  const fake = {
    basicUser: 'fakeBasicUser',
    basicPass: 'fakeBasicSecret',
    wsUser: 'fakeWsUser',
    wsPass: 'fakeWsSecret1234',
  };
  assertEqualOrThrow(credentials.readFelCredentials(), null, 'no credentials initially');
  assertEqualOrThrow(credentials.felCredentialHints(), null, 'no hints initially');
  credentials.saveFelCredentials(fake);
  const file = path.join(userData, 'fel-credentials.enc');
  const raw = fs.readFileSync(file).toString('utf8');
  for (const secret of Object.values(fake) as string[])
    assertOrThrow(!raw.includes(secret), 'credential not in plaintext file');
  const dump = JSON.stringify(
    dbModule.getDatabase().prepare('SELECT key, value FROM settings').all(),
  );
  for (const secret of Object.values(fake) as string[])
    assertOrThrow(!dump.includes(secret), 'credential not in settings table');
  const read = credentials.readFelCredentials();
  assertEqualOrThrow(JSON.stringify(read), JSON.stringify(fake), 'credentials round trip');
  const hints = credentials.felCredentialHints();
  assertEqualOrThrow(hints.basicUser, 'fakeBasicUser', 'hint basicUser');
  assertEqualOrThrow(hints.wsUser, 'fakeWsUser', 'hint wsUser');
  assertEqualOrThrow(hints.wsPassLast4, '1234', 'hint wsPass last4');
  assertOrThrow(!('wsPass' in hints) && !('basicPass' in hints), 'hints expose no passwords');
  console.log('ok - credentials');

  const url = 'https://dte.guatefacturas.com/app/pruebas/fel/dte/ServiciosFEL';
  process.env.FLO_FEL_URL_OVERRIDE = 'http://127.0.0.1:9999/fel';
  assertEqualOrThrow(
    settings.felServiceUrl(),
    'http://127.0.0.1:9999/fel',
    'override honored in test',
  );
  process.env.NODE_ENV = 'production';
  assertEqualOrThrow(settings.felServiceUrl(), url, 'override ignored outside test');
  process.env.NODE_ENV = 'test';
  delete process.env.FLO_FEL_URL_OVERRIDE;
  assertEqualOrThrow(settings.felServiceUrl(), url, 'default url');
  console.log('ok - service url');

  const rdb = dbModule.getDatabase();
  const ranges = () =>
    rdb.prepare('SELECT * FROM fel_access_number_ranges WHERE establecimiento = 1').get() as any;
  assertOrThrow(
    !!throwsMessage(() => settings.setAccessRange(1, 99999999, 200000000)),
    'from below min throws',
  );
  assertOrThrow(
    !!throwsMessage(() => settings.setAccessRange(1, 100000000, 1000000000)),
    'to above max throws',
  );
  assertOrThrow(
    !!throwsMessage(() => settings.setAccessRange(1, 300000000, 200000000)),
    'from > to throws',
  );
  assertOrThrow(
    !!throwsMessage(() => settings.setAccessRange(1, 1.5e8 + 0.5, 200000000)),
    'non-integer throws',
  );
  settings.setAccessRange(1, 100000000, 100000100);
  assertEqualOrThrow(ranges().next_value, 100000000, 'new row next_value = from');
  rdb
    .prepare('UPDATE fel_access_number_ranges SET next_value = 100000050 WHERE establecimiento = 1')
    .run();
  settings.setAccessRange(1, 100000000, 100000500);
  assertEqualOrThrow(ranges().next_value, 100000050, 'next_value preserved on extend');
  assertEqualOrThrow(ranges().range_to, 100000500, 'range_to updated');
  assertOrThrow(
    !!throwsMessage(() => settings.setAccessRange(1, 100000000, 100000040)),
    'shrink below issued throws',
  );
  assertEqualOrThrow(ranges().range_to, 100000500, 'rejected update leaves row intact');
  settings.setAccessRange(1, 100000060, 100000500);
  assertEqualOrThrow(
    ranges().next_value,
    100000060,
    'a range above every issued number starts at from',
  );
  assertEqualOrThrow(ranges().range_from, 100000060, 'range_from moved up');
  settings.setAccessRange(1, 100000000, 100000500);
  assertEqualOrThrow(ranges().next_value, 100000060, 'widening below never rewinds next_value');
  assertOrThrow(
    !!throwsMessage(() => settings.setAccessRange(1, 100000000, 100000058)),
    'a range that ends before the issued numbers throws',
  );
  console.log('ok - access ranges');
}

try {
  run();
  dbModule.closeDatabase();
  process.exit(0);
} catch (error) {
  console.error(error);
  process.exit(1);
}
