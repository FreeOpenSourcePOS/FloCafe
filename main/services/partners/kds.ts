import { getDatabase } from '../../db';
import { partnerOrderMetaByOrder } from './meta';

/** Kitchen-safe partner snapshot per KDS ticket: who delivers, pickup code, cash due. */
export function partnerKds(db: ReturnType<typeof getDatabase>, orderIds: number[]) {
  const metaByOrder = partnerOrderMetaByOrder(db, orderIds);
  return (orderId: number) => {
    const meta = metaByOrder.get(orderId);
    if (!meta) return { partner: null };
    return {
      partner: {
        fulfilled_by: (meta.fulfilled_by ?? null) as string | null,
        pickup_code: (meta.pickup_code ?? null) as string | null,
        payment: (meta.payment ?? null) as string | null,
      },
    };
  };
}
