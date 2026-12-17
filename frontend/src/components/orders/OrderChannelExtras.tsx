'use client';

import type { Order } from '@/lib/types';
import DriveThroughOrderChip from './DriveThroughOrderChip';
import PartnerOrderChip from './PartnerOrderChip';
import PartnerDispatchButton from './PartnerDispatchButton';
import RiderCashControl from './RiderCashControl';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';

/** Order-type specific extras shown beside the type badge: drive-through details, partner dispatch. */
export default function OrderChannelExtras({
  order,
  showDispatch = true,
}: {
  order: Order;
  showDispatch?: boolean;
}) {
  const canMoveDrawer = useAuthStore((s) => tenantCan(s.currentTenant, 'cash.movements.manage'));
  return (
    <>
      <DriveThroughOrderChip order={order} />
      <PartnerOrderChip orderId={Number(order.id)} platform={order.online_platform} />
      {showDispatch && order.type === 'delivery' && (
        <PartnerDispatchButton orderId={Number(order.id)} deliveryCharge={order.delivery_charge} />
      )}
      {showDispatch && order.type === 'delivery' && canMoveDrawer && (
        <RiderCashControl orderId={Number(order.id)} />
      )}
    </>
  );
}
