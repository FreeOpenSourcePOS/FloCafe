import { getDatabase } from '../../../db';
import { listInventoryMovements, type InventoryMovementType } from '../../inventory';
import { listSupplies } from '../../supplies';
import { AiError } from '../../ai-error';
import { parseOptionalBoolean } from '../../ai-tools-shared';
import { parseBoundedLimit, parseIdArg, parseOptionalString, type ToolArgs } from './common';
import { safeText } from './privacy';

const MOVEMENT_TYPES = ['sale', 'cancel_restore', 'adjustment'];

/** Stock ledger rows without actor, reason or reference fields. */
export function inventoryHistory(_ctx: unknown, args: ToolArgs) {
  const limit = parseBoundedLimit(args.limit, 20);
  if (args.movement_type !== undefined && !MOVEMENT_TYPES.includes(String(args.movement_type))) {
    throw new AiError(400, 'Unknown movement_type');
  }
  const page = listInventoryMovements(getDatabase(), {
    productId: parseIdArg(args.product_id, 'product_id'),
    movementType: args.movement_type as InventoryMovementType | undefined,
    perPage: limit,
  });
  return {
    truncated: page.nextCursor !== null,
    data: {
      movements: page.movements.map((row) => ({
        id: row.id,
        item: safeText(row.product_name ?? row.addon_name ?? 'Unknown item'),
        movementType: row.movement_type,
        quantityChange: Number(row.quantity_delta),
        stockAfter: Number(row.stock_after),
        at: row.created_at,
      })),
    },
  };
}

export function suppliesList(_ctx: unknown, args: ToolArgs) {
  const limit = parseBoundedLimit(args.limit, 30);
  const supplies = listSupplies(getDatabase(), {
    search: parseOptionalString(args.query, 'query', 100),
    lowStockOnly: parseOptionalBoolean(args.low_stock_only, 'low_stock_only', false),
    includeInactive: parseOptionalBoolean(args.include_inactive, 'include_inactive', false),
  });
  return {
    truncated: supplies.length > limit,
    data: {
      totalMatching: supplies.length,
      supplies: supplies.slice(0, limit).map((supply) => ({
        id: supply.id,
        name: safeText(supply.name),
        unit: supply.base_unit,
        stockQuantity: Number(supply.stock_quantity),
        lowStockThreshold: supply.low_stock_threshold,
        isLowStock: Boolean(supply.is_low_stock),
        isActive: Boolean(supply.is_active),
      })),
    },
  };
}
