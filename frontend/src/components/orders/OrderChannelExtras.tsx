'use client';

import type { Order } from '@/lib/types';
import DriveThroughOrderChip from './DriveThroughOrderChip';
import PartnerDispatchButton from './PartnerDispatchButton';

/** Order-type specific extras shown beside the type badge: drive-through details, partner dispatch. */
export default function OrderChannelExtras({ order }: { order: Order }) {
  return (
    <>
      <DriveThroughOrderChip order={order} />
      {order.type === 'delivery' && <PartnerDispatchButton orderId={Number(order.id)} />}
    </>
  );
}
