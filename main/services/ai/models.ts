import { AI_CAPABILITIES, type AiModelInfo, type AiSupport } from '../../../shared/ai';
import { getDatabase, now, withTxn } from '../../db';
import { saveCataloguePrices } from './usage';

type Raw = Record<string, unknown>;

const record = (value: unknown): Raw =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : {};
const list = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
const string = (value: unknown, max = 500): string | null =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
const count = (value: unknown): number | null =>
  Number.isFinite(Number(value)) && Number(value) > 0 ? Math.round(Number(value)) : null;
const perMillion = (value: unknown): number | null =>
  value === undefined || value === null || !(Number(value) >= 0)
    ? null
    : Math.round(Number(value) * 1e12) / 1e6;

const perImage = (value: unknown): number | null =>
  value === undefined || value === null || value === '' || !(Number(value) > 0)
    ? null
    : Number(value);

const unverified = () =>
  Object.fromEntries(AI_CAPABILITIES.map((name) => [name, 'unverified'])) as Record<
    (typeof AI_CAPABILITIES)[number],
    AiSupport
  >;

function bare(id: string, name: string | null): AiModelInfo {
  return {
    id,
    name: name ?? id,
    description: null,
    contextLength: null,
    inputPrice: null,
    outputPrice: null,
    imagePrice: null,
    capabilities: unverified(),
    tools: 'unverified',
    structuredOutput: 'unverified',
    evidence: 'none',
  };
}

function openRouterModel(raw: Raw): AiModelInfo | null {
  const id = string(raw.id, 200);
  if (!id) return null;
  const model = bare(id, string(raw.name, 200));
  model.description = string(raw.description);
  model.contextLength = count(raw.context_length);
  model.inputPrice = perMillion(record(raw.pricing).prompt);
  model.outputPrice = perMillion(record(raw.pricing).completion);
  model.imagePrice = perImage(record(raw.pricing).image_output);
  const input = list(record(raw.architecture).input_modalities);
  const output = list(record(raw.architecture).output_modalities);
  if (input.length === 0 || output.length === 0) return model;
  const params = list(raw.supported_parameters);
  const has = (ok: boolean): AiSupport => (ok ? 'supported' : 'unsupported');
  const text = output.includes('text');
  model.evidence = 'metadata';
  model.tools = has(params.includes('tools'));
  model.structuredOutput = has(params.includes('structured_outputs'));
  model.capabilities = {
    chat: has(text),
    reasoning: has(text && params.includes('tools')),
    vision: has(text && input.includes('image')),
    image_generation: has(output.includes('image')),
    embedding: has(output.includes('embeddings')),
  };
  return model;
}

function geminiModel(raw: Raw): AiModelInfo | null {
  const id = string(raw.name, 200)?.replace(/^models\//, '');
  if (!id) return null;
  const model = bare(id, string(raw.displayName, 200));
  model.description = string(raw.description);
  model.contextLength = count(raw.inputTokenLimit);
  const methods = list(raw.supportedGenerationMethods);
  if (methods.length === 0) return model;
  model.evidence = 'metadata';
  model.capabilities.chat = methods.includes('generateContent') ? 'supported' : 'unsupported';
  model.capabilities.embedding = methods.includes('embedContent') ? 'supported' : 'unsupported';
  return model;
}

/** One Workers AI catalogue row. Null for models chat cannot use, such as speech or embeddings. */
function cloudflareModel(raw: Raw): AiModelInfo | null {
  // `name` is what requests send as the model; `id` is an internal number.
  const id = string(raw.name, 200);
  if (!id || record(raw.task).name !== 'Text Generation') return null;
  const properties = new Map(
    (Array.isArray(raw.properties) ? raw.properties : []).map((item) => {
      const property = record(item);
      return [property.property_id, property.value] as const;
    }),
  );
  const has = (key: string): AiSupport =>
    String(properties.get(key)) === 'true' ? 'supported' : 'unsupported';
  const prices = properties.get('price');
  const priceFor = (unit: string): number | null => {
    const row = (Array.isArray(prices) ? prices : [])
      .map(record)
      .find((item) => item.unit === unit && item.currency === 'USD');
    return typeof row?.price === 'number' && row.price >= 0 ? row.price : null;
  };
  const model = bare(id, null);
  model.description = string(raw.description);
  model.contextLength = count(properties.get('context_window'));
  model.inputPrice = priceFor('per M input tokens');
  model.outputPrice = priceFor('per M output tokens');
  model.evidence = 'metadata';
  model.tools = has('function_calling');
  model.capabilities = {
    chat: 'supported',
    reasoning: has('function_calling'),
    vision: has('vision'),
    image_generation: 'unsupported',
    embedding: 'unsupported',
  };
  return model;
}

/** Capabilities come only from provider metadata, never from a model's name. */
export function parseAiModelList(kind: string, body: unknown): AiModelInfo[] {
  const root = record(body);
  const rows = kind === 'gemini' ? root.models : kind === 'cloudflare' ? root.result : root.data;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    const raw = record(row);
    if (kind === 'openrouter') return openRouterModel(raw) ?? [];
    if (kind === 'gemini') return geminiModel(raw) ?? [];
    if (kind === 'cloudflare') return cloudflareModel(raw) ?? [];
    const id = string(raw.id, 200);
    return id ? [bare(id, null)] : [];
  });
}

export function saveAiModels(providerId: string, models: AiModelInfo[]): void {
  const stamp = now();
  withTxn(() => {
    const db = getDatabase();
    db.prepare('DELETE FROM ai_provider_models WHERE provider_id = ?').run(providerId);
    const insert = db.prepare(
      `INSERT OR REPLACE INTO ai_provider_models
         (provider_id, model_id, metadata_json, capabilities_json, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (const model of models) {
      const { capabilities, ...metadata } = model;
      insert.run(
        providerId,
        model.id,
        JSON.stringify(metadata),
        JSON.stringify(capabilities),
        stamp,
      );
    }
    // Catalogues that publish prices feed the price book. An openai-compatible provider has prices
    // only when its address is Workers AI; Flo Credits has its own charges.
    const kind = db.prepare('SELECT kind FROM ai_providers WHERE id = ?').get(providerId) as
      | { kind: string }
      | undefined;
    if (kind && ['openrouter', 'cloudflare', 'openai-compatible'].includes(kind.kind)) {
      saveCataloguePrices(kind.kind, models);
    }
  });
}

type Row = { metadata_json: string; capabilities_json: string };

/** A damaged cached row counts as no information; loading the list again replaces it. */
function toModel(row: Row): AiModelInfo | null {
  try {
    return { ...JSON.parse(row.metadata_json), capabilities: JSON.parse(row.capabilities_json) };
  } catch {
    return null;
  }
}

export function listStoredAiModels(providerId: string): AiModelInfo[] {
  const rows = getDatabase()
    .prepare('SELECT * FROM ai_provider_models WHERE provider_id = ? ORDER BY model_id')
    .all(providerId) as Row[];
  return rows.flatMap((row) => toModel(row) ?? []);
}

export function getStoredAiModel(providerId: string, modelId: string): AiModelInfo | null {
  const row = getDatabase()
    .prepare('SELECT * FROM ai_provider_models WHERE provider_id = ? AND model_id = ?')
    .get(providerId, modelId) as Row | undefined;
  return row ? toModel(row) : null;
}

/** When the cached list was last replaced, or null when nothing is cached. */
export function aiModelsUpdatedAt(providerId: string): string | null {
  const row = getDatabase()
    .prepare('SELECT MAX(updated_at) AS at FROM ai_provider_models WHERE provider_id = ?')
    .get(providerId) as { at: string | null } | undefined;
  return row?.at ?? null;
}
