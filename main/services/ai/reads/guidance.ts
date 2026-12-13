import {
  WHATSAPP_PLACEHOLDER_GROUPS,
  type WhatsAppPlaceholderKey,
} from '../../../../shared/whatsapp-automation';
import { containsUnsupportedClaim } from '../../../../shared/ai';
import { getDatabase, getSettingValue } from '../../../db';
import { getChargeDefinitions } from '../../charges';
import { productFacts } from '../proposals/product';
import type { ToolArgs } from './common';
import { hasToolPermission, type AiToolExecutionContext } from '../../ai-tools-shared';
import { containsWholeWord, hasContactDetails } from './privacy';

/** Placeholders a marketing draft may use: the store's own and the ones about a customer's loyalty, never contact or order data. */
export const MARKETING_PLACEHOLDERS: readonly WhatsAppPlaceholderKey[] = [
  'customer_name',
  'visit_count',
  'last_visit_date',
  ...WHATSAPP_PLACEHOLDER_GROUPS.loyalty,
  ...WHATSAPP_PLACEHOLDER_GROUPS.store,
];

const MAX_DRAFT = 1200;
const CONTROL_RE = new RegExp(
  '[\\u0000-\\u0009\\u000b-\\u001f\\u007f\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u206f\\ufeff]',
  'g',
);
const TOKEN_RE = /\{([A-Za-z0-9_]{1,40})\}/g;
const FIGURE_RE = /\d[\d.,]*\s?%?/g;

type Issue = { code: string; message: string };

/**
 * Checks a marketing draft the model wrote. The result never repeats personal data: a draft with
 * contact details or a customer's name is returned as `needs_changes` without the text. Nothing is
 * stored or sent; the person copies the text into the WhatsApp templates or posts it themselves.
 */
export function marketingDraft(ctx: AiToolExecutionContext, args: ToolArgs) {
  const db = getDatabase();
  const raw = typeof args.text === 'string' ? args.text : '';
  const text = raw
    .replace(CONTROL_RE, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .trim()
    .slice(0, MAX_DRAFT);
  const issues: Issue[] = [];
  if (!text) issues.push({ code: 'empty', message: 'The draft is empty.' });

  const used = new Set<string>();
  const unknown = new Set<string>();
  for (const match of text.matchAll(TOKEN_RE)) {
    const key = match[1];
    if ((MARKETING_PLACEHOLDERS as readonly string[]).includes(key)) used.add(key);
    else unknown.add(key);
  }
  if (unknown.size > 0) {
    issues.push({
      code: 'unknown_placeholder',
      message: `Unsupported placeholders: ${[...unknown].map((k) => `{${k}}`).join(', ')}. Use only ${MARKETING_PLACEHOLDERS.map((k) => `{${k}}`).join(', ')}.`,
    });
  }

  let personal = false;
  if (hasContactDetails(text)) {
    personal = true;
    issues.push({
      code: 'contact_details',
      message:
        'The draft contains an e-mail address, a phone number or a long number that looks like one. Use placeholders instead.',
    });
  }
  // Only people who may see customers get told whether a name is one.
  if (hasToolPermission(ctx, 'customers.view')) {
    const lower = text.toLowerCase();
    const names = db
      .prepare(
        'SELECT name FROM customers WHERE anonymized_at IS NULL AND length(name) >= 4 LIMIT 20000',
      )
      .all() as { name: string }[];
    if (names.some((row) => containsWholeWord(lower, row.name.trim().toLowerCase()))) {
      personal = true;
      issues.push({
        code: 'customer_name',
        message: 'The draft names a customer. Use {customer_name} instead.',
      });
    }
  }

  const ids = Array.isArray(args.product_ids) ? (args.product_ids as unknown[]).slice(0, 10) : [];
  const facts: string[] = [getSettingValue('business_name') || ''];
  if (ids.length > 0) {
    const rows = db
      .prepare(
        `SELECT name, description, dietary_tags, tags FROM products
         WHERE deleted_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`,
      )
      .all(...ids.map(String)) as Parameters<typeof productFacts>[0][];
    for (const row of rows) facts.push(...productFacts(row));
  }
  if (containsUnsupportedClaim(text, facts)) {
    issues.push({
      code: 'unsupported_claim',
      message:
        'The draft makes a dietary, allergen, nutrition, origin or health claim that no product record supports. Remove it, or pass the product ids whose records state it.',
    });
  }

  const figures = [...new Set(text.match(FIGURE_RE)?.map((f) => f.trim()) ?? [])].slice(0, 10);
  const kind = typeof args.kind === 'string' ? args.kind : 'promotion';
  return {
    data: {
      kind,
      channel: typeof args.channel === 'string' ? args.channel : 'whatsapp',
      status: issues.length === 0 ? 'ready' : 'needs_changes',
      draft: personal || !text ? null : text,
      placeholders: [...used],
      suggestedPlaceholders: kind === 'birthday' ? ['customer_name', 'store_name'] : ['store_name'],
      issues,
      figuresToConfirm: personal ? [] : figures,
      nothingSent: true,
      howToRead:
        'Show the draft to the user as text. Placeholders are filled in later by the WhatsApp templates, not by you. Offer figures and dates only as the user stated them and ask them to confirm figuresToConfirm. Nothing is sent or saved: the user copies it into WhatsApp Settings or posts it themselves.',
    },
  };
}

type Step = {
  id: 'tax' | 'charges' | 'receipt_footer' | 'printers';
  status: 'done' | 'todo' | 'optional';
  detail: string;
  where: string;
  openPage: 'settings_tax' | 'settings_pos' | 'settings_receipts';
};

/** First-run guidance: what is set up and where to finish the rest. Reads settings only. */
export function setupChecklist() {
  const db = getDatabase();
  const taxesEnabled = getSettingValue('taxes_enabled') === 'true';
  const taxRegistered = ['true', '1'].includes(getSettingValue('tax_registered') || '');
  const charges = getChargeDefinitions().length;
  const footer = (getSettingValue('bill_footer_message') || '').trim().length > 0;
  const printers = db.prepare('SELECT COUNT(*) AS n, SUM(is_default) AS d FROM printers').get() as {
    n: number;
    d: number | null;
  };
  const steps: Step[] = [
    {
      id: 'tax',
      status: taxesEnabled ? 'done' : taxRegistered ? 'todo' : 'optional',
      detail: taxesEnabled
        ? 'Taxes are turned on.'
        : taxRegistered
          ? 'The store is tax registered but taxes are not turned on.'
          : 'Taxes are off and the store is not marked tax registered.',
      where: 'Settings > Tax',
      openPage: 'settings_tax',
    },
    {
      id: 'charges',
      status: charges > 0 ? 'done' : 'optional',
      detail:
        charges > 0
          ? `${charges} charge(s) are configured.`
          : 'No service or packaging charges are set up.',
      where: 'Settings > POS workflow > Charges and surcharges',
      openPage: 'settings_pos',
    },
    {
      id: 'receipt_footer',
      status: footer ? 'done' : 'todo',
      detail: footer ? 'A receipt footer message is set.' : 'The receipt footer message is empty.',
      where: 'Settings > Receipts and printers > Bill content',
      openPage: 'settings_receipts',
    },
    {
      id: 'printers',
      status: printers.n > 0 && Number(printers.d ?? 0) > 0 ? 'done' : 'todo',
      detail:
        printers.n === 0
          ? 'No printer is set up.'
          : Number(printers.d ?? 0) > 0
            ? `${printers.n} printer(s) are set up and one is the default.`
            : `${printers.n} printer(s) are set up but none is the default.`,
      where: 'Settings > Receipts and printers > Printers',
      openPage: 'settings_receipts',
    },
  ];
  return {
    data: {
      steps,
      remaining: steps.filter((step) => step.status === 'todo').length,
      howToRead:
        'This only reads settings and changes nothing. Tell the user which steps are still to do and where to find each screen (the where field); an open action may use the openPage value.',
    },
  };
}
