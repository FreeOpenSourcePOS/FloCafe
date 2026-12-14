import {
  AI_TRACE_BASES,
  AI_TRACE_LIMITS,
  type AiAnswerTrace,
  type AiTraceCall,
} from '../../../shared/ai-trace';
import { isSensitiveKey } from './reads/privacy';
import { collectToolNumbers, extractFigures, type AiUiToolResult } from './ui-spec';

const L = AI_TRACE_LIMITS;

/** Tools whose results are analysis of the store's records; plain lookups are not checked. */
const ANALYTICAL_PREFIXES = ['reports_', 'sales_', 'shifts_', 'ops_', 'partners_costs'] as const;
const ANALYTICAL_NAMES = new Set([
  'customers_lapsed',
  'customers_activity',
  'supplies_list',
  'inventory_status',
  'inventory_restock',
  'products_margins',
]);
const LOOKUP_NAMES = new Set(['sales_transaction_get']);

export function isAnalyticalTool(name: string): boolean {
  if (LOOKUP_NAMES.has(name)) return false;
  return ANALYTICAL_NAMES.has(name) || ANALYTICAL_PREFIXES.some((p) => name.startsWith(p));
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const MONTHS =
  'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';

/** Remove text whose digits are not figures: dates, times, ordinals, list numbers, code, ids. */
function stripNonFigures(text: string): string {
  return (
    text
      .replace(/```[\s\S]*?```|`[^`\n]*`/g, ' ')
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/\b\d{4}-\d{2}(?:-\d{2})?\b/g, ' ')
      .replace(/\b[0-9a-f]{8}-[0-9a-f-]{20,}\b/gi, ' ')
      // List numbers, "#3", "step 2", and a table's rank column.
      .replace(/^[ \t]*\d{1,3}[.)](?=\s)/gm, ' ')
      .replace(/^[ \t]*\|[ \t]*\d{1,3}[ \t]*\|/gm, '|')
      .replace(/#\d+/g, ' ')
      // Limits and windows the reader asked for or the tool applied: "top 5", "last 30 days".
      .replace(/\b(?:top|best|worst|bottom)[ -]\d+\b/gi, ' ')
      .replace(
        /\b(?:last|past|previous|prior|next)\s+\d+\s+(?:business\s+)?(?:days?|weeks?|months?|hours?)\b/gi,
        ' ',
      )
      // Ordinals and dates.
      .replace(/\b\d+(?:st|nd|rd|th)\b/gi, ' ')
      .replace(new RegExp(`\\b(?:${MONTHS})\\.?\\s+\\d{1,2}(?:,?\\s+\\d{4})?\\b`, 'gi'), ' ')
      .replace(new RegExp(`\\b\\d{1,2}\\s+(?:${MONTHS})\\.?(?:,?\\s+\\d{4})?\\b`, 'gi'), ' ')
      .replace(new RegExp(`\\b(?:${MONTHS})\\.?\\s+\\d{4}\\b`, 'gi'), ' ')
      .replace(/\b\d{1,4}[/.]\d{1,2}[/.]\d{1,4}\b/g, ' ')
      .replace(/\b(?:19|20)\d{2}\b/g, ' ')
      // 12-hour clock times.
      .replace(/\b\d{1,2}(?::\d{2})?\s?[ap]\.?m\.?\b/gi, ' ')
  );
}

/** Grouping and decimal marks of the common locales, as plain numbers; "1.2k" as 1200. */
function normalizeNumberFormats(text: string): string {
  return text
    .replace(/\b\d{1,2}(?:,\d{2})+,\d{3}(?:\.\d+)?\b/g, (m) => m.replace(/,/g, ''))
    .replace(/\b\d{1,3}(?:\.\d{3})+,\d+\b/g, (m) => m.replace(/\./g, '').replace(',', '.'))
    .replace(/\b(\d+),(\d{1,2})(?!\d)/g, '$1.$2');
}

const decimalsOf = (n: number) => {
  const s = String(n);
  const dot = s.indexOf('.');
  return dot === -1 ? 0 : s.length - dot - 1;
};

/** A written figure traces when some tool number equals it at the precision the reply wrote. */
function traced(n: number, known: readonly number[], scale = 1): boolean {
  const tolerance = 0.5 * 10 ** -decimalsOf(n) * scale + 1e-9;
  return known.some((x) => Math.abs(x - n) <= tolerance);
}

function numbersIn(value: unknown, out: number[], budget = { left: 2000 }): void {
  if (budget.left-- <= 0) return;
  if (typeof value === 'number' && Number.isFinite(value)) out.push(value);
  else if (typeof value === 'string') out.push(...extractFigures(value));
  else if (Array.isArray(value)) {
    out.push(value.length);
    for (const item of value) numbersIn(item, out, budget);
  } else if (isRecord(value)) for (const item of Object.values(value)) numbersIn(item, out, budget);
}

/**
 * Figures in a prose reply that this turn's tool results, call arguments and the user's own
 * message do not contain. Only turns that used an analytical tool are checked.
 */
export function findUnverifiedFigures(
  reply: string,
  results: readonly AiUiToolResult[],
  userText = '',
): { checked: boolean; unverified: string[] } {
  if (!results.some((r) => isAnalyticalTool(r.name))) return { checked: false, unverified: [] };
  const known = collectToolNumbers(results);
  for (const r of results) {
    numbersIn(r.params, known);
    numbersIn(r.data, known);
  }
  known.push(...extractFigures(userText), ...extractFigures(normalizeNumberFormats(userText)));
  // "fell 12%" quotes a stored -12: the reply writes the direction in words.
  for (const n of [...known]) if (n < 0) known.push(-n);

  const cleaned = normalizeNumberFormats(stripNonFigures(reply));
  const out: string[] = [];
  const flag = (n: number) => {
    const shown = String(n);
    if (!out.includes(shown)) out.push(shown);
  };
  // "1.8k" is as exact as the digits written; a percentage may be stored as a ratio.
  const withoutAbbreviated = cleaned.replace(
    /(\d+(?:\.\d+)?)\s?([kKmM])\b/g,
    (_m, raw: string, unit: string) => {
      const scale = unit.toLowerCase() === 'k' ? 1e3 : 1e6;
      if (!traced(Number(raw) * scale, known, scale)) flag(Number(raw) * scale);
      return ' ';
    },
  );
  const withoutPercents = withoutAbbreviated.replace(/(\d+(?:\.\d+)?)\s?%/g, (_m, raw: string) => {
    const n = Number(raw);
    if (!traced(n, known) && !traced(n / 100, known)) flag(n);
    return ' ';
  });
  for (const n of extractFigures(withoutPercents)) if (!traced(n, known)) flag(n);
  return { checked: true, unverified: out.slice(0, L.maxUnverified) };
}

/** Added to the system prompt when tools are offered. */
export const ANALYSIS_GUIDANCE =
  'For analysis, quote figures exactly as the tool returned them and never compute or round new ones; say whether a figure is an actual (from records) or an estimate and how it was derived. Label your own judgement or advice as a "Recommendation:". The app shows the tools, parameters and dates used, so do not repeat them.';

const cleanText = (v: unknown, max: number = L.maxText): string => String(v).slice(0, max);

const FREE_TEXT_KEY_RE =
  /^(search|query|q|name|text|keyword|term|filter)$|name$|phone|email|address/i;
const TOKEN_RE = /^[\w.:+-]{1,64}$/;

/**
 * The trace is stored with the message and outlives the data it describes, so it keeps only
 * numbers, flags and id-, date- or enum-shaped strings: no free text a person typed (a customer
 * name in a search box) and no phone-like digit runs.
 */
export function safeTraceParams(params: unknown): Record<string, unknown> {
  if (!isRecord(params)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params).slice(0, 20)) {
    if (FREE_TEXT_KEY_RE.test(key) || isSensitiveKey(key)) continue;
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (typeof value === 'boolean') out[key] = value;
    else if (typeof value === 'string' && TOKEN_RE.test(value) && !/^\+?\d{8,}$/.test(value)) {
      out[key] = value;
    }
  }
  return out;
}

function traceCall(result: AiUiToolResult): AiTraceCall {
  const data = isRecord(result.data) ? result.data : {};
  const period = isRecord(data.period) ? data.period : null;
  const call: AiTraceCall = { tool: result.name, params: safeTraceParams(result.params) };
  if (period && typeof period.from === 'string' && typeof period.to === 'string') {
    call.period = {
      from: cleanText(period.from, 10),
      to: cleanText(period.to, 10),
      ...(typeof period.timezone === 'string' ? { timezone: cleanText(period.timezone, 64) } : {}),
    };
  }
  const asOf = typeof data.asOf === 'string' ? data.asOf : result.asOf;
  if (asOf) call.asOf = cleanText(asOf, 40);
  if (AI_TRACE_BASES.includes(data.basis as 'actual')) call.basis = data.basis as 'actual';
  if (call.basis === 'estimate' && typeof data.basisNote === 'string') {
    call.basisNote = cleanText(data.basisNote);
  }
  return call;
}

/** The trace for a turn that used analytical tools, built from the calls, not from the reply. */
export function buildAnswerTrace(
  results: readonly AiUiToolResult[],
  unverified: readonly string[],
  timezone: string,
): AiAnswerTrace | null {
  const calls = results.filter((r) => isAnalyticalTool(r.name)).slice(0, L.maxCalls);
  if (calls.length === 0) return null;
  return { calls: calls.map(traceCall), timezone, unverified: [...unverified] };
}

/** Re-read a stored trace; anything malformed is dropped rather than shown. */
export function parseStoredTrace(json: unknown): AiAnswerTrace | null {
  if (typeof json !== 'string' || !json) return null;
  try {
    const raw: unknown = JSON.parse(json);
    if (!isRecord(raw) || !Array.isArray(raw.calls) || typeof raw.timezone !== 'string') {
      return null;
    }
    const calls = raw.calls
      .filter(isRecord)
      .slice(0, L.maxCalls)
      .map((c) => {
        const call: AiTraceCall = {
          tool: cleanText(c.tool, 64),
          params: safeTraceParams(c.params),
        };
        if (
          isRecord(c.period) &&
          typeof c.period.from === 'string' &&
          typeof c.period.to === 'string'
        ) {
          call.period = {
            from: cleanText(c.period.from, 10),
            to: cleanText(c.period.to, 10),
            ...(typeof c.period.timezone === 'string'
              ? { timezone: cleanText(c.period.timezone, 64) }
              : {}),
          };
        }
        if (typeof c.asOf === 'string') call.asOf = cleanText(c.asOf, 40);
        if (AI_TRACE_BASES.includes(c.basis as 'actual')) call.basis = c.basis as 'actual';
        if (typeof c.basisNote === 'string') call.basisNote = cleanText(c.basisNote);
        return call;
      });
    const unverified = Array.isArray(raw.unverified)
      ? raw.unverified.filter((v): v is string => typeof v === 'string').slice(0, L.maxUnverified)
      : [];
    return {
      calls,
      timezone: cleanText(raw.timezone, 64),
      unverified: unverified.map((v) => cleanText(v, 30)),
    };
  } catch {
    return null;
  }
}
