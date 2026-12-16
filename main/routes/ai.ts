import { randomUUID } from 'node:crypto';
import { app } from 'electron';
import { Router, type Request, type Response } from 'express';
import expressRateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { getDatabase, now } from '../db';
import { hasPermission, requirePermission } from '../services/authorization';
import {
  AI_CREDENTIAL_ID_SETTING_KEY,
  maskAiKeyLastFour,
  normalizeAiBaseUrl,
  removeAiCredentialOrThrow,
  restoreAiCredentialBytes,
  saveAiCredential,
  snapshotAiCredentialBytes,
  validateAiApiKey,
} from '../services/ai-credentials';
import {
  createAiProvider,
  validateLocalEndpointUrl,
  validateRemoteProviderUrl,
} from '../services/ai-provider';
import { listPermittedAiTools } from '../services/ai-tools';
import {
  aiToolRegistry,
  applyProposal,
  createProposal,
  discardProposal,
  listProposalsAndBatches,
  undoBatch,
} from '../services/ai-proposals';
import { isDemoMode } from '../demo/runtime';
import { isOfflineMode } from '../services/offline-mode';
import { respondAiError } from '../services/ai/errors';
import { getHttpRequestSignal } from '../shutdown';
import { recordAudit } from '../services/audit-log';
import { aiProviderRoutes } from './ai-providers';
import { aiUsageRoutes } from './ai-usage';
import { aiCreditsRoutes } from './ai-credits';
import { aiDailySummaryRoutes } from './ai-daily-summary';
import { aiConversationRoutes } from './ai-conversations';
import { aiStreamRoutes } from './ai-stream';
import { aiConfirmationRoutes } from './ai-confirmations';
import { aiImageRoutes } from './ai-images';
import {
  assertConsentGranted,
  assertNetworkAllowed,
  DEFAULT_AI_SETTINGS,
  isConfigurableProvider,
  readBoundAiCredential,
  releaseBudgetReservation,
  reserveMonthlyBudget,
  resolveConfiguredProvider,
  resolveEffectiveProviderKind,
  resolveProviderForRequest,
  setting,
  usesSavedProviders,
  withBudgetLock,
} from '../services/ai/chat-support';
import { parseChatRequest, runAiChatTurn, watchRequestAbort } from '../services/ai/chat-turn';
import { resolveAiChatTarget } from '../services/ai/chat-target';
import { savedCreditsVoiceTarget, transcribeWithCredits } from '../services/ai/credits/voice';
import { AiError } from '../services/ai-error';
import { AI_VOICE_MAX_SECONDS } from '../../shared/ai';
import { parseStoredTrace } from '../services/ai/grounding';
import { parseStoredUiSpec } from '../services/ai/ui-spec';

const router = Router();
router.use(aiProviderRoutes);
router.use(aiUsageRoutes);
router.use('/credits', aiCreditsRoutes);
router.use(aiDailySummaryRoutes);
router.use(aiConversationRoutes);
router.use(aiStreamRoutes);
router.use(aiConfirmationRoutes);
router.use('/images', aiImageRoutes);

const SETTING_KEYS = Object.keys(DEFAULT_AI_SETTINGS) as (keyof typeof DEFAULT_AI_SETTINGS)[];

function parseStoredFallback(raw: string | null): Record<string, string> | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const { from, to, model, code } = value;
    return [from, to, model, code].every((v) => typeof v === 'string')
      ? ({ from, to, model, code } as Record<string, string>)
      : null;
  } catch {
    return null;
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
  respondAiError(res, err);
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
    ai_monthly_credits_budget_micro: setting('ai_monthly_credits_budget_micro', '0'),
    ai_history_limit: setting('ai_history_limit', '30'),
    ai_consent: setting('ai_consent', 'false') === 'true' ? 'true' : 'false',
    ai_features: setting('ai_features', ''),
  };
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
      if (body.ai_monthly_credits_budget_micro !== undefined) {
        nextSettings.ai_monthly_credits_budget_micro = parseNonNegativeIntSetting(
          body.ai_monthly_credits_budget_micro,
          'Monthly credits budget',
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
    const actorId = userId(req);
    const parsed = parseChatRequest(req.body, actorId, { allowPreview: true, allowRetry: false });
    if (parsed.previewOnly) {
      return res.json({ preview: parsed.sentPreview });
    }
    const abort = watchRequestAbort(req, res);
    try {
      res.json(await runAiChatTurn({ actorId, parsed, signal: abort.signal }));
    } finally {
      abort.dispose();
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
          'SELECT id,role,content,model_id,created_at,ui_spec,trace,fallback,input_tokens,output_tokens,cost_micros FROM ai_messages WHERE conversation_id=? ORDER BY created_at DESC, rowid DESC LIMIT 200',
        )
        .all(conv.id) as {
        id: string;
        role: string;
        content: string;
        model_id: string | null;
        created_at: string;
        ui_spec: string | null;
        trace: string | null;
        fallback: string | null;
        input_tokens: number | null;
        output_tokens: number | null;
        cost_micros: number | null;
      }[]
    )
      .reverse()
      .map(
        ({
          ui_spec: uiSpec,
          trace: storedTrace,
          fallback: storedFallback,
          input_tokens: inTok,
          output_tokens: outTok,
          cost_micros: cost,
          ...message
        }) => {
          if (message.role !== 'assistant') return message;
          const ui = parseStoredUiSpec(uiSpec);
          const trace = parseStoredTrace(storedTrace);
          const fallback = parseStoredFallback(storedFallback);
          const usage =
            inTok === null && outTok === null
              ? null
              : { inputTokens: inTok ?? 0, outputTokens: outTok ?? 0, costMicros: cost ?? 0 };
          return {
            ...message,
            ...(ui ? { ui } : {}),
            ...(trace ? { trace } : {}),
            ...(fallback ? { fallback } : {}),
            ...(usage ? { usage } : {}),
          };
        },
      );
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
      const creditsVoice = isDemoMode() ? null : savedCreditsVoiceTarget();
      if (creditsVoice) {
        if (!hasPermission(actorId, 'ai.use')) throw new AiError(403, 'Insufficient permissions');
        const transcript = await transcribeWithCredits({
          actorId,
          target: creditsVoice,
          audio,
          durationSeconds,
          language: typeof req.body.language === 'string' ? req.body.language : '',
        });
        if (!hasPermission(actorId, 'ai.use')) throw new AiError(403, 'Insufficient permissions');
        res.json({ transcript });
        return;
      }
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
        await withBudgetLock('__store_budget__', () =>
          releaseBudgetReservation(admission.reserved),
        );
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
