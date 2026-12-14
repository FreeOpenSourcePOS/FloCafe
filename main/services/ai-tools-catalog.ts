import {
  AI_PROPOSAL_MAX_CHANGES,
  AI_PROPOSAL_MAX_RECORDS,
  AI_TOOL_MAX_ROWS,
  type AiToolId,
} from '../../shared/ai';
import { getDatabase } from '../db';
import { AiError } from './ai-error';
import { countProposalRecords, createProposal, prepareProposal } from './ai-proposals';
import { readTableQrDesign } from './table-qr';
import {
  assertAllowedObjectKeys,
  currencyMeta,
  parseBoundedLimit,
  parseOptionalBoolean,
  parseOptionalString,
  parseStringArrayJson,
  RECEIPT_FOOTER_KEY,
  roundMoney,
  TABLE_QR_DESIGN_KEY,
  type AiToolExecutionContext,
} from './ai-tools-shared';

export function listCatalogCategories(db: ReturnType<typeof getDatabase>) {
  return (
    db
      .prepare(
        `
        SELECT
          c.id,
          c.name,
          c.is_active,
          COUNT(p.id) AS product_count
        FROM categories c
        LEFT JOIN products p ON p.category_id = c.id AND p.deleted_at IS NULL
        WHERE c.deleted_at IS NULL
        GROUP BY c.id
        ORDER BY c.sort_order ASC, c.name ASC
        LIMIT ?
        `,
      )
      .all(AI_TOOL_MAX_ROWS) as {
      id: string;
      name: string;
      is_active: number;
      product_count: number;
    }[]
  ).map((row) => ({
    id: row.id,
    name: row.name,
    isActive: Boolean(row.is_active),
    productCount: Number(row.product_count || 0),
  }));
}

export type CatalogProductFilters = {
  search?: string;
  categoryId?: string;
  gap: 'all' | 'missing_description' | 'missing_image' | 'missing_dietary_tags' | 'unavailable';
  includeInactive: boolean;
  limit: number;
};

export function listCatalogProducts(
  db: ReturnType<typeof getDatabase>,
  filters: CatalogProductFilters,
  fractionDigits: number,
) {
  const { search, categoryId, gap: rawGap, includeInactive, limit } = filters;
  const clauses: string[] = ['p.deleted_at IS NULL'];
  const params: unknown[] = [];

  if (!includeInactive && rawGap !== 'unavailable') {
    clauses.push('p.is_active = 1');
  }
  if (categoryId) {
    clauses.push('p.category_id = ?');
    params.push(categoryId);
  }
  if (search) {
    const pattern = `%${search.toLowerCase()}%`;
    clauses.push(
      "(lower(p.name) LIKE ? OR lower(COALESCE(p.sku, '')) LIKE ? OR lower(COALESCE(p.description, '')) LIKE ?)",
    );
    params.push(pattern, pattern, pattern);
  }
  if (rawGap === 'missing_description') {
    clauses.push("(p.description IS NULL OR trim(p.description) = '')");
  } else if (rawGap === 'missing_image') {
    clauses.push("(p.image_url IS NULL OR trim(p.image_url) = '')");
  } else if (rawGap === 'missing_dietary_tags') {
    clauses.push("(p.dietary_tags IS NULL OR trim(p.dietary_tags) IN ('', '[]', 'null'))");
  } else if (rawGap === 'unavailable') {
    clauses.push('COALESCE(p.is_active, 0) = 0');
  }

  const productRows = db
    .prepare(
      `
      SELECT
        p.id,
        p.name,
        p.category_id,
        COALESCE(c.name, 'Uncategorized') AS category_name,
        p.price,
        p.sku,
        p.sale_unit,
        p.is_active,
        p.description,
        CASE WHEN p.image_url IS NOT NULL AND trim(p.image_url) != '' THEN 1 ELSE 0 END AS has_image,
        p.dietary_tags,
        p.tags,
        p.updated_at
      FROM products p
      LEFT JOIN categories c ON c.id = p.category_id
      WHERE ${clauses.join(' AND ')}
      ORDER BY p.sort_order ASC, p.name ASC
      LIMIT ?
      `,
    )
    .all(...params, limit) as {
    id: string;
    name: string;
    category_id: string | null;
    category_name: string;
    price: number;
    sku: string | null;
    sale_unit: string;
    is_active: number;
    description: string | null;
    has_image: number;
    dietary_tags: string | null;
    tags: string | null;
    updated_at: string | null;
  }[];

  const products = productRows.map((row) => ({
    id: row.id,
    name: row.name,
    categoryId: row.category_id,
    categoryName: row.category_name,
    price: roundMoney(Number(row.price || 0), fractionDigits),
    sku: row.sku,
    saleUnit: row.sale_unit,
    isAvailable: Boolean(row.is_active),
    description: row.description ? row.description.slice(0, 500) : null,
    hasImage: Boolean(row.has_image),
    dietaryTags: parseStringArrayJson(row.dietary_tags),
    tags: parseStringArrayJson(row.tags),
    updatedAt: row.updated_at,
  }));
  return products;
}

export function executeCatalogInspect(_ctx: AiToolExecutionContext, args: Record<string, unknown>) {
  const db = getDatabase();
  const { currency, fractionDigits } = currencyMeta(db);
  const search = parseOptionalString(args.search, 'search', 100);
  const categoryId = parseOptionalString(args.category_id, 'category_id', 128);
  const limit = parseBoundedLimit(args.limit, 25);
  const includeInactive = parseOptionalBoolean(args.include_inactive, 'include_inactive', true);

  const rawGap = args.gap === undefined ? 'all' : args.gap;
  if (
    rawGap !== 'all' &&
    rawGap !== 'missing_description' &&
    rawGap !== 'missing_image' &&
    rawGap !== 'missing_dietary_tags' &&
    rawGap !== 'unavailable'
  ) {
    throw new AiError(
      400,
      'gap must be one of: all, missing_description, missing_image, missing_dietary_tags, unavailable',
    );
  }

  const summaryRow = db
    .prepare(
      `
      SELECT
        COUNT(*) AS total_products,
        SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) AS available_count,
        SUM(CASE WHEN COALESCE(is_active, 0) = 0 THEN 1 ELSE 0 END) AS unavailable_count,
        SUM(CASE WHEN description IS NULL OR trim(description) = '' THEN 1 ELSE 0 END) AS missing_description_count,
        SUM(CASE WHEN image_url IS NULL OR trim(image_url) = '' THEN 1 ELSE 0 END) AS missing_image_count,
        SUM(CASE WHEN dietary_tags IS NULL OR trim(dietary_tags) IN ('', '[]', 'null') THEN 1 ELSE 0 END) AS missing_dietary_tags_count
      FROM products
      WHERE deleted_at IS NULL
      `,
    )
    .get() as {
    total_products: number;
    available_count: number;
    unavailable_count: number;
    missing_description_count: number;
    missing_image_count: number;
    missing_dietary_tags_count: number;
  };

  const categories = listCatalogCategories(db);
  const products = listCatalogProducts(
    db,
    { search, categoryId, gap: rawGap, includeInactive, limit },
    fractionDigits,
  );

  return {
    data: {
      currency,
      summary: {
        totalProducts: Number(summaryRow.total_products || 0),
        availableCount: Number(summaryRow.available_count || 0),
        unavailableCount: Number(summaryRow.unavailable_count || 0),
        missingDescriptionCount: Number(summaryRow.missing_description_count || 0),
        missingImageCount: Number(summaryRow.missing_image_count || 0),
        missingDietaryTagsCount: Number(summaryRow.missing_dietary_tags_count || 0),
      },
      categories,
      products,
    },
  };
}

type ActiveProductSnapshot = {
  id: string;
  name: string;
  description: string | null;
  category_id: string | null;
  is_active: number;
  updated_at: string | null;
};

function loadProductSnapshot(productId: string): ActiveProductSnapshot {
  const row = getDatabase()
    .prepare(
      'SELECT id, name, description, category_id, is_active, updated_at FROM products WHERE id = ? AND deleted_at IS NULL',
    )
    .get(productId) as ActiveProductSnapshot | undefined;
  if (!row) {
    throw new AiError(404, `Product ${productId} was not found`);
  }
  return row;
}

export function createOrStageProposal(ctx: AiToolExecutionContext, changes: unknown[]): string {
  const input = {
    runId: ctx.runId,
    modelId: ctx.modelId,
    changes,
  };
  if (ctx.stagedProposals) {
    const prepared = prepareProposal(ctx.userId, input);
    const incomingProductIds = new Set(
      prepared.changes
        .filter((change) => change.entityType === 'product' && !change.operation)
        .map((change) => change.entityId),
    );
    // Coalesce disjoint fields for the same product within a turn to avoid self-409 on apply,
    // while keeping conflicting same-field edits separate so 409 conflict detection still triggers.
    if (incomingProductIds.size > 0) {
      const overlappingIndices: number[] = [];
      for (let i = 0; i < ctx.stagedProposals.length; i += 1) {
        const candidate = ctx.stagedProposals[i];
        if (
          candidate.changes.some(
            (change) =>
              change.entityType === 'product' &&
              !change.operation &&
              incomingProductIds.has(change.entityId),
          )
        ) {
          overlappingIndices.push(i);
        }
      }
      if (overlappingIndices.length > 0) {
        const combinedChanges = [
          ...overlappingIndices.flatMap((idx) => ctx.stagedProposals![idx].changes),
          ...prepared.changes,
        ];
        const targetKeys = new Set<string>();
        let hasTargetConflict = false;
        for (const change of combinedChanges) {
          const targetKey = `${change.entityType}:${change.entityId}:${change.field}`;
          if (targetKeys.has(targetKey)) {
            hasTargetConflict = true;
            break;
          }
          targetKeys.add(targetKey);
        }
        if (
          !hasTargetConflict &&
          combinedChanges.length <= AI_PROPOSAL_MAX_CHANGES &&
          countProposalRecords(combinedChanges) <= AI_PROPOSAL_MAX_RECORDS
        ) {
          const primary = ctx.stagedProposals[overlappingIndices[0]];
          const merged = prepareProposal(ctx.userId, {
            runId: primary.runId,
            modelId: primary.modelId,
            changes: combinedChanges,
          });
          primary.changes = merged.changes;
          for (let i = overlappingIndices.length - 1; i >= 1; i -= 1) {
            ctx.stagedProposals.splice(overlappingIndices[i], 1);
          }
          return primary.id;
        }
      }
    }
    ctx.stagedProposals.push(prepared);
    return prepared.id;
  }
  return createProposal(ctx.userId, input);
}

const CATALOG_DESCRIBE_ITEM_KEYS = new Set(['product_id', 'description']);
const CATALOG_PROPOSE_ITEM_KEYS = new Set(['product_id', 'field', 'value']);

export function executeCatalogDescribe(ctx: AiToolExecutionContext, args: Record<string, unknown>) {
  if (
    !Array.isArray(args.changes) ||
    args.changes.length === 0 ||
    args.changes.length > AI_TOOL_MAX_ROWS
  ) {
    throw new AiError(
      400,
      `changes must contain 1-${AI_TOOL_MAX_ROWS} product description entries`,
    );
  }

  const changes = args.changes.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new AiError(400, 'Each change must be an object with product_id and description');
    }
    const record = entry as Record<string, unknown>;
    assertAllowedObjectKeys(record, CATALOG_DESCRIBE_ITEM_KEYS, 'change property');
    const productId = parseOptionalString(record.product_id, 'product_id', 128);
    if (!productId) throw new AiError(400, 'product_id is required');
    if (record.description !== null && typeof record.description !== 'string') {
      throw new AiError(400, 'description must be a string or null');
    }
    const snapshot = loadProductSnapshot(productId);
    return {
      tool: 'catalog.describe' as const,
      entityType: 'product' as const,
      entityId: snapshot.id,
      field: 'description' as const,
      before: snapshot.description,
      after: record.description,
      expectedUpdatedAt: snapshot.updated_at,
    };
  });

  const proposalId = createOrStageProposal(ctx, changes);

  return {
    proposalId,
    data: {
      proposalId,
      status: 'pending',
      requiresHumanApproval: true,
      changeCount: changes.length,
      changes: changes.map((c) => ({
        entityId: c.entityId,
        field: c.field,
        after: c.after,
      })),
    },
  };
}

const PRODUCT_EDIT_FIELDS = ['name', 'description', 'is_available'] as const;

/** Stages product edits for review; `catalog.propose` and `catalog.product.update` share it. */
export function proposeProductEdits(
  ctx: AiToolExecutionContext,
  args: Record<string, unknown>,
  tool: AiToolId,
  allowedFields: readonly string[],
) {
  if (
    !Array.isArray(args.changes) ||
    args.changes.length === 0 ||
    args.changes.length > AI_TOOL_MAX_ROWS
  ) {
    throw new AiError(400, `changes must contain 1-${AI_TOOL_MAX_ROWS} product updates`);
  }

  const changes = args.changes.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new AiError(400, 'Each change must be an object with product_id, field, and value');
    }
    const record = entry as Record<string, unknown>;
    assertAllowedObjectKeys(record, CATALOG_PROPOSE_ITEM_KEYS, 'change property');
    const productId = parseOptionalString(record.product_id, 'product_id', 128);
    if (!productId) throw new AiError(400, 'product_id is required');
    const field = record.field;
    if (typeof field !== 'string' || !allowedFields.includes(field)) {
      throw new AiError(403, `${tool} only supports fields: ${allowedFields.join(', ')}`);
    }
    if (record.value === undefined) {
      throw new AiError(400, 'value is required');
    }
    if (field === 'name' && typeof record.value !== 'string') {
      throw new AiError(400, 'value must be a string for name');
    }
    if (field === 'description' && record.value !== null && typeof record.value !== 'string') {
      throw new AiError(400, 'value must be a string or null for description');
    }
    if (field === 'category_id' && record.value !== null && typeof record.value !== 'string') {
      throw new AiError(400, 'value must be a category id or null for category_id');
    }
    if (field === 'is_available' && typeof record.value !== 'boolean') {
      throw new AiError(400, 'value must be a boolean for is_available');
    }
    const snapshot = loadProductSnapshot(productId);
    const before =
      field === 'name'
        ? snapshot.name
        : field === 'description'
          ? snapshot.description
          : field === 'category_id'
            ? snapshot.category_id
            : snapshot.is_active;
    return {
      tool,
      entityType: 'product' as const,
      entityId: snapshot.id,
      field,
      before,
      after: record.value,
      expectedUpdatedAt: snapshot.updated_at,
    };
  });

  const proposalId = createOrStageProposal(ctx, changes);

  return {
    proposalId,
    data: {
      proposalId,
      status: 'pending',
      requiresHumanApproval: true,
      changeCount: changes.length,
      changes: changes.map((c) => ({
        entityId: c.entityId,
        field: c.field,
        after: c.after,
      })),
    },
  };
}

export function executeCatalogPropose(ctx: AiToolExecutionContext, args: Record<string, unknown>) {
  return proposeProductEdits(ctx, args, 'catalog.propose', PRODUCT_EDIT_FIELDS);
}

export function executeProductUpdate(ctx: AiToolExecutionContext, args: Record<string, unknown>) {
  return proposeProductEdits(ctx, args, 'catalog.product.update', [
    ...PRODUCT_EDIT_FIELDS,
    'category_id',
  ]);
}

export function executeSettingsTextPropose(
  ctx: AiToolExecutionContext,
  args: Record<string, unknown>,
) {
  const db = getDatabase();
  const field = args.field;
  if (typeof field !== 'string') {
    throw new AiError(400, 'field and value are required for receipt_footer or qr_card_text');
  }
  if (field !== 'receipt_footer' && field !== 'qr_card_text') {
    throw new AiError(403, 'settings_text_propose only supports receipt_footer and qr_card_text');
  }
  const value = args.value;
  if (typeof value !== 'string') {
    throw new AiError(400, 'value must be a string');
  }

  const change =
    field === 'qr_card_text'
      ? (() => {
          const row = db
            .prepare('SELECT updated_at FROM settings WHERE key = ?')
            .get(TABLE_QR_DESIGN_KEY) as { updated_at: string | null } | undefined;
          return {
            tool: 'settings.text.propose' as const,
            entityType: 'setting' as const,
            entityId: 'qr_card_text',
            field: 'qr_card_text' as const,
            before: readTableQrDesign().footer,
            after: value,
            expectedUpdatedAt: row?.updated_at ?? null,
          };
        })()
      : (() => {
          const row = db
            .prepare('SELECT value, updated_at FROM settings WHERE key = ?')
            .get(RECEIPT_FOOTER_KEY) as
            | { value: string | null; updated_at: string | null }
            | undefined;
          return {
            tool: 'settings.text.propose' as const,
            entityType: 'setting' as const,
            entityId: 'receipt_footer',
            field: 'receipt_footer' as const,
            before: row?.value ?? null,
            after: value,
            expectedUpdatedAt: row?.updated_at ?? null,
          };
        })();

  const proposalId = createOrStageProposal(ctx, [change]);

  return {
    proposalId,
    data: {
      proposalId,
      status: 'pending',
      requiresHumanApproval: true,
      changeCount: 1,
      changes: [{ field: change.field, after: change.after }],
    },
  };
}
