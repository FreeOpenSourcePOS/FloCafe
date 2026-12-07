/**
 * Regression suite for dropdowns, selects, modals, drawers, and shared UI
 * primitives across Light, Dark, and RTL modes.
 *
 * Covers:
 *  1. Parsed CSS AST checks on globals.css for unlayered single-line <select>
 *     chevron inset, LTR/RTL directional positioning, inline-end clearance,
 *     optgroup/option contrast, and root light/dark color-scheme.
 *  2. Executable React rendering checks for Select, ApproverSelect,
 *     CurrencySelect, TimeZoneSelect, Dialog, Sheet, DropdownMenu,
 *     DatePickerInput, AuditFilterPanel, SupportTicketForm, RemovalDialog, and
 *     focus-ring-safe scrollable modal containers.
 */
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = process.cwd();
const FRONTEND_SRC = resolve(ROOT, 'frontend/src');
const read = (relPath: string) => readFileSync(resolve(ROOT, relPath), 'utf8');

const Module = require('node:module') as {
  createRequire: (filename: string) => NodeRequire;
  _resolveFilename: (...args: any[]) => string;
  _load: (request: string, parent: any, isMain: boolean) => any;
};
const frontendRequire = Module.createRequire(resolve(ROOT, 'frontend/package.json'));
const postcss = frontendRequire('postcss');

// 1. globals.css parsed CSS AST verification
const cssAst = postcss.parse(read('frontend/src/app/globals.css'));

const findDecls = (selector: string, requireUnlayered = false) => {
  const decls = new Map<string, string>();
  cssAst.walkRules((rule: any) => {
    const selectors: string[] = (rule.selectors ?? []).map((s: string) => s.trim());
    if (!selectors.includes(selector)) return;
    if (requireUnlayered) {
      let parent = rule.parent;
      while (parent) {
        if (parent.type === 'atrule' && parent.name === 'layer') return;
        parent = parent.parent;
      }
    }
    rule.walkDecls((decl: any) => {
      decls.set(decl.prop, String(decl.value).trim());
    });
  });
  return decls;
};

const rootDecls = findDecls(':root');
assert.equal(rootDecls.get('color-scheme'), 'light', ':root declares color-scheme: light');
assert.match(
  rootDecls.get('--flo-select-chevron') ?? '',
  /^url\("data:image\/svg\+xml,/,
  ':root defines light --flo-select-chevron data URI',
);

const darkDecls = findDecls('.dark');
assert.equal(darkDecls.get('color-scheme'), 'dark', '.dark declares color-scheme: dark');
assert.match(
  darkDecls.get('--flo-select-chevron') ?? '',
  /^url\("data:image\/svg\+xml,/,
  '.dark defines dark --flo-select-chevron data URI',
);
assert.notEqual(
  rootDecls.get('--flo-select-chevron'),
  darkDecls.get('--flo-select-chevron'),
  'light and dark select chevron tokens use distinct contrast strokes',
);

const selectDecls = findDecls('select:not([multiple]):not([size])', true);
assert.equal(
  selectDecls.get('appearance'),
  'none',
  'unlayered single-line <select> sets appearance: none',
);
assert.equal(
  selectDecls.get('background-image'),
  'var(--flo-select-chevron)',
  'unlayered single-line <select> renders custom inset chevron',
);
assert.equal(
  selectDecls.get('background-repeat'),
  'no-repeat',
  'unlayered single-line <select> disables chevron repetition',
);
assert.equal(
  selectDecls.get('background-position'),
  'right 0.75rem center',
  'LTR single-line <select> insets chevron 0.75rem from right border',
);
assert.equal(
  selectDecls.get('padding-inline-end'),
  '2.25rem',
  'unlayered single-line <select> reserves 2.25rem inline-end clearance over px-* utilities',
);
assert.equal(
  selectDecls.get('text-overflow'),
  'ellipsis',
  'unlayered single-line <select> truncates overflowing labels cleanly',
);

const rtlSelectDecls = findDecls('select:not([multiple]):not([size]):dir(rtl)', true);
assert.equal(
  rtlSelectDecls.get('background-position'),
  'left 0.75rem center',
  'RTL single-line <select> mirrors chevron inset to 0.75rem from left border',
);

const optionDecls = findDecls('select option');
const optgroupDecls = findDecls('select optgroup');
assert.equal(
  optionDecls.get('background-color'),
  'var(--card)',
  'select option sets semantic card background',
);
assert.equal(
  optgroupDecls.get('background-color'),
  'var(--card)',
  'select optgroup sets semantic card background for dark-mode popups',
);

// 2. Executable React component rendering verification
const originalResolveFilename = Module._resolveFilename;
const originalLoad = Module._load;
const reactPath = frontendRequire.resolve('react');
const reactJsxRuntimePath = frontendRequire.resolve('react/jsx-runtime');
const reactDomPath = frontendRequire.resolve('react-dom');
const reactDomServerPath = frontendRequire.resolve('react-dom/server');
const useIntlPath = frontendRequire.resolve('use-intl');
const lucideReactPath = frontendRequire.resolve('lucide-react');
const clsxPath = frontendRequire.resolve('clsx');
const tailwindMergePath = frontendRequire.resolve('tailwind-merge');
const cvaPath = frontendRequire.resolve('class-variance-authority');
const zustandPath = frontendRequire.resolve('zustand');
const zustandMiddlewarePath = frontendRequire.resolve('zustand/middleware');

Module._resolveFilename = function (request: string, parent: any, isMain: boolean, options?: any) {
  let resolvedRequest = request;
  if (request === 'react') resolvedRequest = reactPath;
  else if (request === 'react/jsx-runtime') resolvedRequest = reactJsxRuntimePath;
  else if (request === 'react-dom') resolvedRequest = reactDomPath;
  else if (request === 'react-dom/server') resolvedRequest = reactDomServerPath;
  else if (request === 'use-intl') resolvedRequest = useIntlPath;
  else if (request === 'lucide-react') resolvedRequest = lucideReactPath;
  else if (request === 'clsx') resolvedRequest = clsxPath;
  else if (request === 'tailwind-merge') resolvedRequest = tailwindMergePath;
  else if (request === 'class-variance-authority') resolvedRequest = cvaPath;
  else if (request === 'zustand') resolvedRequest = zustandPath;
  else if (request === 'zustand/middleware') resolvedRequest = zustandMiddlewarePath;
  else if (request === '@countries') resolvedRequest = resolve(ROOT, 'main/countries.ts');
  else if (request.startsWith('@/')) resolvedRequest = resolve(FRONTEND_SRC, request.slice(2));
  else if (request.startsWith('@print/'))
    resolvedRequest = resolve(ROOT, 'shared/print', request.slice('@print/'.length));
  else if (request.startsWith('@shared/'))
    resolvedRequest = resolve(ROOT, 'shared', request.slice('@shared/'.length));
  return originalResolveFilename.call(this, resolvedRequest, parent, isMain, options);
};

Module._load = function (request: string, parent: any, isMain: boolean) {
  if (request === 'next/navigation') {
    return {
      useRouter: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
      useSearchParams: () => new URLSearchParams(),
      usePathname: () => '/',
    };
  }
  if (request === 'radix-ui') {
    const mod = originalLoad.call(this, frontendRequire.resolve('radix-ui'), parent, isMain);
    const React = frontendRequire('react');
    return {
      ...mod,
      Dialog: {
        ...mod.Dialog,
        Portal: ({ children }: any) => React.createElement(React.Fragment, null, children),
      },
      DropdownMenu: {
        ...mod.DropdownMenu,
        Portal: ({ children }: any) => React.createElement(React.Fragment, null, children),
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};

const origDocument = (globalThis as any).document;
try {
  (globalThis as any).document = { body: { style: {} }, querySelector: () => null };
  const React = frontendRequire('react');
  const ReactDOMServer = frontendRequire('react-dom/server');
  const { IntlProvider } = frontendRequire('use-intl');
  const enMessages = require('../frontend/src/lib/i18n/messages/en.json');

  const renderWithIntl = (element: any) =>
    ReactDOMServer.renderToStaticMarkup(
      React.createElement(
        IntlProvider,
        { locale: 'en', messages: enMessages, timeZone: 'UTC' },
        element,
      ),
    );

  // 2a. Select primitive
  const { Select } = require('../frontend/src/components/ui/select');
  const defaultSelectHtml = renderWithIntl(
    React.createElement(
      Select,
      { id: 'demo-select', 'aria-label': 'Demo' },
      React.createElement('option', { value: 'a' }, 'Alpha'),
    ),
  );
  assert.match(defaultSelectHtml, /data-slot="select"/, 'Select renders data-slot="select"');
  assert.match(defaultSelectHtml, /data-size="default"/, 'Select sets default size attribute');
  assert.match(
    defaultSelectHtml,
    /dark:bg-input\/30/,
    'Select applies dark:bg-input/30 by default',
  );
  assert.match(
    defaultSelectHtml,
    /focus-visible:ring-\[3px\]/,
    'Select applies consistent focus-visible ring',
  );
  assert.match(
    defaultSelectHtml,
    /disabled:opacity-50/,
    'Select applies consistent disabled styling',
  );

  const cardBgSelectHtml = renderWithIntl(
    React.createElement(Select, { className: 'bg-card border-border', htmlSize: 3 }),
  );
  assert.doesNotMatch(
    cardBgSelectHtml,
    /dark:bg-input\/30/,
    'Select preserves explicit bg-card in dark mode without overriding it with dark:bg-input/30',
  );
  assert.match(cardBgSelectHtml, /size="3"/, 'Select forwards htmlSize to native size attribute');

  // 2b. ApproverSelect dark-mode alerts & shared Select primitive
  const { ApproverSelect } = require('../frontend/src/components/ApproverSelect');
  const failedApproverHtml = renderWithIntl(
    React.createElement(ApproverSelect, {
      approvers: [],
      selectedApproverId: '',
      onSelectApprover: () => {},
      loadFailed: true,
    }),
  );
  assert.match(
    failedApproverHtml,
    /dark:bg-red-950\/40[^"]*dark:text-red-300/,
    'ApproverSelect loadFailed banner includes dark-mode contrast classes',
  );

  const emptyApproverHtml = renderWithIntl(
    React.createElement(ApproverSelect, {
      approvers: [],
      selectedApproverId: '',
      onSelectApprover: () => {},
    }),
  );
  assert.match(
    emptyApproverHtml,
    /dark:bg-amber-950\/40[^"]*dark:text-amber-300/,
    'ApproverSelect empty banner includes dark-mode contrast classes',
  );

  const multiApproverHtml = renderWithIntl(
    React.createElement(ApproverSelect, {
      approvers: [
        { id: '1', name: 'Alex', role: 'owner' },
        { id: '2', name: 'Sam', role: 'manager' },
      ],
      selectedApproverId: '',
      onSelectApprover: () => {},
    }),
  );
  assert.match(
    multiApproverHtml,
    /<select[^>]*data-slot="select"/,
    'ApproverSelect renders shared Select primitive',
  );
  assert.doesNotMatch(
    multiApproverHtml,
    /focus:ring-purple-500/,
    'ApproverSelect drops legacy hardcoded purple focus ring',
  );

  // 2c. CurrencySelect & TimeZoneSelect
  const { CurrencySelect } = require('../frontend/src/components/CurrencySelect');
  const { TimeZoneSelect } = require('../frontend/src/components/TimeZoneSelect');
  const currencyHtml = renderWithIntl(
    React.createElement(CurrencySelect, {
      value: 'USD',
      recommendedCurrency: 'USD',
      locale: 'en',
      onChange: () => {},
      recommendedLabel: 'Recommended',
      popularLabel: 'Popular',
      allLabel: 'All',
      className: 'px-3 py-2 text-sm border border-border rounded-lg bg-card',
    }),
  );
  assert.match(
    currencyHtml,
    /<select[^>]*data-slot="select"[^>]*class="[^"]*h-auto[^"]*bg-card[^"]*"[^>]*dir="ltr"/,
    'CurrencySelect uses Select primitive, preserves padding height, and keeps dir="ltr"',
  );
  assert.doesNotMatch(
    currencyHtml,
    /dark:bg-input\/30/,
    'CurrencySelect respects explicit bg-card in dark mode',
  );

  const tzHtml = renderWithIntl(
    React.createElement(TimeZoneSelect, {
      value: 'America/Toronto',
      onChange: () => {},
      className: 'px-3 py-2 text-sm border border-border rounded-lg bg-card',
    }),
  );
  assert.match(
    tzHtml,
    /<select[^>]*data-slot="select"[^>]*class="[^"]*h-auto[^"]*bg-card[^"]*"[^>]*dir="ltr"/,
    'TimeZoneSelect uses Select primitive, preserves padding height, and keeps dir="ltr"',
  );

  // 2d. Dialog & Sheet header clearance and close button ergonomics
  const {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
  } = require('../frontend/src/components/ui/dialog');
  const dialogHtml = renderWithIntl(
    React.createElement(
      Dialog,
      { open: true },
      React.createElement(
        DialogContent,
        { 'aria-describedby': undefined },
        React.createElement(DialogHeader, null, React.createElement(DialogTitle, null, 'Title')),
      ),
    ),
  );
  assert.match(
    dialogHtml,
    /data-slot="dialog-header"[^>]*pe-8/,
    'DialogHeader reserves inline-end clearance for close button',
  );
  assert.match(
    dialogHtml,
    /data-slot="dialog-title"[^>]*leading-snug/,
    'DialogTitle uses leading-snug for multi-line readability',
  );
  assert.match(
    dialogHtml,
    /data-slot="dialog-close"[^>]*size-7[^>]*focus-visible:ring-2/,
    'Dialog close button provides size-7 hit target and focus-visible ring',
  );

  const {
    Sheet,
    SheetContent,
    SheetHeader,
    SheetTitle,
  } = require('../frontend/src/components/ui/sheet');
  const sheetHtml = renderWithIntl(
    React.createElement(
      Sheet,
      { open: true },
      React.createElement(
        SheetContent,
        { 'aria-describedby': undefined },
        React.createElement(SheetHeader, null, React.createElement(SheetTitle, null, 'Sheet')),
      ),
    ),
  );
  assert.match(
    sheetHtml,
    /data-slot="sheet-header"[^>]*pe-10/,
    'SheetHeader reserves inline-end clearance for close button',
  );
  assert.match(
    sheetHtml,
    /size-7[^>]*focus-visible:ring-2/,
    'Sheet close button provides size-7 hit target and focus-visible ring',
  );

  // 2e. DatePickerInput disabled state
  const { DatePickerInput } = require('../frontend/src/components/ui/date-picker-input');
  const dateInputHtml = renderWithIntl(
    React.createElement(DatePickerInput, {
      value: '2026-12-07',
      disabled: true,
      onChange: () => {},
    }),
  );
  assert.match(
    dateInputHtml,
    /<input[^>]*disabled:cursor-not-allowed disabled:opacity-50/,
    'DatePickerInput applies disabled cursor and opacity styling to underlying input',
  );

  // 2f. AuditFilterPanel MultiSelect chevron & focus-visible styling
  const { AuditFilterPanel } = require('../frontend/src/components/audit/AuditFilterPanel');
  const auditPanelHtml = renderWithIntl(
    React.createElement(AuditFilterPanel, {
      query: {},
      facets: null,
      canViewSecurity: true,
      onChange: () => {},
    }),
  );
  assert.match(
    auditPanelHtml,
    /<details class="group relative"><summary class="[^"]*focus-visible:ring-\[3px\][^"]*list-none[^"]*">[\s\S]*?lucide-chevron-down[^"]*group-open:rotate-180/,
    'AuditFilterPanel MultiSelect renders rotating ChevronDown trigger with focus-visible ring',
  );

  // 2g. SupportTicketForm uses shared Select primitive
  const { SupportTicketForm } = require('../frontend/src/components/support/SupportTicketForm');
  const supportHtml = renderWithIntl(
    React.createElement(SupportTicketForm, {
      defaultEmail: 'owner@test.local',
      defaultName: 'Owner',
    }),
  );
  assert.match(
    supportHtml,
    /<select[^>]*data-slot="select"[^>]*id="support-category"/,
    'SupportTicketForm category uses shared Select primitive',
  );
  assert.match(
    supportHtml,
    /<select[^>]*data-slot="select"[^>]*id="support-severity"/,
    'SupportTicketForm urgency uses shared Select primitive',
  );

  // 2h. Focus-ring-safe scrollable modal bodies
  for (const relPath of [
    'frontend/src/components/dashboard/CashDrawerMovementModal.tsx',
    'frontend/src/components/dashboard/CashCloseModal.tsx',
    'frontend/src/components/dashboard/ShiftCloseModal.tsx',
    'frontend/src/components/products/PrintMenuModal.tsx',
  ]) {
    assert.match(
      read(relPath),
      /overflow-y-auto -mx-1 px-1 py-0\.5/,
      `${relPath} pads scrollable body with -mx-1 px-1 py-0.5 so focus rings are not clipped`,
    );
  }

  console.log('✓ UI dropdowns and shared primitives regression checks passed');
} finally {
  Module._resolveFilename = originalResolveFilename;
  Module._load = originalLoad;
  if (origDocument === undefined) delete (globalThis as any).document;
  else (globalThis as any).document = origDocument;
}
