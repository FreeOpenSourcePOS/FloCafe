import { getDatabase, now } from '../db';
import { VALID_ORDER_TYPES, isOrderType, type OrderTypeId } from '../../shared/order-types';
import { getDriveThroughConfig, saveDriveThroughConfig } from './drive-through';

type Db = ReturnType<typeof getDatabase>;

export interface OrderTypeSettings {
  /** Types offered for new orders on the POS, in display order; never empty. */
  enabled: OrderTypeId[];
  /** Type a new order starts with; always one of `enabled`. */
  default: OrderTypeId;
}

export class OrderTypeSettingsError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

const SETTING_KEY = 'order_type_settings';

function readStored(db: Db): { hidden: unknown[]; default?: unknown } {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(SETTING_KEY) as
    | { value: string }
    | undefined;
  try {
    const parsed = row ? JSON.parse(row.value) : null;
    return {
      hidden: Array.isArray(parsed?.hidden) ? parsed.hidden : [],
      default: parsed?.default,
    };
  } catch {
    return { hidden: [] };
  }
}

/** Drive-through keeps its on/off value in its own config, so the two can never disagree. */
export function getOrderTypeSettings(db: Db): OrderTypeSettings {
  const stored = readStored(db);
  const driveThrough = getDriveThroughConfig(db).enabled;
  let enabled = VALID_ORDER_TYPES.filter((type) =>
    type === 'drive_through' ? driveThrough : !stored.hidden.includes(type),
  );
  if (enabled.length === 0) enabled = VALID_ORDER_TYPES.filter((type) => type !== 'drive_through');
  const preferred = stored.default;
  return {
    enabled,
    default: isOrderType(preferred) && enabled.includes(preferred) ? preferred : enabled[0],
  };
}

/** Every rule for a change, without writing: `enabled` and `default` are each optional. */
export function validateOrderTypeSettings(db: Db, body: unknown) {
  const input = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const current = getOrderTypeSettings(db);
  let enabled = current.enabled;
  if (input.enabled !== undefined) {
    const list = input.enabled;
    if (!Array.isArray(list) || list.length === 0 || !list.every(isOrderType))
      throw new OrderTypeSettingsError(
        400,
        'enabled must list at least one valid order type',
        'order_types_invalid',
      );
    enabled = VALID_ORDER_TYPES.filter((type) => list.includes(type));
  }
  if (input.default !== undefined) {
    if (!isOrderType(input.default) || !enabled.includes(input.default))
      throw new OrderTypeSettingsError(
        400,
        'default must be one of the enabled order types',
        'default_order_type_invalid',
      );
  }
  // Held orders are resumed from the table picker, which goes away with dine-in.
  if (current.enabled.includes('dine_in') && !enabled.includes('dine_in')) {
    const held = db.prepare('SELECT COUNT(*) AS n FROM held_orders').get() as { n: number };
    if (held.n > 0)
      throw new OrderTypeSettingsError(
        409,
        'Finish or clear the held table orders before turning off dine-in',
        'held_orders_exist',
      );
  }
  return { enabled, preferred: (input.default as OrderTypeId | undefined) ?? current.default };
}

/** First-run setup sends the whole choice, so anything but an object is refused. */
export function assertSetupOrderTypes(db: Db, body: unknown): void {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new OrderTypeSettingsError(400, 'order_types must be an object', 'order_types_invalid');
  validateOrderTypeSettings(db, body);
}

/** Call inside a transaction. */
export function saveOrderTypeSettings(db: Db, body: unknown): OrderTypeSettings {
  const { enabled, preferred } = validateOrderTypeSettings(db, body);
  const next = {
    hidden: VALID_ORDER_TYPES.filter((t) => t !== 'drive_through' && !enabled.includes(t)),
    default: enabled.includes(preferred) ? preferred : enabled[0],
  };
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(SETTING_KEY, JSON.stringify(next), now());
  const driveThrough = enabled.includes('drive_through');
  if (getDriveThroughConfig(db).enabled !== driveThrough)
    saveDriveThroughConfig(db, { enabled: driveThrough });
  return getOrderTypeSettings(db);
}
