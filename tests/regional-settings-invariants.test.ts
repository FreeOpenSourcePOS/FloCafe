/**
 * Consolidated regional settings integration tests:
 *   - Issue #265: Morocco / MAD country profile, setup initialize, and settings round-trip.
 *   - Issue #389: Tenant IANA timezone override independent of country default and currency-reset guards.
 *   - Issue #390: Country-scoped regional display preference invariants (currency_display, number_digits, calendar).
 *
 * Uses one Electron process and a cloned pre-migrated SQLite template DB so each section
 * runs against a clean database without paying 3 cold process + migration startups.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/regional-settings-invariants.test.ts
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-regional-invariants-'));

// Electron must be mocked BEFORE any main/* import reads app.getPath.
const Module = require('module');
const originalLoad = Module._load;
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: {
        isPackaged: true,
        getPath: () => tempDir,
        getVersion: () => '1.0.0-test',
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};

const nodeAssert = require('node:assert/strict');
const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  api,
  assert,
  assertEqual,
  assertIncludes,
  getResults,
  closeDatabase,
  now,
} = require('./helpers/test-setup');
const { initDatabase, getDatabase } = require('../main/db');
const {
  COUNTRIES,
  countryName,
  formatCurrency,
  getCountryByCode,
  getCurrencySymbol,
} = require('../main/countries');
const { authRoutes } = require('../main/routes/auth');
const { settingsRoutes } = require('../main/routes/settings');
const { cloudSync } = require('../main/services/cloud-sync');

const templateDbPath = path.join(tempDir, 'template-flo.db');

function resetDbFromTemplate(): any {
  try {
    closeDatabase();
  } catch {
    /* first call */
  }
  const liveDbPath = path.join(tempDir, 'flo.db');
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${liveDbPath}${suffix}`;
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
  const marker = path.join(tempDir, '.flo-db-initialized');
  if (fs.existsSync(marker)) fs.unlinkSync(marker);

  if (!fs.existsSync(templateDbPath)) {
    const db = initTestDb();
    db.pragma('wal_checkpoint(TRUNCATE)');
    closeDatabase();
    fs.copyFileSync(liveDbPath, templateDbPath);
    for (const suffix of ['-wal', '-shm']) {
      const file = `${liveDbPath}${suffix}`;
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    initDatabase();
    return getDatabase();
  }

  fs.copyFileSync(templateDbPath, liveDbPath);
  initDatabase();
  return getDatabase();
}

function countrySearch(query: string) {
  const q = query.trim().toLowerCase();
  return COUNTRIES.filter(
    (country: any) =>
      countryName(country.code).toLowerCase().includes(q) ||
      country.code.toLowerCase().includes(q) ||
      country.currency.toLowerCase().includes(q) ||
      country.locale.toLowerCase().includes(q),
  );
}

function setSetting(db: any, key: string, value: string) {
  db.prepare(
    'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
  ).run(key, String(value), now());
}

function settingValue(db: any, key: string) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : undefined;
}

async function runIssue265(baseUrl: string) {
  console.log('\n=== Section 1: Issue #265 — Morocco / MAD country profile ===');
  const db = resetDbFromTemplate();

  console.log('\n1. Shared country registry exposes Morocco');
  const morocco = getCountryByCode('MA');
  assert(!!morocco, 'MA country profile exists');
  assertEqual(morocco.currency, 'MAD', 'MA currency is MAD');
  assertEqual(morocco.timezone, 'Africa/Casablanca', 'MA timezone is Africa/Casablanca');
  assertEqual(morocco.locale, 'fr-MA', 'MA locale is fr-MA');
  assertEqual(morocco.dialCode, '+212', 'MA dial code is +212');
  assertEqual(getCurrencySymbol('MAD', morocco.locale), 'MAD', 'MAD symbol policy uses ISO code');
  assertIncludes(
    formatCurrency(12.5, 'MAD', morocco.locale),
    'MAD',
    'fr-MA currency format includes MAD',
  );

  console.log('\n2. Setup and Settings search inputs can find Morocco');
  assert(
    countrySearch('Morocco').some((country: any) => country.code === 'MA'),
    'search by country name finds MA',
  );
  assert(
    countrySearch('MA').some((country: any) => country.code === 'MA'),
    'search by country code finds MA',
  );
  assert(
    countrySearch('MAD').some((country: any) => country.code === 'MA'),
    'search by currency finds MA',
  );
  assert(
    countrySearch('fr-MA').some((country: any) => country.code === 'MA'),
    'search by locale finds MA',
  );

  console.log('\n3. First-run setup persists the Morocco profile');
  const setupRes = await api(baseUrl, '/api/auth/setup/initialize', {
    method: 'POST',
    body: {
      name: 'Morocco Owner',
      email: 'ma-owner@test.local',
      password: 'Test1234',
      business_type: 'restaurant',
      business_name: 'Cafe Maroc',
      setup_profile: 'empty',
      service_model: 'qsr',
      country: 'MA',
      currency: 'MAD',
      timezone: 'Africa/Casablanca',
      language: 'en',
      terms_accepted: true,
      owner_approval_pin: '5678',
      owner_approval_pin_confirmation: '5678',
    },
  });
  assertEqual(setupRes.status, 200, 'setup/initialize returns 200 for MA');
  assertEqual(setupRes.data.tenant.country, 'MA', 'setup tenant country is MA');
  assertEqual(setupRes.data.tenant.currency, 'MAD', 'setup tenant currency is MAD');
  assertEqual(setupRes.data.tenant.currency_symbol, 'MAD', 'setup tenant symbol is MAD');
  assertEqual(
    setupRes.data.tenant.timezone,
    'Africa/Casablanca',
    'setup tenant timezone is Africa/Casablanca',
  );

  const authHeader = { Authorization: `Bearer ${setupRes.data.access_token}` };
  const stored = Object.fromEntries(
    (
      db
        .prepare(
          "SELECT key, value FROM settings WHERE key IN ('country', 'currency', 'currency_symbol', 'timezone')",
        )
        .all() as any[]
    ).map((row: any) => [row.key, row.value]),
  );
  assertEqual(stored.country, 'MA', 'settings.country persisted as MA');
  assertEqual(stored.currency, 'MAD', 'settings.currency persisted as MAD');
  assertEqual(stored.currency_symbol, 'MAD', 'settings.currency_symbol persisted as MAD');
  assertEqual(
    stored.timezone,
    'Africa/Casablanca',
    'settings.timezone persisted as Africa/Casablanca',
  );

  console.log('\n4. Settings round-trip and auth tenant refresh keep the profile');
  const settingsRes = await api(baseUrl, '/api/settings/business', {
    method: 'PUT',
    headers: authHeader,
    body: {
      business_name: 'Cafe Maroc Updated',
      country: 'MA',
      currency: 'MAD',
      timezone: 'Africa/Casablanca',
    },
  });
  assertEqual(settingsRes.status, 200, 'business settings update succeeds');
  assertEqual(settingsRes.data.country, 'MA', 'business settings response keeps MA');
  assertEqual(settingsRes.data.currency, 'MAD', 'business settings response keeps MAD');

  const meRes = await api(baseUrl, '/api/auth/me', { headers: authHeader });
  assertEqual(meRes.status, 200, 'auth/me succeeds');
  const refreshedTenant = meRes.data.tenants?.[0];
  assertEqual(refreshedTenant?.country, 'MA', 'auth/me tenant country is MA');
  assertEqual(refreshedTenant?.currency, 'MAD', 'auth/me tenant currency is MAD');
  assertEqual(refreshedTenant?.currency_symbol, 'MAD', 'auth/me tenant symbol is MAD');
  assertEqual(
    refreshedTenant?.timezone,
    'Africa/Casablanca',
    'auth/me tenant timezone is Africa/Casablanca',
  );
}

async function runIssue389(baseUrl: string) {
  console.log('\n=== Section 2: Issue #389 — tenant timezone override ===');
  const db = resetDbFromTemplate();
  const owner = seedOwnerUser(db);
  db.prepare(
    "INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('country', 'CA', ?)",
  ).run(new Date().toISOString());
  db.prepare(
    "INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('currency', 'CAD', ?)",
  ).run(new Date().toISOString());

  const putRes = await api(baseUrl, '/api/settings/business', {
    method: 'PUT',
    body: {
      business_name: 'Vancouver Cafe',
      country: 'CA',
      currency: 'CAD',
      timezone: 'America/Vancouver',
    },
    headers: owner.authHeader,
  });
  nodeAssert.equal(putRes.status, 200, 'PUT /api/settings/business accepts a custom IANA timezone');
  nodeAssert.equal(putRes.data.country, 'CA', 'PUT preserves country = CA');
  nodeAssert.equal(
    putRes.data.currency,
    'CAD',
    'PUT keeps currency governed by the country profile',
  );
  nodeAssert.equal(
    putRes.data.timezone,
    'America/Vancouver',
    'PUT persists America/Vancouver instead of the America/Toronto default',
  );

  const getRes = await api(baseUrl, '/api/settings/business', { headers: owner.authHeader });
  nodeAssert.equal(getRes.status, 200, 'GET /api/settings/business returns 200');
  nodeAssert.equal(
    getRes.data.timezone,
    'America/Vancouver',
    'custom timezone survives a fresh read (page refresh / restart path)',
  );

  const stored = db.prepare("SELECT value FROM settings WHERE key = 'timezone'").get() as {
    value: string;
  };
  nodeAssert.equal(
    stored.value,
    'America/Vancouver',
    'settings.timezone row persists the custom timezone',
  );

  const lowercaseCurrencyRes = await api(baseUrl, '/api/settings/business', {
    method: 'PUT',
    body: { currency: 'xxx' },
    headers: owner.authHeader,
  });
  nodeAssert.equal(
    lowercaseCurrencyRes.status,
    409,
    'PUT /api/settings/business cannot bypass the destructive currency-reset flow',
  );
  nodeAssert.equal(lowercaseCurrencyRes.data.error, 'currency_change_requires_reset');
  const storedCurrency = db.prepare("SELECT value FROM settings WHERE key = 'currency'").get() as {
    value: string;
  };
  nodeAssert.equal(
    storedCurrency.value,
    'CAD',
    'rejected direct change preserves the active currency',
  );

  const wildcardCurrencyRes = await api(baseUrl, '/api/settings/currency', {
    method: 'PUT',
    body: { value: 'jpy' },
    headers: owner.authHeader,
  });
  nodeAssert.equal(
    wildcardCurrencyRes.status,
    409,
    'wildcard currency settings cannot bypass the destructive reset',
  );
  nodeAssert.equal(wildcardCurrencyRes.data.error, 'currency_change_requires_reset');

  const invalidWildcardCurrencyRes = await api(baseUrl, '/api/settings/currency', {
    method: 'PUT',
    body: { value: 'US' },
    headers: owner.authHeader,
  });
  nodeAssert.equal(
    invalidWildcardCurrencyRes.status,
    400,
    'wildcard currency settings reject invalid codes',
  );

  const badRes = await api(baseUrl, '/api/settings/business', {
    method: 'PUT',
    body: {
      business_name: 'Bad Timezone',
      country: 'CA',
      currency: 'CAD',
      timezone: 'Not/A_Real_Zone',
    },
    headers: owner.authHeader,
  });
  nodeAssert.equal(
    badRes.status,
    400,
    'PUT /api/settings/business rejects an invalid IANA timezone',
  );
  nodeAssert.equal(
    badRes.data.error,
    'Invalid timezone, currency, or country',
    '400 error matches the documented message',
  );
  console.log('  ✓ custom timezone persists and invalid timezones are rejected');
}

async function runIssue390(baseUrl: string) {
  console.log('\n=== Section 3: Issue #390 — country-scoped regional preference invariants ===');
  const db = resetDbFromTemplate();
  const owner = seedOwnerUser(db);

  // 1. Explicitly unsupported preferences for US are rejected
  setSetting(db, 'country', 'US');
  setSetting(db, 'currency', 'USD');
  const usPersian = await api(baseUrl, '/api/settings/business', {
    method: 'PUT',
    body: { business_name: 'US Cafe', country: 'US', currency: 'USD', calendar: 'persian' },
    headers: owner.authHeader,
  });
  nodeAssert.equal(usPersian.status, 400, 'US + calendar "persian" returns HTTP 400');
  nodeAssert.equal(
    usPersian.data.error,
    'Invalid calendar for country US',
    'calendar rejection message is country-scoped',
  );

  const usToman = await api(baseUrl, '/api/settings/business', {
    method: 'PUT',
    body: { business_name: 'US Cafe', country: 'US', currency: 'USD', currency_display: 'toman' },
    headers: owner.authHeader,
  });
  nodeAssert.equal(usToman.status, 400, 'US + currency_display "toman" returns HTTP 400');
  nodeAssert.equal(
    usToman.data.error,
    'Invalid currency_display for country US',
    'currency_display rejection message is country-scoped',
  );

  const usLatin = await api(baseUrl, '/api/settings/business', {
    method: 'PUT',
    body: { business_name: 'US Cafe', country: 'US', currency: 'USD', number_digits: 'latin' },
    headers: owner.authHeader,
  });
  nodeAssert.equal(usLatin.status, 400, 'US + number_digits "latin" returns HTTP 400');
  nodeAssert.equal(
    usLatin.data.error,
    'Invalid number_digits for country US',
    'number_digits rejection message is country-scoped',
  );

  setSetting(db, 'country', 'BH');
  setSetting(db, 'currency', 'BHD');
  const bhSave = await api(baseUrl, '/api/settings/business', {
    method: 'PUT',
    body: { business_name: 'BH Cafe', country: 'BH', currency: 'BHD', number_digits: 'latin' },
    headers: owner.authHeader,
  });
  nodeAssert.equal(bhSave.status, 200, 'BH + number_digits "latin" returns 200');
  nodeAssert.equal(bhSave.data.number_digits, 'latin', 'BH number_digits "latin" persists');

  // 2. Valid IR preferences save and keep canonical IRR storage
  setSetting(db, 'country', 'IR');
  setSetting(db, 'currency', 'IRR');
  const irSave = await api(baseUrl, '/api/settings/business', {
    method: 'PUT',
    body: {
      business_name: 'Tehran Cafe',
      country: 'IR',
      currency: 'IRR',
      currency_display: 'toman',
      number_digits: 'latin',
      calendar: 'persian',
    },
    headers: owner.authHeader,
  });
  nodeAssert.equal(irSave.status, 200, 'IR + supported locale preferences returns 200');
  nodeAssert.equal(irSave.data.currency_display, 'toman', 'IR currency_display "toman" persists');
  nodeAssert.equal(irSave.data.number_digits, 'latin', 'IR number_digits "latin" persists');
  nodeAssert.equal(irSave.data.calendar, 'persian', 'IR calendar "persian" persists');
  nodeAssert.equal(
    settingValue(db, 'currency'),
    'IRR',
    'canonical currency storage remains IRR (no Toman in DB)',
  );

  // 3. IR -> US transition neutralizes stale display preferences
  const usTransition = await api(baseUrl, '/api/settings/business', {
    method: 'PUT',
    body: { business_name: 'US Cafe', country: 'US', currency: 'IRR' },
    headers: owner.authHeader,
  });
  nodeAssert.equal(usTransition.status, 200, 'IR -> US transition saves without error');
  nodeAssert.equal(
    usTransition.data.currency_display,
    'rial',
    'IR -> US resets currency_display to neutral',
  );
  nodeAssert.equal(
    usTransition.data.number_digits,
    'locale',
    'IR -> US resets number_digits to neutral',
  );
  nodeAssert.equal(usTransition.data.calendar, 'locale', 'IR -> US resets calendar to neutral');
  nodeAssert.equal(
    settingValue(db, 'currency_display'),
    'rial',
    'stored currency_display is neutralized after IR -> US',
  );
  nodeAssert.equal(
    settingValue(db, 'number_digits'),
    'locale',
    'stored number_digits is neutralized after IR -> US',
  );
  nodeAssert.equal(
    settingValue(db, 'calendar'),
    'locale',
    'stored calendar is neutralized after IR -> US',
  );

  // 4. US -> IR country transition re-accepts Iran preferences
  const usToIr = await api(baseUrl, '/api/settings/business', {
    method: 'PUT',
    body: {
      business_name: 'Tehran Cafe 2',
      country: 'IR',
      currency: 'IRR',
      currency_display: 'toman_short',
      number_digits: 'latin',
      calendar: 'gregorian',
    },
    headers: owner.authHeader,
  });
  nodeAssert.equal(usToIr.status, 200, 'US -> IR transition with valid preferences returns 200');
  nodeAssert.equal(
    usToIr.data.currency_display,
    'toman_short',
    'US -> IR persists currency_display "toman_short"',
  );
  nodeAssert.equal(usToIr.data.calendar, 'gregorian', 'US -> IR persists calendar "gregorian"');

  // 5. Legacy non-IR DB with stale Iran values normalizes on save
  setSetting(db, 'country', 'US');
  setSetting(db, 'currency', 'USD');
  setSetting(db, 'currency_display', 'toman');
  setSetting(db, 'number_digits', 'latin');
  setSetting(db, 'calendar', 'persian');

  const legacyRead = await api(baseUrl, '/api/settings/business', { headers: owner.authHeader });
  nodeAssert.equal(legacyRead.status, 200, 'legacy non-IR DB GET /settings/business returns 200');
  nodeAssert.equal(
    legacyRead.data.currency_display,
    'rial',
    'businessShape neutralizes stale currency_display for non-IR',
  );
  nodeAssert.equal(
    legacyRead.data.number_digits,
    'locale',
    'businessShape neutralizes stale number_digits for non-IR',
  );
  nodeAssert.equal(
    legacyRead.data.calendar,
    'locale',
    'businessShape neutralizes stale calendar for non-IR',
  );

  const legacySave = await api(baseUrl, '/api/settings/business', {
    method: 'PUT',
    body: { business_name: 'Legacy US Cafe' },
    headers: owner.authHeader,
  });
  nodeAssert.equal(legacySave.status, 200, 'legacy non-IR DB general business save does not error');
  nodeAssert.equal(
    settingValue(db, 'currency_display'),
    'rial',
    'legacy stale currency_display is cleansed on save',
  );
  nodeAssert.equal(
    settingValue(db, 'number_digits'),
    'locale',
    'legacy stale number_digits is cleansed on save',
  );
  nodeAssert.equal(
    settingValue(db, 'calendar'),
    'locale',
    'legacy stale calendar is cleansed on save',
  );
  nodeAssert.equal(
    settingValue(db, 'currency'),
    'USD',
    'canonical currency storage remains USD after normalization',
  );
  console.log('  ✓ country-scoped regional preference invariants passed');
}

async function main() {
  console.log('Consolidated Regional Settings Invariants (#265, #389, #390)');
  console.log('='.repeat(62));

  const originalRefreshRegistrationProfile = cloudSync.refreshRegistrationProfile.bind(cloudSync);
  cloudSync.refreshRegistrationProfile = () => {};

  const app = createApp({
    '/api/auth': authRoutes,
    '/api/settings': settingsRoutes,
  });
  const { baseUrl, server } = await startServer(app);

  try {
    await runIssue265(baseUrl);
    await runIssue389(baseUrl);
    await runIssue390(baseUrl);
  } finally {
    cloudSync.refreshRegistrationProfile = originalRefreshRegistrationProfile;
    server.close();
    try {
      closeDatabase();
    } catch {
      /* ignore */
    }
    Module._load = originalLoad;
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  const { passed, failed, total } = getResults();
  console.log('\n' + '='.repeat(62));
  console.log(`${passed}/${total} counting assertions passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error(error);
  try {
    closeDatabase();
  } catch {
    /* ignore */
  }
  Module._load = originalLoad;
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
  process.exit(1);
});
