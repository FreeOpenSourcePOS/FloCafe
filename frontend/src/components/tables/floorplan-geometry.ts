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
