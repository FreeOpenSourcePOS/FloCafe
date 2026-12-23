/** Table outlines and automatic placement on the floor plan, shared by the backend and the canvas. */
export const TABLE_SHAPES = ['square', 'rectangle', 'round'] as const;
export type TableShape = (typeof TABLE_SHAPES)[number];

/** Canvas width in design units; positions are stored as percentages of the canvas. */
export const VIRTUAL_WIDTH = 1000;
/** Space for the chairs drawn around an outline. */
const CHAIR_SPACE = 14;
/** The automatic canvas is never wider than this ratio, nor taller than a square. */
const WIDEST_ASPECT = 16 / 10;

export type PlacedTable = {
  x: number;
  y: number;
  capacity: number;
  shape?: TableShape | null;
};

/** Outline size. Without a chosen shape it follows the seating capacity. */
export function shapeFor(capacity: number, s = 1, shape?: TableShape | null) {
  if (shape === 'square' || shape === 'round') {
    const side = capacity <= 2 ? 78 : capacity <= 4 ? 96 : capacity <= 8 ? 118 : 140;
    return { w: side * s, h: side * s, round: shape === 'round' };
  }
  if (!shape && capacity <= 2) return { w: 78 * s, h: 78 * s, round: true };
  if (!shape && capacity <= 4) return { w: 96 * s, h: 96 * s, round: false };
  if (capacity <= 6) return { w: 138 * s, h: 82 * s, round: false };
  if (capacity <= 8) return { w: 172 * s, h: 82 * s, round: false };
  return { w: 214 * s, h: 82 * s, round: false };
}

/** Width to height ratio that fits the placed tables with some padding. */
export function canvasAspect(points: readonly { x: number; y: number }[]): number {
  if (points.length === 0) return 4 / 3;
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const PAD = 18; // around the bounding box, in canvas-percentage units
  const w = Math.max(Math.max(...xs) - Math.min(...xs) + PAD * 2, 40);
  const h = Math.max(Math.max(...ys) - Math.min(...ys) + PAD * 2, 40);
  return Math.min(WIDEST_ASPECT, Math.max(1, w / h));
}

type NewTable = Pick<PlacedTable, 'capacity' | 'shape'>;

/** The outline with room for its chairs. */
function box(table: NewTable) {
  const { w, h } = shapeFor(table.capacity, 1, table.shape);
  return { w: w + CHAIR_SPACE * 2, h: h + CHAIR_SPACE * 2 };
}

/**
 * Of the tables that changed size, those that now cover a neighbour or each other. The first of two
 * keeps its place.
 */
export function tablesWithoutRoom<T extends PlacedTable>(
  others: readonly PlacedTable[],
  resized: readonly T[],
): T[] {
  const height = VIRTUAL_WIDTH / canvasAspect([...others, ...resized]);
  const kept: PlacedTable[] = [...others];
  return resized.filter((table) => {
    const own = shapeFor(table.capacity, 1, table.shape);
    const covers = kept.some((other) => {
      const outline = shapeFor(other.capacity, 1, other.shape);
      return (
        (Math.abs(table.x - other.x) / 100) * VIRTUAL_WIDTH < (own.w + outline.w) / 2 &&
        (Math.abs(table.y - other.y) / 100) * height < (own.h + outline.h) / 2
      );
    });
    if (!covers) kept.push(table);
    return covers;
  });
}

function placeOnCanvas(
  existing: readonly PlacedTable[],
  added: readonly NewTable[],
  height: number,
) {
  const taken = existing.map((table) => ({
    cx: (table.x / 100) * VIRTUAL_WIDTH,
    cy: (table.y / 100) * height,
    ...box(table),
  }));
  return added.map((table) => {
    const { w, h } = box(table);
    for (let cy = h / 2; cy + h / 2 <= height; cy += h) {
      for (let cx = w / 2; cx + w / 2 <= VIRTUAL_WIDTH; cx += w) {
        const free = taken.every(
          (other) =>
            Math.abs(cx - other.cx) >= (w + other.w) / 2 - 0.01 ||
            Math.abs(cy - other.cy) >= (h + other.h) / 2 - 0.01,
        );
        if (!free) continue;
        taken.push({ cx, cy, w, h });
        return { x: (cx / VIRTUAL_WIDTH) * 100, y: (cy / height) * 100 };
      }
    }
    return null;
  });
}

/**
 * Grid positions that cover neither existing tables nor each other; null where no room is left.
 * The canvas height follows its content, so a taller canvas is used only when the result keeps it.
 */
export function placeTables(
  existing: readonly PlacedTable[],
  added: readonly NewTable[],
): ({ x: number; y: number } | null)[] {
  let best: ({ x: number; y: number } | null)[] = [];
  let bestCount = -1;
  for (const aspect of [WIDEST_ASPECT, 1.4, 1.25, 1.1, 1]) {
    const positions = placeOnCanvas(existing, added, VIRTUAL_WIDTH / aspect);
    const placed = positions.filter((position) => position !== null);
    const actual = canvasAspect([...existing, ...placed]);
    if (actual > aspect + 1e-9 || placed.length <= bestCount) continue;
    best = positions;
    bestCount = placed.length;
    if (bestCount === added.length) break;
  }
  return best;
}
