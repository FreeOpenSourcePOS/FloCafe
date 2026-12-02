export const AI_ATTACHMENT_MAX_FILES = 10;
export const AI_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const AI_RESPONSE_MAX_BYTES = 2 * 1024 * 1024;
export const AI_PROPOSAL_MAX_CHANGES = 200;
export const AI_VOICE_MAX_SECONDS = 60;

export const AI_PROVIDERS = ['openrouter', 'openai-compatible', 'local', 'mock'] as const;
export type AiProviderKind = (typeof AI_PROVIDERS)[number];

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

export function containsUnsupportedClaim(text: string, recordedFacts: readonly string[]): boolean {
  const normalizedFacts = recordedFacts.join(' ').toLowerCase();
  const claims = [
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
  ];
  const lower = text.toLowerCase();
  return claims.some((claim) => lower.includes(claim) && !normalizedFacts.includes(claim));
}
