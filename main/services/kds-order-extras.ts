import { getDatabase } from '../db';
import { dtKds } from './drive-through';
import { partnerKds } from './partners/kds';

/** Per-order facts the KDS ticket header shows beyond the core order fields. */
export function kdsOrderExtras(order: { id: number; type?: string }) {
  return { ...dtKds(order), ...partnerKds(getDatabase(), order) };
}

/** Adds the extras to an already projected KDS order. */
export function withKdsExtras<T extends object>(
  projected: T,
  order: { id: number; type?: string },
) {
  return { ...projected, ...kdsOrderExtras(order) };
}
