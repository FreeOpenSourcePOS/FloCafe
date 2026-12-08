import type { AiProposalChange } from '@shared/ai';

export type AiPanelMessage = {
  id?: string;
  clientId?: number;
  role: 'user' | 'assistant';
  content: string;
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
