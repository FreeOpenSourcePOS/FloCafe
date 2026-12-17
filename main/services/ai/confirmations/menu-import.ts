import {
  AI_MENU_IMPORT_MAX_ITEMS,
  type AiConfirmationPreview,
} from '../../../../shared/ai-confirmations';
import { getSettingValue } from '../../../db';
import { formatAmountForCsv, resolveRegionalSnapshot } from '../../../countries';
import {
  FLO_CSV_ENCODING_COLUMN,
  FLO_CSV_ENCODING_QUOTE_V1,
  toQuoteV1CsvRow,
} from '../../../lib/csv';
import { AiError } from '../../ai-error';
import type { ConfirmedOperation } from '../tools/types';

export type MenuDraftItem = {
  name: string;
  category: string;
  category_parent?: string;
  price?: number | null;
  description?: string | null;
  tags?: string[];
};
type Args = { items?: MenuDraftItem[] };
type Preview = Extract<AiConfirmationPreview, { kind: 'menu.import' }>;

const PREVIEW_ITEMS = 12;
/** Stays under the import route's JSON body limit. */
const MAX_CSV_CHARS = 90_000;
const HEADER =
  'id,sku,name,category,category_parent,price,description,cost,tax_category,tax_behavior,cashback_percent,tags,is_active';

const text = (value: unknown, max: number) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
const price = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

function readItems(args: Args): MenuDraftItem[] {
  const list = args.items;
  if (!Array.isArray(list) || list.length === 0) throw new AiError(400, 'No menu items to import');
  if (list.length > AI_MENU_IMPORT_MAX_ITEMS) {
    throw new AiError(400, `At most ${AI_MENU_IMPORT_MAX_ITEMS} items fit in one draft`);
  }
  return list.map((item) => {
    const name = text(item?.name, 120);
    if (!name) throw new AiError(400, 'Every item needs a name');
    return {
      name,
      category: text(item.category, 80),
      category_parent: text(item.category_parent, 80),
      price: price(item.price),
      description: text(item.description, 200),
      tags: (Array.isArray(item.tags) ? item.tags : []).map((tag) => text(tag, 30)).filter(Boolean),
    };
  });
}

/**
 * The products CSV the existing import review reads. Unreadable prices stay blank so the review
 * flags them instead of importing a guess; text is encoded so it cannot become a formula.
 */
export function buildMenuDraftCsv(args: Args): string {
  const snapshot = resolveRegionalSnapshot({
    country: getSettingValue('country') ?? undefined,
    currency: getSettingValue('currency') ?? undefined,
    timezone: getSettingValue('timezone') ?? undefined,
    currency_display: getSettingValue('currency_display') ?? undefined,
    number_digits: getSettingValue('number_digits') ?? undefined,
    calendar: getSettingValue('calendar') ?? undefined,
  });
  const rows = readItems(args).map((item) =>
    toQuoteV1CsvRow([
      '',
      '',
      item.name,
      item.category,
      item.category_parent ?? '',
      item.price === null || item.price === undefined
        ? ''
        : formatAmountForCsv(item.price, snapshot),
      item.description ?? '',
      '',
      '',
      '',
      '',
      (item.tags ?? []).join(','),
      'yes',
      FLO_CSV_ENCODING_QUOTE_V1,
    ]),
  );
  const csv = [`${HEADER},${FLO_CSV_ENCODING_COLUMN}`, ...rows].join('\n');
  if (csv.length > MAX_CSV_CHARS) throw new AiError(413, 'This draft is too large; split the menu');
  return csv;
}

/** Tier 3: the card only opens the import review; the import pipeline does any writing. */
export const menuImportDraft: ConfirmedOperation<Args> = {
  prepare(args) {
    const items = readItems(args);
    const preview: Preview = {
      kind: 'menu.import',
      items: items
        .slice(0, PREVIEW_ITEMS)
        .map((item) => ({ name: item.name, category: item.category, price: item.price ?? null })),
      itemCount: items.length,
      categories: [...new Set(items.map((item) => item.category).filter(Boolean))].slice(0, 20),
      missingPrice: items.filter((item) => item.price === null).length,
    };
    return { preview };
  },
  async execute() {
    throw new AiError(403, 'The assistant only prepares this; review it on the products screen');
  },
};
