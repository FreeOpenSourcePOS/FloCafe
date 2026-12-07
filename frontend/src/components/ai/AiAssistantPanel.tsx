'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { Check, Mic, Paperclip, RotateCcw, Send, Square, Trash2, X } from 'lucide-react';
import { useLocale, useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import {
  AI_ATTACHMENT_MAX_BYTES,
  AI_ATTACHMENT_MAX_FILES,
  AI_ATTACHMENT_MAX_TOTAL_BYTES,
  AI_VOICE_MAX_SECONDS,
  type AiProposalChange,
} from '@shared/ai';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';
import { usePosSettingsStore } from '@/store/pos-settings';
import { startTour } from '@/lib/tour/engine';
import { tourForRoute, FULL_TOUR_ID } from '@/lib/tour/tours';
import {
  AI_MESSAGE_MAX_CHARS,
  applyStarterChipToDraft,
  expandSlashCommandInput,
  formatRecipeUserPrompt,
  getKnownPromptPrefixes,
  getPermittedRecipes,
  getRouteStarterChips,
  matchSlashRecipes,
  type AiRecipe,
  type AiStarterChip,
} from './recipes';
import { SlashRecipePopover } from './SlashRecipePopover';
import { RouteStarterChips } from './RouteStarterChips';
import { ProposalDiscernmentCue } from './ProposalDiscernmentCue';

type Message = { id?: string; clientId?: number; role: 'user' | 'assistant'; content: string };

type PendingProposal = {
  id: string;
  modelId: string;
  status: string;
  createdAt: string;
  changes: AiProposalChange[];
};

type UndoableBatch = {
  id: string;
  proposalId: string;
  modelId: string;
  createdAt: string;
  changes: AiProposalChange[];
};

function apiErrorMessage(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('response' in error)) return undefined;
  const response = (error as { response?: { data?: { error?: unknown } } }).response;
  return typeof response?.data?.error === 'string' ? response.data.error : undefined;
}

function isCanceledError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { code?: unknown; name?: unknown };
  return (
    record.code === 'ERR_CANCELED' ||
    record.name === 'CanceledError' ||
    record.name === 'AbortError'
  );
}

function createClientConversationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return `conv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function encodeFile(file: File): Promise<{ name: string; dataBase64: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error || new Error('Could not read file'));
    reader.onload = () =>
      resolve({ name: file.name, dataBase64: String(reader.result).split(',')[1] || '' });
    reader.readAsDataURL(file);
  });
}

function isImeComposing(event: {
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
}): boolean {
  return Boolean(
    event.isComposing ||
    event.nativeEvent?.isComposing ||
    event.keyCode === 229 ||
    event.nativeEvent?.keyCode === 229,
  );
}

function formatChangeTarget(change: AiProposalChange): string {
  if (change.entityType === 'product') {
    const label = change.entityName ? `${change.entityName} (${change.entityId})` : change.entityId;
    return `${label} · ${change.field}`;
  }
  return `${change.entityType}.${change.field}`;
}

export default function AiAssistantPanel() {
  const t = useTranslations('ai');
  const locale = useLocale();
  const tTour = useTranslations('tour');
  const pathname = usePathname();
  const tCommon = useTranslations('common');
  const tPos = useTranslations('pos');
  const tSettings = useTranslations('settings');

  const tenant = useAuthStore((state) => state.currentTenant);
  const billLanguagePolicy = usePosSettingsStore((state) => state.billLanguagePolicy);
  const allowed = tenantCan(tenant, 'ai.use');

  const [open, setOpen] = useState(false);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [fileWarning, setFileWarning] = useState<string | null>(null);
  const [lengthWarning, setLengthWarning] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [proposalBusy, setProposalBusy] = useState<string | null>(null);
  const [transcript, setTranscript] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [audioInputSupported, setAudioInputSupported] = useState(false);
  const [proposals, setProposals] = useState<PendingProposal[]>([]);
  const [batches, setBatches] = useState<UndoableBatch[]>([]);
  const [selectedByProposal, setSelectedByProposal] = useState<Record<string, string[]>>({});
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [activeSlashIndex, setActiveSlashIndex] = useState(0);

  const baseId = useId();
  const slashListboxId = `${baseId}-slash-listbox`;
  const slashOptionPrefix = `${baseId}-slash-option`;

  const promptContext = useMemo(
    () => ({ tenant, uiLocale: locale, billLanguagePolicy }),
    [tenant, locale, billLanguagePolicy],
  );
  const permittedRecipes = useMemo(() => getPermittedRecipes(tenant), [tenant]);
  const starterChips = useMemo(
    () => getRouteStarterChips(pathname, tenant, locale, billLanguagePolicy),
    [pathname, tenant, locale, billLanguagePolicy],
  );
  const knownPromptPrefixes = useMemo(() => getKnownPromptPrefixes(promptContext), [promptContext]);
  const matchedRecipes = useMemo(
    () =>
      matchSlashRecipes(
        permittedRecipes,
        message,
        (recipe) => `${t(recipe.titleKey)} ${t(recipe.descriptionKey)}`,
      ),
    [permittedRecipes, message, t],
  );
  const slashOpen = !slashDismissed && matchedRecipes.length > 0 && !busy && !clearing;
  const boundedSlashIndex =
    matchedRecipes.length > 0 ? Math.min(activeSlashIndex, matchedRecipes.length - 1) : 0;
  const activeSlashRecipe = slashOpen ? matchedRecipes[boundedSlashIndex] : undefined;

  const slashOpenRef = useRef(false);
  slashOpenRef.current = slashOpen;

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const sendAbortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);
  const pendingMessageIdRef = useRef<number | null>(null);
  const pendingConversationIdRef = useRef<string | null>(null);
  const lastServerMessageIdRef = useRef<string | null>(null);
  const reconcileTimerRef = useRef<number | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recordTimerRef = useRef<number | null>(null);
  const recordStartRef = useRef<number>(0);
  const recordStartingRef = useRef(false);
  const recordGenRef = useRef(0);
  const historyHydratedRef = useRef(false);

  const stopRecordingResources = useCallback((cancelTranscription: boolean) => {
    if (recordTimerRef.current !== null) {
      window.clearTimeout(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (cancelTranscription) {
      recordGenRef.current += 1;
    }
    const activeRecorder = recorderRef.current;
    recorderRef.current = null;
    if (activeRecorder && activeRecorder.state === 'recording') {
      try {
        activeRecorder.stop();
      } catch {
        /* ignore */
      }
    }
    const activeStream = streamRef.current;
    streamRef.current = null;
    if (activeStream) {
      activeStream.getTracks().forEach((track) => track.stop());
    }
    recordStartingRef.current = false;
    setRecording(false);
  }, []);

  const clearReconcileTimer = useCallback(() => {
    if (reconcileTimerRef.current !== null) {
      window.clearTimeout(reconcileTimerRef.current);
      reconcileTimerRef.current = null;
    }
  }, []);

  const reconcileCancelledTurn = useCallback(
    (targetConversationId: string, cancelSeq: number, lastKnownServerId: string | null) => {
      const attempt = async (retryRemaining: number) => {
        try {
          const detail = await api.get(`/ai/history/${encodeURIComponent(targetConversationId)}`);
          if (requestSeqRef.current !== cancelSeq) return;
          const loaded = Array.isArray(detail.data?.messages)
            ? (
                detail.data.messages as {
                  id?: unknown;
                  role: 'user' | 'assistant';
                  content: string;
                }[]
              ).map((m) => ({
                id: typeof m.id === 'string' && m.id ? m.id : undefined,
                role: m.role,
                content: m.content,
              }))
            : [];
          const latestId = loaded.at(-1)?.id ?? null;
          if (latestId !== null && latestId !== lastKnownServerId) {
            historyHydratedRef.current = true;
            lastServerMessageIdRef.current = latestId;
            setConversationId(targetConversationId);
            setMessages(loaded);
            return;
          }
        } catch {
          // 404 or transient error when the server has not committed the cancelled turn yet.
        }
        if (retryRemaining > 0 && requestSeqRef.current === cancelSeq) {
          clearReconcileTimer();
          reconcileTimerRef.current = window.setTimeout(() => {
            reconcileTimerRef.current = null;
            void attempt(retryRemaining - 1);
          }, 250);
        }
      };
      void attempt(1);
    },
    [clearReconcileTimer],
  );

  const cancelInFlightSend = useCallback(
    (reconcileInPlace = false) => {
      clearReconcileTimer();
      const cancelSeq = ++requestSeqRef.current;
      sendAbortRef.current?.abort();
      sendAbortRef.current = null;
      const pendingId = pendingMessageIdRef.current;
      const pendingConversationId = pendingConversationIdRef.current;
      pendingMessageIdRef.current = null;
      pendingConversationIdRef.current = null;
      if (pendingId !== null) {
        // Allow reopening (or immediate reconciliation) to recover if the server committed before abort.
        historyHydratedRef.current = false;
        setMessages((current) => current.filter((item) => item.clientId !== pendingId));
        if (reconcileInPlace && pendingConversationId) {
          reconcileCancelledTurn(pendingConversationId, cancelSeq, lastServerMessageIdRef.current);
        }
      }
      setBusy(false);
    },
    [clearReconcileTimer, reconcileCancelledTurn],
  );

  const refreshProposals = useCallback(async () => {
    try {
      const { data } = await api.get('/ai/proposals');
      const nextProposals = Array.isArray(data?.proposals)
        ? (data.proposals as PendingProposal[])
        : [];
      const nextBatches = Array.isArray(data?.batches) ? (data.batches as UndoableBatch[]) : [];
      setProposals(nextProposals);
      setBatches(nextBatches);
      setSelectedByProposal((prev) => {
        const next: Record<string, string[]> = {};
        for (const proposal of nextProposals) {
          const validIds = new Set(proposal.changes.map((c) => c.id));
          const existing = prev[proposal.id];
          next[proposal.id] = existing
            ? existing.filter((id) => validIds.has(id))
            : proposal.changes.map((c) => c.id);
        }
        return next;
      });
    } catch {
      /* ignore background refresh failure */
    }
  }, []);

  // Gate global shortcut & opener event on `allowed`.
  useEffect(() => {
    if (!allowed) return;
    const show = () => setOpen(true);
    window.addEventListener('flo:open-ai-assistant', show);
    const shortcut = (event: KeyboardEvent) => {
      if (isImeComposing(event)) return;
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'a') {
        event.preventDefault();
        setOpen((value) => !value);
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => {
      window.removeEventListener('flo:open-ai-assistant', show);
      window.removeEventListener('keydown', shortcut);
    };
  }, [allowed]);

  // Escape-to-close + initial focus on textarea when opened.
  useEffect(() => {
    if (!open || !allowed) return;
    textareaRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeComposing(event)) return;
      if (event.key === 'Escape') {
        if (event.defaultPrevented) return;
        event.preventDefault();
        if (slashOpenRef.current) {
          setSlashDismissed(true);
          return;
        }
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, allowed]);

  // Stop recording and abort in-flight request when closed, disallowed, or unmounted.
  useEffect(() => {
    if (!open || !allowed) {
      stopRecordingResources(true);
      cancelInFlightSend();
    }
    if (!allowed) {
      historyHydratedRef.current = false;
    }
  }, [open, allowed, stopRecordingResources, cancelInFlightSend]);

  useEffect(() => {
    return () => {
      stopRecordingResources(true);
      cancelInFlightSend();
    };
  }, [stopRecordingResources, cancelInFlightSend]);

  useEffect(() => {
    if (!open || !allowed) return;
    let cancelled = false;

    void api
      .get('/ai/status')
      .then(({ data }) => {
        if (!cancelled) {
          setAudioInputSupported(Boolean(data?.capabilities?.audioInput));
        }
      })
      .catch(() => {
        if (!cancelled) setAudioInputSupported(false);
      });

    void api
      .get('/ai/proposals')
      .then(({ data }) => {
        if (cancelled) return;
        const nextProposals = Array.isArray(data?.proposals)
          ? (data.proposals as PendingProposal[])
          : [];
        const nextBatches = Array.isArray(data?.batches) ? (data.batches as UndoableBatch[]) : [];
        setProposals(nextProposals);
        setBatches(nextBatches);
        setSelectedByProposal((prev) => {
          const next: Record<string, string[]> = {};
          for (const proposal of nextProposals) {
            const validIds = new Set(proposal.changes.map((c) => c.id));
            const existing = prev[proposal.id];
            next[proposal.id] = existing
              ? existing.filter((id) => validIds.has(id))
              : proposal.changes.map((c) => c.id);
          }
          return next;
        });
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [open, allowed]);

  useEffect(() => {
    if (!open || !allowed || historyHydratedRef.current) return;
    let cancelled = false;
    const hydrationSeq = requestSeqRef.current;

    void api
      .get('/ai/history')
      .then(async ({ data }) => {
        if (cancelled || requestSeqRef.current !== hydrationSeq) return;
        const latest = Array.isArray(data?.conversations) ? data.conversations[0] : null;
        if (!latest?.id) {
          historyHydratedRef.current = true;
          return;
        }
        const detail = await api.get(`/ai/history/${encodeURIComponent(String(latest.id))}`);
        if (cancelled || requestSeqRef.current !== hydrationSeq) return;
        historyHydratedRef.current = true;
        const loaded = Array.isArray(detail.data?.messages)
          ? (
              detail.data.messages as {
                id?: unknown;
                role: 'user' | 'assistant';
                content: string;
              }[]
            ).map((m) => ({
              id: typeof m.id === 'string' && m.id ? m.id : undefined,
              role: m.role,
              content: m.content,
            }))
          : [];
        if (loaded.length > 0) {
          lastServerMessageIdRef.current = loaded.at(-1)?.id ?? null;
          setConversationId(String(latest.id));
          setMessages(loaded);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [open, allowed]);

  if (!allowed) return null;

  const handleFileSelection = (selected: FileList | null) => {
    setFileWarning(null);
    const list = Array.from(selected || []);
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (list.length === 0) return;

    let warning: string | null = null;
    const valid: File[] = [];
    let totalBytes = 0;

    for (const file of list) {
      if (valid.length >= AI_ATTACHMENT_MAX_FILES) {
        warning = `At most ${AI_ATTACHMENT_MAX_FILES} attachments are allowed`;
        break;
      }
      if (file.size > AI_ATTACHMENT_MAX_BYTES) {
        warning = `${file.name} exceeds the 10 MB limit`;
        continue;
      }
      if (totalBytes + file.size > AI_ATTACHMENT_MAX_TOTAL_BYTES) {
        warning = 'Total attachment size exceeds the 25 MB limit';
        continue;
      }
      totalBytes += file.size;
      valid.push(file);
    }

    setFiles(valid);
    if (warning) setFileWarning(warning);
  };

  const removeFileAt = (index: number) => {
    setFileWarning(null);
    setFiles((current) => current.filter((_, i) => i !== index));
  };

  const cancelSend = () => {
    cancelInFlightSend(true);
  };

  const applyPromptToComposer = (promptText: string) => {
    setMessage(promptText);
    setLengthWarning(null);
    setSlashDismissed(false);
    setActiveSlashIndex(0);
    const textarea = textareaRef.current;
    if (textarea) {
      textarea.focus();
      if (typeof textarea.setSelectionRange === 'function') {
        const len = promptText.length;
        window.requestAnimationFrame?.(() => {
          textarea.setSelectionRange(len, len);
        });
      }
    }
  };

  const handleSelectRecipe = (recipe: AiRecipe) => {
    applyPromptToComposer(formatRecipeUserPrompt(recipe, undefined, promptContext));
  };

  const handleSelectStarterChip = (chip: AiStarterChip) => {
    applyPromptToComposer(applyStarterChipToDraft(chip.prompt, message, knownPromptPrefixes));
  };

  const send = async () => {
    const rawMessage = expandSlashCommandInput(message, permittedRecipes, promptContext);
    const content = (
      transcript.trim() ? `${transcript.trim()}${rawMessage ? `\n${rawMessage}` : ''}` : rawMessage
    ).trim();
    if (!content || busy || clearing) return;
    if (content.length > AI_MESSAGE_MAX_CHARS) {
      setLengthWarning(t('messageTooLong', { count: content.length, max: AI_MESSAGE_MAX_CHARS }));
      return;
    }
    setLengthWarning(null);
    clearReconcileTimer();
    historyHydratedRef.current = true;
    recordGenRef.current += 1;
    const seq = ++requestSeqRef.current;
    const controller = new AbortController();
    const targetConversationId = conversationId || createClientConversationId();
    sendAbortRef.current = controller;
    pendingMessageIdRef.current = seq;
    pendingConversationIdRef.current = targetConversationId;
    setBusy(true);
    setVoiceError(null);
    setMessages((current) => [...current, { clientId: seq, role: 'user', content }]);
    try {
      const attachments = await Promise.all(files.map(encodeFile));
      const { data } = await api.post(
        '/ai/chat',
        {
          message: content,
          attachments,
          conversationId: targetConversationId,
        },
        { signal: controller.signal },
      );
      if (seq !== requestSeqRef.current) return;
      if (pendingMessageIdRef.current === seq) {
        pendingMessageIdRef.current = null;
        pendingConversationIdRef.current = null;
      }
      if (typeof data?.conversationId === 'string' && data.conversationId) {
        setConversationId(data.conversationId);
      }
      const reply =
        typeof data?.message === 'string' && data.message.trim() ? data.message : t('failed');
      const assistantMessageId =
        typeof data?.assistantMessageId === 'string' && data.assistantMessageId
          ? data.assistantMessageId
          : undefined;
      if (assistantMessageId) {
        lastServerMessageIdRef.current = assistantMessageId;
      }
      setMessages((current) => [
        ...current,
        { id: assistantMessageId, role: 'assistant', content: reply },
      ]);
      setMessage('');
      setTranscript('');
      setFiles([]);
      setFileWarning(null);
      setLengthWarning(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      if (data?.proposalId) {
        await refreshProposals();
      }
    } catch (error: unknown) {
      if (seq !== requestSeqRef.current || isCanceledError(error)) return;
      if (pendingMessageIdRef.current === seq) {
        pendingMessageIdRef.current = null;
        pendingConversationIdRef.current = null;
      }
      setMessages((current) => [
        ...current,
        { role: 'assistant', content: apiErrorMessage(error) || t('failed') },
      ]);
    } finally {
      if (sendAbortRef.current === controller) {
        sendAbortRef.current = null;
      }
      if (seq === requestSeqRef.current) {
        pendingMessageIdRef.current = null;
        pendingConversationIdRef.current = null;
        setBusy(false);
      }
    }
  };

  const handleClearHistory = async () => {
    if (clearing) return;
    setClearing(true);
    historyHydratedRef.current = true;
    // Cancel and invalidate any in-flight chat or transcription request.
    stopRecordingResources(true);
    cancelInFlightSend();
    try {
      await api.delete('/ai/history');
      lastServerMessageIdRef.current = null;
      setConversationId(null);
      setMessages([]);
      setMessage('');
      setTranscript('');
      setVoiceError(null);
      setFiles([]);
      setFileWarning(null);
      setLengthWarning(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      await refreshProposals();
    } catch (error: unknown) {
      toast.error(apiErrorMessage(error) || tCommon('failedToDelete'));
    } finally {
      setClearing(false);
    }
  };

  const toggleProposalChange = (proposalId: string, changeId: string) => {
    setSelectedByProposal((prev) => {
      const current = prev[proposalId] || [];
      const next = current.includes(changeId)
        ? current.filter((id) => id !== changeId)
        : [...current, changeId];
      return { ...prev, [proposalId]: next };
    });
  };

  const handleApplyProposal = async (proposalId: string) => {
    const selectedIds = selectedByProposal[proposalId] || [];
    if (selectedIds.length === 0 || proposalBusy) return;
    setProposalBusy(proposalId);
    try {
      await api.post(`/ai/proposals/${encodeURIComponent(proposalId)}/apply`, { selectedIds });
      toast.success(tSettings('allSaved'));
      await refreshProposals();
    } catch (error: unknown) {
      toast.error(apiErrorMessage(error) || tCommon('saveFailed'));
    } finally {
      setProposalBusy(null);
    }
  };

  const handleDiscardProposal = async (proposalId: string) => {
    if (proposalBusy) return;
    setProposalBusy(proposalId);
    try {
      await api.post(`/ai/proposals/${encodeURIComponent(proposalId)}/discard`);
      await refreshProposals();
    } catch (error: unknown) {
      toast.error(apiErrorMessage(error) || tCommon('failedToDelete'));
    } finally {
      setProposalBusy(null);
    }
  };

  const handleUndoBatch = async (batchId: string) => {
    if (proposalBusy) return;
    setProposalBusy(batchId);
    try {
      await api.post(`/ai/batches/${encodeURIComponent(batchId)}/undo`);
      toast.success(tSettings('allSaved'));
      await refreshProposals();
    } catch (error: unknown) {
      toast.error(apiErrorMessage(error) || tCommon('saveFailed'));
    } finally {
      setProposalBusy(null);
    }
  };

  const record = async () => {
    if (!audioInputSupported) return;
    setVoiceError(null);
    if (recorderRef.current?.state === 'recording') {
      recorderRef.current.stop();
      return;
    }
    if (recordStartingRef.current) return;
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setVoiceError(t('transcriptionUnavailable'));
      return;
    }

    recordStartingRef.current = true;
    const gen = ++recordGenRef.current;
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (recordGenRef.current !== gen) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const chunks: Blob[] = [];
      const next = new MediaRecorder(stream);
      streamRef.current = stream;
      recorderRef.current = next;
      recordStartRef.current = Date.now();
      next.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };
      next.onstop = async () => {
        if (recordTimerRef.current !== null) {
          window.clearTimeout(recordTimerRef.current);
          recordTimerRef.current = null;
        }
        stream?.getTracks().forEach((track) => track.stop());
        if (streamRef.current === stream) streamRef.current = null;
        if (recorderRef.current === next) recorderRef.current = null;
        setRecording(false);
        if (recordGenRef.current !== gen) return;
        const elapsedSeconds = Math.max(
          1,
          Math.min(AI_VOICE_MAX_SECONDS, Math.round((Date.now() - recordStartRef.current) / 1000)),
        );
        try {
          const blob = new Blob(chunks, { type: next.mimeType || 'audio/webm' });
          const encoded = await encodeFile(new File([blob], 'voice.webm', { type: blob.type }));
          if (recordGenRef.current !== gen) return;
          const { data } = await api.post('/ai/transcribe', {
            audioBase64: encoded.dataBase64,
            durationSeconds: elapsedSeconds,
          });
          if (recordGenRef.current === gen && typeof data?.transcript === 'string') {
            setTranscript(data.transcript);
          }
        } catch (error: unknown) {
          if (recordGenRef.current === gen) {
            setVoiceError(apiErrorMessage(error) || t('transcriptionUnavailable'));
          }
        }
      };
      next.start();
      setRecording(true);
      recordTimerRef.current = window.setTimeout(() => {
        if (next.state === 'recording') next.stop();
      }, AI_VOICE_MAX_SECONDS * 1000);
    } catch (error: unknown) {
      stream?.getTracks().forEach((track) => track.stop());
      setRecording(false);
      if (recordGenRef.current === gen) {
        setVoiceError(error instanceof Error ? error.message : t('transcriptionUnavailable'));
      }
    } finally {
      recordStartingRef.current = false;
    }
  };

  return (
    <>
      {open && (
        <aside
          role="dialog"
          aria-modal="false"
          aria-label={t('assistantTitle')}
          className="fixed inset-y-0 end-0 z-50 flex w-full max-w-md flex-col border-s border-border bg-card shadow-2xl"
        >
          <header className="flex items-center justify-between border-b border-border p-4">
            <h2 className="font-semibold">{t('assistantTitle')}</h2>
            <Button
              type="button"
              variant="ghost"
              onClick={() => startTour(tourForRoute(pathname)?.id ?? FULL_TOUR_ID)}
              aria-label={tTour('showMeHow')}
            >
              {tTour('showMeHow')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => setOpen(false)}
              aria-label={t('close')}
            >
              <X />
            </Button>
          </header>

          <div className="flex-1 space-y-3 overflow-auto p-4" aria-live="polite">
            {messages.length === 0 && proposals.length === 0 && batches.length === 0 && (
              <div className="space-y-3">
                <p className="text-sm text-muted-foreground">{t('assistantHint')}</p>
                <RouteStarterChips
                  chips={starterChips}
                  disabled={busy || clearing}
                  onSelect={handleSelectStarterChip}
                />
              </div>
            )}

            {messages.map((item, index) => (
              <div
                key={index}
                className={`rounded-xl p-3 text-sm whitespace-pre-wrap ${item.role === 'user' ? 'ms-8 bg-brand text-white' : 'me-8 bg-muted'}`}
              >
                {item.content}
              </div>
            ))}

            {proposals.map((proposal) => {
              const selectedIds = selectedByProposal[proposal.id] || [];
              const isProposalBusy = proposalBusy === proposal.id;
              return (
                <section
                  key={proposal.id}
                  data-testid="ai-proposal-card"
                  className="space-y-2 rounded-xl border border-border bg-background p-3 text-xs"
                >
                  <div className="font-semibold">{proposal.modelId}</div>
                  <ul className="space-y-1.5">
                    {proposal.changes.map((change) => (
                      <li key={change.id} className="flex items-start gap-2">
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(change.id)}
                          onChange={() => toggleProposalChange(proposal.id, change.id)}
                          aria-label={formatChangeTarget(change)}
                        />
                        <div className="min-w-0 flex-1 break-words">
                          <span className="font-medium">{formatChangeTarget(change)}</span>
                          <div className="text-muted-foreground">
                            {String(change.before ?? '—')} → {String(change.after ?? '—')}
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                  <ProposalDiscernmentCue changes={proposal.changes} />
                  <div className="flex gap-2 pt-1">
                    <Button
                      type="button"
                      size="sm"
                      disabled={isProposalBusy || selectedIds.length === 0}
                      onClick={() => void handleApplyProposal(proposal.id)}
                    >
                      <Check size={14} className="me-1" />
                      {tPos('applyCharge')}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isProposalBusy}
                      onClick={() => void handleDiscardProposal(proposal.id)}
                    >
                      {tSettings('discard')}
                    </Button>
                  </div>
                </section>
              );
            })}

            {batches.map((batch) => (
              <div
                key={batch.id}
                data-testid="ai-batch-undo-card"
                className="flex items-center justify-between gap-2 rounded-xl border border-border bg-muted/40 p-2.5 text-xs"
              >
                <span className="truncate">{batch.changes.map(formatChangeTarget).join(', ')}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={proposalBusy === batch.id}
                  onClick={() => void handleUndoBatch(batch.id)}
                >
                  <RotateCcw size={13} className="me-1" />
                  {tCommon('restore')}
                </Button>
              </div>
            ))}
          </div>

          <div className="space-y-2 border-t border-border p-4">
            {files.length > 0 && (
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">
                  {t('attachments', { count: files.length })}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {files.map((file, index) => (
                    <span
                      key={`${file.name}-${index}`}
                      className="inline-flex max-w-full items-center gap-1 rounded-md border border-border bg-muted/60 px-2 py-0.5 text-xs"
                    >
                      <span className="truncate max-w-[180px]">{file.name}</span>
                      <button
                        type="button"
                        onClick={() => removeFileAt(index)}
                        aria-label={`${tCommon('remove')} ${file.name}`}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        <X size={12} />
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {fileWarning && (
              <p role="alert" className="text-xs text-destructive">
                {fileWarning}
              </p>
            )}

            {voiceError && (
              <p role="alert" className="text-xs text-destructive">
                {voiceError}
              </p>
            )}

            {lengthWarning && (
              <p role="alert" data-testid="ai-length-warning" className="text-xs text-destructive">
                {lengthWarning}
              </p>
            )}

            {transcript && (
              <textarea
                className="w-full rounded-lg border border-border bg-background p-2 text-sm"
                value={transcript}
                onChange={(event) => {
                  setTranscript(event.target.value);
                  setLengthWarning(null);
                }}
                aria-label={t('transcript')}
              />
            )}

            <div className="relative">
              {slashOpen && (
                <SlashRecipePopover
                  listboxId={slashListboxId}
                  optionIdPrefix={slashOptionPrefix}
                  recipes={matchedRecipes}
                  activeIndex={boundedSlashIndex}
                  onSelect={handleSelectRecipe}
                  onHover={setActiveSlashIndex}
                />
              )}
              <textarea
                ref={textareaRef}
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={slashOpen}
                aria-controls={slashOpen ? slashListboxId : undefined}
                aria-activedescendant={
                  activeSlashRecipe ? `${slashOptionPrefix}-${activeSlashRecipe.id}` : undefined
                }
                className="w-full rounded-lg border border-border bg-background p-2 text-sm"
                value={message}
                onChange={(event) => {
                  setMessage(event.target.value);
                  setLengthWarning(null);
                  setSlashDismissed(false);
                  setActiveSlashIndex(0);
                }}
                onKeyDown={(event) => {
                  if (isImeComposing(event)) return;
                  if (slashOpen) {
                    if (event.key === 'ArrowDown') {
                      event.preventDefault();
                      setActiveSlashIndex((index) => {
                        const current = Math.min(index, matchedRecipes.length - 1);
                        return (current + 1) % matchedRecipes.length;
                      });
                      return;
                    }
                    if (event.key === 'ArrowUp') {
                      event.preventDefault();
                      setActiveSlashIndex((index) => {
                        const current = Math.min(index, matchedRecipes.length - 1);
                        return (current - 1 + matchedRecipes.length) % matchedRecipes.length;
                      });
                      return;
                    }
                    if (
                      event.key === 'Tab' &&
                      event.shiftKey &&
                      !event.altKey &&
                      !event.metaKey &&
                      !event.ctrlKey
                    ) {
                      setSlashDismissed(true);
                      return;
                    }
                    if (
                      (event.key === 'Tab' &&
                        !event.shiftKey &&
                        !event.altKey &&
                        !event.metaKey &&
                        !event.ctrlKey) ||
                      (event.key === 'Enter' &&
                        !event.shiftKey &&
                        !event.altKey &&
                        !event.metaKey &&
                        !event.ctrlKey)
                    ) {
                      const chosen = matchedRecipes[boundedSlashIndex];
                      if (chosen) {
                        event.preventDefault();
                        handleSelectRecipe(chosen);
                        return;
                      }
                    }
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      setSlashDismissed(true);
                      return;
                    }
                  }
                  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                    event.preventDefault();
                    void send();
                  }
                }}
                placeholder={t('messagePlaceholder')}
                aria-label={t('messagePlaceholder')}
              />
            </div>

            <div className="flex items-center gap-2">
              <label
                className="inline-flex h-9 cursor-pointer items-center rounded-md border border-border px-3 hover:bg-accent"
                title={t('attachments', { count: files.length })}
              >
                <Paperclip size={16} aria-hidden="true" />
                <input
                  ref={fileInputRef}
                  className="sr-only"
                  type="file"
                  multiple
                  aria-label={t('attachments', { count: files.length })}
                  onChange={(event) => handleFileSelection(event.target.files)}
                />
              </label>

              {audioInputSupported && (
                <Button
                  type="button"
                  variant={recording ? 'destructive' : 'outline'}
                  size="icon"
                  onClick={() => void record()}
                  aria-label={t('voice')}
                  aria-pressed={recording}
                >
                  {recording ? <Square size={16} /> : <Mic size={16} />}
                </Button>
              )}

              {busy ? (
                <Button type="button" variant="outline" className="ms-auto" onClick={cancelSend}>
                  {tCommon('cancel')}
                </Button>
              ) : (
                <Button
                  type="button"
                  className="ms-auto"
                  disabled={clearing || (!message.trim() && !transcript.trim())}
                  onClick={() => void send()}
                >
                  <Send size={16} className="me-2" />
                  {t('send')}
                </Button>
              )}
            </div>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={clearing}
              onClick={() => void handleClearHistory()}
            >
              <Trash2 size={14} className="me-2" />
              {t('clearHistory')}
            </Button>
          </div>
        </aside>
      )}
    </>
  );
}
