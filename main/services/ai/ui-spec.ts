import {
  AI_UI_COMPONENTS,
  AI_UI_FIGURE_KINDS,
  AI_UI_LIMITS,
  AI_UI_OPEN_PAGES,
  AI_UI_TONES,
  type AiUiAction,
  type AiUiCell,
  type AiUiComponent,
  type AiUiElement,
  type AiUiFigure,
  type AiUiFigureKind,
  type AiUiPatch,
  type AiUiSpec,
} from '../../../shared/ai-ui';

/** A successful tool call of the current turn: the only source a figure may be bound to. */
export type AiUiToolResult = {
  id: string;
  name: string;
  data: unknown;
  /** Redacted arguments the call ran with. */
  params?: Record<string, unknown>;
  asOf?: string;
};

export type AiUiValidation =
  | { ok: true; spec: AiUiSpec; unverified: number }
  | { ok: false; reason: string };

class SpecError extends Error {}
const fail = (message: string): never => {
  throw new SpecError(message);
};

type Ctx = {
  /** `model` accepts bindings and resolves them; `stored` accepts only already-resolved figures. */
  mode: 'model' | 'stored';
  results: readonly AiUiToolResult[];
  known: number[];
  unverified: boolean;
};

const L = AI_UI_LIMITS;
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const KEY_RE = /^[A-Za-z0-9_]{1,40}$/;
const PATH_SEGMENT_RE = /^[A-Za-z0-9_-]{1,60}$/;
const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function strictKeys(value: Record<string, unknown>, allowed: readonly string[], what: string) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(`Unknown ${what} "${key.slice(0, 40)}"`);
  }
}

function oneOf<T extends string>(value: unknown, list: readonly T[], what: string): T {
  if (typeof value !== 'string' || !(list as readonly string[]).includes(value)) {
    return fail(`Invalid ${what}`);
  }
  return value as T;
}

// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const cleanString = (value: string, max: number): string =>
  value.replace(CONTROL_RE, '').trim().slice(0, max);

const DIGIT_MAP: Record<string, string> = {};
for (let i = 0; i < 10; i += 1) {
  DIGIT_MAP[String.fromCharCode(0x0660 + i)] = String(i);
  DIGIT_MAP[String.fromCharCode(0x06f0 + i)] = String(i);
}

/** Numbers a literal string states, ignoring ISO dates and clock times. */
export function extractFigures(text: string): number[] {
  const ascii = text.replace(/[٠-٩۰-۹]/g, (d) => DIGIT_MAP[d] ?? d);
  const stripped = ascii
    .replace(/\d{4}-\d{2}-\d{2}/g, ' ')
    .replace(/\d{1,2}:\d{2}(?::\d{2})?/g, ' ');
  const tokens = stripped.match(/\d{1,3}(?:[,  ]\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g) ?? [];
  return tokens.map((t) => Number(t.replace(/[,  ]/g, ''))).filter(Number.isFinite);
}

/** Every finite number in the tool results of this turn. */
export function collectToolNumbers(results: readonly AiUiToolResult[]): number[] {
  const out: number[] = [];
  let budget = 20_000;
  const walk = (node: unknown) => {
    if (budget-- <= 0) return;
    if (typeof node === 'number' && Number.isFinite(node)) out.push(node);
    else if (Array.isArray(node)) node.forEach(walk);
    else if (isRecord(node)) Object.values(node).forEach(walk);
  };
  for (const result of results) walk(result.data);
  return out;
}

function traces(n: number, known: readonly number[]): boolean {
  return known.some(
    (x) => Math.abs(x - n) <= 0.005 || (Number.isInteger(n) && Math.round(x) === n),
  );
}

/** A literal string; a figure in it that no tool result of this turn contains flags the element. */
function lit(value: unknown, ctx: Ctx, max: number = L.maxString): string {
  if (typeof value !== 'string') return fail('Expected a string');
  const text = cleanString(value, max);
  if (extractFigures(text).some((n) => !traces(n, ctx.known))) ctx.unverified = true;
  return text;
}

const optLit = (value: unknown, ctx: Ctx, max?: number) =>
  value === undefined ? undefined : lit(value, ctx, max);

function pickTool(ctx: Ctx, ref: unknown): AiUiToolResult {
  if (typeof ref !== 'string') return fail('A binding needs a tool');
  const byId = ctx.results.find((r) => r.id === ref);
  if (byId) return byId;
  const byName = ctx.results.filter((r) => r.name === ref);
  return byName.at(-1) ?? fail('A binding names a tool that did not run this turn');
}

function readPath(root: unknown, path: unknown): unknown {
  if (typeof path !== 'string' || path === '') return root;
  let node: unknown = root;
  for (const segment of path.split('.')) {
    if (!PATH_SEGMENT_RE.test(segment) || FORBIDDEN_SEGMENTS.has(segment)) {
      return fail('A binding path is not valid');
    }
    if (Array.isArray(node)) node = /^\d+$/.test(segment) ? node[Number(segment)] : undefined;
    else if (isRecord(node) && Object.hasOwn(node, segment)) node = node[segment];
    else return fail('A binding path does not exist in the tool result');
  }
  return node;
}

function toFigure(value: unknown, kind: AiUiFigureKind): AiUiFigure {
  if (kind === 'text') {
    if (typeof value !== 'string' && typeof value !== 'number') return fail('Not a text value');
    return { kind, value: cleanString(String(value), 120), bound: true };
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return fail('Not a numeric value');
  return { kind, value, bound: true };
}

const BINDING_KEYS = ['$tool', 'path', 'format'] as const;

function figure(value: unknown, ctx: Ctx): AiUiFigure {
  if (!isRecord(value)) return fail('Expected a bound figure');
  if (ctx.mode === 'stored') {
    strictKeys(value, ['kind', 'value', 'bound'], 'figure field');
    if (value.bound !== true) return fail('Stored figures must be bound');
    return toFigure(value.value, oneOf(value.kind, AI_UI_FIGURE_KINDS, 'figure kind'));
  }
  if (!('$tool' in value)) return fail('Figures must bind to a tool result');
  strictKeys(value, BINDING_KEYS, 'binding field');
  const kind = oneOf(value.format ?? 'number', AI_UI_FIGURE_KINDS, 'figure format');
  return toFigure(readPath(pickTool(ctx, value.$tool).data, value.path), kind);
}

function cell(value: unknown, ctx: Ctx): AiUiCell {
  return typeof value === 'string' ? lit(value, ctx) : figure(value, ctx);
}

function bulkRows(source: unknown, ctx: Ctx): Record<string, unknown>[] {
  if (ctx.mode !== 'model' || !isRecord(source)) return fail('A source needs a tool binding');
  const rows = readPath(pickTool(ctx, source.$tool).data, source.path);
  if (!Array.isArray(rows) || rows.length === 0) return fail('A source must be a non-empty list');
  return rows.slice(0, Math.max(L.maxRows, L.maxPoints)).filter(isRecord);
}

function array(value: unknown, max: number, what: string): unknown[] {
  if (!Array.isArray(value) || value.length > max) return fail(`Invalid ${what}`);
  return value;
}

type Normalizer = (props: Record<string, unknown>, ctx: Ctx) => Record<string, unknown>;

const tone = (v: unknown) => (v === undefined ? undefined : oneOf(v, AI_UI_TONES, 'tone'));
const defined = (obj: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));

function normalizeTable(props: Record<string, unknown>, ctx: Ctx) {
  strictKeys(props, ['title', 'columns', 'rows', 'source'], 'table prop');
  const columns = array(props.columns, L.maxColumns, 'columns').map((raw) => {
    if (!isRecord(raw)) return fail('Invalid column');
    strictKeys(raw, ['key', 'label', 'format'], 'column field');
    const key = typeof raw.key === 'string' && KEY_RE.test(raw.key) ? raw.key : fail('Invalid key');
    return {
      key,
      label: lit(raw.label, ctx, 60),
      ...(raw.format !== undefined
        ? { format: oneOf(raw.format, AI_UI_FIGURE_KINDS, 'column format') }
        : {}),
    };
  });
  if (columns.length === 0) fail('A table needs columns');
  const keys = new Set(columns.map((c) => c.key));
  if (keys.size !== columns.length) fail('Duplicate column keys');
  let rows: Record<string, AiUiCell>[];
  if (props.source !== undefined) {
    if (props.rows !== undefined) fail('Use either rows or source');
    rows = bulkRows(props.source, ctx)
      .slice(0, L.maxRows)
      .map((record) =>
        Object.fromEntries(
          columns.map((c) => {
            const raw = Object.hasOwn(record, c.key) ? record[c.key] : '';
            const kind = (c as { format?: AiUiFigureKind }).format;
            if (typeof raw === 'number') return [c.key, toFigure(raw, kind ?? 'number')];
            return [c.key, toFigure(raw == null ? '' : raw, 'text')];
          }),
        ),
      );
  } else {
    rows = array(props.rows, L.maxRows, 'rows').map((raw) => {
      if (!isRecord(raw)) return fail('Invalid row');
      strictKeys(raw, [...keys], 'row key');
      return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, cell(v, ctx)]));
    });
  }
  return defined({
    title: optLit(props.title, ctx, 120),
    columns: columns.map(({ key, label }) => ({ key, label })),
    rows,
  });
}

function normalizeChart(props: Record<string, unknown>, ctx: Ctx) {
  strictKeys(props, ['title', 'points', 'source'], 'chart prop');
  let points: { label: string; value: AiUiFigure }[];
  if (props.source !== undefined) {
    if (props.points !== undefined) fail('Use either points or source');
    const source = props.source as Record<string, unknown>;
    if (!isRecord(source)) return fail('A source needs a tool binding');
    strictKeys(source, ['$tool', 'path', 'labelKey', 'valueKey', 'format'], 'source field');
    const { labelKey, valueKey } = source;
    if (typeof labelKey !== 'string' || typeof valueKey !== 'string') fail('Missing keys');
    const kind = oneOf(
      source.format ?? 'number',
      ['money', 'number', 'percent'] as const,
      'format',
    );
    points = bulkRows(source, ctx)
      .slice(0, L.maxPoints)
      .map((row) => {
        const label = row[labelKey as string];
        return {
          label: cleanString(String(label ?? ''), 60),
          value: toFigure(row[valueKey as string], kind),
        };
      });
  } else {
    points = array(props.points, L.maxPoints, 'points').map((raw) => {
      if (!isRecord(raw)) return fail('Invalid point');
      strictKeys(raw, ['label', 'value'], 'point field');
      const value = figure(raw.value, ctx);
      if (value.kind === 'text') fail('Chart values must be numeric');
      return { label: lit(raw.label, ctx, 60), value };
    });
  }
  if (points.length === 0) fail('A chart needs at least one point');
  return defined({ title: optLit(props.title, ctx, 120), points });
}

const NORMALIZERS: Record<AiUiComponent, Normalizer> = {
  stack: (props) => {
    strictKeys(props, ['direction'], 'stack prop');
    return props.direction === undefined
      ? {}
      : { direction: oneOf(props.direction, ['column', 'row'] as const, 'direction') };
  },
  text: (props, ctx) => {
    strictKeys(props, ['text', 'tone'], 'text prop');
    return defined({ text: lit(props.text, ctx, 2000), tone: tone(props.tone) });
  },
  heading: (props, ctx) => {
    strictKeys(props, ['text', 'level'], 'heading prop');
    const level = props.level === undefined ? 2 : Number(props.level);
    if (![1, 2, 3].includes(level)) fail('Invalid heading level');
    return { text: lit(props.text, ctx, 200), level };
  },
  stat: (props, ctx) => {
    strictKeys(props, ['label', 'value', 'hint', 'tone'], 'stat prop');
    return defined({
      label: lit(props.label, ctx, 80),
      value: cell(props.value, ctx),
      hint: optLit(props.hint, ctx, 160),
      tone: tone(props.tone),
    });
  },
  table: normalizeTable,
  barChart: normalizeChart,
  lineChart: normalizeChart,
  keyValue: (props, ctx) => {
    strictKeys(props, ['items'], 'keyValue prop');
    const items = array(props.items, L.maxItems, 'items').map((raw) => {
      if (!isRecord(raw)) return fail('Invalid item');
      strictKeys(raw, ['label', 'value'], 'item field');
      return { label: lit(raw.label, ctx, 80), value: cell(raw.value, ctx) };
    });
    return { items };
  },
  badge: (props, ctx) => {
    strictKeys(props, ['text', 'tone'], 'badge prop');
    return defined({ text: lit(props.text, ctx, 40), tone: tone(props.tone) });
  },
  list: (props, ctx) => {
    strictKeys(props, ['items', 'ordered'], 'list prop');
    if (props.ordered !== undefined && typeof props.ordered !== 'boolean') fail('Invalid ordered');
    return defined({
      items: array(props.items, L.maxItems, 'items').map((v) => lit(v, ctx, 300)),
      ordered: props.ordered,
    });
  },
  empty: (props, ctx) => {
    strictKeys(props, ['title', 'hint'], 'empty prop');
    return defined({ title: lit(props.title, ctx, 120), hint: optLit(props.hint, ctx, 240) });
  },
  error: (props, ctx) => {
    strictKeys(props, ['title', 'hint'], 'error prop');
    return defined({ title: lit(props.title, ctx, 120), hint: optLit(props.hint, ctx, 240) });
  },
};

/** Catalogue actions carry no authority: copy text, or open an existing page. Nothing writes. */
function normalizeAction(raw: unknown, ctx: Ctx): AiUiAction {
  if (!isRecord(raw)) return fail('Invalid action');
  if (raw.type === 'copy') {
    strictKeys(raw, ['type', 'label', 'text'], 'action field');
    return { type: 'copy', label: lit(raw.label, ctx, 40), text: lit(raw.text, ctx, 2000) };
  }
  if (raw.type === 'open') {
    strictKeys(raw, ['type', 'label', 'page'], 'action field');
    return {
      type: 'open',
      label: lit(raw.label, ctx, 40),
      page: oneOf(raw.page, AI_UI_OPEN_PAGES, 'page'),
    };
  }
  return fail(`Unknown action "${String(raw.type).slice(0, 40)}"`);
}

function normalizeElement(id: string, raw: unknown, ctx: Ctx): AiUiElement {
  if (!isRecord(raw)) return fail(`Element ${id} is not an object`);
  strictKeys(raw, ['type', 'props', 'children', 'actions'], 'element field');
  const type = oneOf(raw.type, AI_UI_COMPONENTS, 'component type');
  const props = raw.props === undefined ? {} : raw.props;
  if (!isRecord(props)) return fail(`Element ${id} has invalid props`);
  ctx.unverified = false;
  const normalized = NORMALIZERS[type](props, ctx);
  const children =
    raw.children === undefined
      ? undefined
      : array(raw.children, L.maxChildren, 'children').map((c) =>
          typeof c === 'string' && ID_RE.test(c) ? c : fail('Invalid child id'),
        );
  if (children?.length && type !== 'stack') fail(`${type} cannot have children`);
  const actions =
    raw.actions === undefined
      ? undefined
      : array(raw.actions, L.maxActions, 'actions').map((a) => normalizeAction(a, ctx));
  return {
    type,
    props: normalized,
    ...(children?.length ? { children } : {}),
    ...(actions?.length ? { actions } : {}),
    ...(ctx.unverified ? { unverified: true as const } : {}),
  };
}

/**
 * Validate a spec. In `model` mode figures bind to this turn's tool results and are resolved here;
 * in `stored` mode the already-resolved spec is re-checked before it reaches a client.
 */
export function validateAiUiSpec(
  raw: unknown,
  options: { mode: 'model' | 'stored'; results?: readonly AiUiToolResult[] },
): AiUiValidation {
  try {
    if (!isRecord(raw)) return fail('The spec must be an object');
    if (JSON.stringify(raw).length > L.maxSpecBytes) return fail('The spec is too large');
    strictKeys(raw, ['root', 'elements'], 'spec field');
    const { root, elements } = raw;
    if (typeof root !== 'string' || !ID_RE.test(root)) return fail('Invalid root');
    if (!isRecord(elements) || Object.keys(elements).length > L.maxElements) {
      return fail('Invalid elements');
    }
    const results = options.results ?? [];
    const ctx: Ctx = {
      mode: options.mode,
      results,
      known: collectToolNumbers(results),
      unverified: false,
    };
    const out: Record<string, AiUiElement> = {};
    let unverified = 0;
    const seen = new Set<string>();
    // Breadth-first from the root: repairs structure by dropping unreachable elements only.
    let level = [root];
    for (let depth = 0; level.length > 0; depth += 1) {
      if (depth >= L.maxDepth) return fail('The spec is nested too deeply');
      const next: string[] = [];
      for (const id of level) {
        if (seen.has(id)) return fail(`Element ${id} is used twice`);
        seen.add(id);
        if (!Object.hasOwn(elements, id)) return fail(`Element ${id} is missing`);
        const element = normalizeElement(id, elements[id], ctx);
        if (element.unverified) unverified += 1;
        out[id] = element;
        next.push(...(element.children ?? []));
      }
      level = next;
    }
    return { ok: true, spec: { root, elements: out }, unverified };
  } catch (err) {
    if (err instanceof SpecError) return { ok: false, reason: err.message };
    throw err;
  }
}

/** Parent-before-child patch lines for the `ui` stream event. */
export function specToPatches(spec: AiUiSpec): AiUiPatch[] {
  const patches: AiUiPatch[] = [{ op: 'replace', path: '/root', value: spec.root }];
  const queue = [spec.root];
  for (let i = 0; i < queue.length; i += 1) {
    const id = queue[i];
    const element = spec.elements[id];
    patches.push({ op: 'add', path: `/elements/${id}`, value: element });
    queue.push(...(element.children ?? []));
  }
  return patches;
}

/** Re-validate a persisted spec; anything that no longer passes is dropped, never rendered. */
export function parseStoredUiSpec(json: unknown): AiUiSpec | null {
  if (typeof json !== 'string' || !json) return null;
  try {
    const result = validateAiUiSpec(JSON.parse(json), { mode: 'stored' });
    return result.ok ? result.spec : null;
  } catch {
    return null;
  }
}

const FENCE_OPEN = '```flo-ui';

/** Split the reply into its plain markdown and the optional spec block. */
export function extractUiFence(text: string): {
  text: string;
  json: string | null;
  found: boolean;
} {
  const start = text.indexOf(FENCE_OPEN);
  if (start === -1) return { text, json: null, found: false };
  const closed = /```flo-ui[^\S\n]*\n?([\s\S]*?)```/.exec(text);
  const before = text.slice(0, start);
  if (!closed) return { text: before.trim(), json: null, found: true };
  const after = text.slice(closed.index + closed[0].length);
  return { text: `${before}${after}`.trim(), json: closed[1], found: true };
}

/** A readable fallback when the model sent only a spec. */
export function specPlainText(spec: AiUiSpec): string {
  const lines: string[] = [];
  const shown = (v: unknown) => (isRecord(v) ? String(v.value) : String(v ?? ''));
  const visit = (id: string) => {
    const el = spec.elements[id];
    if (!el) return;
    const p = el.props;
    if (el.type === 'heading') lines.push(`## ${shown(p.text)}`);
    else if (el.type === 'text') lines.push(shown(p.text));
    else if (el.type === 'list')
      for (const item of (p.items as unknown[]) ?? []) lines.push(`- ${shown(item)}`);
    else if (el.type === 'stat') lines.push(`${shown(p.label)}: ${shown(p.value)}`);
    el.children?.forEach(visit);
  };
  visit(spec.root);
  return lines.join('\n\n');
}

export function buildUiSpecPrompt(): string {
  return [
    'Optional rich answer: after your normal markdown answer you may append ONE fenced block ```flo-ui containing JSON {"root":"id","elements":{"id":{"type","props","children","actions"}}}.',
    `Types: ${AI_UI_COMPONENTS.join(', ')}; only "stack" has children (ids of other elements).`,
    'Never type a number into a spec: a figure is an object {"$tool":"<tool name>","path":"totals.netCollected","format":"money|number|percent|text"} read from a tool result of this turn.',
    'text/heading {text}; stat {label,value,hint?}; table {columns:[{key,label,format?}],source:{$tool,path}} (rows come from a list in the tool result, column key = field name); barChart/lineChart {title?,source:{$tool,path,labelKey,valueKey,format}}; keyValue {items:[{label,value}]}; badge {text,tone}; list {items}; empty/error {title,hint}.',
    `Actions on any element: {"type":"copy","label","text"} or {"type":"open","label","page":"${AI_UI_OPEN_PAGES.join('|')}"}. Nothing else is allowed.`,
    'Always write the full answer in markdown too; the spec only adds layout. Skip the block when it adds nothing.',
  ].join(' ');
}
