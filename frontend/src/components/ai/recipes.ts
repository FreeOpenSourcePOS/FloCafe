import type { AiProposalChange, AiToolId } from '@shared/ai';
import type { PermissionId } from '@shared/permissions';
import {
  defaultPrintLanguagePolicy,
  parsePrintLanguagePolicy,
  resolveReceiptLanguages,
} from '@print/policy';
import type { ReceiptLanguagePolicy } from '@print/types';
import { LANGUAGES, getLanguageFromLocale, isLanguage, type Language } from '@/lib/i18n/languages';
import type { Tenant } from '@/lib/types';
import { tenantCan } from '@/lib/permissions';
import type { AiContextKind } from '@/store/ai-page-context';

export const AI_MESSAGE_MAX_CHARS = 20_000;

export type AiRecipeTitleKey =
  | 'recipeDescribeItemsTitle'
  | 'recipeCheckMenuGapsTitle'
  | 'recipeDraftReceiptFooterTitle'
  | 'recipeSummarizeSalesTitle'
  | 'recipeAuditAllergensTitle';

export type AiRecipeDescKey =
  | 'recipeDescribeItemsDesc'
  | 'recipeCheckMenuGapsDesc'
  | 'recipeDraftReceiptFooterDesc'
  | 'recipeSummarizeSalesDesc'
  | 'recipeAuditAllergensDesc';

export type AiStarterLabelKey =
  | AiRecipeTitleKey
  | 'starterReviewOrderNotes'
  | 'starterDraftDelayUpdate'
  | 'starterDraftShiftSummary'
  | 'starterDraftQrCardCopy'
  | 'starterDraftPromoNote'
  | 'starterDraftWelcomeMessage'
  | 'starterInventoryLow'
  | 'starterInventoryRestock';

export type ProposalDiscernmentCheckKey =
  | 'discernmentCheckPrices'
  | 'discernmentCheckAllergens'
  | 'discernmentCheckCopy'
  | 'discernmentCheckImage';

export type AiRouteKey =
  | 'products'
  | 'orders'
  | 'dashboard'
  | 'settings'
  | 'pos'
  | 'customers'
  | 'default';

export type AiRecipe = {
  id: string;
  command: `/${string}`;
  titleKey: AiRecipeTitleKey;
  descriptionKey: AiRecipeDescKey;
  tool?: AiToolId;
  requiredPermissions: readonly PermissionId[];
  keywords: readonly string[];
  prompt: string;
};

export type AiStarterChip = {
  id: string;
  labelKey: AiStarterLabelKey;
  requiredPermissions: readonly PermissionId[];
  prompt: string;
  command?: `/${string}`;
};

export type AiRecipePromptContext = {
  tenant?: Tenant | null;
  uiLocale?: string | null;
  billLanguagePolicy?: ReceiptLanguagePolicy | null;
};

const ADDITIONAL_CONTEXT_SEP = '\n\nAdditional context: ';
const ALL_ROUTE_KEYS: readonly AiRouteKey[] = [
  'products',
  'orders',
  'dashboard',
  'settings',
  'pos',
  'customers',
  'default',
];

const PRINT_LANGUAGE_REGISTRY_FACTS = {
  isSelectableLanguage: (code: string) => isLanguage(code) && LANGUAGES[code].selectable,
};

export const AI_SLASH_RECIPES: readonly AiRecipe[] = [
  {
    id: 'describe-items',
    command: '/describe-items',
    titleKey: 'recipeDescribeItemsTitle',
    descriptionKey: 'recipeDescribeItemsDesc',
    tool: 'catalog.describe',
    requiredPermissions: ['ai.use', 'catalog.manage'],
    keywords: ['menu', 'catalog', 'product', 'description', 'copy', 'write'],
    prompt:
      '[Recipe: /describe-items] Draft concise, appetizing menu descriptions for items missing copy using only the menu details pasted or attached in this conversation (if no items are provided yet, ask me to paste or attach the menu list first). Use only recorded facts and dietary tags - never invent allergen, dietary, nutrition, or origin claims - and present review-ready drafts.',
  },
  {
    id: 'check-menu-gaps',
    command: '/check-menu-gaps',
    titleKey: 'recipeCheckMenuGapsTitle',
    descriptionKey: 'recipeCheckMenuGapsDesc',
    tool: 'catalog.propose',
    requiredPermissions: ['ai.use', 'catalog.manage'],
    keywords: ['menu', 'audit', 'gaps', 'prices', 'categories', 'modifiers', 'addons'],
    prompt:
      '[Recipe: /check-menu-gaps] Audit only the menu records pasted or attached in this conversation (if none are provided yet, ask me to paste or attach a menu export first) for missing prices, blank descriptions, uncategorized items, and missing add-on links. Group findings by severity as a human review checklist - note that price, category, and add-on fixes are edited manually while only name, description, and availability updates are supported by catalog proposals.',
  },
  {
    id: 'draft-receipt-footer',
    command: '/draft-receipt-footer',
    titleKey: 'recipeDraftReceiptFooterTitle',
    descriptionKey: 'recipeDraftReceiptFooterDesc',
    tool: 'settings.text.propose',
    requiredPermissions: ['ai.use', 'settings.manage'],
    keywords: ['receipt', 'footer', 'bill', 'print', 'settings', 'copy'],
    prompt:
      '[Recipe: /draft-receipt-footer] Draft concise, welcoming receipt footer copy suitable for thermal paper width and under 1000 characters for human review before saving to store settings.',
  },
  {
    id: 'summarize-sales',
    command: '/summarize-sales',
    titleKey: 'recipeSummarizeSalesTitle',
    descriptionKey: 'recipeSummarizeSalesDesc',
    tool: 'reports.read',
    requiredPermissions: ['ai.use', 'reports.view'],
    keywords: ['sales', 'reports', 'revenue', 'top', 'items', 'trends', 'summary'],
    prompt:
      '[Recipe: /summarize-sales] Summarize sales trends, top-selling items, and notable day-over-day shifts based strictly on the sales data or report export pasted or attached in this conversation. If no report data is included yet, ask me to paste or attach it rather than guessing store numbers.',
  },
  {
    id: 'audit-allergens',
    command: '/audit-allergens',
    titleKey: 'recipeAuditAllergensTitle',
    descriptionKey: 'recipeAuditAllergensDesc',
    requiredPermissions: ['ai.use', 'catalog.view'],
    keywords: ['allergen', 'allergens', 'dietary', 'menu', 'safety', 'audit', 'tags'],
    prompt:
      '[Recipe: /audit-allergens] Review only the menu records pasted or attached in this conversation (if none are provided yet, ask me to paste or attach a menu export first) and flag items missing allergen or dietary metadata so staff can verify them against kitchen records. Do not infer or fabricate allergen-free or dietary claims.',
  },
];

const RECIPE_BY_ID = new Map<string, AiRecipe>(
  AI_SLASH_RECIPES.map((recipe) => [recipe.id, recipe]),
);

function resolveLanguageCode(raw: string | null | undefined): Language | null {
  if (!raw) return null;
  if (isLanguage(raw)) return raw;
  return getLanguageFromLocale(raw) ?? null;
}

function resolveReceiptLanguageInstruction(context?: AiRecipePromptContext): string {
  const tenant = context?.tenant;
  const fallbackUiLang: Language | null =
    resolveLanguageCode(context?.uiLocale) ?? resolveLanguageCode(tenant?.language);

  let policy: ReceiptLanguagePolicy | null = context?.billLanguagePolicy ?? null;
  if (!policy && tenant?.bill_language_policy) {
    try {
      const parsed = parsePrintLanguagePolicy(
        JSON.parse(tenant.bill_language_policy),
        PRINT_LANGUAGE_REGISTRY_FACTS,
      );
      policy = parsed.ok ? parsed.policy : defaultPrintLanguagePolicy();
    } catch {
      policy = null;
    }
  }

  let resolvedLanguages: Language[] = [];
  if (policy) {
    const rawLanguages: readonly string[] =
      policy.primary.mode === 'fixed' || fallbackUiLang
        ? resolveReceiptLanguages(policy, fallbackUiLang ?? 'en')
        : policy.additional;
    resolvedLanguages = rawLanguages.filter((code): code is Language => isLanguage(code));
  } else if (fallbackUiLang) {
    resolvedLanguages = [fallbackUiLang];
  }

  if (resolvedLanguages.length === 0) {
    return 'Ask which receipt language to use if it is not specified in this message.';
  }

  const formatted = resolvedLanguages
    .map((code) => `${LANGUAGES[code].nativeName} (${code})`)
    .join(' + ');
  return `Write the footer in ${formatted} (unless I specify another receipt language).`;
}

function buildRecipeBasePrompt(recipe: AiRecipe, context?: AiRecipePromptContext): string {
  if (recipe.id === 'draft-receipt-footer') {
    return `${recipe.prompt} ${resolveReceiptLanguageInstruction(context)}`;
  }
  return recipe.prompt;
}

function recipeChip(id: string, context?: AiRecipePromptContext): AiStarterChip {
  const recipe = RECIPE_BY_ID.get(id);
  if (!recipe) {
    throw new Error(`Unknown AI recipe id: ${id}`);
  }
  return {
    id: `recipe:${recipe.id}`,
    labelKey: recipe.titleKey,
    requiredPermissions: recipe.requiredPermissions,
    prompt: buildRecipeBasePrompt(recipe, context),
    command: recipe.command,
  };
}

function buildRouteStarters(
  route: AiRouteKey,
  context?: AiRecipePromptContext,
): readonly AiStarterChip[] {
  switch (route) {
    case 'products':
      return [
        recipeChip('describe-items', context),
        recipeChip('check-menu-gaps', context),
        recipeChip('audit-allergens', context),
      ];
    case 'orders':
      return [
        recipeChip('summarize-sales', context),
        {
          id: 'orders:review-order-notes',
          labelKey: 'starterReviewOrderNotes',
          requiredPermissions: ['ai.use', 'orders.read'],
          prompt:
            '[Context: /orders] Help draft concise peak-hour order-handling guidelines and kitchen handoff notes for staff without modifying any live orders.',
        },
        {
          id: 'orders:draft-delay-update',
          labelKey: 'starterDraftDelayUpdate',
          requiredPermissions: ['ai.use', 'orders.read'],
          prompt:
            '[Context: /orders] Draft a polite, concise customer delay update message staff can share during busy kitchen periods.',
        },
      ];
    case 'dashboard':
      return [
        recipeChip('summarize-sales', context),
        recipeChip('check-menu-gaps', context),
        {
          id: 'dashboard:shift-summary',
          labelKey: 'starterDraftShiftSummary',
          requiredPermissions: ['ai.use', 'reports.view'],
          prompt:
            '[Context: /dashboard] Create a concise end-of-shift manager briefing checklist covering top sellers, slow movers, and cash/service notes.',
        },
      ];
    case 'settings':
      return [
        recipeChip('draft-receipt-footer', context),
        {
          id: 'settings:qr-card-copy',
          labelKey: 'starterDraftQrCardCopy',
          requiredPermissions: ['ai.use', 'settings.manage'],
          prompt:
            '[Context: /settings] Draft brief, welcoming table QR card footer text inviting guests to scan and browse the menu for human review before saving to settings.',
        },
        recipeChip('audit-allergens', context),
      ];
    case 'pos':
      return [
        {
          id: 'pos:promo-note',
          labelKey: 'starterDraftPromoNote',
          requiredPermissions: ['ai.use', 'pos.use'],
          prompt:
            '[Context: /pos] Draft a short daily special suggestion for counter staff to mention at checkout without inventing allergen or dietary claims.',
        },
        recipeChip('audit-allergens', context),
        recipeChip('check-menu-gaps', context),
      ];
    case 'customers':
      return [
        {
          id: 'customers:welcome-message',
          labelKey: 'starterDraftWelcomeMessage',
          requiredPermissions: ['ai.use', 'customers.view'],
          prompt:
            '[Context: /customers] Draft a warm, concise greeting for returning guests without promising unconfigured discounts or loyalty rewards.',
        },
        recipeChip('draft-receipt-footer', context),
        recipeChip('summarize-sales', context),
      ];
    case 'default':
      return [
        recipeChip('check-menu-gaps', context),
        recipeChip('summarize-sales', context),
        recipeChip('draft-receipt-footer', context),
        recipeChip('audit-allergens', context),
      ];
  }
}

const CONSEQUENTIAL_PROPOSAL_TOOLS: ReadonlySet<AiToolId> = new Set([
  'catalog.describe',
  'catalog.propose',
  'catalog.product.create',
  'catalog.product.update',
  'catalog.category.create',
  'catalog.category.update',
  'menu.import.propose',
  'images.propose',
  'inventory.propose',
  'setup.propose',
  'settings.text.propose',
]);

function hasAllPermissions(
  tenant: Tenant | null | undefined,
  permissions: readonly PermissionId[],
): boolean {
  return permissions.every((permission) => tenantCan(tenant, permission));
}

export function getPermittedRecipes(tenant: Tenant | null | undefined): AiRecipe[] {
  return AI_SLASH_RECIPES.filter((recipe) => hasAllPermissions(tenant, recipe.requiredPermissions));
}

export function extractSlashQuery(input: string): string | null {
  const match = /^\/([^\s]*)$/.exec(input);
  return match ? match[1].toLowerCase() : null;
}

export function matchSlashRecipes(
  recipes: readonly AiRecipe[],
  rawInput: string,
  localizedText?: (recipe: AiRecipe) => string,
): AiRecipe[] {
  const query = extractSlashQuery(rawInput);
  if (query === null) return [];
  if (query === '') return [...recipes];

  const prefixMatches: AiRecipe[] = [];
  const otherMatches: AiRecipe[] = [];

  for (const recipe of recipes) {
    const bareCommand = recipe.command.slice(1).toLowerCase();
    if (bareCommand.startsWith(query)) {
      prefixMatches.push(recipe);
      continue;
    }
    const haystack = [
      bareCommand,
      recipe.id.toLowerCase(),
      ...recipe.keywords.map((keyword) => keyword.toLowerCase()),
      localizedText ? localizedText(recipe).toLowerCase() : '',
    ].join(' ');
    if (haystack.includes(query)) {
      otherMatches.push(recipe);
    }
  }

  return [...prefixMatches, ...otherMatches];
}

export function formatRecipeUserPrompt(
  recipe: AiRecipe,
  extraContext?: string,
  context?: AiRecipePromptContext,
): string {
  const basePrompt = buildRecipeBasePrompt(recipe, context);
  const trimmedExtra = extraContext?.trim();
  if (!trimmedExtra) return basePrompt;
  return `${basePrompt}${ADDITIONAL_CONTEXT_SEP}${trimmedExtra}`;
}

export function getKnownPromptPrefixes(context?: AiRecipePromptContext): string[] {
  const prompts = new Set<string>();
  for (const recipe of AI_SLASH_RECIPES) {
    prompts.add(buildRecipeBasePrompt(recipe, context));
  }
  for (const route of ALL_ROUTE_KEYS) {
    for (const chip of buildRouteStarters(route, context)) {
      prompts.add(chip.prompt);
    }
  }
  return [...prompts];
}

export function expandSlashCommandInput(
  rawInput: string,
  permittedRecipes: readonly AiRecipe[],
  context?: AiRecipePromptContext,
): string {
  const trimmed = rawInput.trim();
  if (!trimmed.startsWith('/')) return trimmed;

  const match = /^(\/[^\s]+)(?:\s+([\s\S]+))?$/.exec(trimmed);
  if (!match) return trimmed;

  const commandToken = match[1].toLowerCase();
  const remainder = match[2];
  const recipe = permittedRecipes.find((item) => item.command.toLowerCase() === commandToken);
  if (!recipe) return trimmed;
  return formatRecipeUserPrompt(recipe, remainder, context);
}

export function applyStarterChipToDraft(
  chipPrompt: string,
  currentDraft: string,
  knownStarterPrompts: readonly string[],
): string {
  const trimmedDraft = currentDraft.trim();
  if (!trimmedDraft) return chipPrompt;

  for (const known of knownStarterPrompts) {
    if (trimmedDraft === known) return chipPrompt;
    const prefix = `${known}${ADDITIONAL_CONTEXT_SEP}`;
    if (trimmedDraft.startsWith(prefix)) {
      const preservedContext = trimmedDraft.slice(prefix.length).trim();
      return preservedContext
        ? `${chipPrompt}${ADDITIONAL_CONTEXT_SEP}${preservedContext}`
        : chipPrompt;
    }
  }

  return `${chipPrompt}${ADDITIONAL_CONTEXT_SEP}${trimmedDraft}`;
}

export function normalizeAiRoute(pathname: string | null | undefined): AiRouteKey {
  if (!pathname) return 'default';
  const cleaned = pathname.trim().replace(/\/+$/, '').toLowerCase();
  if (!cleaned) return 'default';
  const segment = cleaned.split('/').filter(Boolean)[0];
  switch (segment) {
    case 'products':
    case 'orders':
    case 'dashboard':
    case 'settings':
    case 'pos':
    case 'customers':
      return segment;
    default:
      return 'default';
  }
}

export function getRouteStarterChips(
  pathname: string | null | undefined,
  tenant: Tenant | null | undefined,
  uiLocale?: string | null,
  billLanguagePolicy?: ReceiptLanguagePolicy | null,
): AiStarterChip[] {
  const context: AiRecipePromptContext = { tenant, uiLocale, billLanguagePolicy };
  const route = normalizeAiRoute(pathname);
  const candidates = buildRouteStarters(route, context);
  const filtered = candidates.filter((chip) => hasAllPermissions(tenant, chip.requiredPermissions));
  if (filtered.length > 0) {
    return filtered.slice(0, 3);
  }
  if (route === 'default') return [];
  return buildRouteStarters('default', context)
    .filter((chip) => hasAllPermissions(tenant, chip.requiredPermissions))
    .slice(0, 3);
}

const INVENTORY_STARTERS: readonly AiStarterChip[] = [
  {
    id: 'inventory:low-stock',
    labelKey: 'starterInventoryLow',
    requiredPermissions: ['ai.use', 'inventory.manage'],
    prompt: '[Context: /inventory] Which tracked items are low or out of stock right now?',
  },
  {
    id: 'inventory:restock',
    labelKey: 'starterInventoryRestock',
    requiredPermissions: ['ai.use', 'inventory.manage'],
    prompt:
      '[Context: /inventory] Which items should I restock first? Use the stock levels only and say what you could not tell.',
  },
];

const KIND_ROUTE: Record<Exclude<AiContextKind, 'inventory'>, AiRouteKey> = {
  general: 'default',
  products: 'products',
  sales: 'dashboard',
  customers: 'customers',
};

/** Suggested prompts for a conversation kind, limited to what the user may do. */
export function getKindStarterChips(
  kind: AiContextKind,
  tenant: Tenant | null | undefined,
  uiLocale?: string | null,
  billLanguagePolicy?: ReceiptLanguagePolicy | null,
): AiStarterChip[] {
  const candidates =
    kind === 'inventory'
      ? INVENTORY_STARTERS
      : buildRouteStarters(KIND_ROUTE[kind], { tenant, uiLocale, billLanguagePolicy });
  return candidates
    .filter((chip) => hasAllPermissions(tenant, chip.requiredPermissions))
    .slice(0, 3);
}

export function isConsequentialProposal(changes: readonly AiProposalChange[]): boolean {
  return changes.some((change) => CONSEQUENTIAL_PROPOSAL_TOOLS.has(change.tool));
}

export function getProposalDiscernmentChecks(
  changes: readonly AiProposalChange[],
): ProposalDiscernmentCheckKey[] {
  const consequential = changes.filter((change) => CONSEQUENTIAL_PROPOSAL_TOOLS.has(change.tool));
  if (consequential.length === 0) return [];

  const hasImageChanges = consequential.some(
    (change) => change.field === 'image_url' || change.tool === 'images.propose',
  );
  const hasNonImageChanges = consequential.some(
    (change) => change.field !== 'image_url' && change.tool !== 'images.propose',
  );

  if (hasImageChanges && !hasNonImageChanges) {
    return ['discernmentCheckImage'];
  }

  const checks: ProposalDiscernmentCheckKey[] = [
    'discernmentCheckPrices',
    'discernmentCheckAllergens',
    'discernmentCheckCopy',
  ];
  if (hasImageChanges) {
    checks.push('discernmentCheckImage');
  }
  return checks;
}
