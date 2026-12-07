/**
 * RTL/LTR Setup, Auth, and Settings regression test (Batch D, Refs #241).
 *
 * Builds on the shared direction foundation guarded by `rtl-foundation.test.ts`
 * (Batch C) and extends the same guarantees to the Setup wizard, the auth
 * screens (login / recover), and the Settings screens + dialogs:
 *
 *   1. These screens must not use physical left/right utilities for
 *      content-flow layout (margin, padding, alignment, borders). The shared
 *      logical equivalents (`ms/me/ps/pe/start/end/text-start/text-end/
 *      border-s/border-e`) render identically in LTR and mirror under
 *      `dir="rtl"`, so any remaining physical utility is a regression.
 *
 *      A small per-file allowlist covers genuinely physical cases: the
 *      fixed "unsaved changes" save bar in Settings is horizontally
 *      centered with `left-1/2 -translate-x-1/2`, which is physical
 *      centering that stays centered in both directions.
 *
 *   2. Directional navigation arrows (`ArrowLeft` / `ArrowRight`) must carry
 *      the shared `.rtl-flip` class so they mirror under `[dir="rtl"]`
 *      (back/forward arrows point the correct way in Persian).
 *
 *   3. The shared `Ltr` component must keep rendering `dir="ltr"` with the
 *      `.ltr-island` class through its polymorphic `as` prop (`a`, `code`),
 *      which the Settings screens rely on for URL anchors and code values.
 *
 * Run: npm run test:rtl-setup-auth-settings
 */

import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.join(__dirname, '..');
const Module = require('module');
const frontendRequire = Module.createRequire(path.join(ROOT, 'frontend/package.json'));

/** Batch D screen files that must use logical direction utilities. */
const SCREEN_FILES = [
  'frontend/src/app/setup/page.tsx',
  'frontend/src/app/auth/login/page.tsx',
  'frontend/src/app/auth/recover/page.tsx',
  'frontend/src/app/(dashboard)/settings/page.tsx',
  'frontend/src/components/settings/AboutSettingsTab.tsx',
  'frontend/src/components/settings/AccountSettingsTab.tsx',
  'frontend/src/components/settings/AppearanceSettingsTab.tsx',
  'frontend/src/components/settings/DiscountsSettingsTab.tsx',
  'frontend/src/components/settings/KdsSettingsTab.tsx',
  'frontend/src/components/settings/KitchenStationsSettingsTab.tsx',
  'frontend/src/components/settings/LoyaltySettingsTab.tsx',
  'frontend/src/components/settings/MobileAccessSettingsTab.tsx',
  'frontend/src/components/settings/PosWorkflowSettingsTab.tsx',
  'frontend/src/components/settings/PrivacySettingsTab.tsx',
  'frontend/src/components/settings/ServerAppSettingsTab.tsx',
  'frontend/src/components/settings/SettingsTabErrorBoundary.tsx',
  'frontend/src/components/settings/SettingsTabSkeleton.tsx',
  'frontend/src/components/settings/UpdatesSettingsTab.tsx',
  'frontend/src/components/settings/TaxConfigurationPanel.tsx',
  'frontend/src/components/settings/PaymentMethodsSettings.tsx',
  'frontend/src/components/settings/InitializeDatabaseDialog.tsx',
  'frontend/src/components/settings/HealthCheckDialog.tsx',
  'frontend/src/components/settings/MasterPinPrompt.tsx',
  'frontend/src/components/settings/WhatsAppEnableCard.tsx',
];

/**
 * Physical directional utilities that must be converted to logical ones in the
 * batch screens. Same rule set as the shared foundation test.
 */
const PHYSICAL_UTIL_RE =
  /\b(ml|mr|pl|pr|border-l|border-r|rounded-l|rounded-r|left|right)-[0-9a-zA-Z.]+|\btext-(left|right)\b/g;

/**
 * Per-file allowlist of physical utilities that are genuinely intentional.
 * Each entry documents why it stays physical.
 */
const ALLOWLIST: Record<string, string[]> = {
  'page.tsx': [
    // Fixed "unsaved changes" save bar — physical horizontal centering
    // (left-1/2 -translate-x-1/2) stays centered in both directions. The
    // scanner captures the class prefix `left-1` from `left-1/2`.
    'left-1',
  ],
};

function loadLtrComponent(): {
  Ltr: any;
  React: typeof import('react');
  ReactDOMServer: typeof import('react-dom/server');
} {
  const moduleApi = require('module') as {
    _resolveFilename: (...args: any[]) => string;
  };
  const originalResolveFilename = moduleApi._resolveFilename;

  moduleApi._resolveFilename = function (
    request: string,
    parent: any,
    isMain: boolean,
    options?: any,
  ) {
    let resolvedRequest = request;
    if (request.startsWith('@/')) {
      resolvedRequest = path.resolve(ROOT, 'frontend/src', request.slice(2));
    } else if (request.startsWith('@print/')) {
      resolvedRequest = path.resolve(ROOT, 'shared/print', request.slice('@print/'.length));
    }
    return originalResolveFilename.call(this, resolvedRequest, parent, isMain, options);
  };

  try {
    const React = frontendRequire('react');
    const ReactDOMServer = frontendRequire('react-dom/server');
    const { Ltr } = require('../frontend/src/components/layout/Ltr');
    return { Ltr, React, ReactDOMServer };
  } finally {
    moduleApi._resolveFilename = originalResolveFilename;
  }
}

function assert(condition: boolean, msg: string): void {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}

async function run(): Promise<void> {
  console.log('RTL/LTR Setup, Auth, and Settings checks:');

  // 1. Batch screens use logical direction utilities (or are allowlisted).
  let totalPhysical = 0;
  for (const file of SCREEN_FILES) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const matches = src.match(PHYSICAL_UTIL_RE) ?? [];
    const allowed = ALLOWLIST[path.basename(file)] ?? [];
    const violations = matches.filter((m) => !allowed.includes(m));
    if (violations.length) {
      console.error(`\nPhysical direction utilities in ${file}:`);
      for (const v of violations) console.error(`  - ${v}`);
      assert(false, `physical direction utilities remain in ${file}`);
    }
    totalPhysical += matches.length;
  }
  console.log(
    `  ✓ batch screens use logical direction utilities (${totalPhysical} allowlisted physical cases)`,
  );

  // 2. Directional navigation arrows carry `.rtl-flip`.
  const arrowFiles = SCREEN_FILES.filter((f) => {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    return /\bArrow(Left|Right)\b/.test(src);
  });
  for (const file of arrowFiles) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    // Match the full JSX opening tag (`<Arrow…`) across line wraps, not imports.
    for (const match of src.matchAll(/<Arrow(Left|Right)\b(?:[^>"'<]|"[^"]*"|'[^']*')*>/g)) {
      if (!match[0].includes('rtl-flip')) {
        const line = src.slice(0, match.index ?? 0).split('\n').length;
        assert(
          false,
          `${file}:${line} uses a directional arrow without rtl-flip: ${match[0].trim()}`,
        );
      }
    }
  }
  console.log(`  ✓ directional arrows carry rtl-flip (${arrowFiles.length} file(s) with arrows)`);

  // 3. The shared Ltr component renders dir="ltr" LTR islands through its
  //    polymorphic `as` prop (a, code) used by Settings.
  const { Ltr, React, ReactDOMServer } = loadLtrComponent();
  assert(typeof Ltr === 'function', 'Ltr component must be exported as a function');

  const anchorRender = ReactDOMServer.renderToStaticMarkup(
    React.createElement(
      Ltr,
      {
        as: 'a',
        href: 'http://192.168.1.5:3001',
        target: '_blank',
        rel: 'noopener noreferrer',
        className: 'block font-mono text-sm break-all',
      },
      'http://192.168.1.5:3001',
    ),
  );
  assert(
    anchorRender ===
      '<a dir="ltr" class="ltr-island block font-mono text-sm break-all" href="http://192.168.1.5:3001" target="_blank" rel="noopener noreferrer">http://192.168.1.5:3001</a>',
    `Ltr as="a" must render an anchor with dir="ltr" and ltr-island, got: ${anchorRender}`,
  );

  const codeRender = ReactDOMServer.renderToStaticMarkup(
    React.createElement(Ltr, { as: 'code', className: 'text-xs' }, 'cat_standard'),
  );
  assert(
    codeRender === '<code dir="ltr" class="ltr-island text-xs">cat_standard</code>',
    `Ltr as="code" must render a code element with dir="ltr" and ltr-island, got: ${codeRender}`,
  );

  console.log('  ✓ Ltr polymorphic rendering (as="a", as="code") verified through React interface');

  // 4. getBrowserLanguage resolves registered browser locales and falls back to English.
  const i18nModule = (() => {
    const moduleApi = require('module') as {
      _resolveFilename: (...args: any[]) => string;
    };
    const originalResolveFilename = moduleApi._resolveFilename;
    moduleApi._resolveFilename = function (
      request: string,
      parent: any,
      isMain: boolean,
      options?: any,
    ) {
      let resolvedRequest = request;
      if (request.startsWith('@/')) {
        resolvedRequest = path.resolve(ROOT, 'frontend/src', request.slice(2));
      } else if (request.startsWith('@print/')) {
        resolvedRequest = path.resolve(ROOT, 'shared/print', request.slice('@print/'.length));
      }
      return originalResolveFilename.call(this, resolvedRequest, parent, isMain, options);
    };
    try {
      return require('../frontend/src/lib/i18n');
    } finally {
      moduleApi._resolveFilename = originalResolveFilename;
    }
  })();

  function withNavigatorLanguage(
    lang: string | undefined,
    fn: () => void,
    languages?: string[],
  ): void {
    const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const originalNav = (globalThis as any).navigator;
    try {
      Object.defineProperty(globalThis, 'navigator', {
        value: lang !== undefined ? { language: lang, languages: languages ?? [lang] } : undefined,
        configurable: true,
        writable: true,
      });
      fn();
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(globalThis, 'navigator', originalDescriptor);
      } else {
        Object.defineProperty(globalThis, 'navigator', {
          value: originalNav,
          configurable: true,
          writable: true,
        });
      }
    }
  }

  withNavigatorLanguage('fa-IR', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'fa',
      'getBrowserLanguage must return "fa" for fa-IR',
    );
  });
  withNavigatorLanguage('fa', () => {
    assert(i18nModule.getBrowserLanguage() === 'fa', 'getBrowserLanguage must return "fa" for fa');
  });
  withNavigatorLanguage('fa-AF', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'fa',
      'getBrowserLanguage must return "fa" for fa-AF',
    );
  });
  withNavigatorLanguage('ur-PK', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'ur',
      'getBrowserLanguage must return "ur" for ur-PK',
    );
  });
  withNavigatorLanguage('ur', () => {
    assert(i18nModule.getBrowserLanguage() === 'ur', 'getBrowserLanguage must return "ur" for ur');
  });
  withNavigatorLanguage('ur-IN', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'ur',
      'getBrowserLanguage must return "ur" for ur-IN',
    );
  });
  withNavigatorLanguage('es-ES', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'es',
      'getBrowserLanguage must return "es" for es-ES',
    );
  });
  withNavigatorLanguage('pt-BR', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'pt',
      'getBrowserLanguage must return "pt" for pt-BR',
    );
  });
  withNavigatorLanguage('ru-RU', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'ru',
      'getBrowserLanguage must return "ru" for ru-RU',
    );
  });
  withNavigatorLanguage('pt-PT', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'pt',
      'getBrowserLanguage must preserve same-script regional fallback for pt-PT',
    );
  });
  withNavigatorLanguage('de-CH', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'de',
      'getBrowserLanguage must preserve same-script regional fallback for de-CH',
    );
  });
  withNavigatorLanguage('zh-TW-u-nu-latn', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'zh-tw',
      'getBrowserLanguage must ignore extensions when matching zh-TW',
    );
  });
  withNavigatorLanguage('zh-Hant-TW-u-ca-chinese', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'zh-tw',
      'getBrowserLanguage must maximize zh-Hant-TW without its extensions',
    );
  });
  withNavigatorLanguage('zh-Hans-CN-u-nu-latn', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'zh',
      'getBrowserLanguage must match a Unicode-extension tag to the registered zh-CN bundle',
    );
  });
  withNavigatorLanguage('zh-TW', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'zh-tw',
      'getBrowserLanguage must return "zh-tw" for zh-TW',
    );
  });
  withNavigatorLanguage('zh-Hant-TW', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'zh-tw',
      'getBrowserLanguage must return "zh-tw" for zh-Hant-TW',
    );
  });
  withNavigatorLanguage('zh', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'zh',
      'bare zh must preserve the registered Simplified Chinese fallback',
    );
  });
  withNavigatorLanguage('zh-CN', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'zh',
      'zh-CN must preserve the Simplified Chinese bundle',
    );
  });
  withNavigatorLanguage('nl-NL', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'nl',
      'getBrowserLanguage must return "nl" for nl-NL',
    );
  });
  withNavigatorLanguage('hi-IN', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'hi',
      'getBrowserLanguage must return "hi" for hi-IN',
    );
  });
  withNavigatorLanguage('bn-BD', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'bn',
      'getBrowserLanguage must return "bn" for bn-BD',
    );
  });
  withNavigatorLanguage('bn-IN', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'bn',
      'getBrowserLanguage must return "bn" for bn-IN',
    );
  });
  withNavigatorLanguage('en-US', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'en',
      'getBrowserLanguage must return "en" for en-US',
    );
  });
  withNavigatorLanguage('fr-FR', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'fr',
      'getBrowserLanguage must return "fr" for fr-FR',
    );
  });
  withNavigatorLanguage('sq-AL', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'sq',
      'getBrowserLanguage must return "sq" for sq-AL',
    );
  });
  withNavigatorLanguage('sq', () => {
    assert(i18nModule.getBrowserLanguage() === 'sq', 'getBrowserLanguage must return "sq" for sq');
  });
  withNavigatorLanguage(
    'vi-VN',
    () => {
      assert(
        i18nModule.getBrowserLanguage() === 'vi',
        'getBrowserLanguage must return "vi" for vi-VN',
      );
    },
    ['vi-VN', 'en-US'],
  );
  withNavigatorLanguage('vi', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'vi',
      'getBrowserLanguage must return "vi" for bare vi',
    );
  });
  withNavigatorLanguage('th-TH', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'th',
      'getBrowserLanguage must return "th" for th-TH',
    );
  });
  withNavigatorLanguage('th', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'th',
      'getBrowserLanguage must return "th" for bare th',
    );
  });
  withNavigatorLanguage('ne-NP', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'ne',
      'getBrowserLanguage must return "ne" for ne-NP',
    );
  });
  withNavigatorLanguage('ne', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'ne',
      'getBrowserLanguage must return "ne" for bare ne',
    );
  });
  withNavigatorLanguage('hi-NP', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'hi',
      'hi-NP must keep the Hindi bundle; a registered Devanagari sibling must not hijack it',
    );
  });
  withNavigatorLanguage('ne-IN', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'ne',
      'ne-IN must resolve through the same-script regional fallback to ne-NP',
    );
  });
  withNavigatorLanguage('ha-NG', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'ha',
      'getBrowserLanguage must return "ha" for ha-NG',
    );
  });
  withNavigatorLanguage('ha', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'ha',
      'getBrowserLanguage must return "ha" for bare ha',
    );
  });
  withNavigatorLanguage('ha-NE', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'ha',
      'ha-NE must resolve through the same-script regional fallback to ha-NG',
    );
  });
  withNavigatorLanguage('jv-ID', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'jv',
      'getBrowserLanguage must return "jv" for jv-ID',
    );
  });
  withNavigatorLanguage('jv', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'jv',
      'getBrowserLanguage must return "jv" for bare jv',
    );
  });
  withNavigatorLanguage('mr-IN', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'mr',
      'getBrowserLanguage must return "mr" for mr-IN',
    );
  });
  withNavigatorLanguage('mr', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'mr',
      'getBrowserLanguage must return "mr" for bare mr',
    );
  });
  withNavigatorLanguage('sw-KE', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'sw',
      'getBrowserLanguage must return "sw" for sw-KE',
    );
  });
  withNavigatorLanguage('sw', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'sw',
      'getBrowserLanguage must return "sw" for bare sw',
    );
  });
  withNavigatorLanguage('sw-TZ', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'sw',
      'sw-TZ must resolve through the same-script regional fallback to sw-KE',
    );
  });
  withNavigatorLanguage('pa-IN', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'pa',
      'getBrowserLanguage must return "pa" for pa-IN',
    );
  });
  withNavigatorLanguage('pa', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'pa',
      'getBrowserLanguage must return "pa" for bare pa',
    );
  });
  withNavigatorLanguage('pa-Guru-IN', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'pa',
      'pa-Guru-IN must resolve through the Gurmukhi script fallback to pa-IN',
    );
  });
  withNavigatorLanguage('te-IN', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'te',
      'getBrowserLanguage must return "te" for te-IN',
    );
  });
  withNavigatorLanguage('te', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'te',
      'getBrowserLanguage must return "te" for bare te',
    );
  });
  withNavigatorLanguage('ta-IN', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'ta',
      'getBrowserLanguage must return "ta" for ta-IN',
    );
  });
  withNavigatorLanguage('ta', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'ta',
      'getBrowserLanguage must return "ta" for bare ta',
    );
  });
  withNavigatorLanguage('ta-LK', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'ta',
      'ta-LK must resolve through the same-script regional fallback to ta-IN',
    );
  });
  withNavigatorLanguage('uk-UA', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'uk',
      'getBrowserLanguage must return "uk" for uk-UA',
    );
  });
  withNavigatorLanguage('uk', () => {
    assert(
      i18nModule.getBrowserLanguage() === 'uk',
      'getBrowserLanguage must return "uk" for bare uk',
    );
  });
  withNavigatorLanguage(
    'en-US',
    () => {
      assert(
        i18nModule.getBrowserLanguage() === 'es',
        'getBrowserLanguage must honor the first supported navigator.languages preference',
      );
    },
    ['es-ES', 'en-US'],
  );
  withNavigatorLanguage(
    'zz-ZZ',
    () => {
      assert(
        i18nModule.getBrowserLanguage() === 'pt',
        'getBrowserLanguage must skip unsupported navigator.languages preferences',
      );
    },
    ['zz-ZZ', 'pt-BR'],
  );
  withNavigatorLanguage(undefined, () => {
    assert(
      i18nModule.getBrowserLanguage() === 'en',
      'getBrowserLanguage must fallback to "en" when navigator is undefined',
    );
  });
  console.log('  ✓ getBrowserLanguage resolves regional locales before primary-language fallbacks');

  // 5. Translation keys setup.languagePersian and settings.languageFa resolve in all supported languages.
  const languages = [
    'en',
    'es',
    'fr',
    'pt',
    'ru',
    'fa',
    'ur',
    'it',
    'ja',
    'zh',
    'zh-tw',
    'ko',
    'id',
    'nl',
    'hi',
    'bn',
    'sq',
    'vi',
    'th',
    'ne',
    'ha',
    'jv',
    'mr',
    'sw',
    'pa',
    'te',
    'ta',
    'uk',
  ] as const;
  const { createTranslator } = frontendRequire('use-intl/core');
  // #375: prime the shared locale cache so messages resolve for all locales.
  for (const lang of languages) {
    await i18nModule.loadLocaleMessages(lang);
  }
  for (const lang of languages) {
    const t = createTranslator({
      locale: i18nModule.getLanguageLocale(lang),
      messages: i18nModule.getCachedMessages(lang),
    });
    const setupLabel = t('setup.languagePersian');
    assert(
      setupLabel && setupLabel !== 'setup.languagePersian',
      `setup.languagePersian must be translated in ${lang}, got: ${setupLabel}`,
    );
    const settingsLabel = t('settings.languageFa');
    assert(
      settingsLabel && settingsLabel !== 'settings.languageFa',
      `settings.languageFa must be translated in ${lang}, got: ${settingsLabel}`,
    );
  }
  const tFa = createTranslator({ locale: 'fa-IR', messages: i18nModule.getCachedMessages('fa') });
  const tUr = createTranslator({ locale: 'ur-PK', messages: i18nModule.getCachedMessages('ur') });
  const tEn = createTranslator({ locale: 'en', messages: i18nModule.getCachedMessages('en') });
  assert(
    tUr('setup.welcome') === 'FloCafe میں خوش آمدید',
    'Urdu setup welcome message is localized',
  );
  assert(tFa('setup.languagePersian') === 'فارسی', 'setup.languagePersian in fa must be فارسی');
  assert(
    tFa('settings.languageFa') === 'فارسی (FA)',
    'settings.languageFa in fa must be فارسی (FA)',
  );
  assert(tEn('setup.languagePersian') === 'Persian', 'setup.languagePersian in en must be Persian');
  assert(
    tEn('settings.languageFa') === 'Persian (FA)',
    'settings.languageFa in en must be Persian (FA)',
  );
  console.log(
    '  ✓ setup.languagePersian and settings.languageFa translate across all registered locales',
  );

  console.log('\n✅ All RTL/LTR Setup, Auth, and Settings checks passed.');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
