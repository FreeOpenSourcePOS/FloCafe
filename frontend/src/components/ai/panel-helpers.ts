import type { AiProposalChange } from '@shared/ai';
import type { AiAnswerTrace } from '@shared/ai-trace';
import type { AiUiSpec } from '@shared/ai-ui';
import type { AiFallbackNotice, AiSentPreview, AiStreamErrorInfo } from '@/lib/ai-sse';
import type { AiStreamContext } from '@/lib/ai-stream-client';
import { AI_CONTEXT_KINDS, type AiContextKind } from '@/store/ai-page-context';

export function asContextKind(value: unknown): AiContextKind | undefined {
  return (AI_CONTEXT_KINDS as readonly unknown[]).includes(value)
    ? (value as AiContextKind)
    : undefined;
}

export type AiToolChip = { id: string; name: string; status: 'running' | 'done' | 'failed' };

export type AiPanelMessage = {
  id?: string;
  clientId?: number;
  role: 'user' | 'assistant';
  content: string;
  tools?: AiToolChip[];
  /** Rich-answer spec: built up from `ui` patches while streaming, or loaded from history. */
  ui?: AiUiSpec;
  /** Tools, dates and unverified figures of an analytical answer. */
  trace?: AiAnswerTrace;
  streaming?: boolean;
  /** The user pressed Stop; the partial text is shown but was not saved. */
  stopped?: boolean;
  error?: AiStreamErrorInfo;
  /** Another model answered because the assigned one failed. */
  fallback?: AiFallbackNotice;
  /** costMicros is provider-reported (millionths of USD); 0 or absent means unknown. */
  usage?: { inputTokens: number; outputTokens: number; costMicros?: number };
  sentPreview?: AiSentPreview;
  /** How to run this turn again when it failed or was stopped. */
  resend?: { content?: string; retryOf?: string; files?: File[]; context?: AiStreamContext };
};

export type AiConversationSummary = {
  id: string;
  title: string;
  updated_at?: string;
  contextKind?: AiContextKind;
};

export type PendingProposal = {
  id: string;
  modelId: string;
  status: string;
  createdAt: string;
  changes: AiProposalChange[];
};

export type UndoableBatch = {
  id: string;
  proposalId: string;
  modelId: string;
  createdAt: string;
  changes: AiProposalChange[];
};

export function apiErrorMessage(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('response' in error)) return undefined;
  const response = (error as { response?: { data?: { error?: unknown } } }).response;
  return typeof response?.data?.error === 'string' ? response.data.error : undefined;
}

export function isCanceledError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { code?: unknown; name?: unknown };
  return (
    record.code === 'ERR_CANCELED' ||
    record.name === 'CanceledError' ||
    record.name === 'AbortError'
  );
}

export function createClientConversationId(): string {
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

export function encodeFile(file: File): Promise<{ name: string; dataBase64: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error || new Error('Could not read file'));
    reader.onload = () =>
      resolve({ name: file.name, dataBase64: String(reader.result).split(',')[1] || '' });
    reader.readAsDataURL(file);
  });
}

export function isImeComposing(event: {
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

export function formatChangeTarget(change: AiProposalChange): string {
  if (change.entityType === 'product') {
    const label = change.entityName ? `${change.entityName} (${change.entityId})` : change.entityId;
    return `${label} · ${change.field}`;
  }
  return `${change.entityType}.${change.field}`;
}

/** Conversations whose title contains the query, ignoring case and surrounding spaces. */
export function filterConversationsByTitle<T extends { title: string }>(
  conversations: readonly T[],
  query: string,
): T[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [...conversations];
  return conversations.filter((c) => c.title.toLocaleLowerCase().includes(needle));
}

/** USD amount for a provider-reported cost, or null when the cost is unknown (never invented). */
export function costUsdFromMicros(costMicros: number | undefined): number | null {
  return typeof costMicros === 'number' && Number.isFinite(costMicros) && costMicros > 0
    ? costMicros / 1_000_000
    : null;
}

/** Usage shown under a saved reply; missing token counts stay unknown rather than zero. */
export function usageFromHistory(raw: unknown): AiPanelMessage['usage'] {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
  const usage = {
    inputTokens: n(r.inputTokens),
    outputTokens: n(r.outputTokens),
    costMicros: n(r.costMicros),
  };
  return usage.inputTokens || usage.outputTokens ? usage : undefined;
}
