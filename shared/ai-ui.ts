/**
 * Rich-answer spec shared by the server validator and the Copilot renderer: a flat `root` id plus
 * an `elements` map of catalogue components. Figures are tool-bound, actions never write.
 */

export const AI_UI_COMPONENTS = [
  'stack',
  'text',
  'heading',
  'stat',
  'table',
  'barChart',
  'lineChart',
  'keyValue',
  'badge',
  'list',
  'empty',
  'error',
] as const;
export type AiUiComponent = (typeof AI_UI_COMPONENTS)[number];

/** Existing pages an `open` action may point at; the renderer maps each to its own route. */
export const AI_UI_OPEN_PAGES = [
  'orders',
  'reports',
  'inventory',
  'products',
  'customers',
  'expenses',
  'settings_tax',
  'settings_pos',
  'settings_receipts',
] as const;
export type AiUiOpenPage = (typeof AI_UI_OPEN_PAGES)[number];

export const AI_UI_FIGURE_KINDS = ['money', 'number', 'percent', 'text'] as const;
export type AiUiFigureKind = (typeof AI_UI_FIGURE_KINDS)[number];

export const AI_UI_TONES = ['neutral', 'good', 'warn', 'bad'] as const;
export type AiUiTone = (typeof AI_UI_TONES)[number];

/** A value read from a tool result of the same turn; `bound` is only ever set by the server. */
export type AiUiFigure = {
  kind: AiUiFigureKind;
  value: number | string;
  bound: true;
};
export type AiUiCell = string | AiUiFigure;

export type AiUiAction =
  | { type: 'copy'; label: string; text: string }
  | { type: 'open'; label: string; page: AiUiOpenPage };

export type AiUiElement = {
  type: AiUiComponent;
  props: Record<string, unknown>;
  children?: string[];
  actions?: AiUiAction[];
  /** Set when a literal figure in this element does not trace to this turn's tool results. */
  unverified?: true;
};

export type AiUiSpec = {
  root: string;
  elements: Record<string, AiUiElement>;
};

/** One JSON-patch style line of the `ui` stream event. */
export type AiUiPatch =
  | { op: 'replace'; path: '/root'; value: string }
  | { op: 'add'; path: `/elements/${string}`; value: AiUiElement };

export const AI_UI_LIMITS = {
  maxElements: 60,
  maxDepth: 6,
  maxChildren: 24,
  maxString: 400,
  maxRows: 50,
  maxColumns: 8,
  maxPoints: 60,
  maxItems: 30,
  maxActions: 3,
  maxSpecBytes: 64_000,
} as const;
