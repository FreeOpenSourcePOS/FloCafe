'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import type { AiConfirmationView } from '@shared/ai-confirmations';
import type { AiAnswerTrace } from '@shared/ai-trace';
import type { AiUiSpec } from '@shared/ai-ui';
import api from '@/lib/api';
import { streamAiChat, type AiStreamBody, type AiStreamContext } from '@/lib/ai-stream-client';
import type { AiFallbackNotice, AiStreamEvent } from '@/lib/ai-sse';
import { applyUiPatch } from '@/lib/ai-ui-spec';
import {
  apiErrorMessage,
  asContextKind,
  createClientConversationId,
  encodeFile,
  isCanceledError,
  usageFromHistory,
  type AiConversationSummary,
  type AiPanelMessage,
} from './panel-helpers';

type RunRequest = {
  content?: string;
  files?: File[];
  retryOf?: string;
  context?: AiStreamContext;
};

type Options = {
  /** Called when a turn finished and may have created proposals or changed the conversation list. */
  onTurnDone: (info: { hasProposals: boolean; confirmations: AiConfirmationView[] }) => void;
  /** An action was prepared mid-turn; its card is shown but cannot be confirmed until the reply ends. */
  onConfirmation: (view: AiConfirmationView) => void;
  failedText: string;
  saveFailedText: string;
};

function loadMessages(data: unknown): AiPanelMessage[] {
  const raw = (data as { messages?: unknown } | null)?.messages;
  if (!Array.isArray(raw)) return [];
  return raw.map(
    (m: {
      id?: unknown;
      role: 'user' | 'assistant';
      content: string;
      ui?: AiUiSpec;
      trace?: AiAnswerTrace;
      fallback?: AiFallbackNotice;
      usage?: unknown;
    }) => ({
      id: typeof m.id === 'string' && m.id ? m.id : undefined,
      role: m.role,
      content: m.content,
      ...(m.role === 'assistant' && m.ui && typeof m.ui.root === 'string' ? { ui: m.ui } : {}),
      ...(m.role === 'assistant' && Array.isArray(m.trace?.calls) ? { trace: m.trace } : {}),
      ...(m.role === 'assistant' && typeof m.fallback?.model === 'string'
        ? { fallback: m.fallback }
        : {}),
      ...(m.role === 'assistant' && usageFromHistory(m.usage)
        ? { usage: usageFromHistory(m.usage) }
        : {}),
    }),
  );
}

export function useAiChat({ onTurnDone, onConfirmation, failedText, saveFailedText }: Options) {
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AiPanelMessage[]>([]);
  const [conversations, setConversations] = useState<AiConversationSummary[]>([]);
  const [busy, setBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);
  const keyRef = useRef(0);
  const hydratedRef = useRef(false);
  const conversationRef = useRef<string | null>(null);
  useEffect(() => {
    conversationRef.current = conversationId;
  }, [conversationId]);

  const refreshConversations = useCallback(async () => {
    try {
      const { data } = await api.get('/ai/history');
      const list = Array.isArray(data?.conversations) ? data.conversations : [];
      setConversations(
        list
          .filter((c: { id?: unknown }) => typeof c?.id === 'string')
          .map(
            (c: { id: string; title?: unknown; updated_at?: string; context_kind?: unknown }) => ({
              id: c.id,
              title: typeof c.title === 'string' ? c.title : '',
              updated_at: c.updated_at,
              contextKind: asContextKind(c.context_kind),
            }),
          ),
      );
      return list as { id?: unknown }[];
    } catch {
      return [];
    }
  }, []);

  /** Abort any in-flight turn and ignore whatever it still delivers. */
  const invalidate = useCallback(() => {
    seqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setBusy(false);
    setMessages((list) =>
      list.some((m) => m.streaming)
        ? list.map((m) => (m.streaming ? { ...m, streaming: false, stopped: true } : m))
        : list,
    );
  }, []);

  const run = useCallback(
    async (request: RunRequest): Promise<boolean> => {
      if (abortRef.current) return false;
      hydratedRef.current = true;
      const seq = ++seqRef.current;
      const controller = new AbortController();
      abortRef.current = controller;
      const botKey = ++keyRef.current;
      const target = conversationRef.current || createClientConversationId();
      const resend = {
        content: request.content,
        retryOf: request.retryOf,
        files: request.files,
        context: request.context,
      };
      const patchBot = (patch: (m: AiPanelMessage) => AiPanelMessage) =>
        setMessages((list) => list.map((m) => (m.clientId === botKey ? patch(m) : m)));
      const live = () => seqRef.current === seq;

      setBusy(true);
      setMessages((list) => {
        const base = request.retryOf ? list.filter((m) => m.id !== request.retryOf) : list;
        const user: AiPanelMessage[] = request.content
          ? [{ clientId: ++keyRef.current, role: 'user', content: request.content }]
          : [];
        return [
          ...base,
          ...user,
          { clientId: botKey, role: 'assistant', content: '', streaming: true, tools: [], resend },
        ];
      });

      let pending = '';
      let frame: number | null = null;
      const flush = () => {
        if (frame !== null) cancelAnimationFrame(frame);
        frame = null;
        const text = pending;
        pending = '';
        if (text && live()) patchBot((m) => ({ ...m, content: m.content + text }));
      };

      let ok = false;
      const onEvent = (event: AiStreamEvent) => {
        if (!live()) return;
        switch (event.type) {
          case 'delta':
            pending += event.text;
            if (frame === null) frame = requestAnimationFrame(flush);
            break;
          case 'tool.start':
            patchBot((m) => ({
              ...m,
              tools: [...(m.tools ?? []), { id: event.id, name: event.name, status: 'running' }],
            }));
            break;
          case 'tool.result':
            patchBot((m) => ({
              ...m,
              tools: (m.tools ?? []).map((tool) =>
                tool.id === event.id ? { ...tool, status: event.ok ? 'done' : 'failed' } : tool,
              ),
            }));
            break;
          case 'ui':
            patchBot((m) => ({ ...m, ui: applyUiPatch(m.ui, event.patch) }));
            break;
          case 'confirmation.required':
            onConfirmation(event.confirmation);
            break;
          case 'fallback':
            patchBot((m) => ({ ...m, fallback: event.notice }));
            break;
          case 'usage':
            patchBot((m) => ({
              ...m,
              usage: {
                inputTokens: event.inputTokens,
                outputTokens: event.outputTokens,
                costMicros: event.costMicros,
              },
            }));
            break;
          case 'done': {
            flush();
            ok = true;
            const { done } = event;
            setConversationId(done.conversationId || target);
            patchBot((m) => ({
              ...m,
              id: done.assistantMessageId,
              content: done.message.trim() ? done.message : failedText,
              streaming: false,
              ui: done.ui ?? undefined,
              trace: done.trace ?? undefined,
              sentPreview: done.sentPreview,
              resend: undefined,
            }));
            onTurnDone({
              hasProposals: Boolean(done.proposalId || done.proposalIds?.length),
              confirmations: done.confirmations ?? [],
            });
            break;
          }
          case 'error':
            pending = '';
            if (frame !== null) cancelAnimationFrame(frame);
            frame = null;
            patchBot((m) => ({ ...m, content: '', streaming: false, error: event.error }));
            break;
        }
      };

      try {
        const body: AiStreamBody = request.retryOf
          ? {
              retryOf: request.retryOf,
              conversationId: conversationRef.current ?? undefined,
              ...request.context,
            }
          : {
              ...request.context,
              message: request.content ?? '',
              conversationId: target,
              attachments: await Promise.all((request.files ?? []).map(encodeFile)),
            };
        await streamAiChat(body, controller.signal, onEvent);
      } catch (error: unknown) {
        if (live()) {
          flush();
          if (isCanceledError(error) || controller.signal.aborted) {
            patchBot((m) => ({ ...m, streaming: false, stopped: true }));
          } else {
            patchBot((m) => ({
              ...m,
              content: '',
              streaming: false,
              error: { code: 'internal', message: '', retryable: true, status: 0 },
            }));
          }
        }
      } finally {
        if (live()) {
          flush();
          abortRef.current = null;
          setBusy(false);
        }
      }
      return ok;
    },
    [failedText, onTurnDone, onConfirmation],
  );

  const send = useCallback(
    (content: string, files: File[], context?: AiStreamContext) => run({ content, files, context }),
    [run],
  );
  const retry = useCallback(
    (assistantId: string, context?: AiStreamContext) => run({ retryOf: assistantId, context }),
    [run],
  );

  /** Run a failed or stopped turn again from the information stored on its message. */
  const tryAgain = useCallback(
    (clientId: number) => {
      const failed = messages.find((m) => m.clientId === clientId);
      const resend = failed?.resend;
      if (!failed || !resend) return;
      setMessages((list) => {
        const at = list.findIndex((m) => m.clientId === clientId);
        if (at === -1) return list;
        // A content resend re-adds its own user bubble, so drop the old one.
        const dropUser = resend.content !== undefined && list[at - 1]?.role === 'user';
        return list.filter((_, i) => i !== at && !(dropUser && i === at - 1));
      });
      void run(resend);
    },
    [messages, run],
  );

  const stop = useCallback(() => abortRef.current?.abort(), []);

  const reset = useCallback(() => {
    invalidate();
    hydratedRef.current = true;
    setConversationId(null);
    setMessages([]);
  }, [invalidate]);

  const openConversation = useCallback(
    async (id: string): Promise<boolean> => {
      invalidate();
      hydratedRef.current = true;
      try {
        const detail = await api.get(`/ai/history/${encodeURIComponent(id)}`);
        setConversationId(id);
        setMessages(loadMessages(detail.data));
        return true;
      } catch (error: unknown) {
        toast.error(apiErrorMessage(error) || failedText);
        return false;
      }
    },
    [failedText, invalidate],
  );

  /** Load the latest conversation once per panel session. */
  const hydrate = useCallback(async () => {
    if (hydratedRef.current) return;
    const seq = seqRef.current;
    const list = await refreshConversations();
    const latest = list[0]?.id;
    if (typeof latest !== 'string' || hydratedRef.current || seqRef.current !== seq) {
      if (list.length === 0 && seqRef.current === seq) hydratedRef.current = true;
      return;
    }
    try {
      const detail = await api.get(`/ai/history/${encodeURIComponent(latest)}`);
      if (hydratedRef.current || seqRef.current !== seq) return;
      hydratedRef.current = true;
      const loaded = loadMessages(detail.data);
      if (loaded.length > 0) {
        setConversationId(latest);
        setMessages(loaded);
      }
    } catch {
      /* the next open tries again */
    }
  }, [refreshConversations]);

  const markUnhydrated = useCallback(() => {
    hydratedRef.current = false;
  }, []);

  const renameConversation = useCallback(
    async (id: string, title: string) => {
      try {
        await api.patch(`/ai/history/${encodeURIComponent(id)}`, { title });
        setConversations((list) => list.map((c) => (c.id === id ? { ...c, title } : c)));
        return true;
      } catch (error: unknown) {
        toast.error(apiErrorMessage(error) || saveFailedText);
        return false;
      }
    },
    [saveFailedText],
  );

  const deleteConversation = useCallback(
    async (id: string) => {
      try {
        await api.delete(`/ai/history/${encodeURIComponent(id)}`);
      } catch (error: unknown) {
        toast.error(apiErrorMessage(error) || saveFailedText);
        return false;
      }
      setConversations((list) => list.filter((c) => c.id !== id));
      if (conversationRef.current === id) reset();
      return true;
    },
    [reset, saveFailedText],
  );

  return {
    conversationId,
    messages,
    conversations,
    busy,
    send,
    retry,
    tryAgain,
    stop,
    reset,
    invalidate,
    hydrate,
    markUnhydrated,
    refreshConversations,
    openConversation,
    renameConversation,
    deleteConversation,
  };
}
