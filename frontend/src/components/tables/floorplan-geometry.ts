import { VIRTUAL_WIDTH, canvasAspect, shapeFor } from '@shared/table-layout';
import type { Table } from '@/lib/types';

export { VIRTUAL_WIDTH, shapeFor };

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

export function computeCanvasScale(canvasWidth: number): number {
  return canvasWidth > 0 ? canvasWidth / VIRTUAL_WIDTH : 1;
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
  return canvasAspect(placed.map((tb) => ({ x: tb.position_x!, y: tb.position_y! })));
}

// Approximate table radius in canvas-percent units by seat count
// used for grid overlap detection.
function tableRadius(capacity: number): number {
  if (capacity <= 2) return 7;
  if (capacity <= 4) return 9;
  if (capacity <= 6) return 11;
  if (capacity <= 8) return 14;
  return 17;
}

// Find the first empty grid cell (5% step) starting top-left so newly added
// tables drop into a free corner and never overlap existing ones.
export function findNextFreePosition(
  capacity: number,
  others: Array<{ x: number; y: number; capacity: number }>,
  gridStep = 5,
): { x: number; y: number } {
  const margin = 8; // keep tables inside the visible canvas area
  const r = tableRadius(capacity);
  for (let y = margin; y <= 100 - margin; y += gridStep) {
    for (let x = margin; x <= 100 - margin; x += gridStep) {
      let ok = true;
      for (const o of others) {
        const or = tableRadius(o.capacity);
        if (Math.abs(x - o.x) < r + or && Math.abs(y - o.y) < r + or) {
          ok = false;
          break;
        }
      }
      if (ok) return { x, y };
    }
  }
  return { x: 50, y: 50 }; // canvas full — drop near the centre as a last resort
}
