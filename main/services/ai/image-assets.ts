import { randomUUID } from 'node:crypto';
import {
  AI_IMAGE_MAX_ASSETS,
  type AiGeneratedAssetView,
  type AiImageAspect,
  type AiImageOperation,
} from '../../../shared/ai-images';
import { getDatabase, now, withTxn } from '../../db';

type Row = {
  id: string;
  user_id: string;
  operation: AiImageOperation;
  prompt: string;
  provider_kind: string;
  model: string;
  mime_type: string;
  byte_size: number;
  aspect: AiImageAspect | null;
  source_asset_id: string | null;
  source_product_id: string | null;
  revised_prompt: string | null;
  estimated_cost_micros: number | null;
  reported_cost_micros: number | null;
  created_at: string;
};

const COLUMNS = `id, user_id, operation, prompt, provider_kind, model, mime_type, byte_size, aspect,
  source_asset_id, source_product_id, revised_prompt, estimated_cost_micros, reported_cost_micros,
  created_at`;

const toView = (row: Row): AiGeneratedAssetView => ({
  id: row.id,
  operation: row.operation,
  prompt: row.prompt,
  providerKind: row.provider_kind,
  model: row.model,
  mimeType: row.mime_type,
  byteSize: row.byte_size,
  aspect: row.aspect,
  sourceAssetId: row.source_asset_id,
  sourceProductId: row.source_product_id,
  revisedPrompt: row.revised_prompt,
  estimatedCostMicros: row.estimated_cost_micros,
  reportedCostMicros: row.reported_cost_micros,
  createdAt: row.created_at,
  createdBy: row.user_id,
});

export type NewAsset = {
  userId: string;
  operation: AiImageOperation;
  prompt: string;
  providerKind: string;
  model: string;
  mimeType: string;
  data: Buffer;
  aspect: AiImageAspect | null;
  sourceAssetId: string | null;
  sourceProductId: string | null;
  revisedPrompt: string | null;
  estimatedCostMicros: number | null;
  reportedCostMicros: number | null;
  usageId: string | null;
};

/** Saves the new assets together and keeps only the newest `AI_IMAGE_MAX_ASSETS`. */
export function saveGeneratedAssets(items: NewAsset[]): AiGeneratedAssetView[] {
  return withTxn(() => {
    const db = getDatabase();
    const insert = db.prepare(
      `INSERT INTO ai_generated_assets (id, user_id, operation, prompt, provider_kind, model,
         mime_type, byte_size, data, aspect, source_asset_id, source_product_id, revised_prompt,
         estimated_cost_micros, reported_cost_micros, usage_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const ids = items.map((item) => {
      const id = randomUUID();
      insert.run(
        id,
        item.userId,
        item.operation,
        item.prompt,
        item.providerKind,
        item.model.slice(0, 200),
        item.mimeType,
        item.data.length,
        item.data,
        item.aspect,
        item.sourceAssetId,
        item.sourceProductId,
        item.revisedPrompt?.slice(0, 4000) ?? null,
        item.estimatedCostMicros,
        item.reportedCostMicros,
        item.usageId,
        now(),
      );
      return id;
    });
    db.prepare(
      `DELETE FROM ai_generated_assets WHERE id NOT IN
         (SELECT id FROM ai_generated_assets ORDER BY created_at DESC, rowid DESC LIMIT ?)`,
    ).run(AI_IMAGE_MAX_ASSETS);
    return ids.flatMap((id) => {
      const view = getGeneratedAsset(id);
      return view ? [view] : [];
    });
  });
}

export function listGeneratedAssets(limit = 30, offset = 0): AiGeneratedAssetView[] {
  const rows = getDatabase()
    .prepare(
      `SELECT ${COLUMNS} FROM ai_generated_assets ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?`,
    )
    .all(Math.min(Math.max(1, limit), 100), Math.max(0, offset)) as Row[];
  return rows.map(toView);
}

export function getGeneratedAsset(id: string): AiGeneratedAssetView | null {
  const row = getDatabase()
    .prepare(`SELECT ${COLUMNS} FROM ai_generated_assets WHERE id = ?`)
    .get(id) as Row | undefined;
  return row ? toView(row) : null;
}

export function readGeneratedAssetBytes(id: string): { mimeType: string; data: Buffer } | null {
  const row = getDatabase()
    .prepare('SELECT mime_type, data FROM ai_generated_assets WHERE id = ?')
    .get(id) as { mime_type: string; data: Buffer } | undefined;
  return row ? { mimeType: row.mime_type, data: row.data } : null;
}

export function deleteGeneratedAsset(id: string): boolean {
  return getDatabase().prepare('DELETE FROM ai_generated_assets WHERE id = ?').run(id).changes > 0;
}
