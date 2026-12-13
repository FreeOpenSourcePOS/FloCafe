import { getDatabase } from '../../db';
import { listPendingMappings, type UnmappedRef } from './inbound';

type Db = ReturnType<typeof getDatabase>;

export const SUGGESTION_MAX_ITEMS = 25;
const CANDIDATES_PER_ITEM = 3;
const MIN_SCORE = 0.34;

export interface MappingCandidate {
  product_id: string;
  name: string;
  /** Set when the partner name also names one of the product's variants. */
  variant_id: string | null;
  variant_name: string | null;
  /** 0 to 1; a ranking aid for the reviewer, never a reason to apply a match. */
  score: number;
}

export interface MappingSuggestion {
  pending_id: string;
  provider: string;
  external_id: string;
  name: string;
  candidates: MappingCandidate[];
}

function tokens(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 0)
    .map((t) => (t.length > 3 && t.endsWith('s') ? t.slice(0, -1) : t));
}

/** Similarity of two names: set overlap, lifted when one name contains the other. */
export function nameScore(a: string, b: string): number {
  const ta = new Set(tokens(a));
  const tb = new Set(tokens(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared += 1;
  if (shared === 0) return 0;
  const jaccard = shared / (ta.size + tb.size - shared);
  const contained = shared === Math.min(ta.size, tb.size) ? 0.6 + 0.4 * jaccard : 0;
  return Math.round(Math.max(jaccard, contained) * 100) / 100;
}

/** Variant whose whole name appears in the partner's item name, preferring the longest. */
function matchingVariant(partnerName: string, variants: { id: string; name: string }[]) {
  const wanted = new Set(tokens(partnerName));
  let best: { id: string; name: string } | null = null;
  let bestSize = 0;
  for (const variant of variants) {
    const vt = tokens(variant.name);
    if (vt.length > bestSize && vt.every((t) => wanted.has(t))) {
      best = variant;
      bestSize = vt.length;
    }
  }
  return best;
}

/** The refs of a held order that still have no mapping; a held order keeps its original list. */
export function stillUnmapped(
  db: Db,
  pending: { provider: string; unmapped: UnmappedRef[] },
): UnmappedRef[] {
  const has = db.prepare(
    'SELECT 1 FROM partner_menu_mappings WHERE provider = ? AND kind = ? AND external_id = ? AND (product_id IS NOT NULL OR addon_id IS NOT NULL)',
  );
  return pending.unmapped.filter((ref) => !has.get(pending.provider, ref.kind, ref.external_id));
}

/**
 * Ranked product matches for every unmapped item of the held partner orders. Only names and ids
 * are compared; nothing is written and a suggestion is never applied without a person choosing it.
 */
export function suggestItemMappings(
  db: Db = getDatabase(),
  options: { provider?: string; limit?: number } = {},
): { suggestions: MappingSuggestion[]; truncated: boolean } {
  const limit = Math.min(options.limit ?? SUGGESTION_MAX_ITEMS, SUGGESTION_MAX_ITEMS);
  const wanted: Omit<MappingSuggestion, 'candidates'>[] = [];
  const seen = new Set<string>();
  for (const order of listPendingMappings(db, options.provider)) {
    for (const ref of stillUnmapped(db, order)) {
      const key = `${order.provider}:${ref.external_id}`;
      if (ref.kind !== 'item' || seen.has(key)) continue;
      seen.add(key);
      wanted.push({
        pending_id: order.id,
        provider: order.provider,
        external_id: ref.external_id,
        name: ref.name,
      });
    }
  }
  if (wanted.length === 0) return { suggestions: [], truncated: false };
  const products = db.prepare('SELECT id, name FROM products WHERE deleted_at IS NULL').all() as {
    id: string;
    name: string;
  }[];
  const variantRows = db
    .prepare(
      'SELECT id, product_id, name FROM product_variants WHERE product_id IN (SELECT id FROM products WHERE deleted_at IS NULL)',
    )
    .all() as { id: string; product_id: string; name: string }[];
  const variantsByProduct = new Map<string, { id: string; name: string }[]>();
  for (const v of variantRows) {
    const list = variantsByProduct.get(v.product_id) ?? [];
    list.push({ id: v.id, name: v.name });
    variantsByProduct.set(v.product_id, list);
  }
  const suggestions = wanted.slice(0, limit).map((item) => {
    const candidates = products
      .map((product) => ({ product, score: nameScore(item.name, product.name) }))
      .filter((c) => c.score >= MIN_SCORE)
      .sort((x, y) => y.score - x.score || x.product.name.localeCompare(y.product.name))
      .slice(0, CANDIDATES_PER_ITEM)
      .map(({ product, score }): MappingCandidate => {
        const variant = matchingVariant(item.name, variantsByProduct.get(product.id) ?? []);
        return {
          product_id: product.id,
          name: product.name,
          variant_id: variant?.id ?? null,
          variant_name: variant?.name ?? null,
          score,
        };
      });
    return { ...item, candidates };
  });
  return { suggestions, truncated: wanted.length > limit };
}
