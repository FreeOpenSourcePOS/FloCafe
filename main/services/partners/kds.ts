import { getDatabase } from '../../db';
import { partnerOrderMetaFor } from './inbound';

/** Kitchen-safe partner snapshot for a KDS ticket: who delivers, pickup code, cash due. */
export function partnerKds(db: ReturnType<typeof getDatabase>, order: { id?: number }) {
  if (typeof order.id !== 'number') return { partner: null };
  const meta = partnerOrderMetaFor(db, order.id);
  if (!meta) return { partner: null };
  return {
    partner: {
      fulfilled_by: (meta.fulfilled_by ?? null) as string | null,
      pickup_code: (meta.pickup_code ?? null) as string | null,
      payment: (meta.payment ?? null) as string | null,
    },
  };
}
