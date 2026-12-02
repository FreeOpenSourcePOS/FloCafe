export const AI_ATTACHMENT_MAX_FILES = 10;
export const AI_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const AI_ATTACHMENT_MAX_TOTAL_BYTES = 25 * 1024 * 1024;
export const AI_ATTACHMENT_MAX_TEXT_CHARS = 200_000;
export const AI_RESPONSE_MAX_BYTES = 2 * 1024 * 1024;
export const AI_PROPOSAL_MAX_CHANGES = 200;
export const AI_VOICE_MAX_SECONDS = 60;

export const AI_CONFIGURABLE_PROVIDERS = ['openrouter', 'openai-compatible', 'local'] as const;
export const AI_PROVIDERS = [...AI_CONFIGURABLE_PROVIDERS, 'mock'] as const;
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
] as const;
export type AiToolId = (typeof AI_TOOL_IDS)[number];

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

export type AiProposalChange = {
  id: string;
  tool: AiToolId;
  entityType: 'product' | 'setting';
  entityId: string;
  entityName?: string;
  field: 'name' | 'description' | 'is_available' | 'image_url' | 'receipt_footer' | 'qr_card_text';
  before: string | number | null;
  after: string | number | null;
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
  'gluten free',
  'nut-free',
  'nut free',
  'dairy-free',
  'dairy free',
  'calorie',
  'protein',
  'nutrition',
  'healthy',
  'organic',
  'locally sourced',
] as const;

const NEGATIVE_ATTRIBUTE_CLAIMS: ReadonlySet<string> = new Set(['allergen', 'allergy', 'calorie']);

const NEGATION_PREFIX_RE =
  /\b(?:not|non|no|never|without|isn't|aren't|doesn't|don't|isn’t|aren’t|doesn’t|don’t)(?:\s+(?:contain(?:s|ing)?|have|has|having|include(?:s|ing)?|suitable\s+for))?(?:\s+(?:any|all|known|common|major|added|a|an|the|top[\s-]?\d+)){0,2}[\s-]*$/i;

const ABSENCE_PREFIX_RE =
  /(?:(?<![a-z0-9.,])0|\b(?:zero|free\s+(?:of|from)))(?:\s+(?:any|all|known|common|major|added|a|an|the|top[\s-]?\d+)){0,2}[\s-]*$/i;

const ABSENCE_SUFFIX_RE = /^s?(?:(?:-|\s+)free\b|:\s*(?:none|zero|0(?![0-9.,]))\b)/i;

const NEGATION_FACT_CLAUSE_RE =
  /\b(?:not|no|non|never|without|isn't|aren't|doesn't|don't|isn’t|aren’t|doesn’t|don’t)\b/i;

const DISQUALIFYING_FACT_CLAUSE_RE =
  /\b(?:not|no|non|never|without|unsuitable|may\s+contain|contains|traces|trace\s+of|avoid|except|warning|caution|unsafe|isn't|aren't|doesn't|don't|isn’t|aren’t|doesn’t|don’t)\b/i;

const WARNING_FACT_CLAUSE_RE =
  /\b(?:unsuitable|may\s+contain|contains(?!\s+(?:no|zero|0)\b)|traces|trace\s+of|avoid|except|warning|caution|unsafe)\b/i;

const CLAUSE_SPLIT_RE = /(?:[.,](?!\d)|[;|!?\n])+/;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function splitClauses(value: string): string[] {
  const clauses: string[] = [];
  for (const part of value.split(CLAUSE_SPLIT_RE)) {
    const trimmed = part.trim();
    if (trimmed) clauses.push(trimmed);
  }
  return clauses;
}

function inspectClaimMentions(
  haystack: string,
  claim: string,
): { affirmative: boolean; negated: boolean } {
  const re = new RegExp(`(?<![a-z0-9])${escapeRegex(claim)}`, 'g');
  let affirmative = false;
  let negated = false;
  for (const clause of splitClauses(haystack.toLowerCase())) {
    re.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(clause)) !== null) {
      const prefix = clause.slice(Math.max(0, match.index - 48), match.index);
      const suffix = clause.slice(match.index + match[0].length);
      const hasAbsenceSuffix = ABSENCE_SUFFIX_RE.test(suffix);
      const absencePrefixMatch = ABSENCE_PREFIX_RE.exec(prefix);
      const prefixBeforeAbsence = absencePrefixMatch
        ? prefix.slice(0, absencePrefixMatch.index)
        : prefix;
      const hasNegationPrefix = NEGATION_PREFIX_RE.test(prefixBeforeAbsence);
      const hasAbsenceForm = hasAbsenceSuffix || Boolean(absencePrefixMatch);
      if (hasAbsenceForm && hasNegationPrefix) continue;
      if (hasAbsenceForm || hasNegationPrefix) {
        negated = true;
      } else {
        affirmative = true;
      }
    }
  }
  return { affirmative, negated };
}

function splitFactClauses(recordedFacts: readonly string[]): string[] {
  const clauses: string[] = [];
  for (const fact of recordedFacts) {
    clauses.push(...splitClauses(fact));
  }
  return clauses;
}

function factSupportsClaim(
  clauses: readonly string[],
  claim: string,
): { affirmative: boolean; negated: boolean } {
  let affirmative = false;
  let negated = false;
  const affirmativeDisqualifier = NEGATIVE_ATTRIBUTE_CLAIMS.has(claim)
    ? NEGATION_FACT_CLAUSE_RE
    : DISQUALIFYING_FACT_CLAUSE_RE;
  for (const clause of clauses) {
    const mentions = inspectClaimMentions(clause, claim);
    if (mentions.affirmative && !affirmativeDisqualifier.test(clause)) {
      affirmative = true;
    }
    if (mentions.negated && !WARNING_FACT_CLAUSE_RE.test(clause)) {
      negated = true;
    }
  }
  return { affirmative, negated };
}

export function containsUnsupportedClaim(text: string, recordedFacts: readonly string[]): boolean {
  const clauses = splitFactClauses(recordedFacts);
  return CLAIM_TERMS.some((claim) => {
    const inText = inspectClaimMentions(text, claim);
    if (!inText.affirmative && !inText.negated) return false;
    const inFacts = factSupportsClaim(clauses, claim);
    if (inText.affirmative && !inFacts.affirmative) return true;
    if (NEGATIVE_ATTRIBUTE_CLAIMS.has(claim) && inText.negated && !inFacts.negated) return true;
    return false;
  });
}
