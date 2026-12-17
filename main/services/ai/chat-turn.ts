import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import type { AiProviderKind } from '../../../shared/ai';
import { getDatabase } from '../../db';
import { isDemoMode } from '../../demo/runtime';
import { getHttpRequestSignal } from '../../shutdown';
import { sanitizeAttachments } from '../ai-attachments';
import { countAiAttachments } from '../usage-counters';
import { extractDocumentText } from './document-text';
import { usageErrorCode } from './usage';
import { releaseTurnCredits, usageRowsFor } from './turn-usage';
import { boundHistory } from './history-budget';
import {
  createDemoMenuProposal,
  persistAiChatTurn,
  recordAiUsage,
  runAiChatToolLoop,
  type AiChatLoopEvents,
  type AiChatLoopResult,
  type AiChatUsageAccumulator,
} from '../ai-chat-loop';
import { AiError } from '../ai-error';
import type { AiFallbackNotice } from './resilient-chat';
import type { AiProviderAttachment } from '../ai-provider';
import type { PreparedAiProposal } from '../ai-proposals';
import { hasPermission } from '../authorization';
import {
  assertConsentGranted,
  assertNetworkAllowed,
  budgetState,
  currentMonthSpendMicros,
  DEFAULT_AI_SETTINGS,
  isConfigurableProvider,
  releaseBudgetReservation,
  reserveMonthlyBudget,
  resolveEffectiveProviderKind,
  resolveProviderForRequest,
  setting,
  usesSavedProviders,
  withBudgetLock,
} from './chat-support';
import type { AiAnswerTrace } from '../../../shared/ai-trace';
import type { AiUiSpec } from '../../../shared/ai-ui';
import { resolveStoreTimezone } from '../scheduled-orders';
import { buildAnswerTrace, findUnverifiedFigures } from './grounding';
import { DEMO_RICH_PROMPT, DEMO_RICH_REPLY, DEMO_TOOL_RESULT } from './ui-spec-demo';
import {
  extractUiFence,
  specPlainText,
  specToPatches,
  validateAiUiSpec,
  type AiUiToolResult,
} from './ui-spec';
import type { AiConfirmationView } from '../../../shared/ai-confirmations';
import { bindRunToConversation } from './confirmations/store';
import { confirmationHistoryNote, confirmationViews } from './confirmations/service';
import { acquireTurnSlot } from './tools/turn-limit';
import { assertAiProviderConsent, createAiChatProvider, resolveAiTurnTarget } from './chat-target';
import {
  buildContextSystemMessage,
  buildPageContextText,
  isAiContextKind,
  parseContextKind,
  parsePageContext,
  type AiContextKind,
  type AiPageContext,
} from './page-context';

const MAX_HISTORY_TURNS = 20;

const hasImageAttachment = (items: readonly AiProviderAttachment[]) =>
  items.some((item) => item.mimeType.startsWith('image/'));

export type ParsedChatRequest = {
  prompt: string;
  attachments: AiProviderAttachment[];
  previewOnly: boolean;
  requestedModel: string | null;
  requestedConversationId: string | null;
  sentPreview: {
    provider: string;
    model: string;
    message: string;
    attachments: { name: string; mimeType: string; bytes: number }[];
    /** Filled in when the turn runs: the kind and page context that went to the provider. */
    context?: { kind: AiContextKind; text: string | null };
  };
  /** What the renderer says the user is viewing; validated, never record data. */
  pageContext: AiPageContext | null;
  /** The conversation kind the user chose, if any. */
  contextKind: AiContextKind | null;
  /** Set for a retry: the user message and the reply it replaces. */
  retry: { assistantMessageId: string; userMessageId: string } | null;
};

function parseConversationId(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') throw new AiError(400, 'Invalid conversationId');
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 128) throw new AiError(400, 'Invalid conversationId');
  return trimmed;
}

/** Find the reply being retried and the user message before it; only the latest pair qualifies. */
function resolveRetry(actorId: string, retryOf: unknown, conversationId: string | null) {
  if (typeof retryOf !== 'string' || !retryOf.trim() || retryOf.length > 128) {
    throw new AiError(400, 'Invalid retryOf');
  }
  const db = getDatabase();
  const reply = db
    .prepare(
      `SELECT m.id, m.conversation_id FROM ai_messages m
       JOIN ai_conversations c ON c.id = m.conversation_id
       WHERE m.id = ? AND m.role = 'assistant' AND c.user_id = ?`,
    )
    .get(retryOf.trim(), actorId) as { id: string; conversation_id: string } | undefined;
  if (!reply) throw new AiError(404, 'That reply was not found');
  if (conversationId && conversationId !== reply.conversation_id) {
    throw new AiError(400, 'retryOf belongs to a different conversation');
  }
  const [latest, previous] = db
    .prepare(
      'SELECT id, role, content FROM ai_messages WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 2',
    )
    .all(reply.conversation_id) as { id: string; role: string; content: string }[];
  if (latest?.id !== reply.id || previous?.role !== 'user') {
    throw new AiError(409, 'Only the latest reply can be retried');
  }
  return {
    conversationId: reply.conversation_id,
    prompt: previous.content,
    retry: { assistantMessageId: reply.id, userMessageId: previous.id },
  };
}

export function parseChatRequest(
  body: unknown,
  actorId: string,
  options: { allowPreview: boolean; allowRetry: boolean },
): ParsedChatRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AiError(400, 'Invalid chat payload');
  }
  const input = body as Record<string, unknown>;
  const canManage = hasPermission(actorId, 'ai.manage');
  const retrying = options.allowRetry && input.retryOf !== undefined && input.retryOf !== null;
  let requestedConversationId = parseConversationId(input.conversationId);
  let prompt = '';
  let retry: ParsedChatRequest['retry'] = null;
  if (retrying) {
    const found = resolveRetry(actorId, input.retryOf, requestedConversationId);
    prompt = found.prompt;
    retry = found.retry;
    requestedConversationId = found.conversationId;
  } else {
    if (typeof input.message !== 'string') {
      throw new AiError(400, 'Enter a message of at most 20,000 characters');
    }
    prompt = input.message.trim();
  }
  if (!prompt || prompt.length > 20_000) {
    throw new AiError(400, 'Enter a message of at most 20,000 characters');
  }
  const attachments = sanitizeAttachments(input.attachments ?? []);
  const pageContext = parsePageContext(input.pageContext);
  const contextKind = parseContextKind(input.contextKind);
  const previewOnly = options.allowPreview && input.previewOnly === true;

  const configuredProvider = resolveEffectiveProviderKind();
  const previewProvider: AiProviderKind =
    previewOnly && canManage && isConfigurableProvider(input.provider)
      ? isDemoMode()
        ? 'mock'
        : input.provider
      : configuredProvider;
  const requestedModel =
    canManage && typeof input.model === 'string' && input.model.trim()
      ? input.model.trim().slice(0, 120)
      : null;
  const defaultModel =
    previewProvider === 'openrouter' ? DEFAULT_AI_SETTINGS.ai_chat_model : 'default';
  const model = requestedModel || setting('ai_chat_model', defaultModel).slice(0, 120);
  let previewTarget = { provider: previewProvider as string, model };
  if (previewOnly && usesSavedProviders()) {
    const target = resolveAiTurnTarget(hasImageAttachment(attachments));
    previewTarget = { provider: target.config.name, model: requestedModel || target.model };
  }
  if (requestedConversationId && !retry && !previewOnly) {
    const existing = getDatabase()
      .prepare('SELECT user_id FROM ai_conversations WHERE id = ?')
      .get(requestedConversationId) as { user_id: string } | undefined;
    if (existing && existing.user_id !== actorId) {
      throw new AiError(403, 'Conversation belongs to another user');
    }
  }
  return {
    prompt,
    attachments,
    previewOnly,
    requestedModel,
    requestedConversationId,
    retry,
    pageContext,
    contextKind,
    sentPreview: {
      ...previewTarget,
      message: prompt,
      attachments: attachments.map((item) => ({
        name: item.name,
        mimeType: item.mimeType,
        bytes: item.data.length,
      })),
    },
  };
}

/** Aborts when the client goes away or the app shuts down; call `dispose` when the reply is done. */
export function watchRequestAbort(
  req: Request,
  res: Response,
): { signal: AbortSignal; dispose: () => void } {
  const clientAbort = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) clientAbort.abort();
  };
  res.on('close', onClose);
  const signals: AbortSignal[] = [clientAbort.signal];
  const shutdownSignal = getHttpRequestSignal(req);
  if (shutdownSignal) signals.push(shutdownSignal);
  return { signal: AbortSignal.any(signals), dispose: () => res.off('close', onClose) };
}

export type AiChatTurnResult = {
  conversationId: string;
  assistantMessageId: string;
  message: string;
  model: string;
  usage: AiChatUsageAccumulator['totalUsage'];
  sentPreview: ParsedChatRequest['sentPreview'];
  proposalId?: string;
  proposalIds?: string[];
  toolsUsed?: { name: string; ok: boolean }[];
  /** The validated rich-answer spec, when the model produced a valid one. */
  ui?: AiUiSpec;
  /** Tools, dates and unverified figures of an analytical answer. */
  trace?: AiAnswerTrace;
  /** Confirmation cards prepared this turn; the person confirms or cancels them in the panel. */
  confirmations?: AiConfirmationView[];
  /** A fallback model answered because the assigned one failed. */
  fallback?: AiFallbackNotice;
  /** Older turns were condensed because the conversation outgrew the model. */
  summarised?: boolean;
};

/**
 * One chat turn: admission, consent, permissions, budget reservation, the tool loop, usage,
 * persistence and proposals. Both the JSON and the streaming route run exactly this.
 */
async function runAiChatTurnInner(input: {
  actorId: string;
  parsed: ParsedChatRequest;
  signal: AbortSignal;
  events?: AiChatLoopEvents;
}): Promise<AiChatTurnResult> {
  const { actorId, parsed, signal: combinedSignal, events } = input;
  const { prompt, requestedModel, requestedConversationId, sentPreview, retry, pageContext } =
    parsed;

  // Hold the lock ONLY for synchronous admission + budget reservation, never across network I/O.
  const admission = await withBudgetLock('__store_budget__', () => {
    if (combinedSignal.aborted) {
      throw new AiError(499, 'The AI request was cancelled');
    }
    if (!hasPermission(actorId, 'ai.use')) {
      throw new AiError(403, 'Insufficient permissions');
    }
    const hasImages = hasImageAttachment(parsed.attachments);
    const target = usesSavedProviders() ? resolveAiTurnTarget(hasImages) : null;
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
    const legacyModel =
      (hasImages && setting('ai_vision_model', '')) || setting('ai_chat_model', liveDefaultModel);
    const liveModel = requestedModel || target?.model || legacyModel.slice(0, 120);
    // A Flo Credits primary is held to the credits budget by the provider itself; an own-key
    // fallback that later runs takes its dollar hold first (`admitDollarEndpoint`).
    const reserved =
      target?.config.kind === 'flo-credits'
        ? 0
        : reserveMonthlyBudget(liveMonthlyCap, liveRequestCap);
    return {
      providerKind: liveProviderKind,
      hasImages,
      usageKind: target ? target.config.kind : liveProviderKind,
      providerLabel: target ? target.config.name : liveProviderKind,
      provider: liveProvider,
      model: liveModel,
      fallbacks: (target?.fallbacks ?? []).map((fallback) => ({
        label: fallback.config.name,
        model: fallback.model,
        kind: fallback.config.kind,
        provider: () => createAiChatProvider(fallback),
      })),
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
  let loopResult: AiChatLoopResult = {
    finalText: '',
    exceededRequestCap: false,
    exceededMonthlyCap: false,
    hitRoundLimit: false,
    toolsUsed: [] as { name: string; ok: boolean }[],
    toolResults: [] as AiUiToolResult[],
    confirmationIds: [] as string[],
  };
  let usageId: string | null = null;
  const startedAt = Date.now();
  let failureCode: string | null = null;
  const stagedProposals: PreparedAiProposal[] = [];
  const runId = randomUUID();
  let contextKind: AiContextKind = 'general';
  let pageText: string | null = null;
  let storedContextKind: string | undefined;

  try {
    // Documents are parsed only once admission, permission and the turn slot have passed.
    const attachments = await extractDocumentText(parsed.attachments);
    let priorMessages: { role: string; content: string }[] = [];
    if (requestedConversationId) {
      priorMessages = (
        getDatabase()
          .prepare(
            'SELECT role, content FROM ai_messages m JOIN ai_conversations c ON c.id = m.conversation_id WHERE m.conversation_id = ? AND c.user_id = ? ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?',
          )
          .all(requestedConversationId, actorId, MAX_HISTORY_TURNS + (retry ? 2 : 0)) as {
          role: string;
          content: string;
        }[]
      ).reverse();
      // The pair being retried is not history for its own re-run.
      if (retry) priorMessages = priorMessages.slice(0, -2);
      priorMessages = boundHistory(priorMessages);
    }
    storedContextKind = requestedConversationId
      ? (
          getDatabase()
            .prepare('SELECT context_kind FROM ai_conversations WHERE id = ? AND user_id = ?')
            .get(requestedConversationId, actorId) as { context_kind?: string } | undefined
        )?.context_kind
      : undefined;
    contextKind =
      parsed.contextKind ??
      (isAiContextKind(storedContextKind) ? storedContextKind : null) ??
      pageContext?.kind ??
      'general';
    pageText = pageContext
      ? buildPageContextText({ userId: actorId, modelId: 'page-context', runId }, pageContext)
      : null;
    const contextMessage = buildContextSystemMessage(contextKind, pageText);
    const historyNote = requestedConversationId
      ? confirmationHistoryNote(actorId, requestedConversationId)
      : null;
    const systemNote = [contextMessage, historyNote].filter(Boolean).join('\n');
    if (systemNote) priorMessages = [{ role: 'system', content: systemNote }, ...priorMessages];

    // Counted only here: a preview, a refused request or a retry is not a new message sent.
    if (!retry) countAiAttachments(attachments);
    loopResult = await runAiChatToolLoop({
      actorId,
      provider: admission.provider,
      providerKind: admission.providerKind,
      model: admission.model,
      providerLabel: admission.providerLabel,
      usageKind: admission.usageKind,
      admitDollarEndpoint: () =>
        withBudgetLock('__store_budget__', () => {
          if (admission.monthlyCap <= 0 || currentReservation > 0) return;
          currentReservation += reserveMonthlyBudget(admission.monthlyCap, admission.requestCap);
        }),
      fallbacks: admission.fallbacks,
      prompt,
      priorMessages,
      attachments,
      signal: combinedSignal,
      requestCap: admission.requestCap,
      monthlyCap: admission.monthlyCap,
      runId,
      contextKind,
      stagedProposals,
      usageState,
      events,
      checkMonthlyOverage: (costMicros) =>
        withBudgetLock('__store_budget__', () => {
          const liveSpent = currentMonthSpendMicros();
          const otherReserved = Math.max(
            0,
            budgetState.inFlightReservedMicros - currentReservation,
          );
          if (liveSpent + otherReserved + costMicros > admission.monthlyCap) {
            return true;
          }
          if (costMicros > currentReservation) {
            const delta = costMicros - currentReservation;
            budgetState.inFlightReservedMicros += delta;
            currentReservation += delta;
          }
          return false;
        }),
      reserveNextRoundMonthly: (costMicros) =>
        withBudgetLock('__store_budget__', () => {
          if (costMicros < currentReservation) return true;
          const liveSpent = currentMonthSpendMicros();
          const remainingStore =
            admission.monthlyCap - liveSpent - budgetState.inFlightReservedMicros;
          if (remainingStore <= 0) return false;
          const remainingRequestAllowance =
            admission.requestCap > 0
              ? Math.max(0, admission.requestCap - costMicros)
              : remainingStore;
          const extraReserve = Math.min(remainingStore, remainingRequestAllowance);
          if (extraReserve <= 0) return false;
          budgetState.inFlightReservedMicros += extraReserve;
          currentReservation += extraReserve;
          return true;
        }),
    });
  } catch (err) {
    // A person stopping a request is not a provider failure.
    const code = usageErrorCode(err);
    failureCode = code === 'cancelled' ? null : code;
    throw err;
  } finally {
    await withBudgetLock('__store_budget__', () => {
      try {
        // Persist spend across all rounds, and a provider failure, before releasing the reservation.
        if (usageState.anyRoundCompleted || failureCode) {
          const rows = usageRowsFor(usageState, admission.usageKind);
          rows.forEach((row, index) => {
            const last = index === rows.length - 1;
            usageId = recordAiUsage(actorId, row.kind, row.model, row.usage, {
              durationMs: Date.now() - startedAt,
              toolCallCount: last ? loopResult.toolsUsed.length : 0,
              capability: admission.hasImages ? 'vision' : 'chat',
              ...(usageState.fallbackFrom && last ? { fallbackFrom: usageState.fallbackFrom } : {}),
              ...(failureCode && last ? { status: 'error', errorCode: failureCode } : {}),
            });
          });
        }
      } finally {
        releaseTurnCredits(usageState);
        releaseBudgetReservation(currentReservation);
      }
    });
  }

  let { finalText } = loopResult;
  const { exceededRequestCap, exceededMonthlyCap, hitRoundLimit, toolsUsed } = loopResult;
  const { lastModel, totalUsage } = usageState;
  const toolResults = [...loopResult.toolResults];
  if (admission.providerKind === 'mock' && DEMO_RICH_PROMPT.test(prompt)) {
    finalText = DEMO_RICH_REPLY;
    toolResults.push(DEMO_TOOL_RESULT);
  }

  if (combinedSignal.aborted) {
    throw new AiError(499, 'The AI request was cancelled');
  }
  if (exceededRequestCap) {
    throw new AiError(400, 'The AI response exceeded the per-request budget and was not retained');
  }
  if (exceededMonthlyCap) {
    throw new AiError(400, 'The monthly AI budget has been reached');
  }

  // A rich answer is optional: any failure leaves the plain markdown reply as it is.
  const fence = extractUiFence(finalText);
  let ui: AiUiSpec | null = null;
  let uiStatus: 'valid' | 'unverified' | 'invalid' | null = fence.found ? 'invalid' : null;
  if (fence.found) {
    finalText = fence.text;
    let checked: ReturnType<typeof validateAiUiSpec> | null = null;
    try {
      checked = fence.json
        ? validateAiUiSpec(JSON.parse(fence.json), { mode: 'model', results: toolResults })
        : null;
    } catch {
      checked = null;
    }
    if (checked?.ok) {
      ui = checked.spec;
      uiStatus = checked.unverified > 0 ? 'unverified' : 'valid';
      if (!finalText.trim()) finalText = specPlainText(ui);
    }
  }

  // The grounding check only annotates: it never blocks or changes the reply.
  let trace: AiAnswerTrace | null = null;
  try {
    const grounding = findUnverifiedFigures(finalText, toolResults, prompt);
    trace = buildAnswerTrace(
      toolResults,
      grounding.unverified,
      resolveStoreTimezone(getDatabase()),
    );
    if (trace && grounding.unverified.length > 0) {
      console.warn(
        `[AI] Unverified figures in reply (run ${runId}): ${grounding.unverified.join(', ')}`,
      );
    }
  } catch (err) {
    console.error('[AI] Grounding check failed:', err instanceof Error ? err.message : err);
  }

  const confirmationIds = loopResult.confirmationIds;
  const proposalIds = stagedProposals.map((staged) => staged.id);
  if (!finalText.trim()) {
    if (confirmationIds.length > 0) {
      finalText = 'I prepared an action for you to confirm.';
    } else if (proposalIds.length > 0) {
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
    uiSpec: ui,
    trace,
    fallback: loopResult.fallback ?? null,
    ...(usageState.anyRoundCompleted ? { usage: totalUsage } : {}),
    ...(retry
      ? { replaceMessageIds: [retry.userMessageId, retry.assistantMessageId] as const }
      : {}),
  });

  bindRunToConversation(runId, conversationId, assistantMessageId, retry?.assistantMessageId);
  const confirmations = confirmationViews(actorId, confirmationIds);

  if (uiStatus && usageId) {
    getDatabase().prepare('UPDATE ai_usage SET ui_status = ? WHERE id = ?').run(uiStatus, usageId);
  }
  if (ui) for (const patch of specToPatches(ui)) events?.onUi?.(patch);

  if (
    conversationId &&
    contextKind !== storedContextKind &&
    (storedContextKind || contextKind !== 'general')
  ) {
    getDatabase()
      .prepare('UPDATE ai_conversations SET context_kind = ? WHERE id = ? AND user_id = ?')
      .run(contextKind, conversationId, actorId);
  }

  let proposalId: string | null =
    proposalIds.length > 0 ? proposalIds[proposalIds.length - 1] : null;
  if (!proposalId && isDemoMode() && prompt.toLowerCase().includes('menu')) {
    try {
      proposalId = createDemoMenuProposal(actorId);
    } catch {
      proposalId = null;
    }
  }

  return {
    conversationId,
    assistantMessageId,
    message: finalText,
    model: lastModel,
    usage: totalUsage,
    sentPreview: {
      ...sentPreview,
      provider: admission.providerLabel,
      model: admission.model,
      ...(pageText || contextKind !== 'general'
        ? { context: { kind: contextKind, text: pageText } }
        : {}),
    },
    ...(proposalId ? { proposalId } : {}),
    ...(proposalIds.length > 0 ? { proposalIds } : {}),
    ...(toolsUsed.length > 0 ? { toolsUsed } : {}),
    ...(ui ? { ui } : {}),
    ...(trace ? { trace } : {}),
    ...(confirmations.length > 0 ? { confirmations } : {}),
    ...(loopResult.fallback ? { fallback: loopResult.fallback } : {}),
    ...(loopResult.summarised ? { summarised: true } : {}),
  };
}

/** Limits each user to a few concurrent turns, then runs the turn. */
export async function runAiChatTurn(
  input: Parameters<typeof runAiChatTurnInner>[0],
): Promise<AiChatTurnResult> {
  const release = acquireTurnSlot(input.actorId);
  try {
    return await runAiChatTurnInner(input);
  } finally {
    release();
  }
}
