import {
  AI_UI_COMPONENTS,
  AI_UI_OPEN_PAGES,
  type AiUiAction,
  type AiUiElement,
  type AiUiOpenPage,
  type AiUiPatch,
  type AiUiSpec,
} from '@shared/ai-ui';

/** Routes of the existing pages an `open` action may reach; anything else is not rendered. */
export const AI_UI_PAGE_ROUTES: Record<AiUiOpenPage, string> = {
  orders: '/orders',
  reports: '/dashboard',
  inventory: '/inventory',
  products: '/products',
  customers: '/customers',
  expenses: '/expenses',
  settings_tax: '/settings?tab=tax',
  settings_pos: '/settings?tab=pos',
  settings_receipts: '/settings?tab=receipts-printers',
};

export const AI_UI_EMPTY_SPEC: AiUiSpec = { root: '', elements: {} };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Apply one streamed patch line. Unknown or malformed patches leave the spec as it was. */
export function applyUiPatch(spec: AiUiSpec | undefined, patch: AiUiPatch): AiUiSpec {
  const base = spec ?? AI_UI_EMPTY_SPEC;
  if (!isRecord(patch)) return base;
  if (patch.op === 'replace' && patch.path === '/root' && typeof patch.value === 'string') {
    return { ...base, root: patch.value };
  }
  if (patch.op === 'add' && typeof patch.path === 'string' && isRecord(patch.value)) {
    const id = patch.path.slice('/elements/'.length);
    if (patch.path.startsWith('/elements/') && /^[A-Za-z0-9_-]{1,40}$/.test(id)) {
      return { ...base, elements: { ...base.elements, [id]: patch.value as AiUiElement } };
    }
  }
  return base;
}

/** The renderer's own gate: only known component types ever reach a component. */
export function isKnownElement(value: unknown): value is AiUiElement {
  return (
    isRecord(value) &&
    (AI_UI_COMPONENTS as readonly unknown[]).includes(value.type) &&
    isRecord(value.props)
  );
}

export function safeActions(element: AiUiElement): AiUiAction[] {
  if (!Array.isArray(element.actions)) return [];
  return element.actions.filter(
    (a): a is AiUiAction =>
      isRecord(a) &&
      typeof a.label === 'string' &&
      ((a.type === 'copy' && typeof a.text === 'string') ||
        (a.type === 'open' && (AI_UI_OPEN_PAGES as readonly unknown[]).includes(a.page))),
  );
}

const FENCE = '```flo-ui';

/** Hide the spec block (and a half-typed opener) from text that is still streaming in. */
export function stripUiFence(text: string): string {
  const at = text.indexOf(FENCE);
  if (at !== -1) return text.slice(0, at).trimEnd();
  for (let n = FENCE.length - 1; n > 0; n -= 1) {
    if (text.endsWith(FENCE.slice(0, n))) return text.slice(0, -n).trimEnd();
  }
  return text;
}

export type ChartPoint = { label: string; value: number };
export type ChartGeometry = {
  max: number;
  min: number;
  bars: { x: number; y: number; width: number; height: number }[];
  line: { x: number; y: number }[];
};

/** Pure layout for the SVG charts: values map to a 0..height box; negatives sit below zero. */
export function chartGeometry(
  points: readonly ChartPoint[],
  width: number,
  height: number,
): ChartGeometry {
  const values = points.map((p) => (Number.isFinite(p.value) ? p.value : 0));
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  const span = max - min || 1;
  const y = (v: number) => height - ((v - min) / span) * height;
  const slot = points.length > 0 ? width / points.length : width;
  const zero = y(0);
  return {
    max,
    min,
    bars: values.map((v, i) => ({
      x: i * slot + slot * 0.15,
      width: slot * 0.7,
      y: Math.min(y(v), zero),
      height: Math.abs(y(v) - zero),
    })),
    line: values.map((v, i) => ({
      x: points.length > 1 ? (i / (points.length - 1)) * width : width / 2,
      y: y(v),
    })),
  };
}
