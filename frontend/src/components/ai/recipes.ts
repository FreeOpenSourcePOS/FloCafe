import type { AiProposalChange, AiToolId } from '@shared/ai';
import type { PermissionId } from '@shared/permissions';
import type { Tenant } from '@/lib/types';
import { tenantCan } from '@/lib/permissions';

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
  | 'starterDraftWelcomeMessage';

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
      '[Recipe: /describe-items] Draft concise, appetizing menu descriptions for active menu items that are missing descriptions. Use only recorded item facts and dietary tags - never invent allergen, dietary, nutrition, or origin claims - and return updates as a change proposal for review.',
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
      '[Recipe: /check-menu-gaps] Audit our menu for missing prices, blank descriptions, uncategorized items, and missing add-on or modifier links. Group findings by severity and suggest catalog updates for human review without mutating data directly.',
  },
  {
    id: 'draft-receipt-footer',
    command: '/draft-receipt-footer',
    titleKey: 'recipeDraftReceiptFooterTitle',
    descriptionKey: 'recipeDraftReceiptFooterDesc',
    tool: 'settings.text.propose',
    requiredPermissions: ['ai.use', 'settings.manage'],
    keywords: ['receipt', 'footer', 'header', 'bill', 'print', 'settings', 'copy'],
    prompt:
      '[Recipe: /draft-receipt-footer] Draft concise, welcoming receipt header and footer copy suitable for thermal paper width. Keep it under 1000 characters and propose the update via settings.text.propose for review.',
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
      '[Recipe: /summarize-sales] Summarize recent sales trends, top-selling menu items, and notable day-over-day shifts using read-only reporting context. Highlight actionable takeaways without modifying any store settings or orders.',
  },
  {
    id: 'audit-allergens',
    command: '/audit-allergens',
    titleKey: 'recipeAuditAllergensTitle',
    descriptionKey: 'recipeAuditAllergensDesc',
    requiredPermissions: ['ai.use', 'catalog.view'],
    keywords: ['allergen', 'allergens', 'dietary', 'menu', 'safety', 'audit', 'tags'],
    prompt:
      '[Recipe: /audit-allergens] Review menu items and flag any items missing allergen or dietary metadata so staff can verify them against kitchen records. Do not infer or fabricate allergen-free or dietary claims.',
  },
];

const RECIPE_BY_ID = new Map<string, AiRecipe>(
  AI_SLASH_RECIPES.map((recipe) => [recipe.id, recipe]),
);

function recipeChip(id: string): AiStarterChip {
  const recipe = RECIPE_BY_ID.get(id);
  if (!recipe) {
    throw new Error(`Unknown AI recipe id: ${id}`);
  }
  return {
    id: `recipe:${recipe.id}`,
    labelKey: recipe.titleKey,
    requiredPermissions: recipe.requiredPermissions,
    prompt: recipe.prompt,
    command: recipe.command,
  };
}

const ROUTE_STARTERS: Readonly<Record<AiRouteKey, readonly AiStarterChip[]>> = {
  products: [
    recipeChip('describe-items'),
    recipeChip('check-menu-gaps'),
    recipeChip('audit-allergens'),
  ],
  orders: [
    recipeChip('summarize-sales'),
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
  ],
  dashboard: [
    recipeChip('summarize-sales'),
    recipeChip('check-menu-gaps'),
    {
      id: 'dashboard:shift-summary',
      labelKey: 'starterDraftShiftSummary',
      requiredPermissions: ['ai.use', 'reports.view'],
      prompt:
        '[Context: /dashboard] Create a concise end-of-shift manager briefing checklist covering top sellers, slow movers, and cash/service notes.',
    },
  ],
  settings: [
    recipeChip('draft-receipt-footer'),
    {
      id: 'settings:qr-card-copy',
      labelKey: 'starterDraftQrCardCopy',
      requiredPermissions: ['ai.use', 'settings.manage'],
      prompt:
        '[Context: /settings] Draft brief, welcoming table QR card copy inviting guests to scan and browse the menu. Propose the text via settings.text.propose for review.',
    },
    recipeChip('audit-allergens'),
  ],
  pos: [
    {
      id: 'pos:promo-note',
      labelKey: 'starterDraftPromoNote',
      requiredPermissions: ['ai.use', 'pos.use'],
      prompt:
        '[Context: /pos] Draft a short daily special suggestion for counter staff to mention at checkout without inventing allergen or dietary claims.',
    },
    recipeChip('audit-allergens'),
    recipeChip('check-menu-gaps'),
  ],
  customers: [
    {
      id: 'customers:welcome-message',
      labelKey: 'starterDraftWelcomeMessage',
      requiredPermissions: ['ai.use', 'customers.view'],
      prompt:
        '[Context: /customers] Draft a warm, concise greeting for returning guests without promising unconfigured discounts or loyalty rewards.',
    },
    recipeChip('draft-receipt-footer'),
    recipeChip('summarize-sales'),
  ],
  default: [
    recipeChip('check-menu-gaps'),
    recipeChip('summarize-sales'),
    recipeChip('draft-receipt-footer'),
    recipeChip('audit-allergens'),
  ],
};

const CONSEQUENTIAL_PROPOSAL_TOOLS: ReadonlySet<AiToolId> = new Set([
  'catalog.describe',
  'catalog.propose',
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

export function formatRecipeUserPrompt(recipe: AiRecipe, extraContext?: string): string {
  const trimmedExtra = extraContext?.trim();
  if (!trimmedExtra) return recipe.prompt;
  return `${recipe.prompt}\n\nAdditional context: ${trimmedExtra}`;
}

export function expandSlashCommandInput(
  rawInput: string,
  permittedRecipes: readonly AiRecipe[],
): string {
  const trimmed = rawInput.trim();
  if (!trimmed.startsWith('/')) return trimmed;

  const match = /^(\/[^\s]+)(?:\s+([\s\S]+))?$/.exec(trimmed);
  if (!match) return trimmed;

  const commandToken = match[1].toLowerCase();
  const remainder = match[2];
  const recipe = permittedRecipes.find((item) => item.command.toLowerCase() === commandToken);
  if (!recipe) return trimmed;
  return formatRecipeUserPrompt(recipe, remainder);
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
): AiStarterChip[] {
  const route = normalizeAiRoute(pathname);
  const candidates = ROUTE_STARTERS[route];
  const filtered = candidates.filter((chip) => hasAllPermissions(tenant, chip.requiredPermissions));
  if (filtered.length > 0) {
    return filtered.slice(0, 3);
  }
  if (route === 'default') return [];
  return ROUTE_STARTERS.default
    .filter((chip) => hasAllPermissions(tenant, chip.requiredPermissions))
    .slice(0, 3);
}

export function isConsequentialProposal(changes: readonly AiProposalChange[]): boolean {
  return changes.some((change) => CONSEQUENTIAL_PROPOSAL_TOOLS.has(change.tool));
}
