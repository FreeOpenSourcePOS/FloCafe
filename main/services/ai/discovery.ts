import type * as net from 'node:net';
import { app } from 'electron';
import type { AiModelInfo, AiProviderSummary } from '../../../shared/ai';
import { getDatabase, now } from '../../db';
import { isDemoMode } from '../../demo/runtime';
import { isLocalDevelopmentUrl, publicLookup } from '../../security/outbound-url';
import { AiCodedError, AiError } from '../ai-error';
import {
  createLocalLookup,
  requestJson,
  validateLocalEndpointUrl,
  validateRemoteProviderUrl,
} from '../ai-provider';
import { getOfflineModeAbortSignal, isOfflineMode } from '../offline-mode';
import { parseAiModelList, saveAiModels } from './models';
import { sampleAiCatalogue } from './sample-catalogue';
import { getAiProviderConfig } from './registry';
import { readAiSecret } from './vault';
import { creditsCatalogToModels } from './credits/models';
import { refreshCreditsCatalog } from './credits/service';

/** Model catalogues outgrow the chat response cap; the OpenRouter list alone is near 1 MB. */
const CATALOGUE_MAX_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 30_000;

export type AiCatalogueFetch = (
  url: URL,
  headers: Record<string, string>,
  lookup: net.LookupFunction,
) => Promise<unknown>;

const fetchCatalogue: AiCatalogueFetch = (url, headers, lookup) => {
  const offline = getOfflineModeAbortSignal();
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  return requestJson(
    url,
    undefined,
    headers,
    AbortSignal.any([offline, timeout]),
    lookup,
    () => {
      if (offline.aborted) return new AiError(400, 'AI network calls are unavailable offline');
      return timeout.aborted
        ? new AiCodedError(504, 'timeout', 'The AI provider timed out', { retryable: true })
        : null;
    },
    CATALOGUE_MAX_BYTES,
  );
};

export function aiCatalogueRequest(provider: AiProviderSummary) {
  const secret = readAiSecret(provider.id, provider);
  const local = provider.kind === 'local';
  const base = local
    ? validateLocalEndpointUrl(provider.baseUrl)
    : validateRemoteProviderUrl(provider.baseUrl, !app.isPackaged);
  const url = new URL(base.toString());
  url.pathname = `${base.pathname.replace(/\/+$/, '')}/models`;
  if (provider.kind === 'gemini') url.searchParams.set('pageSize', '1000');
  // OpenRouter lists text-output models only unless asked, which would hide every image model.
  if (provider.kind === 'openrouter') url.searchParams.set('output_modalities', 'all');
  const lookup = local
    ? createLocalLookup(base.protocol === 'http:')
    : isLocalDevelopmentUrl(base, !app.isPackaged)
      ? createLocalLookup(true)
      : publicLookup;
  const headers: Record<string, string> = { ...secret?.headers };
  if (secret?.apiKey) {
    if (provider.kind === 'gemini') headers['x-goog-api-key'] = secret.apiKey;
    else headers.Authorization = `Bearer ${secret.apiKey}`;
  }
  if (provider.kind === 'openai') {
    if (provider.organizationId) headers['OpenAI-Organization'] = provider.organizationId;
    if (provider.projectId) headers['OpenAI-Project'] = provider.projectId;
  }
  return { url, headers, lookup };
}

function recordTest(id: string, status: 'connected' | 'failed', result: string): void {
  getDatabase()
    .prepare(
      `UPDATE ai_providers SET status = ?, last_test_at = ?, last_test_result = ? WHERE id = ?`,
    )
    .run(status, now(), result.slice(0, 300), id);
}

/** Runs only on an owner action: tests the connection and replaces the cached model list. */
export async function refreshAiModels(
  providerId: string,
  fetch: AiCatalogueFetch = fetchCatalogue,
): Promise<AiModelInfo[]> {
  const provider = getAiProviderConfig(providerId);
  if (!provider) throw new AiError(404, 'Provider not found');
  if (provider.kind === 'mock' || isDemoMode()) {
    const sample = sampleAiCatalogue();
    saveAiModels(providerId, sample);
    recordTest(providerId, 'connected', `${sample.length} models`);
    return sample;
  }
  if (isOfflineMode()) throw new AiError(400, 'AI network calls are unavailable offline');
  if (provider.kind === 'flo-credits') {
    try {
      const models = creditsCatalogToModels(await refreshCreditsCatalog());
      saveAiModels(providerId, models);
      recordTest(providerId, 'connected', `${models.length} models`);
      return models;
    } catch (error) {
      recordTest(providerId, 'failed', error instanceof Error ? error.message : 'Request failed');
      throw error;
    }
  }
  if ((provider.kind === 'openai' || provider.kind === 'gemini') && !provider.hasKey) {
    throw new AiError(400, 'Enter an API key first');
  }
  try {
    // OpenRouter lists models without a key, so a saved key is checked separately.
    const request = aiCatalogueRequest(provider);
    if (provider.kind === 'openrouter' && provider.hasKey) {
      const keyUrl = new URL(request.url);
      keyUrl.pathname = keyUrl.pathname.replace(/models$/, 'key');
      keyUrl.search = '';
      await fetch(keyUrl, request.headers, request.lookup);
    }
    const body = await fetch(request.url, request.headers, request.lookup);
    const models = parseAiModelList(provider.kind, body);
    if (models.length === 0) throw new AiError(502, 'The provider returned no models');
    saveAiModels(providerId, models);
    recordTest(providerId, 'connected', `${models.length} models`);
    return models;
  } catch (error) {
    recordTest(providerId, 'failed', error instanceof Error ? error.message : 'Request failed');
    throw error;
  }
}
