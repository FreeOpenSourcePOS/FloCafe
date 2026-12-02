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
  'calorie',
  'protein',
  'nutrition',
  'healthy',
  'organic',
  'locally sourced',
] as const;

const NEGATIVE_ATTRIBUTE_CLAIMS: ReadonlySet<string> = new Set([
  'allergen',
  'allergy',
  'calorie',
]);

const NEGATION_PREFIX_RE = /\b(?:not|non|no|never|without|isn't|aren't|doesn't|isn’t|aren’t|doesn’t)[\s-]*$/i;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function inspectClaimMentions(
  haystack: string,
  claim: string,
): { affirmative: boolean; negated: boolean } {
  const lower = haystack.toLowerCase();
  const re = new RegExp(`(?<![a-z0-9])${escapeRegex(claim)}`, 'g');
  let affirmative = false;
  let negated = false;
  let match: RegExpExecArray | null;
  while ((match = re.exec(lower)) !== null) {
    const prefix = lower.slice(Math.max(0, match.index - 24), match.index);
    if (NEGATION_PREFIX_RE.test(prefix)) {
      negated = true;
    } else {
      affirmative = true;
    }
  }
  return { affirmative, negated };
}

export function containsUnsupportedClaim(text: string, recordedFacts: readonly string[]): boolean {
  const normalizedFacts = recordedFacts.join(' | ');
  return CLAIM_TERMS.some((claim) => {
    const inText = inspectClaimMentions(text, claim);
    const inFacts = inspectClaimMentions(normalizedFacts, claim);
    if (inText.affirmative && !inFacts.affirmative) return true;
    if (NEGATIVE_ATTRIBUTE_CLAIMS.has(claim) && inText.negated && !inFacts.negated) return true;
    return false;
  });
}
