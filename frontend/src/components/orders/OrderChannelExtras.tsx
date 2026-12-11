'use client';

import type { Order } from '@/lib/types';
import DriveThroughOrderChip from './DriveThroughOrderChip';
import PartnerOrderChip from './PartnerOrderChip';
import PartnerDispatchButton from './PartnerDispatchButton';

/** Order-type specific extras shown beside the type badge: drive-through details, partner dispatch. */
export default function OrderChannelExtras({
  order,
  showDispatch = true,
}: {
  order: Order;
  showDispatch?: boolean;
}) {
  return (
    <>
      <DriveThroughOrderChip order={order} />
      <PartnerOrderChip orderId={Number(order.id)} platform={order.online_platform} />
      {showDispatch && order.type === 'delivery' && (
        <PartnerDispatchButton orderId={Number(order.id)} />
      )}
    </>
  );
}
