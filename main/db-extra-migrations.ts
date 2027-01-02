import type Database from 'better-sqlite3';
import { orderItemAddedBy } from './db-added-by-backfill';
import { createAuditLogCategorySeverityIndex } from './services/audit-schema';

/** Undo ledger for supplies and recipes CSV imports (migration 143). */
export function csvBatches(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS inventory_csv_batches (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('supplies', 'recipes')),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      undone_at TEXT,
      payload TEXT NOT NULL
    );
  `);
}

const CUSTOMER_PROFILE_COLUMNS: [string, string][] = [
  ['birthday', 'TEXT'],
  ['anniversary', 'TEXT'],
  ['nickname', 'TEXT'],
  ['marketing_consent', 'INTEGER'],
  ['marketing_consent_at', 'TEXT'],
  ['marketing_consent_channel', 'TEXT'],
  ['dietary_note', 'TEXT'],
];

/** Migration 144: richer customer data, regular-customer vehicles and per-order drive-through details. */
export function profileDt(db: Database.Database): void {
  const existing = new Set(
    (db.prepare('PRAGMA table_info(customers)').all() as { name: string }[]).map((c) => c.name),
  );
  for (const [name, type] of CUSTOMER_PROFILE_COLUMNS) {
    if (!existing.has(name)) db.exec(`ALTER TABLE customers ADD COLUMN ${name} ${type}`);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS customer_vehicles (
      id TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      plate TEXT,
      make TEXT,
      model TEXT,
      colour TEXT,
      nickname TEXT,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_customer_vehicles_customer ON customer_vehicles(customer_id);
    CREATE INDEX IF NOT EXISTS idx_customer_vehicles_plate ON customer_vehicles(plate COLLATE NOCASE);

    CREATE TABLE IF NOT EXISTS order_drive_through (
      order_id INTEGER PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
      lane TEXT,
      call_out_name TEXT,
      vehicle_colour TEXT,
      vehicle_make TEXT,
      vehicle_model TEXT,
      vehicle_plate TEXT,
      customer_vehicle_id TEXT,
      arrived_at TEXT,
      handed_off_at TEXT,
      created_at TEXT NOT NULL
    );
  `);
}

/** Migration 145: partner hub connections, menu mappings, held orders and delivery jobs. */
export function partnerHub(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS partner_connections (
      provider TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 0,
      capabilities_json TEXT NOT NULL DEFAULT '{}',
      store_ref TEXT,
      status TEXT NOT NULL DEFAULT 'disconnected',
      last_sync_at TEXT,
      last_error TEXT,
      created_at TEXT,
      updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS partner_menu_mappings (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('item', 'modifier')),
      external_id TEXT NOT NULL,
      product_id TEXT,
      variant_id TEXT,
      addon_id TEXT,
      created_at TEXT,
      UNIQUE (provider, kind, external_id)
    );
    CREATE TABLE IF NOT EXISTS partner_pending_orders (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      external_order_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      unmapped_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'needs_mapping' CHECK (status IN ('needs_mapping', 'released', 'discarded')),
      created_at TEXT,
      released_at TEXT,
      UNIQUE (provider, external_order_id)
    );
    CREATE TABLE IF NOT EXISTS delivery_jobs (
      id TEXT PRIMARY KEY,
      order_id INTEGER NOT NULL,
      provider TEXT NOT NULL,
      external_id TEXT,
      status TEXT NOT NULL DEFAULT 'requested',
      rider_name TEXT,
      rider_phone TEXT,
      rider_vehicle TEXT,
      tracking_url TEXT,
      quote_minor INTEGER,
      customer_fee_minor INTEGER NOT NULL DEFAULT 0,
      partner_fee_minor INTEGER NOT NULL DEFAULT 0,
      eta_at TEXT,
      proof_code TEXT,
      failure_reason TEXT,
      requested_at TEXT,
      picked_up_at TEXT,
      delivered_at TEXT,
      created_at TEXT,
      updated_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_delivery_jobs_order ON delivery_jobs(order_id);
    CREATE TABLE IF NOT EXISTS delivery_job_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      event_id TEXT NOT NULL,
      status TEXT NOT NULL,
      payload_json TEXT,
      occurred_at TEXT,
      UNIQUE (provider, event_id)
    );
  `);
  const orderColumns = new Set(
    (db.prepare('PRAGMA table_info(orders)').all() as { name: string }[]).map((c) => c.name),
  );
  if (!orderColumns.has('fulfilled_by')) db.exec('ALTER TABLE orders ADD COLUMN fulfilled_by TEXT');
}

/** Migration 146: what a partner told us about an order (who delivers, handoff code, how it was paid). */
export function partnerOrderMeta(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS partner_order_meta (
      channel_order_id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      external_order_id TEXT NOT NULL,
      fulfilled_by TEXT NOT NULL,
      pickup_code TEXT,
      payment TEXT NOT NULL,
      created_at TEXT
    );
  `);
}

/** Migration 147: failed partner pushes waiting for a retry. */
export function partnerPushQueue(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS partner_push_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dedupe_key TEXT NOT NULL UNIQUE,
      provider TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('status', 'availability')),
      payload_json TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 1,
      next_attempt_at INTEGER NOT NULL,
      last_error TEXT,
      created_at TEXT
    );
  `);
}

/** Migration 149: the push queue also carries menu, store-open and signed webhook pushes. */
export function partnerPushQueueKinds(db: Database.Database): void {
  const sql = (
    db.prepare("SELECT sql FROM sqlite_master WHERE name = 'partner_push_queue'").get() as
      | { sql: string }
      | undefined
  )?.sql;
  if (!sql || sql.includes("'webhook'")) return;
  db.exec(`
    ALTER TABLE partner_push_queue RENAME TO partner_push_queue_old;
    CREATE TABLE partner_push_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dedupe_key TEXT NOT NULL UNIQUE,
      provider TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('status', 'availability', 'menu', 'store', 'webhook')),
      payload_json TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 1,
      next_attempt_at INTEGER NOT NULL,
      last_error TEXT,
      created_at TEXT
    );
    INSERT INTO partner_push_queue
      SELECT id, dedupe_key, provider, kind, payload_json, attempts, next_attempt_at, last_error, created_at
      FROM partner_push_queue_old;
    DROP TABLE partner_push_queue_old;
  `);
}

type Entry = { version: number; name: string; up: () => void };

/** Registry entries 141 to 147, kept here so main/db.ts does not grow. */
export function migrations141To147(getDb: () => Database.Database): Entry[] {
  return [
    {
      version: 141,
      name: 'add_audit_log_category_severity_index',
      up: () => createAuditLogCategorySeverityIndex(getDb()),
    },
    {
      version: 142,
      name: 'add_cash_closures_extras_json',
      up: () => {
        // Z-only sections (discounts, voids, cancellations, sales by order type); NULL on older closes.
        const columns = getDb().prepare('PRAGMA table_info(cash_closures)').all() as {
          name: string;
        }[];
        if (!columns.some((column) => column.name === 'extras_json')) {
          getDb().exec('ALTER TABLE cash_closures ADD COLUMN extras_json TEXT');
        }
      },
    },
    { version: 143, name: 'add_inventory_csv_batches', up: () => csvBatches(getDb()) },
    { version: 144, name: 'add_customer_profile_and_drive_through', up: () => profileDt(getDb()) },
    { version: 145, name: 'add_partner_hub', up: () => partnerHub(getDb()) },
    { version: 146, name: 'add_partner_order_meta', up: () => partnerOrderMeta(getDb()) },
    { version: 147, name: 'add_partner_push_queue', up: () => partnerPushQueue(getDb()) },
  ];
}

/** Migration 148: commission, fees and expected payout per partner order, in integer minor units. */
export function partnerOrderMoney(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS partner_order_money (
      channel_order_id TEXT PRIMARY KEY REFERENCES channel_orders(id),
      commission_minor INTEGER NOT NULL DEFAULT 0 CHECK (commission_minor >= 0),
      delivery_cost_minor INTEGER NOT NULL DEFAULT 0 CHECK (delivery_cost_minor >= 0),
      rider_cash_returned_minor INTEGER NOT NULL DEFAULT 0 CHECK (rider_cash_returned_minor >= 0),
      payout_expected_minor INTEGER CHECK (payout_expected_minor IS NULL OR payout_expected_minor >= 0),
      source TEXT NOT NULL DEFAULT 'owner' CHECK (source IN ('owner', 'partner')),
      updated_at TEXT NOT NULL
    );
  `);
}

export function migration148(getDb: () => Database.Database): Entry[] {
  return [{ version: 148, name: 'add_partner_order_money', up: () => partnerOrderMoney(getDb()) }];
}

export function migration149(getDb: () => Database.Database): Entry[] {
  return [
    {
      version: 149,
      name: 'partner_push_queue_menu_store_webhook_kinds',
      up: () => partnerPushQueueKinds(getDb()),
    },
  ];
}

/** Credentials and queues of the previous installation, emptied by a restore. */
export const RESTORE_CLEARED_TABLES = [
  'api_keys',
  'integration_idempotency',
  'webhook_deliveries',
  'ai_mcp_tokens',
];

/** AI tables wiped from backups and skipped by export and import, children first. */
export const AI_ERASE_TABLES = [
  'ai_generated_assets',
  'ai_capability_assignments',
  'ai_provider_models',
  'ai_providers',
  'ai_messages',
  'ai_batches',
  'ai_proposals',
  'ai_conversations',
  'ai_usage',
  'ai_tool_calls',
  'ai_confirmations',
  'ai_model_pricing',
  'ai_mcp_tokens',
];

/** Migration 150: saved AI providers, their discovered models and per-capability assignments. */
export function aiProviderRegistry(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      base_url TEXT NOT NULL DEFAULT '',
      organization_id TEXT,
      project_id TEXT,
      custom_model_id TEXT,
      status TEXT NOT NULL DEFAULT 'unconfigured',
      is_default INTEGER NOT NULL DEFAULT 0,
      consent_at TEXT,
      last_test_at TEXT,
      last_test_result TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ai_provider_models (
      provider_id TEXT NOT NULL REFERENCES ai_providers(id) ON DELETE CASCADE,
      model_id TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      capabilities_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (provider_id, model_id)
    );
    CREATE TABLE IF NOT EXISTS ai_capability_assignments (
      capability TEXT PRIMARY KEY,
      provider_id TEXT NOT NULL REFERENCES ai_providers(id) ON DELETE CASCADE,
      model TEXT NOT NULL,
      fallbacks_json TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );
  `);
}

export function migration150(getDb: () => Database.Database): Entry[] {
  return [
    { version: 150, name: 'add_ai_provider_registry', up: () => aiProviderRegistry(getDb()) },
  ];
}

const AI_CONVERSATION_COLUMNS: [string, string][] = [
  ['context_kind', "TEXT NOT NULL DEFAULT 'general'"],
  ['summary', 'TEXT'],
  ['summarized_through', 'TEXT'],
];

/** Migration 151: conversation kind plus summary columns reserved for long-session summarising. */
export function aiConversationMeta(db: Database.Database): void {
  const existing = new Set(
    (db.prepare('PRAGMA table_info(ai_conversations)').all() as { name: string }[]).map(
      (c) => c.name,
    ),
  );
  for (const [name, type] of AI_CONVERSATION_COLUMNS) {
    if (!existing.has(name)) db.exec(`ALTER TABLE ai_conversations ADD COLUMN ${name} ${type}`);
  }
}

export function migration150To151(getDb: () => Database.Database): Entry[] {
  return [
    ...migration150(getDb),
    { version: 151, name: 'add_ai_conversation_meta', up: () => aiConversationMeta(getDb()) },
  ];
}

/** Migration 152: a validated rich-answer spec per assistant message and its status on the usage row. */
export function aiRichAnswers(db: Database.Database): void {
  const columns = (table: string) =>
    new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name),
    );
  if (!columns('ai_messages').has('ui_spec')) {
    db.exec('ALTER TABLE ai_messages ADD COLUMN ui_spec TEXT');
  }
  if (!columns('ai_usage').has('ui_status')) {
    db.exec('ALTER TABLE ai_usage ADD COLUMN ui_status TEXT');
  }
}

export function migration150To152(getDb: () => Database.Database): Entry[] {
  return [
    ...migration150To151(getDb),
    { version: 152, name: 'add_ai_rich_answers', up: () => aiRichAnswers(getDb()) },
  ];
}

/** Migration 153: one audit row per AI tool call (redacted arguments, never prompts). */
export function aiToolCalls(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_tool_calls (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      run_id TEXT,
      tool_id TEXT NOT NULL,
      arguments_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL CHECK (status IN ('ok','error','denied','invalid','disabled','timeout')),
      error_code TEXT,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      confirmation_id TEXT,
      model_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ai_tool_calls_user_created
      ON ai_tool_calls(user_id, created_at);
  `);
}

export function migration150To153(getDb: () => Database.Database): Entry[] {
  return [
    ...migration150To152(getDb),
    { version: 153, name: 'add_ai_tool_calls', up: () => aiToolCalls(getDb()) },
  ];
}

/** Migration 154: single-use confirmations for AI tier 2 operations (preview, binding, outcome). */
export function aiConfirmations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_confirmations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      conversation_id TEXT,
      message_id TEXT,
      run_id TEXT,
      tool_id TEXT NOT NULL,
      args_json TEXT NOT NULL,
      args_hash TEXT NOT NULL,
      preview_json TEXT NOT NULL,
      state_hash TEXT NOT NULL,
      customer_id TEXT,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','executing','executed','failed','cancelled','expired')),
      result_json TEXT,
      error_code TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      decided_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_ai_confirmations_user_status
      ON ai_confirmations(user_id, status, created_at);
    CREATE INDEX IF NOT EXISTS idx_ai_confirmations_conversation
      ON ai_confirmations(conversation_id);
  `);
}

export function migration150To154(getDb: () => Database.Database): Entry[] {
  return [
    ...migration150To153(getDb),
    { version: 154, name: 'add_ai_confirmations', up: () => aiConfirmations(getDb()) },
  ];
}

/** Migration 155: per-reply token and provider-reported cost on assistant messages (NULL = unknown). */
export function aiMessageUsage(db: Database.Database): void {
  const existing = new Set(
    (db.prepare('PRAGMA table_info(ai_messages)').all() as { name: string }[]).map((c) => c.name),
  );
  for (const name of ['input_tokens', 'output_tokens', 'cost_micros']) {
    if (!existing.has(name)) db.exec(`ALTER TABLE ai_messages ADD COLUMN ${name} INTEGER`);
  }
}

export function migration150To155(getDb: () => Database.Database): Entry[] {
  return [
    ...migration150To154(getDb),
    { version: 155, name: 'add_ai_message_usage', up: () => aiMessageUsage(getDb()) },
  ];
}

/** Migration 156: generated image assets (bytes kept in the table) and image counts on usage rows. */
export function aiGeneratedAssets(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_generated_assets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      operation TEXT NOT NULL CHECK (operation IN ('generate','edit','remove_background')),
      prompt TEXT NOT NULL,
      provider_kind TEXT NOT NULL,
      model TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      byte_size INTEGER NOT NULL CHECK (byte_size > 0),
      data BLOB NOT NULL,
      aspect TEXT,
      source_asset_id TEXT,
      source_product_id TEXT,
      revised_prompt TEXT,
      estimated_cost_micros INTEGER,
      reported_cost_micros INTEGER,
      usage_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ai_generated_assets_created
      ON ai_generated_assets(created_at DESC);
  `);
  const columns = new Set(
    (db.prepare('PRAGMA table_info(ai_usage)').all() as { name: string }[]).map((c) => c.name),
  );
  if (!columns.has('image_count')) {
    db.exec('ALTER TABLE ai_usage ADD COLUMN image_count INTEGER NOT NULL DEFAULT 0');
  }
  if (!columns.has('capability')) db.exec('ALTER TABLE ai_usage ADD COLUMN capability TEXT');
}

export function migration150To156(getDb: () => Database.Database): Entry[] {
  return [
    ...migration150To155(getDb),
    { version: 156, name: 'add_ai_generated_assets', up: () => aiGeneratedAssets(getDb()) },
  ];
}

/** Migration 157: the tools, dates and unverified figures behind an analytical reply. */
export function aiMessageTrace(db: Database.Database): void {
  const existing = new Set(
    (db.prepare('PRAGMA table_info(ai_messages)').all() as { name: string }[]).map((c) => c.name),
  );
  if (!existing.has('trace')) db.exec('ALTER TABLE ai_messages ADD COLUMN trace TEXT');
}

export function migration150To157(getDb: () => Database.Database): Entry[] {
  return [
    ...migration150To156(getDb),
    { version: 157, name: 'add_ai_message_trace', up: () => aiMessageTrace(getDb()) },
  ];
}

const AI_USAGE_COLUMNS: [string, string][] = [
  ['cached_tokens', 'INTEGER'],
  ['tokens_reported', 'INTEGER'],
  ['estimated_cost_micros', 'INTEGER'],
  ['reported_cost_micros', 'INTEGER'],
  ['duration_ms', 'INTEGER'],
  ['status', "TEXT NOT NULL DEFAULT 'ok'"],
  ['error_code', 'TEXT'],
  ['tool_call_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['source', "TEXT NOT NULL DEFAULT 'byok'"],
];

/** Migration 158: full usage rows (NULL = not reported) and model prices with their source. */
export function aiUsageAndPricing(db: Database.Database): void {
  const existing = new Set(
    (db.prepare('PRAGMA table_info(ai_usage)').all() as { name: string }[]).map((c) => c.name),
  );
  for (const [name, type] of AI_USAGE_COLUMNS) {
    if (!existing.has(name)) db.exec(`ALTER TABLE ai_usage ADD COLUMN ${name} ${type}`);
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_ai_usage_created ON ai_usage(created_at);
    CREATE TABLE IF NOT EXISTS ai_model_pricing (
      provider_kind TEXT NOT NULL,
      model_id TEXT NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('catalogue','manual')),
      input_per_million REAL CHECK (input_per_million IS NULL OR input_per_million >= 0),
      output_per_million REAL CHECK (output_per_million IS NULL OR output_per_million >= 0),
      cached_input_per_million REAL
        CHECK (cached_input_per_million IS NULL OR cached_input_per_million >= 0),
      image_price REAL CHECK (image_price IS NULL OR image_price >= 0),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (provider_kind, model_id, source)
    );
  `);
}

export function migration150To158(getDb: () => Database.Database): Entry[] {
  return [
    ...migration150To157(getDb),
    { version: 158, name: 'add_ai_usage_and_pricing', up: () => aiUsageAndPricing(getDb()) },
  ];
}

/** Migration 159: which model a fallback replaced, on the usage row and on the reply it answered. */
export function aiFallbackFlag(db: Database.Database): void {
  const columns = (table: string) =>
    new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name),
    );
  if (!columns('ai_usage').has('fallback_from')) {
    db.exec('ALTER TABLE ai_usage ADD COLUMN fallback_from TEXT');
  }
  if (!columns('ai_messages').has('fallback')) {
    db.exec('ALTER TABLE ai_messages ADD COLUMN fallback TEXT');
  }
}

export function migration150To159(getDb: () => Database.Database): Entry[] {
  return [
    ...migration150To158(getDb),
    { version: 159, name: 'add_ai_fallback_flag', up: () => aiFallbackFlag(getDb()) },
  ];
}

/** Migration 160: credits charged by the gateway, kept apart from the dollar cost columns. */
export function aiCreditsCharged(db: Database.Database): void {
  const existing = new Set(
    (db.prepare('PRAGMA table_info(ai_usage)').all() as { name: string }[]).map((c) => c.name),
  );
  if (!existing.has('credits_charged_micro')) {
    db.exec('ALTER TABLE ai_usage ADD COLUMN credits_charged_micro INTEGER');
  }
}

export function migration150To160(getDb: () => Database.Database): Entry[] {
  return [
    ...migration150To159(getDb),
    { version: 160, name: 'add_ai_credits_charged', up: () => aiCreditsCharged(getDb()) },
  ];
}

/** Migration 161: rider cash that moves the drawer, and the movements it posted per order. */
export function riderCashLedger(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS partner_rider_cash (
      order_id INTEGER PRIMARY KEY,
      amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS partner_rider_cash_movements (
      cash_movement_id INTEGER PRIMARY KEY,
      order_id INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_partner_rider_cash_movements_order
      ON partner_rider_cash_movements(order_id);
  `);
}

export function migration150To161(getDb: () => Database.Database): Entry[] {
  return [
    ...migration150To160(getDb),
    { version: 161, name: 'add_partner_rider_cash_ledger', up: () => riderCashLedger(getDb()) },
  ];
}

/** Migration 162: time-window index on AI tool call audits for daily telemetry counts. */
export function aiToolCallsCreatedIndex(db: Database.Database): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_ai_tool_calls_created_status
      ON ai_tool_calls(created_at, status);
  `);
}

export function migration150To162(getDb: () => Database.Database): Entry[] {
  return [
    ...migration150To161(getDb),
    {
      version: 162,
      name: 'add_ai_tool_calls_created_index',
      up: () => aiToolCallsCreatedIndex(getDb()),
    },
  ];
}

/** Migration 163: cash variance flags and reviews. Closure rows keep their shape; review state is separate. */
export function cashVarianceFlags(db: Database.Database): void {
  const existing = new Set(
    (db.prepare('PRAGMA table_info(cash_closures)').all() as { name: string }[]).map((c) => c.name),
  );
  if (!existing.has('variance_flag'))
    db.exec('ALTER TABLE cash_closures ADD COLUMN variance_flag TEXT');
  if (!existing.has('variance_tolerance_cents')) {
    db.exec('ALTER TABLE cash_closures ADD COLUMN variance_tolerance_cents INTEGER');
  }
  if (!existing.has('system_closed')) {
    db.exec('ALTER TABLE cash_closures ADD COLUMN system_closed INTEGER NOT NULL DEFAULT 0');
    // One-time mark for pre-existing stale auto-closes; later closes are marked by the writer only.
    db.prepare(
      `UPDATE cash_closures SET system_closed = 1 WHERE scope = 'session' AND notes = ?`,
    ).run('System auto-close: stale session, flagged for manager review');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS cash_closure_reviews (
      closure_id INTEGER PRIMARY KEY REFERENCES cash_closures(id) ON DELETE CASCADE,
      reviewed_by TEXT NOT NULL,
      reviewed_at TEXT NOT NULL,
      note TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_shift_close_notice_closure
      ON whatsapp_messages(cash_closure_id)
      WHERE cash_closure_id IS NOT NULL AND created_by_user_id = 'rule:shift_close_notice';
    INSERT OR IGNORE INTO settings (key, value) VALUES ('cash_variance_tolerance_cents', '');
  `);
}

export function migration150To163(getDb: () => Database.Database): Entry[] {
  return [
    ...migration150To162(getDb),
    { version: 163, name: 'add_cash_variance_flags', up: () => cashVarianceFlags(getDb()) },
  ];
}

/** Migration 164: station routing mode and per-item picks. Existing stations keep deriving their mode. */
export function kitchenStationRouting(db: Database.Database): void {
  const existing = new Set(
    (db.prepare('PRAGMA table_info(kitchen_stations)').all() as { name: string }[]).map(
      (c) => c.name,
    ),
  );
  if (!existing.has('routing_mode'))
    db.exec('ALTER TABLE kitchen_stations ADD COLUMN routing_mode TEXT');
  if (!existing.has('product_ids'))
    db.exec('ALTER TABLE kitchen_stations ADD COLUMN product_ids TEXT');
}

export function migration150To164(getDb: () => Database.Database): Entry[] {
  return [
    ...migration150To163(getDb),
    { version: 164, name: 'add_kitchen_station_routing', up: () => kitchenStationRouting(getDb()) },
  ];
}

/** Migration 165: optional table shape, and the table name on orders whose table is later deleted. */
export function tableShapeAndHistoryName(db: Database.Database): void {
  const add = (table: string, column: string) => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!columns.some((entry) => entry.name === column))
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
  };
  add('tables', 'shape');
  add('orders', 'table_name');
  add('channel_orders', 'table_name');
}

export function migration150To165(getDb: () => Database.Database): Entry[] {
  return [
    ...migration150To164(getDb),
    {
      version: 165,
      name: 'add_table_shape_and_history_name',
      up: () => tableShapeAndHistoryName(getDb()),
    },
  ];
}

/** Migration 166: which menu categories each role, or one staff member, may sell. No row means all. */
export function menuAccessLimits(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS role_menu_access (
      role TEXT PRIMARY KEY,
      mode TEXT NOT NULL CHECK (mode IN ('all', 'selected')),
      category_ids TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(category_ids)),
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS user_menu_access (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      mode TEXT NOT NULL CHECK (mode IN ('all', 'selected')),
      category_ids TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(category_ids)),
      updated_at TEXT NOT NULL
    );
  `);
}

/** Migration 168: coupons, the codes issued under them, and each use on an order. */
export function coupons(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS coupons (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      discount_type TEXT NOT NULL CHECK (discount_type IN ('percentage', 'amount')),
      value REAL NOT NULL CHECK (value > 0),
      max_discount REAL CHECK (max_discount IS NULL OR max_discount > 0),
      min_subtotal REAL NOT NULL DEFAULT 0 CHECK (min_subtotal >= 0),
      starts_on TEXT,
      ends_on TEXT,
      total_limit INTEGER CHECK (total_limit IS NULL OR total_limit > 0),
      per_customer_limit INTEGER CHECK (per_customer_limit IS NULL OR per_customer_limit > 0),
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      archived_at TEXT,
      created_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS coupon_codes (
      id TEXT PRIMARY KEY,
      coupon_id TEXT NOT NULL REFERENCES coupons(id),
      code TEXT NOT NULL UNIQUE COLLATE NOCASE,
      phone TEXT,
      phone_digits TEXT,
      max_uses INTEGER CHECK (max_uses IS NULL OR max_uses > 0),
      revoked_at TEXT,
      created_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_coupon_codes_coupon ON coupon_codes(coupon_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_coupon_codes_phone ON coupon_codes(phone_digits)
      WHERE phone_digits IS NOT NULL;
    CREATE TABLE IF NOT EXISTS coupon_redemptions (
      id TEXT PRIMARY KEY,
      coupon_id TEXT NOT NULL REFERENCES coupons(id),
      code_id TEXT NOT NULL REFERENCES coupon_codes(id),
      code TEXT NOT NULL,
      order_id INTEGER NOT NULL REFERENCES orders(id),
      phone_digits TEXT,
      discount_type TEXT NOT NULL,
      value REAL NOT NULL,
      max_discount REAL,
      min_subtotal REAL NOT NULL DEFAULT 0,
      applied_by TEXT NOT NULL REFERENCES users(id),
      applied_at TEXT NOT NULL,
      released_at TEXT,
      release_reason TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_coupon_redemptions_order
      ON coupon_redemptions(order_id) WHERE released_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_coupon ON coupon_redemptions(coupon_id);
    CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_code ON coupon_redemptions(code_id);
  `);
  for (const table of ['orders', 'bills']) {
    const columns = db.pragma(`table_info(${table})`) as { name: string }[];
    if (!columns.some((column) => column.name === 'coupon_code')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN coupon_code TEXT`);
    }
  }
}

export function migration150To166(getDb: () => Database.Database): Entry[] {
  return [
    ...migration150To165(getDb),
    {
      version: 166,
      name: 'add_menu_access_limits',
      up: () => menuAccessLimits(getDb()),
    },
  ];
}

/** Migration 167: kitchen tickets that did not print, kept until they print or staff dismiss them. */
export function kotPrintFailures(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS kot_print_failures (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      station_id TEXT,
      station_name TEXT NOT NULL,
      item_ids TEXT NOT NULL,
      not_sent INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_kot_print_failures_order ON kot_print_failures(order_id);
  `);
}

export function migration150To167(getDb: () => Database.Database): Entry[] {
  return [
    ...migration150To166(getDb),
    { version: 167, name: 'add_kot_print_failures', up: () => kotPrintFailures(getDb()) },
  ];
}

export function migration150To168(getDb: () => Database.Database): Entry[] {
  return [
    ...migration150To167(getDb),
    { version: 168, name: 'add_coupons', up: () => coupons(getDb()) },
  ];
}

/** Migration 169: the supply ledger accepts daily use. SQLite cannot change a CHECK in place. */
export function supplyConsumption(db: Database.Database): void {
  const table = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'supply_movements'")
    .get() as { sql: string } | undefined;
  if (!table || table.sql.includes("'consumption'")) return;
  const columns = (db.pragma('table_info(supply_movements)') as { name: string }[])
    .map(({ name }) => name)
    .join(', ');
  db.exec(`
    ALTER TABLE supply_movements RENAME TO supply_movements_v168;
    CREATE TABLE supply_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      supply_id TEXT NOT NULL REFERENCES supplies(id),
      quantity_delta REAL NOT NULL,
      movement_type TEXT NOT NULL CHECK (movement_type IN ('receive', 'count', 'adjustment', 'waste', 'consumption', 'recipe_depletion', 'recipe_restore')),
      unit TEXT NOT NULL CHECK (unit IN ('each', 'g', 'kg', 'ml', 'l')),
      stock_after REAL NOT NULL,
      reason TEXT,
      actor_user_id TEXT NOT NULL REFERENCES users(id),
      reference_type TEXT,
      reference_id TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      unit_cost REAL DEFAULT NULL,
      total_cost REAL DEFAULT NULL,
      unit_cost_after REAL DEFAULT NULL
    );
    INSERT INTO supply_movements (${columns}) SELECT ${columns} FROM supply_movements_v168;
    DROP TABLE supply_movements_v168;
    CREATE INDEX idx_supply_movements_supply_created ON supply_movements(supply_id, created_at, id);
    CREATE INDEX idx_supply_movements_reference ON supply_movements(reference_type, reference_id);
    CREATE INDEX idx_supply_movements_created ON supply_movements(created_at, id);
  `);
}

export function migration150To169(getDb: () => Database.Database): Entry[] {
  return [
    ...migration150To168(getDb),
    { version: 169, name: 'add_supply_consumption', up: () => supplyConsumption(getDb()) },
  ];
}

const LEGACY_MCP_TOKEN_KEYS = [
  'ai_mcp_token_hash',
  'ai_mcp_token_id',
  'ai_mcp_token_hint',
  'ai_mcp_token_created_at',
  'ai_mcp_bound_user_id',
  'ai_mcp_bound_role',
  'ai_mcp_allowed_permissions',
];

/** Migration 170: named MCP tokens, and confirmations that a token rather than a chat asked for. */
export function mcpTokens(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_mcp_tokens (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      user_id TEXT NOT NULL,
      access TEXT NOT NULL DEFAULT 'lookups' CHECK (access IN ('lookups', 'read', 'write')),
      permissions_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT,
      last_used_at TEXT
    );
  `);
  const columns = (db.pragma('table_info(ai_confirmations)') as { name: string }[]).map(
    ({ name }) => name,
  );
  if (columns.length > 0 && !columns.includes('mcp_token_id')) {
    db.exec('ALTER TABLE ai_confirmations ADD COLUMN mcp_token_id TEXT');
  }
  const read = db.prepare('SELECT value FROM settings WHERE key = ?').pluck();
  const value = (key: string) => String(read.get(key) ?? '').trim();
  const id = value('ai_mcp_token_id');
  const hash = value('ai_mcp_token_hash');
  const userId = value('ai_mcp_bound_user_id');
  if (/^[0-9a-f]{12}$/.test(id) && /^[0-9a-f]{32}:[0-9a-f]{64}$/.test(hash) && userId) {
    db.prepare(
      `INSERT OR IGNORE INTO ai_mcp_tokens
         (id, label, token_hash, user_id, access, permissions_json, created_at)
       VALUES (?, 'Local MCP', ?, ?, 'lookups', ?, COALESCE(NULLIF(?, ''), datetime('now')))`,
    ).run(
      id,
      hash,
      userId,
      value('ai_mcp_allowed_permissions') || '[]',
      value('ai_mcp_token_created_at'),
    );
  }
  const remove = db.prepare('DELETE FROM settings WHERE key = ?');
  for (const key of LEGACY_MCP_TOKEN_KEYS) remove.run(key);
}

export function migration150To170(getDb: () => Database.Database): Entry[] {
  return [
    ...migration150To169(getDb),
    { version: 170, name: 'add_mcp_tokens', up: () => mcpTokens(getDb()) },
  ];
}

/** Migration 171: optional temporary order label, carried through held carts. */
export function orderLabel(db: Database.Database): void {
  for (const table of ['orders', 'held_orders']) {
    const columns = db.pragma(`table_info(${table})`) as { name: string }[];
    if (!columns.some((column) => column.name === 'order_label')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN order_label TEXT`);
    }
  }
  // Keeps the label arm of order search off a full scan.
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_orders_order_label ON orders(order_label) WHERE order_label IS NOT NULL',
  );
}

export function migration150To171(getDb: () => Database.Database): Entry[] {
  return [
    ...migration150To170(getDb),
    { version: 171, name: 'add_order_label', up: () => orderLabel(getDb()) },
  ];
}

export function migration150To172(getDb: () => Database.Database): Entry[] {
  return [
    ...migration150To171(getDb),
    { version: 172, name: 'add_order_item_added_by', up: () => orderItemAddedBy(getDb()) },
  ];
}
