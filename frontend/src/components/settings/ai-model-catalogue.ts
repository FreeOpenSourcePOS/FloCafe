import type { AiModelInfo } from '@shared/ai';

export type ModelFilters = {
  search: string;
  freeOnly: boolean;
  minContext: number;
  image: boolean;
  tools: boolean;
  vendor: string;
};
export type ModelSort = 'name' | 'price' | 'context';

export const NO_FILTERS: ModelFilters = {
  search: '',
  freeOnly: false,
  minContext: 0,
  image: false,
  tools: false,
  vendor: '',
};
export const CONTEXT_STEPS = [0, 32_000, 128_000, 200_000, 1_000_000];

// A typical short chat turn, used only for the approximate cost hint.
const INPUT_TOKENS = 600;
const OUTPUT_TOKENS = 250;

export const vendorOf = (id: string): string => (id.includes('/') ? id.split('/')[0] : '');
const priced = (model: AiModelInfo) => model.inputPrice !== null && model.outputPrice !== null;
export const isFree = (model: AiModelInfo) => model.inputPrice === 0 && model.outputPrice === 0;
export const canChat = (model: AiModelInfo) => model.capabilities.chat !== 'unsupported';

/** Approximate USD per 1,000 chat messages, or null when the provider lists no prices. */
export function costPerThousand(model: AiModelInfo): number | null {
  if (!priced(model)) return null;
  return ((model.inputPrice! * INPUT_TOKENS + model.outputPrice! * OUTPUT_TOKENS) * 1000) / 1e6;
}

export const formatCost = (usd: number): string =>
  usd === 0 ? '0' : usd < 0.01 ? '<0.01' : usd < 10 ? usd.toFixed(2) : usd.toFixed(0);

export const formatContext = (tokens: number): string =>
  tokens >= 1_000_000 ? `${tokens / 1_000_000}M` : `${Math.round(tokens / 1000)}K`;

export const vendors = (models: AiModelInfo[]): string[] =>
  [...new Set(models.map((model) => vendorOf(model.id)).filter(Boolean))].sort();

export function filterModels(models: AiModelInfo[], f: ModelFilters): AiModelInfo[] {
  const query = f.search.trim().toLowerCase();
  return models.filter(
    (model) =>
      canChat(model) &&
      (!query || `${model.id} ${model.name}`.toLowerCase().includes(query)) &&
      (!f.freeOnly || isFree(model)) &&
      (!f.minContext || (model.contextLength ?? 0) >= f.minContext) &&
      (!f.image || model.capabilities.vision === 'supported') &&
      (!f.tools || model.tools === 'supported') &&
      (!f.vendor || vendorOf(model.id) === f.vendor),
  );
}

export function sortModels(models: AiModelInfo[], by: ModelSort): AiModelInfo[] {
  const byName = (a: AiModelInfo, b: AiModelInfo) => a.name.localeCompare(b.name);
  // Models without a price or context sort last.
  const price = (m: AiModelInfo) => costPerThousand(m) ?? Infinity;
  const sorted = [...models];
  if (by === 'price') sorted.sort((a, b) => price(a) - price(b) || byName(a, b));
  else if (by === 'context') {
    sorted.sort((a, b) => (b.contextLength ?? 0) - (a.contextLength ?? 0) || byName(a, b));
  } else sorted.sort(byName);
  return sorted;
}

/** A replacement for a vanished model: the cheapest tool-capable model of the same vendor. */
export function suggestReplacement(models: AiModelInfo[], missingId: string): AiModelInfo | null {
  const usable = models.filter(canChat);
  const sameVendor = usable.filter((m) => vendorOf(m.id) && vendorOf(m.id) === vendorOf(missingId));
  const pool = sameVendor.length ? sameVendor : usable;
  const tooled = pool.filter((m) => m.tools === 'supported');
  return sortModels(tooled.length ? tooled : pool, 'price')[0] ?? null;
}
