/**
 * Regression suite for dropdowns, selects, modals, drawers, and shared UI primitives
 * across Light, Dark, and RTL modes using CSS AST and executable SSR checks.
 */
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = process.cwd();
const FRONTEND_SRC = resolve(ROOT, 'frontend/src');

const Module = require('node:module') as {
  createRequire: (filename: string) => NodeRequire;
  _resolveFilename: (...args: any[]) => string;
  _load: (request: string, parent: any, isMain: boolean) => any;
};
const frontendRequire = Module.createRequire(resolve(ROOT, 'frontend/package.json'));
const postcss = frontendRequire('postcss');

// 1. globals.css parsed CSS AST verification
const cssAst = postcss.parse(readFileSync(resolve(ROOT, 'frontend/src/app/globals.css'), 'utf8'));

const findDecls = (selector: string, requireUnlayered = false, mediaQuery?: string) => {
  const decls = new Map<string, string>();
  cssAst.walkRules((rule: any) => {
    const selectors: string[] = (rule.selectors ?? []).map((s: string) => s.trim());
    if (!selectors.includes(selector)) return;
    let parent = rule.parent;
    let matchedMedia = false;
    while (parent) {
      if (requireUnlayered && parent.type === 'atrule' && parent.name === 'layer') return;
      if (parent.type === 'atrule' && parent.name === 'media') {
        const params = String(parent.params ?? '').trim();
        if (!mediaQuery) return;
        if (params === mediaQuery) matchedMedia = true;
        else return;
      }
      parent = parent.parent;
    }
    if (mediaQuery && !matchedMedia) return;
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
  'right var(--flo-select-chevron-inset, 0.75rem) center',
  'LTR single-line <select> insets chevron 0.75rem by default from right border',
);
assert.equal(
  selectDecls.get('padding-inline-end'),
  'var(--flo-select-pe, 2.25rem)',
  'unlayered single-line <select> reserves 2.25rem default inline-end clearance over px-* utilities',
);
assert.equal(
  selectDecls.get('text-overflow'),
  'ellipsis',
  'unlayered single-line <select> truncates overflowing labels cleanly',
);

const compactSelectDecls = findDecls('select.text-xs:not([multiple]):not([size])', true);
assert.equal(
  compactSelectDecls.get('--flo-select-pe'),
  '1.75rem',
  'compact text-xs <select> uses tighter 1.75rem inline-end clearance',
);
assert.equal(
  compactSelectDecls.get('--flo-select-chevron-inset'),
  '0.5rem',
  'compact text-xs <select> uses tighter 0.5rem chevron inset',
);

const rtlSelectDecls = findDecls('select:not([multiple]):not([size]):dir(rtl)', true);
assert.equal(
  rtlSelectDecls.get('background-position'),
  'left var(--flo-select-chevron-inset, 0.75rem) center',
  'RTL single-line <select> mirrors chevron inset to left border',
);

const forcedColorsSelectDecls = findDecls(
  'select:not([multiple]):not([size])',
  true,
  '(forced-colors: active)',
);
assert.equal(
  forcedColorsSelectDecls.get('-webkit-appearance'),
  'auto',
  'forced-colors restores native -webkit-appearance on single-line <select>',
);
assert.equal(
  forcedColorsSelectDecls.get('appearance'),
  'auto',
  'forced-colors restores native appearance on single-line <select>',
);
assert.equal(
  forcedColorsSelectDecls.get('background-image'),
  'none',
  'forced-colors clears custom SVG chevron so OS arrow uses ButtonText contrast',
);
assert.equal(
  forcedColorsSelectDecls.get('padding-inline-end'),
  'revert-layer',
  'forced-colors reverts custom inline-end padding to match restored native chrome',
);

const enabledSelectCursorDecls = findDecls('select:not(:disabled)');
const disabledSelectCursorDecls = findDecls('select:disabled');
assert.equal(
  enabledSelectCursorDecls.get('cursor'),
  'pointer',
  'globals.css sets pointer cursor on enabled <select>',
);
assert.equal(
  disabledSelectCursorDecls.get('cursor'),
  'not-allowed',
  'globals.css sets not-allowed cursor on disabled <select>',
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

const capturedRadixProps = {
  dropdownContent: null as Record<string, any> | null,
  dropdownSubContent: null as Record<string, any> | null,
  tooltipContent: null as Record<string, any> | null,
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
        Content: (props: any) => {
          capturedRadixProps.dropdownContent = props;
          return React.createElement(mod.DropdownMenu.Content, props);
        },
        SubContent: (props: any) => {
          capturedRadixProps.dropdownSubContent = props;
          return React.createElement(mod.DropdownMenu.SubContent, props);
        },
      },
      Tooltip: {
        ...mod.Tooltip,
        Portal: ({ children }: any) => React.createElement(React.Fragment, null, children),
        Content: (props: any) => {
          capturedRadixProps.tooltipContent = props;
          return React.createElement(mod.Tooltip.Content, props);
        },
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
  assert.doesNotMatch(defaultSelectHtml, /data-size=/, 'Select omits unused data-size attribute');
  assert.match(defaultSelectHtml, /\bh-9\b/, 'Select applies default single-line h-9 height');
  assert.match(
    defaultSelectHtml,
    /\bps-3 pe-9\b/,
    'Select reserves inline-end chevron padding for single-line controls',
  );
  assert.match(
    defaultSelectHtml,
    /dark:bg-input\/30/,
    'Select applies dark:bg-input/30 by default',
  );
  assert.match(
    defaultSelectHtml,
    /focus-visible:outline-hidden/,
    'Select preserves forced-colors keyboard focus visibility via focus-visible:outline-hidden',
  );
  assert.match(
    defaultSelectHtml,
    /focus-visible:ring-\[3px\]/,
    'Select applies consistent focus-visible ring',
  );
  assert.match(
    defaultSelectHtml,
    /disabled:cursor-not-allowed disabled:opacity-50/,
    'Select applies consistent disabled cursor and opacity styling',
  );
  assert.doesNotMatch(
    defaultSelectHtml,
    /disabled:pointer-events-none/,
    'Select keeps pointer events enabled when disabled so cursor-not-allowed renders on hover',
  );

  const cardBgSelectHtml = renderWithIntl(
    React.createElement(Select, { className: 'bg-card border-border' }),
  );
  assert.doesNotMatch(
    cardBgSelectHtml,
    /dark:bg-input\/30/,
    'Select preserves explicit bg-card in dark mode without overriding it with dark:bg-input/30',
  );

  const listboxSelectHtml = renderWithIntl(
    React.createElement(Select, { size: 3, className: 'bg-card border-border' }),
  );
  assert.match(listboxSelectHtml, /size="3"/, 'Select forwards native size attribute directly');
  assert.match(listboxSelectHtml, /\bh-auto\b/, 'Select uses h-auto for multi-row size listboxes');
  assert.doesNotMatch(
    listboxSelectHtml,
    /\bh-9\b|\bpe-9\b/,
    'Select does not force single-line h-9 height or pe-9 chevron padding on multi-row listboxes',
  );

  const multiSelectHtml = renderWithIntl(React.createElement(Select, { multiple: true }));
  assert.match(multiSelectHtml, /multiple=""/, 'Select forwards native multiple attribute');
  assert.match(multiSelectHtml, /\bh-auto\b/, 'Select uses h-auto for multiple listboxes');
  assert.doesNotMatch(
    multiSelectHtml,
    /\bh-9\b|\bpe-9\b/,
    'Select does not force single-line h-9 height or pe-9 chevron padding on multiple listboxes',
  );

  const customFocusRingSelectHtml = renderWithIntl(
    React.createElement(Select, { className: 'focus:ring-2 focus:ring-brand' }),
  );
  assert.match(
    customFocusRingSelectHtml,
    /focus:ring-2 focus:ring-brand/,
    'Select keeps caller-provided focus:ring-* classes',
  );
  assert.match(
    customFocusRingSelectHtml,
    /focus-visible:outline-hidden/,
    'Select keeps forced-colors focus-visible:outline-hidden when caller passes focus:ring-*',
  );
  assert.doesNotMatch(
    customFocusRingSelectHtml,
    /focus-visible:ring-\[3px\]|focus-visible:ring-ring\/50|focus-visible:border-ring/,
    'Select omits conflicting focus-visible ring defaults when caller passes explicit focus:ring-*',
  );

  // 2a-button. Button primitive cursor-pointer & disabled guard
  const { Button } = require('../frontend/src/components/ui/button');
  const buttonHtml = renderWithIntl(React.createElement(Button, { type: 'button' }, 'Save'));
  assert.match(
    buttonHtml,
    /data-slot="button"[^>]*class="[^"]*\bcursor-pointer\b[^"]*disabled:pointer-events-none disabled:opacity-50[^"]*"/,
    'Button uses cursor-pointer and retains disabled pointer/opacity guards',
  );

  const stateBgSelectHtml = renderWithIntl(
    React.createElement(Select, { className: 'disabled:bg-muted hover:bg-accent' }),
  );
  assert.match(
    stateBgSelectHtml,
    /dark:bg-input\/30/,
    'Select keeps dark:bg-input/30 when only state-prefixed bg-* utilities are passed',
  );

  const paddedMaxHeightSelectHtml = renderWithIntl(
    React.createElement(Select, { className: 'py-2 max-h-40 sm:h-10' }),
  );
  assert.match(
    paddedMaxHeightSelectHtml,
    /\bh-auto\b/,
    'Select applies h-auto when py-* is paired with max-h-* and responsive sm:h-*',
  );
  assert.match(
    paddedMaxHeightSelectHtml,
    /\bsm:h-10\b/,
    'Select preserves responsive sm:h-* alongside base h-auto',
  );

  const responsivePaddingSelectHtml = renderWithIntl(
    React.createElement(Select, { className: 'sm:py-2' }),
  );
  assert.match(
    responsivePaddingSelectHtml,
    /\bh-9\b/,
    'Select keeps default h-9 on base viewports when only responsive sm:py-* is passed',
  );
  assert.doesNotMatch(
    responsivePaddingSelectHtml,
    /\bh-auto\b/,
    'Select does not apply base h-auto for responsive-only sm:py-*',
  );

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

  const currencyMaxHeightHtml = renderWithIntl(
    React.createElement(CurrencySelect, {
      value: 'USD',
      recommendedCurrency: 'USD',
      locale: 'en',
      onChange: () => {},
      recommendedLabel: 'Recommended',
      popularLabel: 'Popular',
      allLabel: 'All',
      className: 'py-2 max-h-40 sm:h-10',
    }),
  );
  assert.match(
    currencyMaxHeightHtml,
    /<select[^>]*class="[^"]*\bh-auto\b[^"]*\bmax-h-40\b[^"]*\bsm:h-10\b[^"]*"/,
    'CurrencySelect delegates token-safe padding height handling to Select',
  );

  const tzResponsivePaddingHtml = renderWithIntl(
    React.createElement(TimeZoneSelect, {
      value: 'America/Toronto',
      onChange: () => {},
      className: 'sm:py-2',
    }),
  );
  assert.match(
    tzResponsivePaddingHtml,
    /<select[^>]*class="[^"]*\bh-9\b[^"]*"/,
    'TimeZoneSelect keeps default h-9 when only responsive sm:py-* is passed',
  );
  assert.doesNotMatch(
    tzResponsivePaddingHtml,
    /\bh-auto\b/,
    'TimeZoneSelect does not set base h-auto for responsive-only sm:py-*',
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
    /data-slot="sheet-header"[^>]*pe-12/,
    'SheetHeader reserves pe-12 inline-end clearance for size-7 close button',
  );
  assert.match(
    sheetHtml,
    /size-7[^>]*focus-visible:ring-2/,
    'Sheet close button provides size-7 hit target and focus-visible ring',
  );

  const { OrderDetailsDrawer } = require('../frontend/src/components/pos/OrderDetailsDrawer');
  const orderDetailsHtml = renderWithIntl(
    React.createElement(OrderDetailsDrawer, {
      open: true,
      onOpenChange: () => {},
      effectiveTimezone: 'UTC',
      scheduleErrorMessage: null,
      customPaymentMethods: [],
      scheduledOrdersEnabled: false,
    }),
  );
  assert.match(
    orderDetailsHtml,
    /data-slot="sheet-header"[^>]*pe-12/,
    'OrderDetailsDrawer preserves SheetHeader pe-12 clearance for the close button',
  );

  const {
    DropdownMenu,
    DropdownMenuTrigger,
    DropdownMenuContent,
    DropdownMenuLabel,
    DropdownMenuItem,
    DropdownMenuCheckboxItem,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSub,
    DropdownMenuSubTrigger,
    DropdownMenuSubContent,
  } = require('../frontend/src/components/ui/dropdown-menu');
  const dropdownMenuHtml = renderWithIntl(
    React.createElement(
      DropdownMenu,
      { open: true },
      React.createElement(DropdownMenuTrigger, null, 'Actions'),
      React.createElement(
        DropdownMenuContent,
        null,
        React.createElement(DropdownMenuLabel, null, 'Section'),
        React.createElement(DropdownMenuItem, null, 'Edit'),
        React.createElement(DropdownMenuCheckboxItem, { checked: true }, 'Show'),
        React.createElement(
          DropdownMenuRadioGroup,
          { value: 'a' },
          React.createElement(DropdownMenuRadioItem, { value: 'a' }, 'Option A'),
        ),
        React.createElement(
          DropdownMenuSub,
          { open: true },
          React.createElement(DropdownMenuSubTrigger, null, 'More'),
          React.createElement(
            DropdownMenuSubContent,
            null,
            React.createElement(DropdownMenuItem, null, 'Nested'),
          ),
        ),
      ),
    ),
  );
  assert.match(
    dropdownMenuHtml,
    /data-slot="dropdown-menu-content"/,
    'DropdownMenu renders popover content container',
  );
  assert.equal(
    capturedRadixProps.dropdownContent?.collisionPadding,
    8,
    'DropdownMenuContent defaults collisionPadding to 8',
  );
  assert.equal(
    capturedRadixProps.dropdownSubContent?.collisionPadding,
    8,
    'DropdownMenuSubContent defaults collisionPadding to 8',
  );
  assert.match(
    dropdownMenuHtml,
    /data-slot="dropdown-menu-label"[^>]*class="[^"]*text-muted-foreground[^"]*text-xs font-semibold[^"]*"/,
    'DropdownMenuLabel uses compact muted section label typography',
  );
  assert.match(
    dropdownMenuHtml,
    /data-slot="dropdown-menu-item"[^>]*class="[^"]*cursor-pointer[^"]*"/,
    'DropdownMenuItem uses cursor-pointer',
  );
  assert.match(
    dropdownMenuHtml,
    /data-slot="dropdown-menu-checkbox-item"[^>]*class="[^"]*cursor-pointer[^"]*pe-2 ps-8[^"]*"/,
    'DropdownMenuCheckboxItem uses cursor-pointer and RTL-safe inline padding',
  );
  assert.match(
    dropdownMenuHtml,
    /data-slot="dropdown-menu-radio-item"[^>]*class="[^"]*cursor-pointer[^"]*pe-2 ps-8[^"]*"/,
    'DropdownMenuRadioItem uses cursor-pointer and RTL-safe inline padding',
  );
  assert.match(
    dropdownMenuHtml,
    /data-slot="dropdown-menu-sub-trigger"[^>]*class="[^"]*cursor-pointer[^"]*data-\[disabled\]:pointer-events-none data-\[disabled\]:opacity-50[^"]*"[^>]*>[\s\S]*?rtl-flip/,
    'DropdownMenuSubTrigger pairs cursor-pointer with disabled pointer/opacity guards and RTL-flipped chevron',
  );

  // 2d-tooltip. Tooltip default sideOffset and collisionPadding
  const {
    TooltipProvider,
    Tooltip,
    TooltipTrigger,
    TooltipContent,
  } = require('../frontend/src/components/ui/tooltip');
  renderWithIntl(
    React.createElement(
      TooltipProvider,
      null,
      React.createElement(
        Tooltip,
        { open: true },
        React.createElement(TooltipTrigger, null, 'Info'),
        React.createElement(TooltipContent, null, 'Details'),
      ),
    ),
  );
  assert.equal(
    capturedRadixProps.tooltipContent?.sideOffset,
    4,
    'TooltipContent defaults sideOffset to 4',
  );
  assert.equal(
    capturedRadixProps.tooltipContent?.collisionPadding,
    8,
    'TooltipContent defaults collisionPadding to 8',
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
    /<details class="group relative"><summary class="[^"]*focus-visible:outline-hidden[^"]*focus-visible:ring-\[3px\][^"]*list-none[^"]*">[\s\S]*?lucide-chevron-down[^"]*group-open:rotate-180/,
    'AuditFilterPanel MultiSelect renders rotating ChevronDown trigger with forced-colors-safe focus-visible ring',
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

  // 2h. Focus-ring-safe scrollable modal bodies (rendered markup)
  const {
    CashDrawerMovementModal,
  } = require('../frontend/src/components/dashboard/CashDrawerMovementModal');
  const movementModalHtml = renderWithIntl(
    React.createElement(CashDrawerMovementModal, {
      model: {
        open: true,
        setOpen: () => {},
        businessDate: '2026-11-14',
        setBusinessDate: () => {},
        loadMovements: async () => {},
        todayLocal: '2026-11-14',
        movementType: 'pay_in',
        setMovementType: () => {},
        amountInput: '',
        setAmountInput: () => {},
        reason: '',
        setReason: () => {},
        submitting: false,
        loading: false,
        error: null,
        movements: [],
        recordMovement: async () => {},
        voidMovement: async () => {},
        fmt: (v: number) => String(v),
        minorFactor: 100,
        unitAdapter: {
          toDisplay: (v: number) => String(v),
          toMinor: (v: string) => Number(v),
          step: '0.01',
          min: '0',
          placeholder: '0.00',
        },
        t: (k: string) => k,
        tCommon: (k: string) => k,
      },
    }),
  );

  const { CashCloseModal } = require('../frontend/src/components/dashboard/CashCloseModal');
  const cashCloseModalHtml = renderWithIntl(
    React.createElement(CashCloseModal, {
      model: {
        closeOpen: true,
        setCloseOpen: () => {},
        closeAnotherDay: false,
        businessDate: '2026-11-14',
        setBusinessDate: () => {},
        selectedSessionId: null,
        setSelectedSessionId: () => {},
        xReport: null,
        xLoading: false,
        xError: null,
        closeStep: 1,
        setCloseStep: () => {},
        openingFloatInput: '',
        setOpeningFloatInput: () => {},
        countedInput: '',
        setCountedInput: () => {},
        submittingClose: false,
        submitError: null,
        alreadyClosedOverride: false,
        setAlreadyClosedOverride: () => {},
        amountsValid: true,
        expectedCashTotalCents: 0,
        varianceCents: 0,
        closedZ: null,
        printingZ: false,
        exportingReport: false,
        exportReport: async () => {},
        hasPrintedFresh: false,
        setHasPrintedFresh: () => {},
        hydratedZ: null,
        minorFactor: 100,
        fmt: (v: number) => String(v),
        unitAdapter: {
          toDisplay: (v: number) => String(v),
          toMinor: (v: string) => Number(v),
          step: '0.01',
          min: '0',
          placeholder: '0.00',
        },
        t: (k: string) => k,
        tCommon: (k: string) => k,
        shiftDate: (d: string) => d,
        todayLocal: '2026-11-14',
        submitClose: async () => {},
        printZ: async () => {},
        canSendWhatsApp: false,
        canViewSettings: false,
        openWhatsAppReport: () => {},
        whatsAppOpen: false,
        setWhatsAppOpen: () => {},
        sendWhatsAppReport: async () => {},
        whatsappCountry: 'US',
      },
    }),
  );

  const { ShiftCloseModal } = require('../frontend/src/components/dashboard/ShiftCloseModal');
  const shiftCloseModalHtml = renderWithIntl(
    React.createElement(ShiftCloseModal, {
      model: {
        closeModalOpen: true,
        setCloseModalOpen: () => {},
        session: {
          id: 1,
          opened_by: 'u1',
          opened_by_name: 'Owner',
          opened_at: '2026-11-14T08:00:00Z',
          opening_float_cents: 10000,
          status: 'open',
          expected_cash_cents: 15000,
        },
        activeSession: null,
        openSessions: [],
        selectedSessionId: null,
        setSelectedSessionId: () => {},
        countedInput: '',
        setCountedInput: () => {},
        submitting: false,
        submitError: null,
        closedResult: null,
        setClosedResult: () => {},
        printing: false,
        variancePreviewCents: null,
        minorFactor: 100,
        fmt: (v: number) => String(v),
        t: (k: string) => k,
        tCommon: (k: string) => k,
        closeShift: async () => {},
        printClosure: async () => false,
        setSubmitError: () => {},
        closePreview: null,
        setClosePreview: () => {},
      },
    }),
  );

  const PrintMenuModal = require('../frontend/src/components/products/PrintMenuModal').default;
  const printMenuModalHtml = renderWithIntl(
    React.createElement(PrintMenuModal, {
      open: true,
      onOpenChange: () => {},
    }),
  );

  for (const [name, html] of [
    ['CashDrawerMovementModal', movementModalHtml],
    ['CashCloseModal', cashCloseModalHtml],
    ['ShiftCloseModal', shiftCloseModalHtml],
    ['PrintMenuModal', printMenuModalHtml],
  ] as const) {
    assert.match(
      html,
      /<div[^>]*class="[^"]*overflow-y-auto -mx-1 px-1 py-0\.5[^"]*"/,
      `${name} renders focus-ring-safe padding (-mx-1 px-1 py-0.5) on its scrollable body`,
    );
  }

  console.log('✓ UI dropdowns and shared primitives regression checks passed');
} finally {
  Module._resolveFilename = originalResolveFilename;
  Module._load = originalLoad;
  if (origDocument === undefined) delete (globalThis as any).document;
  else (globalThis as any).document = origDocument;
}
