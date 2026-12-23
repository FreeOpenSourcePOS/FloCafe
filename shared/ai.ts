export const AI_ATTACHMENT_MAX_FILES = 10;
export const AI_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const AI_ATTACHMENT_MAX_TOTAL_BYTES = 25 * 1024 * 1024;
export const AI_ATTACHMENT_MAX_TEXT_CHARS = 200_000;
export const AI_RESPONSE_MAX_BYTES = 2 * 1024 * 1024;
export const AI_PROPOSAL_MAX_CHANGES = 200;
/** Distinct records one proposal may touch; larger changes need a different, confirmed path. */
export const AI_PROPOSAL_MAX_RECORDS = 25;
export const AI_VOICE_MAX_SECONDS = 60;
export const AI_TOOL_MAX_ROUNDS = 8;
export const AI_TOOL_MAX_CALLS_PER_TURN = 12;
export const AI_TOOL_MAX_CALL_ARGS_BYTES = 16 * 1024;
export const AI_TOOL_RESULT_MAX_BYTES = 32 * 1024;
export const AI_TOOL_MAX_RANGE_DAYS = 90;
/** Per person and per tool, over a sliding minute, by tool tier (read, proposal, confirmed, prepare-only). */
export const AI_TOOL_RATE_LIMIT_WINDOW_MS = 60_000;
export const AI_TOOL_RATE_LIMITS_PER_MINUTE = { 0: 40, 1: 15, 2: 8, 3: 6 } as const;
export const AI_TOOL_MAX_ROWS = 50;

export const AI_CONFIGURABLE_PROVIDERS = ['openrouter', 'openai-compatible', 'local'] as const;
export const AI_PROVIDERS = [...AI_CONFIGURABLE_PROVIDERS, 'mock', 'flo-credits'] as const;
export type AiProviderKind = (typeof AI_PROVIDERS)[number];
export type AiConfigurableProviderKind = (typeof AI_CONFIGURABLE_PROVIDERS)[number];

export const AI_TOOL_IDS = [
  'catalog.describe',
  'catalog.propose',
  'menu.import.propose',
  'images.propose',
  'inventory.propose',
  'setup.propose',
  'marketing.draft',
  'reports.read',
  'audit.filter',
  'settings.text.propose',
  'catalog.product.create',
  'catalog.product.update',
  'catalog.category.create',
  'catalog.category.update',
  'customers.create',
  'customers.update',
] as const;
export type AiToolId = (typeof AI_TOOL_IDS)[number];

export const AI_SEMANTIC_TOOL_NAMES = [
  'reports_sales_summary',
  'reports_menu_performance',
  'reports_daily_summary',
  'shifts_summary',
  'catalog_inspect',
  'inventory_status',
  'audit_filter',
  'catalog_describe',
  'catalog_propose',
  'settings_text_propose',
  'catalog_search',
  'catalog_product_get',
  'catalog_categories_list',
  'inventory_history',
  'supplies_list',
  'sales_records',
  'sales_transaction_get',
  'sales_compare_periods',
  'sales_trend',
  'sales_busiest_periods',
  'sales_unusual_days',
  'reports_performance_summary',
  'products_margins',
  'inventory_restock',
  'customers_search',
  'customers_get',
  'customers_purchase_history',
  'customers_activity',
  'customers_lapsed',
  'orders_list',
  'orders_get',
  'bills_get',
  'payments_get',
  'business_info',
  'settings_get',
  'staff_directory',
  'ops_summary',
  'shifts_cash_status',
  'reports_anomalies',
  'ops_drive_through_speed',
  'partners_costs',
  'partners_mapping_candidates',
  'partners_map_item',
  'marketing_draft',
  'menu_import_propose',
  'setup_checklist',
  'setup_propose',
  'catalog_product_create',
  'catalog_product_update',
  'catalog_category_create',
  'catalog_category_update',
  'customers_create',
  'customers_update',
  'inventory_adjust',
  'inventory_propose',
  'orders_create',
  'orders_set_status',
  'receipts_print',
  'invoices_export',
  'actions_prepare',
  'images_generate',
  'images_edit',
  'images_remove_background',
] as const;
export type AiSemanticToolName = (typeof AI_SEMANTIC_TOOL_NAMES)[number];

export type AiToolUsedSummary = {
  name: string;
  ok: boolean;
};

export const AI_DENIED_TOOL_FAMILIES = [
  'payment',
  'refund',
  'void',
  'discount',
  'price_override',
  'cash',
  'staff',
  'role',
  'permission',
  'pin',
  'secret',
  'backup',
  'restore',
  'database',
  'integration_key',
  'domain',
  'gateway',
  'delete',
  'audit.write',
] as const;

export type AiProposalEntityType = 'product' | 'setting' | 'category' | 'customer' | 'charge';
export type AiProposalField =
  | 'name'
  | 'description'
  | 'is_available'
  | 'image_url'
  | 'receipt_footer'
  | 'qr_card_text'
  | 'category_id'
  | 'phone'
  | 'email'
  | 'address'
  | 'notes'
  | 'value'
  | 'is_active'
  | 'record';
/** Values of a record a proposal creates; the reviewer sees them all. */
export type AiProposalRecord = Record<string, string | number | boolean | null>;

/**
 * One reviewable change. A field edit has `field` set and `before`/`after`. A create has
 * `operation: 'create'`, `field: 'record'` and the whole new record in `record`, applied or
 * skipped as one. `operation: 'archive'` only appears in the stored inverse of a create.
 */
export type AiProposalChange = {
  id: string;
  tool: AiToolId;
  entityType: AiProposalEntityType;
  /** Empty for a record that does not exist yet. */
  entityId: string;
  entityName?: string;
  operation?: 'create' | 'archive';
  field: AiProposalField;
  before: string | number | null;
  after: string | number | null;
  record?: AiProposalRecord;
  /** Display only, added when listing: category id to its current name. Never stored. */
  labels?: Record<string, string>;
  expectedUpdatedAt: string | null;
};

export function isAiToolId(value: unknown): value is AiToolId {
  return typeof value === 'string' && (AI_TOOL_IDS as readonly string[]).includes(value);
}

const CLAIM_TERMS = [
  'allergen',
  'allergy',
  'vegan',
  'vegetarian',
  'halal',
  'kosher',
  'gluten-free',
  'nut-free',
  'dairy-free',
  'calorie',
  'protein',
  'nutrition',
  'healthy',
  'organic',
  'locally sourced',
] as const;

const NEGATIVE_ATTRIBUTE_CLAIMS: ReadonlySet<string> = new Set(['allergen', 'allergy', 'calorie']);
const POSITIVE_ATTRIBUTE_CLAIMS: ReadonlySet<string> = new Set([
  'protein',
  'nutrition',
  'healthy',
  'organic',
  'locally sourced',
]);

const NEGATION_PREFIX_RE =
  /\b(?:not|non|no|never|without|isn't|aren't|doesn't|don't|isn’t|aren’t|doesn’t|don’t)(?:\s+longer)?(?:\s+(?:contain(?:s|ing)?|have|has|having|include(?:s|ing)?|suitable\s+for|certified|verified|guaranteed))?(?:\s+(?:any|all|known|common|major|added|a|an|the|top[\s-]?\d+)){0,2}[\s-]*$/i;

const ABSENCE_PREFIX_RE =
  /(?:(?<![a-z0-9.,])0+(?:[.,]0+)?(?![0-9.,])|\b(?:zero|free\s+(?:of|from)))(?:\s+(?:any|all|known|common|major|added|a|an|the|top[\s-]?\d+)){0,2}[\s-]*$/i;

const FREE_SUFFIX_RE = /^s?(?:-|\s+)free\b/i;

const ZERO_VALUE_SUFFIX_RE = /^s?\s*:\s*(?:(?:none|zero)\b|0+(?:[.,]0+)?(?![0-9.,]))/i;

const COLON_NEGATION_SUFFIX_RE = /^\s*:\s*(?:false\b|no\b(?!\s+[a-z0-9]))/i;

const NEGATION_FACT_CLAUSE_RE =
  /\b(?:not|no|non|never|without|isn't|aren't|doesn't|don't|isn’t|aren’t|doesn’t|don’t)\b/i;

const DISQUALIFYING_FACT_SENTENCE_RE =
  /\b(?:not|non|never|no\s+longer|(?:no|without)\s+(?:guarantee(?:d)?|certification|certified|assurance|warranty|verification|verified)|unverified|uncertified|unsuitable|may\s+contain|traces|trace\s+of|avoid|except|warning|caution|unsafe|isn't|aren't|doesn't|don't|isn’t|aren’t|doesn’t|don’t)\b/i;

const CONTAINS_SUBCLAUSE_RE = /\bcontains\b/i;

const WARNING_FACT_SENTENCE_RE =
  /\b(?:no\s+longer|(?:no|without|not)\s+(?:guarantee(?:d)?|certification|certified|assurance|warranty|verification|verified)|not\s+suitable|unverified|uncertified|unsuitable|may\s+contain|contains(?!\s+(?:(?:no|zero)\b|0+(?:[.,]0+)?(?![0-9.,])))|traces|trace\s+of|avoid|except|warning|caution|unsafe)\b/i;

const SENTENCE_SPLIT_RE = /(?:[.](?!\d)|[;|!?\n])+/;
const SUBCLAUSE_SPLIT_RE = /(?:[.,](?!\d)|[;|!?\n])+/;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function splitBy(value: string, delimiter: RegExp): string[] {
  const parts: string[] = [];
  for (const part of value.split(delimiter)) {
    const trimmed = part.trim();
    if (trimmed) parts.push(trimmed);
  }
  return parts;
}

function normalizeClaimText(value: string): string {
  return value.replace(/_/g, ' ');
}

function buildClaimRegex(claim: string): RegExp {
  const pattern = claim
    .split(/[\s-]+/)
    .map(escapeRegex)
    .join('[\\s-]+');
  return new RegExp(`(?<![a-z0-9])${pattern}`, 'g');
}

function inspectClaimMentions(
  haystack: string,
  claim: string,
): { affirmative: boolean; negated: boolean; retracted: boolean } {
  const re = buildClaimRegex(claim);
  let affirmative = false;
  let negated = false;
  let retracted = false;
  for (const clause of splitBy(haystack.toLowerCase(), SUBCLAUSE_SPLIT_RE)) {
    re.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(clause)) !== null) {
      const prefix = clause.slice(Math.max(0, match.index - 48), match.index);
      const suffix = clause.slice(match.index + match[0].length);
      const freeSuffixMatch = FREE_SUFFIX_RE.exec(suffix);
      const suffixAfterClaim = freeSuffixMatch
        ? suffix.slice(freeSuffixMatch[0].length)
        : suffix.replace(/^s(?=\s*:)/i, '');
      const hasAbsenceSuffix = Boolean(freeSuffixMatch) || ZERO_VALUE_SUFFIX_RE.test(suffix);
      const hasNegationSuffix = COLON_NEGATION_SUFFIX_RE.test(suffixAfterClaim);
      const absencePrefixMatch = ABSENCE_PREFIX_RE.exec(prefix);
      const prefixBeforeAbsence = absencePrefixMatch
        ? prefix.slice(0, absencePrefixMatch.index)
        : prefix;
      const hasNegationPrefix = NEGATION_PREFIX_RE.test(prefixBeforeAbsence);
      const hasAbsenceForm = hasAbsenceSuffix || Boolean(absencePrefixMatch);
      if (
        (hasAbsenceForm && (hasNegationPrefix || hasNegationSuffix)) ||
        (hasNegationPrefix && hasNegationSuffix)
      ) {
        retracted = true;
      } else if (hasAbsenceForm || hasNegationPrefix || hasNegationSuffix) {
        negated = true;
      } else {
        affirmative = true;
      }
    }
  }
  return { affirmative, negated, retracted };
}

function splitFactSentences(recordedFacts: readonly string[]): string[] {
  const sentences: string[] = [];
  for (const fact of recordedFacts) {
    sentences.push(...splitBy(normalizeClaimText(fact), SENTENCE_SPLIT_RE));
  }
  return sentences;
}

function factSupportsClaim(
  sentences: readonly string[],
  claim: string,
): { affirmative: boolean; negated: boolean } {
  let affirmative = false;
  let negated = false;
  let affirmativeContested = false;
  let negatedContested = false;
  const isNegativeAttribute = NEGATIVE_ATTRIBUTE_CLAIMS.has(claim);
  const rejectContainsInSubclause = !isNegativeAttribute && !POSITIVE_ATTRIBUTE_CLAIMS.has(claim);
  for (const sentence of sentences) {
    const mentions = inspectClaimMentions(sentence, claim);
    if (!mentions.affirmative && !mentions.negated && !mentions.retracted) continue;
    if (isNegativeAttribute) {
      if (mentions.affirmative) {
        negatedContested = true;
        for (const subclause of splitBy(sentence, SUBCLAUSE_SPLIT_RE)) {
          if (
            inspectClaimMentions(subclause, claim).affirmative &&
            !NEGATION_FACT_CLAUSE_RE.test(subclause)
          ) {
            affirmative = true;
            break;
          }
        }
      }
      if (mentions.retracted) {
        negatedContested = true;
      }
      if (mentions.negated) {
        if (WARNING_FACT_SENTENCE_RE.test(sentence)) {
          negatedContested = true;
        } else {
          negated = true;
        }
      }
    } else if (
      mentions.negated ||
      mentions.retracted ||
      DISQUALIFYING_FACT_SENTENCE_RE.test(sentence)
    ) {
      affirmativeContested = true;
    } else {
      for (const subclause of splitBy(sentence, SUBCLAUSE_SPLIT_RE)) {
        if (!inspectClaimMentions(subclause, claim).affirmative) continue;
        if (NEGATION_FACT_CLAUSE_RE.test(subclause)) {
          affirmativeContested = true;
        } else if (!rejectContainsInSubclause || !CONTAINS_SUBCLAUSE_RE.test(subclause)) {
          affirmative = true;
        }
      }
    }
  }
  if (affirmativeContested) {
    affirmative = false;
  }
  if (negatedContested) {
    negated = false;
  }
  return { affirmative, negated };
}

export function containsUnsupportedClaim(text: string, recordedFacts: readonly string[]): boolean {
  const normalizedText = normalizeClaimText(text);
  const sentences = splitFactSentences(recordedFacts);
  return CLAIM_TERMS.some((claim) => {
    const inText = inspectClaimMentions(normalizedText, claim);
    if (!inText.affirmative && !inText.negated) return false;
    const inFacts = factSupportsClaim(sentences, claim);
    if (inText.affirmative && !inFacts.affirmative) return true;
    if (NEGATIVE_ATTRIBUTE_CLAIMS.has(claim) && inText.negated && !inFacts.negated) return true;
    return false;
  });
}

export const AI_REGISTRY_PROVIDER_KINDS = [
  'openrouter',
  'openai',
  'openai-compatible',
  'gemini',
  'cloudflare',
  'local',
  'mock',
  'flo-credits',
] as const;
export type AiRegistryProviderKind = (typeof AI_REGISTRY_PROVIDER_KINDS)[number];

export const AI_CAPABILITIES = [
  'chat',
  'reasoning',
  'vision',
  'image_generation',
  'embedding',
] as const;
export type AiCapability = (typeof AI_CAPABILITIES)[number];

export type AiProviderStatus = 'unconfigured' | 'connected' | 'failed';
export type AiModelRef = { providerId: string; model: string };
export type AiUnavailableReason =
  | 'unassigned'
  | 'disabled'
  | 'provider_missing'
  | 'no_key'
  | 'unsupported_model'
  | 'unsupported_provider'
  | 'incompatible';

export type AiProviderSummary = {
  id: string;
  name: string;
  kind: AiRegistryProviderKind;
  baseUrl: string;
  organizationId: string | null;
  projectId: string | null;
  customModelId: string | null;
  status: AiProviderStatus;
  isDefault: boolean;
  /** The owner agreed to send store data to this provider at its current address. */
  consented: boolean;
  lastTestAt: string | null;
  lastTestResult: string | null;
  hasKey: boolean;
  keyLastFour: string | null;
  headerNames: string[];
  /** Provided by the app itself (Flo Credits): no key, cannot be edited or removed. */
  system?: boolean;
};

export type AiAssignment = {
  capability: AiCapability;
  providerId: string;
  model: string;
  fallbacks: AiModelRef[];
  enabled: boolean;
};

export type AiSupport = 'supported' | 'unsupported' | 'unverified';
export type AiModelInfo = {
  id: string;
  name: string;
  description: string | null;
  contextLength: number | null;
  /** USD per million tokens. */
  inputPrice: number | null;
  outputPrice: number | null;
  /** USD per generated image, when the provider publishes one; absent or null means unknown. */
  imagePrice?: number | null;
  capabilities: Record<AiCapability, AiSupport>;
  tools: AiSupport;
  structuredOutput: AiSupport;
  evidence: 'metadata' | 'none';
};
