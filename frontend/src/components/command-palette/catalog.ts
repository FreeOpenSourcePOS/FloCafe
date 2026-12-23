import type { PermissionId } from '@shared/permissions';
import { tenantCan } from '@/lib/permissions';
import { canUseOnboardingForTenant } from '@/lib/onboarding';
import {
  DEFAULT_SETTINGS_PERMISSIONS,
  SETTINGS_SEARCH_CATALOG,
  isSettingsEntryVisible,
  normalizeSearchText,
  resolveSettingsKey,
  searchSettingsCatalog,
  type SettingsPermissions,
  type SettingsSearchEntry,
  type SettingsTranslatorMap,
} from '@/lib/settings-search';
import { tourForRoute } from '@/lib/tour/tours';
import type { Tenant } from '@/lib/types';
import { normalizePathname } from '@/lib/utils';
import type {
  CommandPaletteActionId,
  CommandPaletteCategory,
  CommandPaletteIconName,
  CommandPaletteItem,
  CommandPaletteSearchOutput,
} from './types';

export const SETTINGS_ACCESS_PERMISSIONS: readonly PermissionId[] = [
  'settings.view',
  'settings.manage',
  'tax-packs.view-test',
  'tax-configuration.manage',
  'tax-packs.manage',
  'printers.manage',
  'print-templates.view',
  'print-templates.manage',
  'payment-methods.manage',
  'cloud.manage',
  'cloud.account.manage',
  'google-drive.manage',
  'dropbox.manage',
  'database.manage',
  'mobile-access.manage',
  'kitchen.stations.manage',
  'whatsapp.manage',
];

export function canOpenSettingsPage(tenant: Tenant | null | undefined): boolean {
  if (!tenant) return false;
  return SETTINGS_ACCESS_PERMISSIONS.some((permission) => tenantCan(tenant, permission));
}

export function buildSettingsPermissions(
  tenant: Tenant | null | undefined,
  demoMode: boolean,
): SettingsPermissions {
  const canManageCatalog = tenantCan(tenant, 'catalog.manage');
  const canManageGoogleDrive = tenantCan(tenant, 'google-drive.manage');
  return {
    isAdmin: tenantCan(tenant, 'settings.manage'),
    isOwner: tenantCan(tenant, 'cloud.account.manage'),
    canViewTaxConfiguration: tenantCan(tenant, 'tax-packs.view-test'),
    canManageQrMenu: canManageCatalog || canManageGoogleDrive,
    canManageMobileAccess: tenantCan(tenant, 'mobile-access.manage'),
    canManageCloud: tenantCan(tenant, 'cloud.manage'),
    canManageDatabase: tenantCan(tenant, 'database.manage'),
    canImportCustomers: tenantCan(tenant, 'customers.create'),
    canManageIntegrations: tenantCan(tenant, 'integrations.manage'),
    canManageAi: tenantCan(tenant, 'ai.manage'),
    canViewOnboarding: canUseOnboardingForTenant(tenant, demoMode),
  };
}

export interface CommandPaletteCatalogContext {
  tenant: Tenant | null | undefined;
  pathname: string | null | undefined;
  tablesRequired: boolean;
  kdsEnabled: boolean;
  whatsappEnabled: boolean;
  demoMode: boolean;
  isElectron: boolean;
}

export type SimpleTranslateFn = {
  bivarianceHack(key: string): string;
}['bivarianceHack'];

export interface CommandPaletteTranslators {
  commandPalette: SimpleTranslateFn;
  nav: SimpleTranslateFn;
  settings: SimpleTranslateFn;
  pos: SimpleTranslateFn;
  tour: SimpleTranslateFn;
  common: SimpleTranslateFn;
  settingsMap: SettingsTranslatorMap;
}

interface PageDefinition {
  id: string;
  href: string;
  navKey: string;
  icon: CommandPaletteIconName;
  keywords: readonly string[];
  isVisible: (ctx: CommandPaletteCatalogContext, businessType: string) => boolean;
}

const PAGE_DEFINITIONS: readonly PageDefinition[] = [
  {
    id: 'page-pos',
    href: '/pos',
    navKey: 'pos',
    icon: 'pos',
    keywords: [
      'pos',
      'register',
      'checkout',
      'cart',
      'billing',
      'new order',
      'sale',
      'point of sale',
    ],
    isVisible: (ctx) => tenantCan(ctx.tenant, 'pos.use'),
  },
  {
    id: 'page-dashboard',
    href: '/dashboard',
    navKey: 'dashboard',
    icon: 'dashboard',
    keywords: ['dashboard', 'home', 'reports', 'sales', 'analytics', 'summary', 'overview'],
    isVisible: (ctx) => tenantCan(ctx.tenant, 'dashboard.view'),
  },
  {
    id: 'page-my-reports',
    href: '/my-reports',
    navKey: 'myReports',
    icon: 'dashboard',
    keywords: ['my reports', 'my sales', 'my shift', 'x report', 'z report', 'collected'],
    isVisible: (ctx) =>
      tenantCan(ctx.tenant, 'reports.own.view') || tenantCan(ctx.tenant, 'reports.view'),
  },
  {
    id: 'page-staff-comparison',
    href: '/staff-comparison',
    navKey: 'staffComparison',
    icon: 'dashboard',
    keywords: ['staff', 'comparison', 'cashier', 'sales by staff', 'who sold'],
    isVisible: (ctx) => tenantCan(ctx.tenant, 'reports.view'),
  },
  {
    id: 'page-variance-review',
    href: '/variance-review',
    navKey: 'varianceReview',
    icon: 'dashboard',
    keywords: ['variance', 'cash over short', 'drawer', 'count', 'review', 'flagged'],
    isVisible: (ctx) => tenantCan(ctx.tenant, 'cash.variance.review'),
  },
  {
    id: 'page-agent-requests',
    href: '/agent-requests',
    navKey: 'agentRequests',
    icon: 'dashboard',
    keywords: ['mcp', 'ai', 'agent', 'approve', 'approvals', 'requests'],
    isVisible: (ctx) => tenantCan(ctx.tenant, 'ai.manage'),
  },
  {
    id: 'page-channel-orders',
    href: '/channel-orders',
    navKey: 'channelOrders',
    icon: 'channel-orders',
    keywords: ['online orders', 'channels', 'delivery apps', 'incoming orders'],
    isVisible: (ctx) => tenantCan(ctx.tenant, 'channel-orders.manage'),
  },
  {
    id: 'page-orders',
    href: '/orders',
    navKey: 'orders',
    icon: 'orders',
    keywords: ['orders', 'history', 'receipts', 'bills', 'refunds', 'held orders'],
    isVisible: (ctx) => tenantCan(ctx.tenant, 'orders.read'),
  },
  {
    id: 'page-whatsapp',
    href: '/whatsapp',
    navKey: 'whatsapp',
    icon: 'whatsapp',
    keywords: ['whatsapp', 'messages', 'chat'],
    isVisible: (ctx) => ctx.whatsappEnabled && tenantCan(ctx.tenant, 'whatsapp.use'),
  },
  {
    id: 'page-products',
    href: '/products',
    navKey: 'products',
    icon: 'products',
    keywords: ['products', 'menu', 'items', 'categories', 'addons', 'catalog', 'prices'],
    isVisible: (ctx) => tenantCan(ctx.tenant, 'catalog.manage'),
  },
  {
    id: 'page-inventory',
    href: '/inventory',
    navKey: 'inventory',
    icon: 'inventory',
    keywords: ['inventory', 'stock', 'supplies', 'ingredients', 'recipes'],
    isVisible: (ctx) => tenantCan(ctx.tenant, 'inventory.view'),
  },
  {
    id: 'page-expenses',
    href: '/expenses',
    navKey: 'expenses',
    icon: 'expenses',
    keywords: ['expenses', 'costs', 'bills', 'purchases', 'spending'],
    isVisible: (ctx) => tenantCan(ctx.tenant, 'expenses.view'),
  },
  {
    id: 'page-tables',
    href: '/tables',
    navKey: 'tables',
    icon: 'tables',
    keywords: ['tables', 'floorplan', 'floors', 'dining', 'seating'],
    isVisible: (ctx, businessType) =>
      ctx.tablesRequired && businessType === 'restaurant' && tenantCan(ctx.tenant, 'tables.view'),
  },
  {
    id: 'page-kds',
    href: '/kds',
    navKey: 'kds',
    icon: 'kds',
    keywords: ['kds', 'kitchen', 'kitchen display', 'tickets', 'chef'],
    isVisible: (ctx, businessType) =>
      ctx.kdsEnabled && businessType === 'restaurant' && tenantCan(ctx.tenant, 'kitchen.use'),
  },
  {
    id: 'page-customers',
    href: '/customers',
    navKey: 'customers',
    icon: 'customers',
    keywords: ['customers', 'guests', 'crm', 'loyalty', 'directory'],
    isVisible: (ctx) => tenantCan(ctx.tenant, 'customers.view'),
  },
  {
    id: 'page-staff',
    href: '/staff',
    navKey: 'staff',
    icon: 'staff',
    keywords: ['staff', 'team', 'employees', 'users', 'roles', 'permissions'],
    isVisible: (ctx) =>
      tenantCan(ctx.tenant, 'staff.view') || tenantCan(ctx.tenant, 'authorization.manage'),
  },
  {
    id: 'page-audit',
    href: '/audit',
    navKey: 'auditLog',
    icon: 'audit',
    keywords: ['audit', 'audit log', 'activity', 'security log', 'history'],
    isVisible: (ctx) => tenantCan(ctx.tenant, 'audit.view'),
  },
  {
    id: 'page-support',
    href: '/support',
    navKey: 'support',
    icon: 'support',
    keywords: ['support', 'help', 'diagnostics', 'ticket', 'troubleshoot'],
    isVisible: (ctx) => tenantCan(ctx.tenant, 'support.use'),
  },
  {
    id: 'page-settings',
    href: '/settings',
    navKey: 'settings',
    icon: 'settings',
    keywords: ['settings', 'preferences', 'configuration', 'store setup'],
    isVisible: (ctx) => canOpenSettingsPage(ctx.tenant),
  },
];

interface ActionDefinition {
  id: string;
  actionId: CommandPaletteActionId;
  icon: CommandPaletteIconName;
  getTitle: (t: CommandPaletteTranslators) => string;
  getSubtitle: (t: CommandPaletteTranslators) => string;
  keywords: readonly string[];
  isVisible: (ctx: CommandPaletteCatalogContext, businessType: string) => boolean;
}

const ACTION_DEFINITIONS: readonly ActionDefinition[] = [
  {
    id: 'action-test-print',
    actionId: 'test-print',
    icon: 'printer',
    getTitle: (t) => t.settings('testPrint'),
    getSubtitle: (t) => t.commandPalette('actionTestPrintDesc'),
    keywords: ['test print', 'receipt', 'printer', 'hardware', 'print test'],
    isVisible: (ctx) => tenantCan(ctx.tenant, 'printing.execute'),
  },
  {
    id: 'action-kick-drawer',
    actionId: 'kick-drawer',
    icon: 'cash-drawer',
    getTitle: (t) => t.settings('sendPulseToCashDrawer'),
    getSubtitle: (t) => t.commandPalette('actionKickDrawerDesc'),
    keywords: ['cash drawer', 'kick drawer', 'open drawer', 'till', 'pulse'],
    isVisible: (ctx) => tenantCan(ctx.tenant, 'cash.movements.manage'),
  },
  {
    id: 'action-toggle-theme',
    actionId: 'toggle-theme',
    icon: 'theme',
    getTitle: (t) => t.commandPalette('actionToggleTheme'),
    getSubtitle: (t) => t.commandPalette('actionToggleThemeDesc'),
    keywords: ['theme', 'dark mode', 'light mode', 'appearance', 'toggle theme'],
    isVisible: (ctx) => tenantCan(ctx.tenant, 'settings.manage'),
  },
  {
    id: 'action-lock-terminal',
    actionId: 'lock-terminal',
    icon: 'lock',
    getTitle: (t) => t.pos('lockTerminal'),
    getSubtitle: (t) => t.commandPalette('actionLockTerminalDesc'),
    keywords: ['lock', 'pin', 'switch cashier', 'switch user', 'lock screen', 'register lock'],
    isVisible: (ctx) => Boolean(ctx.tenant),
  },
  {
    id: 'action-open-ai-assistant',
    actionId: 'open-ai-assistant',
    icon: 'ai',
    getTitle: (t) => t.common('aiAssistant'),
    getSubtitle: (t) => t.commandPalette('actionAiAssistantDesc'),
    keywords: ['ai', 'assistant', 'copilot', 'chat', 'help'],
    isVisible: (ctx) =>
      normalizePathname(ctx.pathname) !== '/kds' && tenantCan(ctx.tenant, 'ai.use'),
  },
  {
    id: 'action-start-page-tour',
    actionId: 'start-page-tour',
    icon: 'tour',
    getTitle: (t) => t.tour('pageTour'),
    getSubtitle: (t) => t.commandPalette('actionPageTourDesc'),
    keywords: ['tour', 'walkthrough', 'guide', 'help', 'onboarding', 'show me how'],
    isVisible: (ctx) => Boolean(ctx.tenant && tourForRoute(normalizePathname(ctx.pathname))),
  },
  {
    id: 'action-open-day-close',
    actionId: 'open-day-close',
    icon: 'shift',
    getTitle: (t) => t.commandPalette('actionDayClose'),
    getSubtitle: (t) => t.commandPalette('actionDayCloseDesc'),
    keywords: [
      'shift',
      'shifts',
      'close day',
      'close shift',
      'open shift',
      'cash close',
      'x report',
      'z report',
    ],
    isVisible: (ctx) =>
      tenantCan(ctx.tenant, 'dashboard.view') &&
      tenantCan(ctx.tenant, 'reports.view') &&
      tenantCan(ctx.tenant, 'cash.day-close'),
  },
  {
    id: 'action-open-kds-window',
    actionId: 'open-kds-window',
    icon: 'kds-window',
    getTitle: (t) => t.commandPalette('actionOpenKdsWindow'),
    getSubtitle: (t) => t.commandPalette('actionOpenKdsWindowDesc'),
    keywords: ['kds', 'kitchen display', 'kitchen window', 'open kds', 'second window'],
    isVisible: (ctx, businessType) =>
      ctx.isElectron &&
      ctx.kdsEnabled &&
      businessType === 'restaurant' &&
      (tenantCan(ctx.tenant, 'kitchen.use') || tenantCan(ctx.tenant, 'kitchen.stations.manage')),
  },
];

function scoreItem(
  normQuery: string,
  queryTokens: readonly string[],
  title: string,
  subtitle: string,
  keywords: readonly string[],
): number {
  const normTitle = normalizeSearchText(title);
  const compactTitle = normTitle.replace(/\s+/g, '');
  const compactQuery = queryTokens.join('');
  const normKeywords = keywords.map(normalizeSearchText).filter(Boolean);
  const normKeywordsJoined = normKeywords.join(' ');
  const compactKeywords = normKeywords.map((k) => k.replace(/\s+/g, '')).join(' ');
  const normSubtitle = normalizeSearchText(subtitle);
  const compactSubtitle = normSubtitle.replace(/\s+/g, '');

  let titleHits = 0;
  let keywordHits = 0;
  let subtitleHits = 0;

  for (const token of queryTokens) {
    const allowCompact = token.length >= 4;
    const inTitle = normTitle.includes(token) || (allowCompact && compactTitle.includes(token));
    const inKeyword =
      normKeywordsJoined.includes(token) || (allowCompact && compactKeywords.includes(token));
    const inSubtitle =
      normSubtitle.includes(token) || (allowCompact && compactSubtitle.includes(token));

    if (!inTitle && !inKeyword && !inSubtitle) {
      return 0;
    }
    if (inTitle) titleHits += 1;
    if (inKeyword) keywordHits += 1;
    if (inSubtitle) subtitleHits += 1;
  }

  if (titleHits === queryTokens.length) {
    if (normTitle === normQuery || compactTitle === compactQuery) return 420;
    if (normTitle.startsWith(normQuery)) return 395;
    if (normTitle.includes(normQuery)) return 370;
    return 350;
  }
  if (keywordHits === queryTokens.length) {
    if (normKeywords.some((kw) => kw === normQuery || kw.replace(/\s+/g, '') === compactQuery)) {
      return 300 + titleHits * 5;
    }
    if (normKeywords.some((kw) => kw.includes(normQuery))) {
      return 275 + titleHits * 5;
    }
    return 255 + titleHits * 5;
  }
  if (titleHits > 0) return 210 + titleHits * 15 + keywordHits * 5;
  if (keywordHits > 0) return 155 + keywordHits * 10 + subtitleHits * 2;
  return normSubtitle.includes(normQuery) ? 125 : 105;
}

function buildPageItems(
  ctx: CommandPaletteCatalogContext,
  translators: CommandPaletteTranslators,
  normQuery: string,
  queryTokens: readonly string[],
): CommandPaletteItem[] {
  const businessType = ctx.tenant?.business_type || 'restaurant';
  const items: CommandPaletteItem[] = [];

  for (const page of PAGE_DEFINITIONS) {
    if (!page.isVisible(ctx, businessType)) continue;
    const title = translators.nav(page.navKey);
    const subtitle = page.href;
    if (queryTokens.length === 0) {
      items.push({
        id: page.id,
        kind: 'pages',
        title,
        subtitle,
        icon: page.icon,
        href: page.href,
        keywords: page.keywords,
        score: 0,
      });
      continue;
    }
    const score = scoreItem(normQuery, queryTokens, title, subtitle, page.keywords);
    if (score > 0) {
      items.push({
        id: page.id,
        kind: 'pages',
        title,
        subtitle,
        icon: page.icon,
        href: page.href,
        keywords: page.keywords,
        score,
      });
    }
  }

  if (queryTokens.length > 0) {
    items.sort((a, b) => b.score - a.score);
  }
  return items;
}

function buildActionItems(
  ctx: CommandPaletteCatalogContext,
  translators: CommandPaletteTranslators,
  normQuery: string,
  queryTokens: readonly string[],
): CommandPaletteItem[] {
  const businessType = ctx.tenant?.business_type || 'restaurant';
  const items: CommandPaletteItem[] = [];

  for (const action of ACTION_DEFINITIONS) {
    if (!action.isVisible(ctx, businessType)) continue;
    const title = action.getTitle(translators);
    const subtitle = action.getSubtitle(translators);
    if (queryTokens.length === 0) {
      items.push({
        id: action.id,
        kind: 'actions',
        title,
        subtitle,
        icon: action.icon,
        actionId: action.actionId,
        keywords: action.keywords,
        score: 0,
      });
      continue;
    }
    const score = scoreItem(normQuery, queryTokens, title, subtitle, action.keywords);
    if (score > 0) {
      items.push({
        id: action.id,
        kind: 'actions',
        title,
        subtitle,
        icon: action.icon,
        actionId: action.actionId,
        keywords: action.keywords,
        score,
      });
    }
  }

  if (queryTokens.length > 0) {
    items.sort((a, b) => b.score - a.score);
  }
  return items;
}

export function isSettingsEntryVisibleForTenant(
  entry: SettingsSearchEntry,
  tenant: Tenant | null | undefined,
  permissions: SettingsPermissions,
): boolean {
  if (!tenant) return false;
  // Mirror SettingsPage tab gates directly: Demo uses demo-mode.manage (not cloud.account.manage)
  // and Online Ordering requires settings.manage even though its catalog entry omits permission.
  if (entry.tab === 'demo') {
    return tenantCan(tenant, 'demo-mode.manage');
  }
  if (entry.tab === 'online-ordering') {
    return tenantCan(tenant, 'settings.manage');
  }
  return isSettingsEntryVisible(entry, permissions);
}

export function buildSettingsSectionHref(
  tab: string,
  sectionId?: string,
  fallbackSectionId?: string,
): string {
  const params = new URLSearchParams({ tab });
  if (sectionId) {
    params.set('section', sectionId);
    if (fallbackSectionId) {
      params.set('fallback', fallbackSectionId);
    }
  }
  return `/settings?${params.toString()}`;
}

function toSettingsPaletteItem(
  entry: SettingsSearchEntry,
  translators: CommandPaletteTranslators,
  score: number,
  includeSectionAnchor: boolean,
): CommandPaletteItem {
  const title = resolveSettingsKey(entry.titleKey, entry.fallbackTitleKey, translators.settingsMap);
  const tabLabel = resolveSettingsKey(entry.tabLabelKey, undefined, translators.settingsMap);
  const groupLabel = resolveSettingsKey(entry.groupLabelKey, undefined, translators.settingsMap);
  return {
    id: `setting-${entry.id}`,
    kind: 'settings',
    title,
    subtitle: `${groupLabel} · ${tabLabel}`,
    icon: 'settings',
    href: includeSectionAnchor
      ? buildSettingsSectionHref(entry.tab, entry.id, entry.fallbackSectionId)
      : `/settings?tab=${entry.tab}`,
    settingsTab: entry.tab,
    ...(includeSectionAnchor
      ? {
          settingsSectionId: entry.id,
          ...(entry.fallbackSectionId
            ? { settingsFallbackSectionId: entry.fallbackSectionId }
            : {}),
        }
      : {}),
    score,
  };
}

function buildSettingsItems(
  ctx: CommandPaletteCatalogContext,
  translators: CommandPaletteTranslators,
  rawQuery: string,
  queryTokens: readonly string[],
): CommandPaletteItem[] {
  if (!canOpenSettingsPage(ctx.tenant)) {
    return [];
  }
  const permissions = buildSettingsPermissions(ctx.tenant, ctx.demoMode);
  const visibleCatalog = SETTINGS_SEARCH_CATALOG.filter((entry) =>
    isSettingsEntryVisibleForTenant(entry, ctx.tenant, permissions),
  );

  if (queryTokens.length === 0) {
    // Show one representative tab-level entry per visible Settings tab in empty-query browse mode.
    const seenTabs = new Set<string>();
    const browsable: CommandPaletteItem[] = [];
    for (const entry of visibleCatalog) {
      if (seenTabs.has(entry.tab)) continue;
      seenTabs.add(entry.tab);
      browsable.push(toSettingsPaletteItem(entry, translators, 0, false));
    }
    return browsable;
  }

  return searchSettingsCatalog(
    rawQuery,
    translators.settingsMap,
    DEFAULT_SETTINGS_PERMISSIONS,
    visibleCatalog,
  ).map((result) => ({
    id: `setting-${result.id}`,
    kind: 'settings',
    title: result.title,
    subtitle: result.breadcrumb,
    icon: 'settings',
    href: buildSettingsSectionHref(result.tab, result.id, result.entry.fallbackSectionId),
    settingsTab: result.tab,
    settingsSectionId: result.id,
    ...(result.entry.fallbackSectionId
      ? { settingsFallbackSectionId: result.entry.fallbackSectionId }
      : {}),
    score: result.score,
  }));
}

export function searchCommandPalette(
  query: string,
  category: CommandPaletteCategory,
  ctx: CommandPaletteCatalogContext,
  translators: CommandPaletteTranslators,
): CommandPaletteSearchOutput {
  const hasRawQuery = query.trim().length > 0;
  const normQuery = normalizeSearchText(query);
  const queryTokens = normQuery ? normQuery.split(' ').filter(Boolean) : [];

  if (hasRawQuery && queryTokens.length === 0) {
    return {
      items: [],
      counts: { all: 0, pages: 0, settings: 0, actions: 0 },
    };
  }

  const pages = buildPageItems(ctx, translators, normQuery, queryTokens);
  const actions = buildActionItems(ctx, translators, normQuery, queryTokens);
  const settings = buildSettingsItems(ctx, translators, query, queryTokens);

  const counts = {
    all: pages.length + settings.length + actions.length,
    pages: pages.length,
    settings: settings.length,
    actions: actions.length,
  };

  if (category === 'pages') {
    return { items: pages, counts };
  }
  if (category === 'settings') {
    return { items: settings, counts };
  }
  if (category === 'actions') {
    return { items: actions, counts };
  }

  // 'all' view: when searching, rank across all three buckets by score; when browsing empty query,
  // present pages, actions, then settings in predictable section order.
  if (queryTokens.length > 0) {
    const merged = [...pages, ...actions, ...settings].sort((a, b) => b.score - a.score);
    return { items: merged, counts };
  }

  return {
    items: [...pages, ...actions, ...settings],
    counts,
  };
}
