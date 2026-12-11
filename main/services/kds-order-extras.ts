import { getDatabase } from '../db';
import { dtKds } from './drive-through';
import { partnerKds } from './partners/kds';

/** Per-order facts the KDS ticket header shows beyond the core order fields. */
export function kdsOrderExtras(order: { id: number; type?: string }) {
  return { ...dtKds(order), ...partnerKds(getDatabase(), order) };
}
