import type { Table } from '@/lib/types';

export const statusRing: Record<Table['status'], string> = {
  available: 'border-emerald-500',
  occupied: 'border-red-500',
  reserved: 'border-amber-500',
  cleaning: 'border-gray-400',
  held: 'border-sky-500',
};

export const statusText: Record<Table['status'], string> = {
  available: 'text-emerald-600',
  occupied: 'text-red-600',
  reserved: 'text-amber-600',
  cleaning: 'text-gray-500',
  held: 'text-sky-600',
};

export const statusDot: Record<Table['status'], string> = {
  available: 'bg-emerald-500',
  occupied: 'bg-red-500',
  reserved: 'bg-amber-500',
  cleaning: 'bg-gray-400',
  held: 'bg-sky-500',
};

export const LEGEND: Table['status'][] = ['available', 'occupied', 'reserved', 'cleaning', 'held'];

// Virtual canvas coordinate space (percentage of width) ensuring proportional
// scaling on narrow screens.
export const VIRTUAL_WIDTH = 1000;

export function computeCanvasScale(canvasWidth: number): number {
  return canvasWidth > 0 ? canvasWidth / VIRTUAL_WIDTH : 1;
}

// Table geometry and dimensions based on seating capacity.
export function shapeFor(capacity: number, s = 1) {
  if (capacity <= 2) return { w: 78 * s, h: 78 * s, round: true };
  if (capacity <= 4) return { w: 96 * s, h: 96 * s, round: false };
  if (capacity <= 6) return { w: 138 * s, h: 82 * s, round: false };
  if (capacity <= 8) return { w: 172 * s, h: 82 * s, round: false };
  return { w: 214 * s, h: 82 * s, round: false };
}

export function chairPoints(capacity: number, w: number, h: number, round: boolean) {
  const pts: { x: number; y: number }[] = [];
  if (round) {
    const r = w / 2 + 9;
    for (let i = 0; i < capacity; i++) {
      const a = (i / capacity) * Math.PI * 2 - Math.PI / 2;
      pts.push({ x: w / 2 + r * Math.cos(a), y: h / 2 + r * Math.sin(a) });
    }
  } else {
    const top = Math.ceil(capacity / 2);
    const bottom = capacity - top;
    for (let i = 0; i < top; i++) pts.push({ x: ((i + 1) / (top + 1)) * w, y: -8 });
    for (let i = 0; i < bottom; i++) pts.push({ x: ((i + 1) / (bottom + 1)) * w, y: h + 8 });
  }
  return pts;
}

// Auto-fit canvas aspect ratio to bounding box of placed tables
// using saved positions to maintain drag stability.
export function computeCanvasAspect(placed: Table[]): number {
  if (placed.length === 0) return 4 / 3;
  let minX = 100,
    maxX = 0,
    minY = 100,
    maxY = 0;
  for (const tb of placed) {
    minX = Math.min(minX, tb.position_x!);
    maxX = Math.max(maxX, tb.position_x!);
    minY = Math.min(minY, tb.position_y!);
    maxY = Math.max(maxY, tb.position_y!);
  }
  const PAD = 18; // padding around the bbox, in canvas-percentage units
  const w = Math.max(maxX - minX + PAD * 2, 40); // floor: at least 40% wide
  const h = Math.max(maxY - minY + PAD * 2, 40); // floor: at least 40% tall
  const aspect = w / h;
  if (aspect > 16 / 10) return 16 / 10;
  if (aspect < 1) return 1;
  return aspect;
}
