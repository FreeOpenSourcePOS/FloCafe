import { randomUUID } from 'node:crypto';
import { app } from 'electron';
import { Router, type Request, type Response } from 'express';
import expressRateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { getDatabase, getSettingValue, now } from '../db';
import { hasPermission, requirePermission } from '../services/authorization';
import {
  AI_CREDENTIAL_ID_SETTING_KEY,
  maskAiKeyLastFour,
  normalizeAiBaseUrl,
  readAiCredential,
  removeAiCredentialOrThrow,
  restoreAiCredentialBytes,
  saveAiCredential,
  snapshotAiCredentialBytes,
  validateAiApiKey,
} from '../services/ai-credentials';
import { sanitizeAttachments } from '../services/ai-attachments';
import {
  createAiProvider,
  validateLocalEndpointUrl,
  validateRemoteProviderUrl,
} from '../services/ai-provider';
import {
  createDemoMenuProposal,
  persistAiChatTurn,
  recordAiUsage,
  runAiChatToolLoop,
  type AiChatUsageAccumulator,
} from '../services/ai-chat-loop';
import { listPermittedAiTools } from '../services/ai-tools';
import {
  aiToolRegistry,
  applyProposal,
  createProposal,
  discardProposal,
  listProposalsAndBatches,
  undoBatch,
  type PreparedAiProposal,
} from '../services/ai-proposals';
import { isDemoMode } from '../demo/runtime';
import { isOfflineMode } from '../services/offline-mode';
import { OutboundUrlError } from '../security/outbound-url';
import { sanitizeLogTail } from '../lib/log-sanitizer';
import { getHttpRequestSignal } from '../shutdown';
import { resolveStoreTimezone } from '../services/scheduled-orders';
import { recordAudit } from '../services/audit-log';
import { aiProviderRoutes } from './ai-providers';
import { aiConversationRoutes } from './ai-conversations';
import {
  aiRegistryActive,
  assertAiProviderConsent,
  createAiChatProvider,
  resolveAiChatTarget,
} from '../services/ai/chat-target';
import { AiError } from '../services/ai-error';
import { businessDateForInstant, dayBoundsInTimezone } from '../../shared/business-date';
import {
  AI_CONFIGURABLE_PROVIDERS,
  AI_VOICE_MAX_SECONDS,
  type AiConfigurableProviderKind,
  type AiProviderKind,
} from '../../shared/ai';

const router = Router();
router.use(aiProviderRoutes);
router.use(aiConversationRoutes);

const DEFAULT_AI_SETTINGS = {
  ai_provider: 'openrouter',
  ai_base_url: '',
  ai_chat_model: 'openai/gpt-4.1-mini',
  ai_vision_model: '',
  ai_image_model: '',
  ai_transcription_model: '',
  ai_monthly_budget_micros: '0',
  ai_request_budget_micros: '0',
  ai_history_limit: '30',
  ai_consent: 'false',
  ai_features: '',
} as const;

const SETTING_KEYS = Object.keys(DEFAULT_AI_SETTINGS) as (keyof typeof DEFAULT_AI_SETTINGS)[];

const MAX_HISTORY_TURNS = 20;

const budgetQueues = new Map<string, Promise<void>>();
let inFlightBudgetReservedMicros = 0;

async function withBudgetLock<T>(key: string, fn: () => T | Promise<T>): Promise<T> {
  const previous = budgetQueues.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => current);
  budgetQueues.set(key, chained);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (budgetQueues.get(key) === chained) {
      budgetQueues.delete(key);
    }
  }
}

function userId(req: Request): string {
  return String((req as Request & { user?: { userId?: string } }).user?.userId || '');
}

const limiter = expressRateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => userId(req) || ipKeyGenerator(req.ip || '127.0.0.1'),
  skip: (req) => req.route?.path === '/chat' && req.body?.previewOnly === true,
});

function handleError(res: Response, err: unknown): void {
  if (err instanceof AiError) {
    res.status(err.statusCode).json({ error: sanitizeLogTail(err.message) });
    return;
  }
  if (err instanceof OutboundUrlError) {
    res.status(400).json({ error: sanitizeLogTail(err.message) });
    return;
  }
  res.locals.postHogError = err;
  res.status(500).json({ error: 'Internal server error' });
}

function setting(key: keyof typeof DEFAULT_AI_SETTINGS, fallback?: string): string {
  const value = getSettingValue(key);
  if (value !== null && value.trim() !== '') return value;
  return fallback !== undefined ? fallback : DEFAULT_AI_SETTINGS[key];
}

function isConfigurableProvider(value: unknown): value is AiConfigurableProviderKind {
  return (
    typeof value === 'string' && (AI_CONFIGURABLE_PROVIDERS as readonly string[]).includes(value)
  );
}

function resolveConfiguredProvider(): AiConfigurableProviderKind {
  const raw = setting('ai_provider', 'openrouter');
  return isConfigurableProvider(raw) ? raw : 'openrouter';
}

function resolveEffectiveProviderKind(): AiProviderKind {
  return isDemoMode() ? 'mock' : resolveConfiguredProvider();
}

function currentMonthStartUtcSql(): string {
  const timezone = resolveStoreTimezone(getDatabase());
  const localDate = businessDateForInstant({ instant: new Date(), timezone, startTime: '00:00' });
  const firstOfMonth = `${localDate.slice(0, 7)}-01`;
  const [monthStartUtc] = dayBoundsInTimezone(firstOfMonth, timezone, '00:00');
  return monthStartUtc;
}

function currentMonthSpendMicros(): number {
  const row = getDatabase()
    .prepare('SELECT COALESCE(SUM(cost_micros), 0) AS total FROM ai_usage WHERE created_at >= ?')
    .get(currentMonthStartUtcSql()) as { total: number } | undefined;
  return Number(row?.total || 0);
}

function assertNetworkAllowed(providerKind: AiProviderKind): void {
  if (providerKind === 'mock') return;
  if (process.env.FLO_E2E_SKIP_OPTIONAL_NETWORK === '1' || process.env.FLO_MATRIX_OFFLINE === '1') {
    throw new AiError(400, 'Optional network calls are disabled');
  }
  if (isOfflineMode()) {
    throw new AiError(400, 'AI network calls are unavailable in Offline mode');
  }
}

function assertConsentGranted(): void {
  if (!isDemoMode() && setting('ai_consent', 'false') !== 'true') {
    throw new AiError(400, 'Owner consent is required before sending data to the AI provider');
  }
}

function reserveMonthlyBudget(monthlyCap: number, requestCap: number): number {
  if (monthlyCap <= 0) return 0;
  const spent = currentMonthSpendMicros();
  if (spent + inFlightBudgetReservedMicros >= monthlyCap) {
    throw new AiError(400, 'The monthly AI budget has been reached');
  }
  const remaining = Math.max(1, monthlyCap - spent - inFlightBudgetReservedMicros);
  const reserved = requestCap > 0 ? Math.min(requestCap, remaining) : remaining;
  inFlightBudgetReservedMicros += reserved;
  return reserved;
}

function readBoundAiCredential(provider: string, baseUrl: string) {
  if (isDemoMode()) return null;
  return readAiCredential({
    provider,
    baseUrl,
    credentialId: getSettingValue(AI_CREDENTIAL_ID_SETTING_KEY),
  });
}

function resolveProviderForRequest(providerKind: AiProviderKind) {
  const baseUrl = setting('ai_base_url', '');
  const credential = readBoundAiCredential(providerKind, baseUrl);
  if (providerKind === 'openrouter' && !credential?.apiKey.trim()) {
    throw new AiError(400, 'An API key is required for OpenRouter');
  }
  return createAiProvider({
    provider: providerKind,
    baseUrl,
    apiKey: credential?.apiKey,
  });
}

function parseNonNegativeIntSetting(raw: unknown, label: string): string {
  const text = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  if (!/^\d+$/.test(text)) {
    throw new AiError(400, `${label} must be a non-negative integer`);
  }
  const num = Number(text);
  if (!Number.isSafeInteger(num) || num < 0) {
    throw new AiError(400, `${label} must be a non-negative integer`);
  }
  return String(num);
}

function parseHistoryLimit(raw: unknown): string {
  const text = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  if (!/^\d+$/.test(text)) {
    throw new AiError(400, 'History limit must be an integer between 1 and 100');
  }
  const num = Number(text);
  if (!Number.isInteger(num) || num < 1 || num > 100) {
    throw new AiError(400, 'History limit must be an integer between 1 and 100');
  }
  return String(num);
}

function parseConsent(raw: unknown): 'true' | 'false' {
  if (raw === true || raw === 'true') return 'true';
  if (raw === false || raw === 'false') return 'false';
  throw new AiError(400, 'Consent must be true or false');
}

function readAllSettings(): Record<keyof typeof DEFAULT_AI_SETTINGS, string> {
  return {
    ai_provider: resolveConfiguredProvider(),
    ai_base_url: setting('ai_base_url', ''),
    ai_chat_model: setting('ai_chat_model', DEFAULT_AI_SETTINGS.ai_chat_model),
    ai_vision_model: setting('ai_vision_model', ''),
    ai_image_model: setting('ai_image_model', ''),
    ai_transcription_model: setting('ai_transcription_model', ''),
    ai_monthly_budget_micros: setting('ai_monthly_budget_micros', '0'),
    ai_request_budget_micros: setting('ai_request_budget_micros', '0'),
    ai_history_limit: setting('ai_history_limit', '30'),
    ai_consent: setting('ai_consent', 'false') === 'true' ? 'true' : 'false',
    ai_features: setting('ai_features', ''),
  };
}

function usesSavedProviders(): boolean {
  return !isDemoMode() && aiRegistryActive();
}

router.get('/status', requirePermission('ai.use'), (_req, res) => {
  let providerKind = resolveEffectiveProviderKind();
  let baseUrl = setting('ai_base_url', '');
  if (usesSavedProviders()) {
    try {
      const target = resolveAiChatTarget();
      providerKind = target.transport;
      baseUrl = target.config.baseUrl;
    } catch (err) {
      if (!(err instanceof AiError)) throw err;
    }
  }
  const provider = createAiProvider({ provider: providerKind, baseUrl });
  res.json({
    demo: isDemoMode(),
    offline: isOfflineMode(),
    provider: providerKind,
    capabilities: provider.capabilities(),
  });
});

router.get('/settings', requirePermission('ai.manage'), (_req, res) => {
  const settings = readAllSettings();
  const credential = readBoundAiCredential(settings.ai_provider, settings.ai_base_url);
  res.json({
    settings,
    keyConfigured: Boolean(credential),
    keyLastFour: maskAiKeyLastFour(credential?.apiKey),
    demo: isDemoMode(),
    offline: isOfflineMode(),
  });
});

router.put('/settings', requirePermission('ai.manage'), async (req, res) => {
  try {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      throw new AiError(400, 'Invalid settings payload');
    }
    const body = req.body as Record<string, unknown>;
    const actorId = userId(req);

    const result = await withBudgetLock('__store_budget__', () => {
      if (
        usesSavedProviders() &&
        ['ai_provider', 'ai_base_url', 'ai_chat_model', 'apiKey'].some(
          (key) => body[key] !== undefined,
        )
      ) {
        throw new AiError(409, 'Change the provider and model under saved AI providers');
      }
      const beforeSettings = readAllSettings();
      const nextSettings: Record<keyof typeof DEFAULT_AI_SETTINGS, string> = { ...beforeSettings };

      if (body.ai_provider !== undefined) {
        if (!isConfigurableProvider(body.ai_provider)) {
          throw new AiError(400, 'Unsupported AI provider');
        }
        nextSettings.ai_provider = body.ai_provider;
      }

      if (body.ai_base_url !== undefined) {
        if (typeof body.ai_base_url !== 'string') {
          throw new AiError(400, 'Base URL must be a string');
        }
        nextSettings.ai_base_url = body.ai_base_url.trim();
      }

      if (nextSettings.ai_provider === 'openrouter') {
        nextSettings.ai_base_url = '';
      } else if (nextSettings.ai_provider === 'openai-compatible') {
        if (!nextSettings.ai_base_url) {
          throw new AiError(400, 'Enter a valid HTTPS base URL for this provider');
        }
        validateRemoteProviderUrl(nextSettings.ai_base_url, !app.isPackaged);
      } else if (nextSettings.ai_provider === 'local') {
        validateLocalEndpointUrl(nextSettings.ai_base_url);
      }

      if (body.ai_chat_model !== undefined) {
        if (typeof body.ai_chat_model !== 'string') {
          throw new AiError(400, 'Chat model must be a string');
        }
        const trimmed = body.ai_chat_model.trim();
        if (!trimmed || trimmed.length > 120) {
          throw new AiError(400, 'Chat model must be 1-120 characters');
        }
        nextSettings.ai_chat_model = trimmed;
      }

      for (const modelKey of [
        'ai_vision_model',
        'ai_image_model',
        'ai_transcription_model',
      ] as const) {
        if (body[modelKey] !== undefined) {
          if (typeof body[modelKey] !== 'string') {
            throw new AiError(400, `${modelKey} must be a string`);
          }
          nextSettings[modelKey] = body[modelKey].trim().slice(0, 120);
        }
      }

      if (body.ai_monthly_budget_micros !== undefined) {
        nextSettings.ai_monthly_budget_micros = parseNonNegativeIntSetting(
          body.ai_monthly_budget_micros,
          'Monthly budget',
        );
      }
      if (body.ai_request_budget_micros !== undefined) {
        nextSettings.ai_request_budget_micros = parseNonNegativeIntSetting(
          body.ai_request_budget_micros,
          'Per-request budget',
        );
      }
      if (body.ai_history_limit !== undefined) {
        nextSettings.ai_history_limit = parseHistoryLimit(body.ai_history_limit);
      }
      if (body.ai_consent !== undefined) {
        nextSettings.ai_consent = parseConsent(body.ai_consent);
      }
      if (body.ai_features !== undefined) {
        if (typeof body.ai_features !== 'string') {
          throw new AiError(400, 'ai_features must be a string');
        }
        nextSettings.ai_features = body.ai_features.slice(0, 2000);
      }

      const demo = isDemoMode();
      const clearRequested = body.clearKey === true;
      if (body.apiKey !== undefined && typeof body.apiKey !== 'string') {
        throw new AiError(400, 'API key must be a string');
      }
      const rawNewKey =
        typeof body.apiKey === 'string' && body.apiKey.length > 0 ? body.apiKey : null;
      if (demo && (clearRequested || rawNewKey !== null)) {
        throw new AiError(400, 'AI API keys cannot be modified in Demo mode');
      }

      // Validate API key and secure storage availability BEFORE mutating settings or disk.
      if (!demo && !clearRequested && rawNewKey !== null) {
        validateAiApiKey(rawNewKey);
      }

      const endpointChanged =
        beforeSettings.ai_provider !== nextSettings.ai_provider ||
        normalizeAiBaseUrl(beforeSettings.ai_provider, beforeSettings.ai_base_url) !==
          normalizeAiBaseUrl(nextSettings.ai_provider, nextSettings.ai_base_url);

      const willClearKey = !demo && (clearRequested || (!rawNewKey && endpointChanged));
      const willUpdateKey = !demo && !clearRequested && rawNewKey !== null;

      const previousCredential =
        !demo && (willClearKey || willUpdateKey) ? snapshotAiCredentialBytes() : null;
      let keyConfigured = false;
      let keyLastFour: string | null = null;
      let credentialMutated = false;
      let nextCredentialId: string | undefined;

      try {
        if (!demo) {
          if (willClearKey) {
            removeAiCredentialOrThrow();
            credentialMutated = true;
            keyConfigured = false;
            keyLastFour = null;
            nextCredentialId = '';
          } else if (willUpdateKey && rawNewKey) {
            nextCredentialId = randomUUID();
            keyLastFour = saveAiCredential(
              nextSettings.ai_provider,
              rawNewKey,
              nextSettings.ai_base_url,
              nextCredentialId,
            );
            credentialMutated = true;
            keyConfigured = true;
          } else {
            const existing = readBoundAiCredential(
              nextSettings.ai_provider,
              nextSettings.ai_base_url,
            );
            keyConfigured = Boolean(existing);
            keyLastFour = maskAiKeyLastFour(existing?.apiKey);
          }
        }

        const db = getDatabase();
        const ts = now();
        db.transaction(() => {
          const stmt = db.prepare(
            'INSERT INTO settings (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at',
          );
          for (const key of SETTING_KEYS) {
            if (
              body[key] !== undefined ||
              (key === 'ai_base_url' && nextSettings.ai_provider === 'openrouter')
            ) {
              stmt.run(key, nextSettings[key], ts);
            }
          }
          if (nextCredentialId !== undefined) {
            stmt.run(AI_CREDENTIAL_ID_SETTING_KEY, nextCredentialId, ts);
          }
          recordAudit({
            db,
            action: 'settings.updated',
            entityId: 'ai_settings',
            before: beforeSettings,
            after: nextSettings,
            details: {
              key_updated: willUpdateKey,
              key_cleared: willClearKey,
            },
            actor: { type: 'staff', id: actorId },
            events: null,
          });
        })();
      } catch (err) {
        if (credentialMutated) {
          try {
            restoreAiCredentialBytes(previousCredential);
          } catch {
            /* best effort rollback */
          }
        }
        throw err;
      }

      return { ok: true, keyConfigured, keyLastFour, settings: nextSettings, demo };
    });

    res.json(result);
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/tools', requirePermission('ai.use'), (req, res) =>
  res.json({
    tools: aiToolRegistry(),
    semanticTools: listPermittedAiTools(userId(req)),
  }),
);

router.post('/chat', requirePermission('ai.use'), limiter, async (req, res) => {
  try {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      throw new AiError(400, 'Invalid chat payload');
    }
    const actorId = userId(req);
    if (typeof req.body.message !== 'string') {
      throw new AiError(400, 'Enter a message of at most 20,000 characters');
    }
    const prompt = req.body.message.trim();
    if (!prompt || prompt.length > 20_000) {
      throw new AiError(400, 'Enter a message of at most 20,000 characters');
    }
    const attachments = sanitizeAttachments(req.body.attachments ?? []);

    const canManage = hasPermission(actorId, 'ai.manage');
    const configuredProvider = resolveEffectiveProviderKind();
    const previewOnly = req.body.previewOnly === true;

    const previewProvider: AiProviderKind =
      previewOnly && canManage && isConfigurableProvider(req.body.provider)
        ? isDemoMode()
          ? 'mock'
          : req.body.provider
        : configuredProvider;

    const requestedModel =
      canManage && typeof req.body.model === 'string' && req.body.model.trim()
        ? req.body.model.trim().slice(0, 120)
        : null;
    const defaultModel =
      previewProvider === 'openrouter' ? DEFAULT_AI_SETTINGS.ai_chat_model : 'default';
    const model = requestedModel || setting('ai_chat_model', defaultModel).slice(0, 120);

    let previewTarget = { provider: previewProvider as string, model };
    if (previewOnly && usesSavedProviders()) {
      const target = resolveAiChatTarget();
      previewTarget = { provider: target.config.name, model: requestedModel || target.model };
    }
    const sentPreview = {
      ...previewTarget,
      message: prompt,
      attachments: attachments.map((item) => ({
        name: item.name,
        mimeType: item.mimeType,
        bytes: item.data.length,
      })),
    };

    if (previewOnly) {
      return res.json({ preview: sentPreview });
    }

    let requestedConversationId: string | null = null;
    if (
      req.body.conversationId !== undefined &&
      req.body.conversationId !== null &&
      req.body.conversationId !== ''
    ) {
      if (typeof req.body.conversationId !== 'string') {
        throw new AiError(400, 'Invalid conversationId');
      }
      const trimmedId = req.body.conversationId.trim();
      if (!trimmedId || trimmedId.length > 128) {
        throw new AiError(400, 'Invalid conversationId');
      }
      requestedConversationId = trimmedId;
    }

    if (requestedConversationId) {
      const existingConv = getDatabase()
        .prepare('SELECT user_id FROM ai_conversations WHERE id = ?')
        .get(requestedConversationId) as { user_id: string } | undefined;
      if (existingConv && existingConv.user_id !== actorId) {
        throw new AiError(403, 'Conversation belongs to another user');
      }
    }

    const clientAbort = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) clientAbort.abort();
    };
    res.on('close', onClose);

    try {
      const requestSignals: AbortSignal[] = [clientAbort.signal];
      const shutdownSignal = getHttpRequestSignal(req);
      if (shutdownSignal) requestSignals.push(shutdownSignal);
      const combinedSignal = AbortSignal.any(requestSignals);

      // Hold the lock ONLY for synchronous admission + budget reservation, never across network I/O.
      const admission = await withBudgetLock('__store_budget__', () => {
        if (combinedSignal.aborted) {
          throw new AiError(499, 'The AI request was cancelled');
        }
        if (!hasPermission(actorId, 'ai.use')) {
          throw new AiError(403, 'Insufficient permissions');
        }
        const target = usesSavedProviders() ? resolveAiChatTarget() : null;
        const liveProviderKind = target ? target.transport : resolveEffectiveProviderKind();
        assertNetworkAllowed(liveProviderKind);
        if (target) assertAiProviderConsent(target.config);
        else assertConsentGranted();
        const liveProvider = target
          ? createAiChatProvider(target)
          : resolveProviderForRequest(liveProviderKind);
        const liveRequestCap = Math.max(0, Number(setting('ai_request_budget_micros', '0')) || 0);
        const liveMonthlyCap = Math.max(0, Number(setting('ai_monthly_budget_micros', '0')) || 0);
        const liveDefaultModel =
          liveProviderKind === 'openrouter' ? DEFAULT_AI_SETTINGS.ai_chat_model : 'default';
        const liveModel =
          requestedModel ||
          target?.model ||
          setting('ai_chat_model', liveDefaultModel).slice(0, 120);
        const reserved = reserveMonthlyBudget(liveMonthlyCap, liveRequestCap);
        return {
          providerKind: liveProviderKind,
          providerLabel: target ? target.config.name : liveProviderKind,
          provider: liveProvider,
          model: liveModel,
          requestCap: liveRequestCap,
          monthlyCap: liveMonthlyCap,
          reserved,
        };
      });

      const usageState: AiChatUsageAccumulator = {
        anyRoundCompleted: false,
        lastModel: admission.model,
        totalUsage: { inputTokens: 0, outputTokens: 0, costMicros: 0 },
      };
      let currentReservation = admission.reserved;
      let loopResult = {
        finalText: '',
        exceededRequestCap: false,
        exceededMonthlyCap: false,
        hitRoundLimit: false,
        toolsUsed: [] as { name: string; ok: boolean }[],
      };
      const stagedProposals: PreparedAiProposal[] = [];
      const runId = randomUUID();

      try {
        const priorMessages = requestedConversationId
          ? (
              getDatabase()
                .prepare(
                  'SELECT role, content FROM ai_messages m JOIN ai_conversations c ON c.id = m.conversation_id WHERE m.conversation_id = ? AND c.user_id = ? ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?',
                )
                .all(requestedConversationId, actorId, MAX_HISTORY_TURNS) as {
                role: string;
                content: string;
              }[]
            ).reverse()
          : [];

        loopResult = await runAiChatToolLoop({
          actorId,
          provider: admission.provider,
          providerKind: admission.providerKind,
          model: admission.model,
          prompt,
          priorMessages,
          attachments,
          signal: combinedSignal,
          requestCap: admission.requestCap,
          monthlyCap: admission.monthlyCap,
          runId,
          stagedProposals,
          usageState,
          checkMonthlyOverage: (costMicros) =>
            withBudgetLock('__store_budget__', () => {
              const liveSpent = currentMonthSpendMicros();
              const otherReserved = Math.max(0, inFlightBudgetReservedMicros - currentReservation);
              if (liveSpent + otherReserved + costMicros > admission.monthlyCap) {
                return true;
              }
              if (costMicros > currentReservation) {
                const delta = costMicros - currentReservation;
                inFlightBudgetReservedMicros += delta;
                currentReservation += delta;
              }
              return false;
            }),
          reserveNextRoundMonthly: (costMicros) =>
            withBudgetLock('__store_budget__', () => {
              if (costMicros < currentReservation) return true;
              const liveSpent = currentMonthSpendMicros();
              const remainingStore =
                admission.monthlyCap - liveSpent - inFlightBudgetReservedMicros;
              if (remainingStore <= 0) return false;
              const remainingRequestAllowance =
                admission.requestCap > 0
                  ? Math.max(0, admission.requestCap - costMicros)
                  : remainingStore;
              const extraReserve = Math.min(remainingStore, remainingRequestAllowance);
              if (extraReserve <= 0) return false;
              inFlightBudgetReservedMicros += extraReserve;
              currentReservation += extraReserve;
              return true;
            }),
        });
      } finally {
        await withBudgetLock('__store_budget__', () => {
          try {
            // Persist completed provider spend across all rounds before releasing the reservation.
            if (usageState.anyRoundCompleted) {
              recordAiUsage(
                actorId,
                admission.providerKind,
                usageState.lastModel,
                usageState.totalUsage,
              );
            }
          } finally {
            inFlightBudgetReservedMicros = Math.max(
              0,
              inFlightBudgetReservedMicros - currentReservation,
            );
          }
        });
      }

      let { finalText } = loopResult;
      const { exceededRequestCap, exceededMonthlyCap, hitRoundLimit, toolsUsed } = loopResult;
      const { lastModel, totalUsage } = usageState;

      if (combinedSignal.aborted) {
        throw new AiError(499, 'The AI request was cancelled');
      }
      if (exceededRequestCap) {
        throw new AiError(
          400,
          'The AI response exceeded the per-request budget and was not retained',
        );
      }
      if (exceededMonthlyCap) {
        throw new AiError(400, 'The monthly AI budget has been reached');
      }

      const proposalIds = stagedProposals.map((staged) => staged.id);
      if (!finalText.trim()) {
        if (proposalIds.length > 0) {
          finalText = 'I prepared a change proposal for your review.';
        } else if (hitRoundLimit) {
          finalText =
            'Reached the maximum number of tool steps for this request. Please refine your question and try again.';
        }
      }

      const { conversationId, assistantMessageId } = persistAiChatTurn({
        actorId,
        requestedConversationId,
        prompt,
        finalText,
        lastModel,
        stagedProposals,
        historyLimit: Number(setting('ai_history_limit', '30')) || 30,
      });

      let proposalId: string | null =
        proposalIds.length > 0 ? proposalIds[proposalIds.length - 1] : null;
      if (!proposalId && isDemoMode() && prompt.toLowerCase().includes('menu')) {
        try {
          proposalId = createDemoMenuProposal(actorId);
        } catch {
          proposalId = null;
        }
      }

      res.json({
        conversationId,
        assistantMessageId,
        message: finalText,
        model: lastModel,
        usage: totalUsage,
        sentPreview: { ...sentPreview, provider: admission.providerLabel, model: admission.model },
        ...(proposalId ? { proposalId } : {}),
        ...(proposalIds.length > 0 ? { proposalIds } : {}),
        ...(toolsUsed.length > 0 ? { toolsUsed } : {}),
      });
    } finally {
      res.off('close', onClose);
    }
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/history', requirePermission('ai.use'), (req, res) => {
  const rows = getDatabase()
    .prepare(
      'SELECT id,title,context_kind,created_at,updated_at FROM ai_conversations WHERE user_id=? ORDER BY updated_at DESC, rowid DESC LIMIT 100',
    )
    .all(userId(req));
  res.json({ conversations: rows });
});

router.get('/history/:id', requirePermission('ai.use'), (req, res) => {
  try {
    const actorId = userId(req);
    const id = String(req.params.id || '').trim();
    const conv = getDatabase()
      .prepare(
        'SELECT id,title,context_kind,created_at,updated_at FROM ai_conversations WHERE id=? AND user_id=?',
      )
      .get(id, actorId) as Record<string, string> | undefined;
    if (!conv) {
      throw new AiError(404, 'Conversation not found');
    }
    const messages = (
      getDatabase()
        .prepare(
          'SELECT id,role,content,model_id,created_at FROM ai_messages WHERE conversation_id=? ORDER BY created_at DESC, rowid DESC LIMIT 200',
        )
        .all(conv.id) as {
        id: string;
        role: string;
        content: string;
        model_id: string | null;
        created_at: string;
      }[]
    ).reverse();
    res.json({ conversation: conv, messages });
  } catch (err) {
    handleError(res, err);
  }
});

router.delete('/history', requirePermission('ai.use'), (req, res) => {
  const db = getDatabase();
  const actorId = userId(req);
  db.transaction(() => {
    db.prepare('DELETE FROM ai_conversations WHERE user_id=?').run(actorId);
    db.prepare(
      "DELETE FROM ai_proposals WHERE user_id=? AND status='pending' AND id NOT IN (SELECT proposal_id FROM ai_batches)",
    ).run(actorId);
  })();
  res.json({ ok: true });
});

router.get('/proposals', requirePermission('ai.use'), (req, res) => {
  try {
    res.json(listProposalsAndBatches(userId(req)));
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/proposals', requirePermission('ai.use'), (req, res) => {
  try {
    res.status(201).json({ proposalId: createProposal(userId(req), req.body || {}) });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/proposals/:id/apply', requirePermission('ai.use'), (req, res) => {
  try {
    let selectedIds: string[] | undefined;
    if (req.body?.selectedIds !== undefined) {
      if (!Array.isArray(req.body.selectedIds)) {
        throw new AiError(400, 'selectedIds must be an array');
      }
      selectedIds = req.body.selectedIds.map((entry: unknown) => {
        if (typeof entry !== 'string') throw new AiError(400, 'selectedIds must contain strings');
        return entry;
      });
    }
    res.json({
      batchId: applyProposal(userId(req), String(req.params.id), selectedIds),
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/proposals/:id/discard', requirePermission('ai.use'), (req, res) => {
  try {
    discardProposal(userId(req), String(req.params.id));
    res.json({ ok: true });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/batches/:id/undo', requirePermission('ai.use'), (req, res) => {
  try {
    undoBatch(userId(req), String(req.params.id));
    res.json({ ok: true });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/transcribe', requirePermission('ai.use'), limiter, async (req, res) => {
  try {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      throw new AiError(400, 'Invalid transcription payload');
    }
    if (typeof req.body.audioBase64 !== 'string') {
      throw new AiError(400, 'Audio payload is required');
    }
    if (
      req.body.language !== undefined &&
      (typeof req.body.language !== 'string' || req.body.language.length > 32)
    ) {
      throw new AiError(400, 'Invalid language');
    }
    const durationSeconds = Number(req.body.durationSeconds);
    if (
      !Number.isFinite(durationSeconds) ||
      durationSeconds <= 0 ||
      durationSeconds > AI_VOICE_MAX_SECONDS
    ) {
      throw new AiError(400, 'Voice recording exceeds the 60-second or 10 MB limit');
    }
    const audio = Buffer.from(req.body.audioBase64, 'base64');
    if (!audio.length || audio.length > 10 * 1024 * 1024) {
      throw new AiError(400, 'Voice recording exceeds the 60-second or 10 MB limit');
    }

    const clientAbort = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) clientAbort.abort();
    };
    res.on('close', onClose);

    try {
      const requestSignals: AbortSignal[] = [clientAbort.signal];
      const shutdownSignal = getHttpRequestSignal(req);
      if (shutdownSignal) requestSignals.push(shutdownSignal);
      const combinedSignal = AbortSignal.any(requestSignals);

      const actorId = userId(req);
      const admission = await withBudgetLock('__store_budget__', () => {
        if (combinedSignal.aborted) {
          throw new AiError(499, 'The AI request was cancelled');
        }
        if (!hasPermission(actorId, 'ai.use')) {
          throw new AiError(403, 'Insufficient permissions');
        }
        const liveProviderKind = resolveEffectiveProviderKind();
        assertNetworkAllowed(liveProviderKind);
        assertConsentGranted();
        const liveProvider = resolveProviderForRequest(liveProviderKind);
        const liveRequestCap = Math.max(0, Number(setting('ai_request_budget_micros', '0')) || 0);
        const liveMonthlyCap = Math.max(0, Number(setting('ai_monthly_budget_micros', '0')) || 0);
        const liveModel = setting('ai_transcription_model', 'default');
        const reserved = reserveMonthlyBudget(liveMonthlyCap, liveRequestCap);
        return {
          provider: liveProvider,
          model: liveModel,
          reserved,
        };
      });

      let transcript: string;
      try {
        transcript = await admission.provider.transcribe({
          audio,
          model: admission.model,
          language: typeof req.body.language === 'string' ? req.body.language : '',
        });
      } finally {
        await withBudgetLock('__store_budget__', () => {
          inFlightBudgetReservedMicros = Math.max(
            0,
            inFlightBudgetReservedMicros - admission.reserved,
          );
        });
      }
      if (!hasPermission(actorId, 'ai.use')) {
        throw new AiError(403, 'Insufficient permissions');
      }
      res.json({ transcript });
    } finally {
      res.off('close', onClose);
    }
  } catch (err) {
    handleError(res, err);
  }
});

export const aiRoutes = router;
