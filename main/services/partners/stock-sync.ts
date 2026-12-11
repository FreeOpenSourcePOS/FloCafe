import { getDatabase } from '../../db';
import { subscribeDomainEvents } from '../domain-events';
import { pushProductAvailability } from './availability';

const lastPushed = new Map<string, boolean>();

/** Sellable now: active, and either untracked or with stock left. */
function isInStock(productId: string): boolean | null {
  const row = getDatabase()
    .prepare('SELECT is_active, track_inventory, stock_quantity FROM products WHERE id = ?')
    .get(productId) as
    | { is_active: number; track_inventory: number; stock_quantity: number }
    | undefined;
  if (!row) return null;
  return row.is_active === 1 && (!row.track_inventory || Number(row.stock_quantity) > 0);
}

/**
 * Pushes a product's stock state to partners when it flips between in and out of stock, driven by
 * the stock and availability domain events. Runs after commit and never blocks or fails a sale.
 */
export function startPartnerStockSync(): () => void {
  return subscribeDomainEvents(async (event) => {
    try {
      const data = event.data as {
        entity_type?: string;
        entity_id?: string;
        product_id?: string;
      };
      let productId: string | undefined;
      if (event.type === 'inventory.stock_changed')
        productId = data.entity_type === 'product' ? data.entity_id : data.product_id;
      else if (event.type === 'menu.product.availability_changed') productId = data.entity_id;
      if (!productId) return;
      const inStock = isInStock(productId);
      if (inStock === null || lastPushed.get(productId) === inStock) return;
      lastPushed.set(productId, inStock);
      await pushProductAvailability(getDatabase(), productId, inStock);
    } catch (error) {
      console.warn('[Partners] Stock sync skipped:', error);
    }
  });
}
