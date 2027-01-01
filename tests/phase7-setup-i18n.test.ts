/**
 * Phase 7 setup/demo and print-test locale coverage.
 *
 * The seed path is exercised through the exported setup-profile API for every
 * registered UI locale. Filipino's English-identical seed data is an explicit
 * reviewed exception; country selection is passed separately and must not be
 * inferred from the selected UI language. Every seeded merchant-visible string
 * is also checked for script integrity, because a code point copied from another
 * script reads as a plausible word in review while rendering broken.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import assert from 'node:assert/strict';

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-phase7-i18n-'));
delete process.env.FLO_E2E_DB_PATH;
const Module = require('module');
process.env.NODE_PATH = [path.join(__dirname, '../frontend/node_modules'), process.env.NODE_PATH]
  .filter(Boolean)
  .join(path.delimiter);
Module._initPaths();
const originalLoad = Module._load;
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: {
        isPackaged: true,
        getPath: () => testDir,
        getVersion: () => 'phase7-test',
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};

const { initDatabase, getDatabase, closeDatabase } =
  require('../main/db') as typeof import('../main/db');
const { seedSetupProfile, ENGLISH_IDENTICAL_SEED_LANGUAGES } =
  require('../main/routes/auth') as typeof import('../main/routes/auth');
const { LANGUAGES } =
  require('../frontend/src/lib/i18n/languages') as typeof import('../frontend/src/lib/i18n/languages');
const { loadLocaleMessages } =
  require('../frontend/src/lib/i18n/loader') as typeof import('../frontend/src/lib/i18n/loader');
const { parsePhoneE164 } = require('../main/lib/phone') as typeof import('../main/lib/phone');
const { createTranslator } = require('use-intl/core') as typeof import('use-intl/core');
const { printLabel } =
  require('../main/print/print-labels.generated') as typeof import('../main/print/print-labels.generated');

const languages = Object.keys(LANGUAGES) as Array<keyof typeof LANGUAGES>;
const englishIdenticalSeeds = new Set<string>(ENGLISH_IDENTICAL_SEED_LANGUAGES);

/**
 * A store country that is no seeded sample's home country. A sample still
 * written in national format resolves against the selected store country, so
 * the 'IN' pass below re-normalizes a non-Indian regression into a valid
 * Indian number and cannot see it. Re-seeding under a country that owns no
 * sample is the only pass that observes the failure the E.164 seed repair
 * prevents. All 66 samples are invalid in this country's numbering plan when
 * reduced to national format, so no national-format regression survives it.
 */
const FOREIGN_SEED_COUNTRY = 'AU';

const templateDbPath = path.join(testDir, 'template-flo.db');

function resetDatabase(): void {
  try {
    closeDatabase();
  } catch {
    /* first iteration */
  }
  const liveDbPath = path.join(testDir, 'flo.db');
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${liveDbPath}${suffix}`;
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
  const marker = path.join(testDir, '.flo-db-initialized');
  if (fs.existsSync(marker)) fs.unlinkSync(marker);

  if (!fs.existsSync(templateDbPath)) {
    // Run full schema migrations once into a clean template DB, then clone it per locale.
    initDatabase();
    getDatabase().pragma('wal_checkpoint(TRUNCATE)');
    closeDatabase();
    fs.copyFileSync(liveDbPath, templateDbPath);
    for (const suffix of ['-wal', '-shm']) {
      const file = `${liveDbPath}${suffix}`;
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    initDatabase();
    return;
  }

  fs.copyFileSync(templateDbPath, liveDbPath);
  initDatabase();
}

function rows(table: string, columns: string, where: string): any[] {
  return getDatabase().prepare(`SELECT ${columns} FROM ${table} WHERE ${where}`).all();
}

/** Merchant-visible text the setup seed writes, so no localized string escapes the script check. */
const SEEDED_TEXT_COLUMNS: ReadonlyArray<readonly [string, string]> = [
  ['categories', 'name'],
  ['products', 'name'],
  ['customers', 'name'],
  ['users', 'name'],
  ['tables', 'number'],
];

function seededTexts(): Array<[string, string]> {
  return SEEDED_TEXT_COLUMNS.flatMap(([table, column]) =>
    rows(table, `id, ${column}`, '1 = 1').map((row) => [`${table}.${row.id}`, String(row[column])]),
  );
}

/**
 * `Intl.Locale` resolves the registry's locale tag to a CLDR script code, so a
 * newly registered locale is covered without a hand-maintained per-language
 * list. Every CLDR code is a Unicode script name except the four script *sets*
 * below; an unrecognized code would make the script regex throw, which fails the
 * run instead of quietly passing.
 */
const CLDR_SCRIPT_SETS: Record<string, string[]> = {
  Hans: ['Han'],
  Hant: ['Han'],
  Jpan: ['Han', 'Hiragana', 'Katakana'],
  Kore: ['Hangul'],
};

function localeScripts(language: string): string[] {
  const code =
    new Intl.Locale(LANGUAGES[language as keyof typeof LANGUAGES].locale).maximize().script ?? '';
  return CLDR_SCRIPT_SETS[code] ?? [code];
}

/** Digits, currency and unit symbols, punctuation, spaces and ZWJ/ZWNJ carry no script identity. */
const SCRIPT_NEUTRAL = /^[\p{N}\p{S}\p{P}\p{Z}\p{C}]$/u;
/** `Common` covers punctuation, digits and joiners; `Inherited` covers combining diacritics. */
const SCRIPT_SHARED = /^(?:\p{Script=Common}|\p{Script=Inherited})$/u;

/**
 * Returns the characters of `text` whose script the locale does not use, so the
 * letters of a localized seed string come only from its own locale's scripts. A
 * string that uses none of them is an untranslated label (the shared `T1` table
 * label) rather than a mixed script, and is left to the localization
 * assertions in this suite.
 */
function foreignScriptCharacters(text: string, allowedScripts: string[]): string[] {
  const own = new RegExp(
    `^(?:${allowedScripts.map((script) => `\\p{Script=${script}}`).join('|')})$`,
    'u',
  );
  const foreign: string[] = [];
  let usesOwnScript = false;
  for (const character of text) {
    if (SCRIPT_NEUTRAL.test(character) || SCRIPT_SHARED.test(character)) continue;
    if (own.test(character)) {
      usesOwnScript = true;
      continue;
    }
    foreign.push(character);
  }
  return usesOwnScript ? foreign : [];
}

function describeCodePoints(text: string): string {
  return [...text]
    .map(
      (character) => `U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`,
    )
    .join(' ');
}

async function run(): Promise<void> {
  console.log(`Phase 7 setup/demo locale coverage: ${languages.length} registered locales`);
  assert.deepEqual(
    [...englishIdenticalSeeds].sort(),
    ['fil'],
    'Filipino is the only non-English locale on the documented English-identical seed allowlist',
  );

  const translators = new Map<string, (key: string, values?: Record<string, unknown>) => string>();
  for (const language of languages) {
    const messages = await loadLocaleMessages(language);
    translators.set(
      language,
      createTranslator({ locale: LANGUAGES[language].locale, messages }) as unknown as (
        key: string,
        values?: Record<string, unknown>,
      ) => string,
    );
  }
  const translate = (language: string, key: string, values?: Record<string, unknown>): string => {
    const translator = translators.get(language);
    assert.ok(translator, `${language}: runtime translator is available`);
    return translator(key, values);
  };

  const snapshots = new Map<
    string,
    { category: string; product: string; manager: string; customer: string }
  >();
  for (const language of languages) {
    resetDatabase();
    const db = getDatabase();

    seedSetupProfile(db, 'express', 'qsr', language);
    assert.equal(
      rows('categories', 'name', "id = 'cat-express-food'").length,
      1,
      `${language}: express setup seeds food category`,
    );
    assert.equal(
      rows('products', 'name', "id = 'prod-express-meal'").length,
      1,
      `${language}: express setup seeds starter product`,
    );
    if (language === 'ar') {
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-food'")[0].name,
        'الأطعمة',
        'Arabic express category is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-meal'")[0].name,
        'وجبة',
        'Arabic express product is localized',
      );
    } else if (language === 'ur') {
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-food'")[0].name,
        'کھانے',
        'Urdu express food category is localized',
      );
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-beverages'")[0].name,
        'مشروبات',
        'Urdu express beverages category is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-meal'")[0].name,
        'کھانا',
        'Urdu express meal is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-tea'")[0].name,
        'چائے',
        'Urdu express tea is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-coffee'")[0].name,
        'کافی',
        'Urdu express coffee is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-snack'")[0].name,
        'اسنیک',
        'Urdu express snack is localized',
      );
    } else if (language === 'bn') {
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-food'")[0].name,
        'খাবার',
        'Bengali express category is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-meal'")[0].name,
        'খাবার',
        'Bengali express product is localized',
      );
    }
    if (language === 'zh-tw') {
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-food'")[0].name,
        '餐點',
        'Taiwan Traditional Chinese express category is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-meal'")[0].name,
        '餐點',
        'Taiwan Traditional Chinese express product is localized',
      );
    }
    if (language === 'hi') {
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-food'")[0].name,
        'खाना',
        'Hindi express category is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-meal'")[0].name,
        'भोजन',
        'Hindi express product is localized',
      );
    }
    if (language === 'sq') {
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-food'")[0].name,
        'Ushqim',
        'Albanian express category is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-meal'")[0].name,
        'Vakt',
        'Albanian express product is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-snack'")[0].name,
        'Ushqim i lehtë',
        'Albanian express snack is localized',
      );
    }
    if (language === 'ru') {
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-food'")[0].name,
        'Еда',
        'Russian express category is localized',
      );
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-beverages'")[0].name,
        'Напитки',
        'Russian express beverages category is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-meal'")[0].name,
        'Блюдо',
        'Russian express meal is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-tea'")[0].name,
        'Чай',
        'Russian express tea is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-coffee'")[0].name,
        'Кофе',
        'Russian express coffee is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-snack'")[0].name,
        'Закуска',
        'Russian express snack is localized',
      );
    }
    if (language === 'ne') {
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-food'")[0].name,
        'खाना',
        'Nepali express category is localized',
      );
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-beverages'")[0].name,
        'पेय पदार्थ',
        'Nepali express beverages category is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-meal'")[0].name,
        'भोजन',
        'Nepali express product is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-snack'")[0].name,
        'नमकीन',
        'Nepali express snack is localized',
      );
    }
    if (language === 'ha') {
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-food'")[0].name,
        'Abinci',
        'Hausa express category is localized',
      );
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-beverages'")[0].name,
        'Abubuwan sha',
        'Hausa express beverages category is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-meal'")[0].name,
        'Abincin yau',
        'Hausa express meal is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-tea'")[0].name,
        'Shayi',
        'Hausa express tea is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-coffee'")[0].name,
        'Kofi',
        'Hausa express coffee is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-snack'")[0].name,
        'Abincin motsa baki',
        'Hausa express snack is localized',
      );
    }
    if (language === 'jv') {
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-food'")[0].name,
        'Panganan',
        'Javanese express food category is localized',
      );
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-beverages'")[0].name,
        'Ombenan',
        'Javanese express beverages category is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-meal'")[0].name,
        'Dhaharan',
        'Javanese express meal is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-tea'")[0].name,
        'Teh',
        'Javanese express tea is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-coffee'")[0].name,
        'Kopi',
        'Javanese express coffee is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-snack'")[0].name,
        'Nyamilan',
        'Javanese express snack is localized',
      );
    }
    if (language === 'mr') {
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-food'")[0].name,
        'खाद्यपदार्थ',
        'Marathi express category is localized',
      );
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-beverages'")[0].name,
        'पेये',
        'Marathi express beverages category is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-meal'")[0].name,
        'जेवण',
        'Marathi express product is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-snack'")[0].name,
        'नाश्ता',
        'Marathi express snack is localized',
      );
    }
    if (language === 'sw') {
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-food'")[0].name,
        'Chakula',
        'Swahili express category is localized',
      );
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-beverages'")[0].name,
        'Vinywaji',
        'Swahili express beverages category is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-meal'")[0].name,
        'Mlo',
        'Swahili express product is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-tea'")[0].name,
        'Chai',
        'Swahili express tea is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-coffee'")[0].name,
        'Kahawa',
        'Swahili express coffee is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-snack'")[0].name,
        'Vitafunio',
        'Swahili express snack is localized',
      );
    }
    if (language === 'te') {
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-food'")[0].name,
        'ఆహారం',
        'Telugu express category is localized',
      );
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-beverages'")[0].name,
        'పానీయాలు',
        'Telugu express beverages category is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-meal'")[0].name,
        'భోజనం',
        'Telugu express meal is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-tea'")[0].name,
        'టీ',
        'Telugu express tea is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-coffee'")[0].name,
        'కాఫీ',
        'Telugu express coffee is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-snack'")[0].name,
        'చిరుతిండి',
        'Telugu express snack is localized',
      );
    }
    if (language === 'ta') {
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-food'")[0].name,
        'உணவு',
        'Tamil express category is localized',
      );
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-beverages'")[0].name,
        'பானங்கள்',
        'Tamil express beverages category is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-meal'")[0].name,
        'சாப்பாடு',
        'Tamil express product is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-snack'")[0].name,
        'சிற்றுண்டி',
        'Tamil express snack is localized',
      );
    }
    if (language === 'uk') {
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-food'")[0].name,
        'Їжа',
        'Ukrainian express category is localized',
      );
      assert.equal(
        rows('categories', 'name', "id = 'cat-express-beverages'")[0].name,
        'Напої',
        'Ukrainian express beverages category is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-meal'")[0].name,
        'Страва',
        'Ukrainian express meal is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-tea'")[0].name,
        'Чай',
        'Ukrainian express tea is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-coffee'")[0].name,
        'Кава',
        'Ukrainian express coffee is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-express-snack'")[0].name,
        'Закуска',
        'Ukrainian express snack is localized',
      );
    }

    seedSetupProfile(db, 'demo', 'finedine', language, 'IN');
    const seededCustomers = rows('customers', 'phone, phone_digits, country_code', 'is_active = 1');
    for (const customer of seededCustomers) {
      const parsed = parsePhoneE164(customer.phone, 'IN');
      assert.ok(parsed, `${language}: demo customer phone ${customer.phone} must be valid E.164`);
      assert.equal(
        customer.phone,
        `+${customer.phone_digits}`,
        `${language}: demo customer phone and digits must agree`,
      );
      assert.equal(
        customer.country_code,
        parsed.countryCode,
        `${language}: demo customer country code must follow the phone number`,
      );
    }
    const languageScripts = localeScripts(language);
    for (const [location, value] of seededTexts()) {
      const foreign = foreignScriptCharacters(value, languageScripts);
      assert.deepEqual(
        foreign,
        [],
        `${language}: seeded ${location} ${JSON.stringify(value)} mixes ${languageScripts.join('+')} with ${describeCodePoints(foreign)}: ${foreign.join('')}`,
      );
    }
    const snapshot = {
      category: rows('categories', 'name', "id = 'cat-demo-starters'")[0].name,
      product: rows('products', 'name', "id LIKE 'prod-demo-%'")[0].name,
      manager: rows('users', 'name', "id = 'user-demo-manager'")[0].name,
      customer: rows('customers', 'name', "id = 'cust-demo-1'")[0].name,
    };
    snapshots.set(language, snapshot);
    if (language === 'zh-tw') {
      assert.equal(
        snapshot.category,
        '前菜',
        'Taiwan Traditional Chinese demo category is localized',
      );
      assert.equal(
        snapshot.product,
        '春捲',
        'Taiwan Traditional Chinese demo product is localized',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-demo-sweet-sour'")[0].name,
        '糖醋里肌',
        'Taiwan Traditional Chinese demo product uses Taiwan terminology',
      );
      assert.equal(
        snapshot.manager,
        '示範經理',
        'Taiwan Traditional Chinese demo manager is localized',
      );
      assert.equal(
        snapshot.customer,
        '李娜',
        'Taiwan Traditional Chinese demo customer is localized',
      );
      assert.deepEqual(
        rows('customers', 'phone', "id LIKE 'cust-demo-%' ORDER BY id").map(
          (customer) => customer.phone,
        ),
        ['+886912345678', '+886912345679', '+886912345670'],
        'Taiwan Traditional Chinese demo customers use Taiwan E.164 numbers',
      );
    }
    if (language === 'th') {
      assert.equal(snapshot.category, 'อาหารเริ่มต้น', 'Thai demo category is localized');
      assert.equal(snapshot.product, 'สะเต๊ะไก่', 'Thai demo satay uses the correct Thai spelling');
      assert.equal(
        rows('products', 'name', "id = 'prod-demo-pad-krapow'")[0].name,
        'ผัดกะเพราไก่',
        'Thai demo pad krapow uses restaurant terminology',
      );
      assert.equal(snapshot.manager, 'ผู้จัดการสาธิต', 'Thai demo manager is localized');
      assert.equal(snapshot.customer, 'สมชาย รักดี', 'Thai demo customer is localized');
      assert.deepEqual(
        rows('customers', 'phone, country_code', "id LIKE 'cust-demo-%' ORDER BY id").map(
          (customer) => [customer.phone, customer.country_code],
        ),
        [
          ['+66812345678', '+66'],
          ['+66812345679', '+66'],
          ['+66812345680', '+66'],
        ],
        'Thai demo customers use Thailand E.164 numbers independent of the selected store country',
      );
    }
    if (language === 'ne') {
      assert.equal(snapshot.category, 'स्टार्टर', 'Nepali demo category is localized');
      assert.equal(snapshot.product, 'समोसे', 'Nepali demo product is localized');
      assert.equal(
        rows('products', 'name', "id = 'prod-demo-dal-bhat'")[0].name,
        'दाल भात',
        'Nepali demo dal bhat uses Nepali restaurant terminology',
      );
      assert.equal(snapshot.manager, 'डेमो प्रबन्धक', 'Nepali demo manager is localized');
      assert.equal(snapshot.customer, 'अनिश अधिकारी', 'Nepali demo customer is localized');
      // The seeded dessert is स्याउ, which is Nepali for "apple", so the product
      // id and the merchant-visible label must name the same product. Pinning
      // the pairing in both directions means a future rename of either side
      // fails loudly instead of silently shipping an id/label mismatch.
      assert.equal(
        rows('products', 'name', "id = 'prod-demo-apple'")[0].name,
        'स्याउ',
        'Nepali demo apple id must still carry the स्याउ (apple) label',
      );
      assert.equal(
        rows('products', 'id', "name = 'स्याउ'")[0].id,
        'prod-demo-apple',
        'Nepali demo dessert id must still name the product its स्याउ (apple) label shows',
      );
      assert.deepEqual(
        rows('customers', 'phone, country_code', "id LIKE 'cust-demo-%' ORDER BY id").map(
          (customer) => [customer.phone, customer.country_code],
        ),
        [
          ['+9779812345678', '+977'],
          ['+9779812345679', '+977'],
          ['+9779812345680', '+977'],
        ],
        'Nepali demo customers use Nepal E.164 numbers independent of the selected store country',
      );
    }
    if (language === 'ha') {
      assert.equal(snapshot.category, 'Abincin farawa', 'Hausa demo category is localized');
      assert.equal(snapshot.product, 'Tsire Suya', 'Hausa demo product is localized');
      assert.equal(
        rows('products', 'name', "id = 'prod-demo-tuwo'")[0].name,
        'Tuwon Shinkafa',
        'Hausa demo tuwo uses Hausa restaurant terminology',
      );
      assert.equal(snapshot.manager, 'Manaja na Gwaji', 'Hausa demo manager is localized');
      assert.equal(snapshot.customer, 'Musa Ibrahim', 'Hausa demo customer is localized');
      assert.deepEqual(
        rows('customers', 'phone, country_code', "id LIKE 'cust-demo-%' ORDER BY id").map(
          (customer) => [customer.phone, customer.country_code],
        ),
        [
          ['+2348031234567', '+234'],
          ['+2348031234568', '+234'],
          ['+2348031234569', '+234'],
        ],
        'Hausa demo customers use Nigeria E.164 numbers independent of the selected store country',
      );
    }
    if (language === 'jv') {
      assert.equal(snapshot.category, 'Panganan Wiwitan', 'Javanese demo category is localized');
      assert.equal(snapshot.product, 'Sate Ayam', 'Javanese demo product is localized');
      assert.equal(
        rows('products', 'name', "id = 'prod-demo-sego-goreng'")[0].name,
        'Sego Goreng Jawa',
        'Javanese demo fried rice uses Javanese restaurant terminology',
      );
      assert.equal(snapshot.manager, 'Manajer Demo', 'Javanese demo manager is localized');
      assert.equal(snapshot.customer, 'Joko Susilo', 'Javanese demo customer is localized');
      assert.deepEqual(
        rows('customers', 'phone, country_code', "id LIKE 'cust-demo-%' ORDER BY id").map(
          (customer) => [customer.phone, customer.country_code],
        ),
        [
          ['+6281234567811', '+62'],
          ['+6281234567812', '+62'],
          ['+6281234567813', '+62'],
        ],
        'Javanese demo customers use Indonesia E.164 numbers independent of the selected store country',
      );
    }
    if (language === 'sw') {
      assert.equal(snapshot.category, 'Vitafunio vya Mwanzo', 'Swahili demo category is localized');
      assert.equal(snapshot.product, 'Sambusa za Nyama', 'Swahili demo product is localized');
      assert.equal(
        rows('products', 'name', "id = 'prod-demo-pilau'")[0].name,
        'Pilau ya Nyama',
        'Swahili demo pilau uses Swahili restaurant terminology',
      );
      assert.equal(snapshot.manager, 'Meneja wa Mfano', 'Swahili demo manager is localized');
      assert.equal(snapshot.customer, 'Juma Bakari', 'Swahili demo customer is localized');
      assert.deepEqual(
        rows('customers', 'phone, country_code', "id LIKE 'cust-demo-%' ORDER BY id").map(
          (customer) => [customer.phone, customer.country_code],
        ),
        [
          ['+254712345678', '+254'],
          ['+254712345679', '+254'],
          ['+254712345680', '+254'],
        ],
        'Swahili demo customers use Kenya E.164 numbers independent of the selected store country',
      );
    }
    if (language === 'te') {
      assert.equal(snapshot.category, 'స్టార్టర్లు', 'Telugu demo category is localized');
      assert.equal(snapshot.product, 'పునుగులు', 'Telugu demo product is localized');
      assert.equal(
        rows('products', 'name', "id = 'prod-demo-hyderabadi-biryani'")[0].name,
        'హైదరాబాదీ బిర్యానీ',
        'Telugu demo biryani uses Telugu restaurant terminology',
      );
      assert.equal(snapshot.manager, 'డెమో మేనేజర్', 'Telugu demo manager is localized');
      assert.equal(snapshot.customer, 'రవి కుమార్', 'Telugu demo customer is localized');
      assert.deepEqual(
        rows('customers', 'phone, country_code', "id LIKE 'cust-demo-%' ORDER BY id").map(
          (customer) => [customer.phone, customer.country_code],
        ),
        [
          ['+919876543210', '+91'],
          ['+919876543211', '+91'],
          ['+919876543212', '+91'],
        ],
        'Telugu demo customers use India E.164 numbers',
      );
    }
    if (language === 'hi') {
      assert.equal(snapshot.category, 'स्टार्टर', 'Hindi demo category is localized');
      assert.equal(snapshot.product, 'पनीर टिक्का', 'Hindi demo product is localized');
      assert.equal(snapshot.manager, 'डेमो मैनेजर', 'Hindi demo manager is localized');
      assert.equal(snapshot.customer, 'आरव शर्मा', 'Hindi demo customer is localized');
      assert.deepEqual(
        rows('customers', 'phone', "id LIKE 'cust-demo-%' ORDER BY id").map(
          (customer) => customer.phone,
        ),
        ['+919876543210', '+919876543211', '+919876543212'],
        'Hindi demo customers use India E.164 numbers',
      );
    }
    if (language === 'mr') {
      assert.equal(snapshot.category, 'स्टार्टर', 'Marathi demo category is localized');
      assert.equal(snapshot.product, 'कांदा भजी', 'Marathi demo product is localized');
      assert.equal(
        rows('products', 'name', "id = 'prod-demo-misal-pav'")[0].name,
        'मिसळ पाव',
        'Marathi demo misal pav uses Marathi restaurant terminology',
      );
      assert.equal(snapshot.manager, 'डेमो व्यवस्थापक', 'Marathi demo manager is localized');
      assert.equal(snapshot.customer, 'रोहन देशमुख', 'Marathi demo customer is localized');
      assert.deepEqual(
        rows('customers', 'phone, country_code', "id LIKE 'cust-demo-%' ORDER BY id").map(
          (customer) => [customer.phone, customer.country_code],
        ),
        [
          ['+919820123456', '+91'],
          ['+919820123457', '+91'],
          ['+919820123458', '+91'],
        ],
        'Marathi demo customers use India E.164 numbers',
      );
    }
    if (language === 'pa') {
      assert.equal(snapshot.category, 'ਸਟਾਰਟਰ', 'Punjabi demo category is localized');
      assert.equal(snapshot.product, 'ਪਨੀਰ ਟਿੱਕਾ', 'Punjabi demo product is localized');
      assert.equal(
        rows('products', 'name', "id = 'prod-demo-dal-makhani'")[0].name,
        'ਦਾਲ ਮੱਖਣੀ',
        'Punjabi demo dal makhani uses Punjabi restaurant terminology',
      );
      assert.equal(snapshot.manager, 'ਡੈਮੋ ਮੈਨੇਜਰ', 'Punjabi demo manager is localized');
      assert.equal(snapshot.customer, 'ਹਰਪ੍ਰੀਤ ਸਿੰਘ', 'Punjabi demo customer is localized');
      assert.deepEqual(
        rows('customers', 'phone', "id LIKE 'cust-demo-%' ORDER BY id").map(
          (customer) => customer.phone,
        ),
        ['+919876543210', '+919876543211', '+919876543212'],
        'Punjabi demo customers use India E.164 numbers',
      );
    }
    if (language === 'ta') {
      assert.equal(snapshot.category, 'தொடக்க உணவுகள்', 'Tamil demo category is localized');
      assert.equal(snapshot.product, 'மெது வடை', 'Tamil demo product is localized');
      assert.equal(
        rows('products', 'name', "id = 'prod-demo-masala-dosa'")[0].name,
        'மசாலா தோசை',
        'Tamil demo masala dosa uses Tamil restaurant terminology',
      );
      assert.equal(snapshot.manager, 'மாதிரி மேலாளர்', 'Tamil demo manager is localized');
      assert.equal(snapshot.customer, 'கார்த்திக் சுப்பிரமணியன்', 'Tamil demo customer is localized');
      assert.deepEqual(
        rows('customers', 'phone', "id LIKE 'cust-demo-%' ORDER BY id").map(
          (customer) => customer.phone,
        ),
        ['+919876543210', '+919876543211', '+919876543212'],
        'Tamil demo customers use India E.164 numbers',
      );
    }
    if (language === 'bn') {
      assert.equal(snapshot.category, 'স্টার্টার', 'Bengali demo category is localized');
      assert.equal(snapshot.product, 'ফুচকা', 'Bengali demo product is localized');
      assert.equal(
        rows('products', 'name', "id = 'prod-demo-bhuna-khichuri'")[0].name,
        'ভুনা খিচুড়ি',
        'Bengali demo bhuna khichuri is labeled correctly',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-demo-ilish-bhaja'")[0].name,
        'ইলিশ ভাজা',
        'Bengali demo fried hilsa is labeled correctly',
      );
      assert.equal(snapshot.manager, 'ম্যানেজার ডেমো', 'Bengali demo manager is localized');
      assert.equal(snapshot.customer, 'রাফেকুল ইসলাম', 'Bengali demo customer is localized');
      assert.deepEqual(
        rows('customers', 'phone', "id LIKE 'cust-demo-%' ORDER BY id").map(
          (customer) => customer.phone,
        ),
        ['+8801712345678', '+8801712345679', '+8801712345680'],
        'Bengali demo customers use Bangladesh E.164 numbers',
      );
    }
    if (language === 'sq') {
      assert.equal(snapshot.category, 'Aperitive', 'Albanian demo category is localized');
      assert.equal(snapshot.product, 'Sata me pulë', 'Albanian demo product is localized');
      assert.equal(
        rows('products', 'name', "id = 'prod-demo-burrek'")[0].name,
        'Byrek me djathë',
        'Albanian demo byrek is labeled correctly',
      );
      assert.equal(snapshot.manager, 'Menaxher Demo', 'Albanian demo manager is localized');
      assert.equal(snapshot.customer, 'Arben Krasni', 'Albanian demo customer is localized');
      assert.deepEqual(
        rows('customers', 'phone', "id LIKE 'cust-demo-%' ORDER BY id").map(
          (customer) => customer.phone,
        ),
        ['+355671234567', '+355691234567', '+355681234567'],
        'Albanian demo customers use Albania E.164 numbers',
      );
    }
    if (language === 'vi') {
      assert.equal(snapshot.category, 'Khai vị', 'Vietnamese demo category is localized');
      assert.equal(snapshot.product, 'Nem rán', 'Vietnamese demo product is localized');
      assert.equal(
        rows('products', 'name', "id = 'prod-demo-pho-bo'")[0].name,
        'Phở bò',
        'Vietnamese demo phở bò is labeled correctly',
      );
      assert.equal(snapshot.manager, 'Quản lý Demo', 'Vietnamese demo manager is localized');
      assert.equal(snapshot.customer, 'Nguyễn Minh Anh', 'Vietnamese demo customer is localized');
      assert.deepEqual(
        rows('customers', 'phone, country_code', "id LIKE 'cust-demo-%' ORDER BY id").map(
          (customer) => [customer.phone, customer.country_code],
        ),
        [
          ['+84912345678', '+84'],
          ['+84912345679', '+84'],
          ['+84912345680', '+84'],
        ],
        'Vietnamese demo customers use Vietnam E.164 numbers independent of the selected store country',
      );
      for (const phone of ['+84912345678', '+84912345679', '+84912345680']) {
        assert.equal(
          parsePhoneE164(phone, 'IN')?.e164,
          phone,
          `${language}: ${phone} remains valid E.164 with a non-Vietnam default country`,
        );
      }
    }
    if (language === 'ur') {
      assert.equal(snapshot.category, 'اسٹارٹرز', 'Urdu demo category is localized');
      assert.equal(snapshot.product, 'پنیر ٹکّا', 'Urdu demo product is localized');
      assert.equal(snapshot.manager, 'ڈیمو منیجر', 'Urdu demo manager is localized');
      assert.equal(snapshot.customer, 'عمر احمد', 'Urdu demo customer is localized');
      assert.deepEqual(
        rows('customers', 'phone, country_code', "id LIKE 'cust-demo-%' ORDER BY id").map(
          (customer) => [customer.phone, customer.country_code],
        ),
        [
          ['+923001234567', '+92'],
          ['+923001234568', '+92'],
          ['+923001234569', '+92'],
        ],
        'Urdu demo customers use Pakistan E.164 numbers independent of the selected store country',
      );
    }
    assert.equal(
      rows('customers', 'id', 'is_active = 1').length,
      3,
      `${language}: demo setup seeds customers`,
    );
    assert.equal(
      rows('tables', 'id', "id LIKE 'tbl-demo-%'").length,
      4,
      `${language}: demo FineDine setup seeds tables`,
    );

    if (language === 'ru') {
      assert.equal(snapshot.category, 'Закуски', 'Russian demo category is localized');
      assert.equal(snapshot.product, 'Шашлык из панира', 'Russian demo product is localized');
      assert.equal(
        rows('products', 'name', "id = 'prod-demo-butter-chicken'")[0].name,
        'Курица в сливочном соусе',
        'Russian butter chicken uses restaurant terminology',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-demo-jeera-rice'")[0].name,
        'Рис с кумином',
        'Russian jeera rice uses the correct cumin terminology',
      );
      assert.equal(snapshot.manager, 'Демо-менеджер', 'Russian demo manager is localized');
      assert.equal(snapshot.customer, 'Иван Петров', 'Russian demo customer is localized');
      assert.deepEqual(
        rows('customers', 'phone, country_code', "id LIKE 'cust-demo-%' ORDER BY id").map(
          (customer) => [customer.phone, customer.country_code],
        ),
        [
          ['+79161234567', '+7'],
          ['+79161234568', '+7'],
          ['+79161234569', '+7'],
        ],
        'Russian demo customers use Russia E.164 numbers independent of the selected store country',
      );
      assert.equal(
        rows('tables', 'number', "id = 'tbl-demo-1'")[0].number,
        'С1',
        'Russian demo table label is localized',
      );
    }
    if (language === 'uk') {
      assert.equal(snapshot.category, 'Закуски', 'Ukrainian demo category is localized');
      assert.equal(snapshot.product, 'Деруни зі сметаною', 'Ukrainian demo product is localized');
      assert.equal(
        rows('products', 'name', "id = 'prod-demo-borshch'")[0].name,
        'Український борщ',
        'Ukrainian demo borshch uses Ukrainian restaurant terminology',
      );
      assert.equal(
        rows('products', 'name', "id = 'prod-demo-kyiv-cutlet'")[0].name,
        'Котлета по-київськи',
        'Ukrainian demo Kyiv cutlet uses Ukrainian restaurant terminology',
      );
      assert.equal(snapshot.manager, 'Демо-менеджер', 'Ukrainian demo manager is localized');
      assert.equal(snapshot.customer, 'Олена Коваленко', 'Ukrainian demo customer is localized');
      assert.deepEqual(
        rows('customers', 'phone, country_code', "id LIKE 'cust-demo-%' ORDER BY id").map(
          (customer) => [customer.phone, customer.country_code],
        ),
        [
          ['+380501234567', '+380'],
          ['+380501234568', '+380'],
          ['+380501234569', '+380'],
        ],
        'Ukrainian demo customers use Ukraine E.164 numbers independent of the selected store country',
      );
      assert.equal(
        rows('tables', 'number', "id = 'tbl-demo-1'")[0].number,
        'С1',
        'Ukrainian demo table label is localized',
      );
    }
    if (englishIdenticalSeeds.has(language)) {
      assert.deepEqual(
        snapshot,
        snapshots.get('en') ?? snapshot,
        `${language}: seed data follows the documented English-identical allowlist`,
      );
    } else if (language !== 'en') {
      const english = snapshots.get('en');
      assert.ok(english, 'English baseline is available before localized locale checks');
      assert.notEqual(
        snapshot.category,
        english.category,
        `${language}: demo category is localized`,
      );
      assert.notEqual(snapshot.product, english.product, `${language}: demo product is localized`);
      assert.notEqual(
        snapshot.manager,
        english.manager,
        `${language}: demo staff name is localized`,
      );
      assert.notEqual(
        snapshot.customer,
        english.customer,
        `${language}: demo customer name is localized`,
      );
    }

    // The seed inserts are INSERT OR IGNORE, so the country-independent pass
    // needs its own database rather than a second call on the seeded one.
    resetDatabase();
    seedSetupProfile(getDatabase(), 'demo', 'finedine', language, FOREIGN_SEED_COUNTRY);
    const foreignCustomers = rows(
      'customers',
      'phone, phone_digits, country_code',
      'is_active = 1',
    );
    assert.equal(
      foreignCustomers.length,
      3,
      `${language}: demo setup seeds customers in a ${FOREIGN_SEED_COUNTRY} store`,
    );
    for (const customer of foreignCustomers) {
      const parsed = parsePhoneE164(customer.phone, FOREIGN_SEED_COUNTRY);
      assert.ok(
        parsed,
        `${language}: demo customer phone ${customer.phone} must be valid E.164 in a ${FOREIGN_SEED_COUNTRY} store`,
      );
      assert.equal(
        customer.phone,
        `+${customer.phone_digits}`,
        `${language}: demo customer phone and digits must agree in a ${FOREIGN_SEED_COUNTRY} store`,
      );
      assert.equal(
        customer.country_code,
        parsed.countryCode,
        `${language}: demo customer country code must follow the phone number in a ${FOREIGN_SEED_COUNTRY} store`,
      );
    }
  }

  resetDatabase();
  seedSetupProfile(getDatabase(), 'demo', 'qsr', 'es', 'TR');
  const selectedCountryCustomer = rows('customers', 'phone, country_code', "id = 'cust-demo-1'")[0];
  assert.equal(
    selectedCountryCustomer.country_code,
    '+54',
    'E.164 demo phone country remains independent of the selected Turkish store country',
  );
  assert.equal(
    selectedCountryCustomer.phone,
    '+541145678901',
    'Spanish demo phone remains E.164 in a non-Argentina store',
  );

  resetDatabase();
  seedSetupProfile(getDatabase(), 'demo', 'qsr', 'es', 'IN');
  const explicitCountryCustomer = rows('customers', 'phone, country_code', "id = 'cust-demo-1'")[0];
  assert.equal(
    explicitCountryCustomer.country_code,
    '+54',
    'E.164 demo phone country is not derived from the selected Indian store country',
  );
  assert.equal(
    explicitCountryCustomer.phone,
    '+541145678901',
    'Spanish demo phone remains E.164 in a non-Argentina store',
  );

  const filipinoArabicWarning = translate('fil', 'printWarnings.arabicShapingHint');
  assert.equal(
    filipinoArabicWarning.includes('Your printer'),
    false,
    'Filipino Arabic warning is not mixed English/Filipino',
  );
  assert.equal(
    filipinoArabicWarning.includes('I-enable'),
    false,
    'Filipino Arabic warning uses localized imperative wording',
  );
  assert.equal(
    translate('de', 'setup.flowTitle'),
    'Wie bedienen Sie Ihre Gäste?',
    'German setup asks how guests are served',
  );
  assert.equal(
    translate('de', 'setup.dineInPayTitle'),
    'Wann zahlen Gäste im Restaurant?',
    'German dine-in payment question uses the same wording as the dine-in order type',
  );
  assert.ok(
    translate('de', 'setup.dineInPayTitle')
      .toLowerCase()
      .includes(translate('de', 'pos.orderTypeDineIn').toLowerCase()),
  );
  assert.match(
    translate('de', 'setup.expressDetails'),
    /Tische, wenn Gäste im Restaurant erst nach dem Essen zahlen/,
  );
  assert.equal(
    translate('de', 'print.pleaseComeAgain'),
    'Bitte kommen Sie wieder!',
    'German receipt semantic string asks guests to return',
  );

  // The generated print-label boundary preserves the existing Spanish and
  // Portuguese fallback coverage independently of country defaults.
  assert.equal(printLabel('es', 'print.taxInvoiceTitle'), 'FACTURA CON IMPUESTOS');
  assert.equal(printLabel('pt', 'print.thankYouShort'), 'Obrigado!');

  // Russian cardinal plural branches must render the one/few/many forms, not
  // merely pass structural ICU parsing.
  assert.equal(translate('ru', 'pos.addToOrder', { count: 1 }), 'Добавить 1 товар в заказ');
  assert.equal(translate('ru', 'pos.addToOrder', { count: 2 }), 'Добавить 2 товара в заказ');
  assert.equal(translate('ru', 'pos.addToOrder', { count: 5 }), 'Добавить 5 товаров в заказ');
  assert.equal(
    translate('ru', 'kds.itemsUpdateFailed', { count: 1 }),
    'Не удалось обновить 1 элемент. Доска обновлена.',
  );
  assert.equal(
    translate('ru', 'kds.itemsUpdateFailed', { count: 2 }),
    'Не удалось обновить 2 элемента. Доска обновлена.',
  );
  assert.equal(
    translate('ru', 'kds.itemsUpdateFailed', { count: 5 }),
    'Не удалось обновить 5 элементов. Доска обновлена.',
  );
  assert.equal(
    translate('ru', 'auth.attemptsRemaining', { count: 1 }),
    'До блокировки осталось попыток: 1',
  );
  assert.equal(translate('ru', 'dashboard.ordersCount', { count: 1 }), 'Заказов: 1');
  assert.equal(translate('ru', 'pos.tableSeats', { count: 1 }), 'Мест: 1');
  assert.equal(translate('ru', 'settings.printColumnsShort', { cols: 32 }), 'Столбцов: 32');
  assert.equal(
    translate('ru', 'settings.fixesAppliedPartial', { applied: 1, failed: 0 }),
    'Исправлений применено: 1; ошибок: 0',
  );

  // Ukrainian cardinal plural branches and count-safe labels must render one/few/many forms cleanly.
  assert.equal(translate('uk', 'pos.addToOrder', { count: 1 }), 'Додати 1 позицію до замовлення');
  assert.equal(translate('uk', 'pos.addToOrder', { count: 2 }), 'Додати 2 позиції до замовлення');
  assert.equal(translate('uk', 'pos.addToOrder', { count: 5 }), 'Додати 5 позицій до замовлення');
  assert.equal(
    translate('uk', 'kds.itemsUpdateFailed', { count: 1 }),
    'Не вдалося оновити 1 позицію. Дошку оновлено.',
  );
  assert.equal(
    translate('uk', 'kds.itemsUpdateFailed', { count: 2 }),
    'Не вдалося оновити 2 позиції. Дошку оновлено.',
  );
  assert.equal(
    translate('uk', 'kds.itemsUpdateFailed', { count: 5 }),
    'Не вдалося оновити 5 позицій. Дошку оновлено.',
  );
  assert.equal(
    translate('uk', 'auth.attemptsRemaining', { count: 1 }),
    'До блокування залишилося спроб: 1',
  );
  assert.equal(translate('uk', 'dashboard.ordersCount', { count: 1 }), 'Замовлень: 1');
  assert.equal(translate('uk', 'pos.tableSeats', { count: 1 }), 'Місць: 1');
  assert.equal(translate('uk', 'settings.printColumnsShort', { cols: 32 }), 'Стовпців: 32');
  assert.equal(
    translate('uk', 'settings.fixesAppliedPartial', { applied: 1, failed: 0 }),
    'Виправлень застосовано: 1; помилок: 0',
  );

  for (const language of languages) {
    assert.notEqual(
      translate(language, 'printTest.optionBasicReceipt'),
      'printTest.optionBasicReceipt',
      `${language}: basic receipt label resolves`,
    );
    assert.notEqual(
      translate(language, 'printTest.optionWebPrint'),
      'printTest.optionWebPrint',
      `${language}: web print label resolves`,
    );
    assert.notEqual(
      translate(language, 'printTest.kitchenStation'),
      'printTest.kitchenStation',
      `${language}: kitchen station label resolves`,
    );
    assert.notEqual(
      translate(language, 'printWarnings.languageLoadError', { languages: 'fa' }),
      'printWarnings.languageLoadError',
      `${language}: locale-load warning resolves`,
    );
  }

  console.log(
    'Phase 7 setup/demo, allowlist, country decoupling, fallback, warning, and print-test checks passed.',
  );
}

run()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    try {
      closeDatabase();
    } catch {
      /* already closed */
    }
    fs.rmSync(testDir, { recursive: true, force: true });
    Module._load = originalLoad;
  });
