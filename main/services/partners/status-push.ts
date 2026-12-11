import { getDatabase } from '../../db';
import { subscribeDomainEvents } from '../domain-events';
import { adapterFor } from './adapters';
import { getConnection } from './connections';
import { enqueuePartnerPush } from './push-queue';

const STATUS_BY_EVENT: Record<string, string> = {
  'channel_order.accepted': 'accepted',
  'channel_order.rejected': 'rejected',
  'channel_order.expired': 'rejected',
};

/** Pushes accept and reject decisions on partner orders back to the partner; failures never block the POS. */
export function startPartnerStatusPush(): () => void {
  return subscribeDomainEvents(async (event) => {
    const status = STATUS_BY_EVENT[event.type];
    const data = event.data as { source?: string; display_number?: string };
    if (!status || !data.source?.startsWith('partner:')) return;
    const provider = data.source.slice('partner:'.length);
    const db = getDatabase();
    const orderId = (event.data as { order_id?: string }).order_id;
    if (status === 'accepted' && orderId) {
      db.prepare(
        `UPDATE orders SET fulfilled_by = (SELECT fulfilled_by FROM partner_order_meta m
           JOIN channel_orders c ON c.id = m.channel_order_id WHERE c.order_id = ?) WHERE id = ?`,
      ).run(Number(orderId), Number(orderId));
    }
    const connection = getConnection(db, provider);
    const adapter = adapterFor(provider);
    if (!connection?.capabilities.orderStatusPush || !adapter?.pushOrderStatus) return;
    const row = db
      .prepare(
        'SELECT gateway_order_id FROM channel_orders WHERE source = ? AND display_number = ?',
      )
      .get(data.source, data.display_number) as { gateway_order_id: string } | undefined;
    if (!row) return;
    try {
      await adapter.pushOrderStatus(row.gateway_order_id, status);
      db.prepare('UPDATE partner_connections SET last_error = NULL WHERE provider = ?').run(
        provider,
      );
    } catch (error) {
      enqueuePartnerPush(
        db,
        {
          kind: 'status',
          provider,
          key: `status:${provider}:${row.gateway_order_id}`,
          gatewayOrderId: row.gateway_order_id,
          status,
        },
        error,
      );
    }
  });
}
