import type { AiConfirmationView } from '@shared/ai-confirmations';
import type { AiAnswerTrace } from '@shared/ai-trace';
import type { AiUiPatch, AiUiSpec } from '@shared/ai-ui';
import type { AiContextKind } from '@/store/ai-page-context';
/** Server-sent events parser and typed decoder for POST /api/ai/chat/stream. */

export type SseFrame = { event: string; data: string };

export type AiStreamErrorInfo = {
  code: string;
  message: string;
  retryable: boolean;
  status: number;
  provider?: string;
  details?: Record<string, string | number | boolean>;
};

/** A fallback model answered because the assigned one failed. */
export type AiFallbackNotice = { from: string; to: string; model: string; code: string };

export type AiSentPreview = {
  provider: string;
  model: string;
  message: string;
  attachments: { name: string; mimeType: string; bytes: number }[];
  /** The conversation kind and page context that were added to the request. */
  context?: { kind: AiContextKind; text: string | null };
};

export type AiStreamDone = {
  conversationId: string;
  assistantMessageId?: string;
  message: string;
  model?: string;
  sentPreview?: AiSentPreview;
  proposalId?: string;
  proposalIds?: string[];
  toolsUsed?: string[];
  /** The validated rich-answer spec, when the reply has one. */
  ui?: AiUiSpec;
  trace?: AiAnswerTrace;
  /** Cards for actions the assistant prepared; the person confirms or cancels them. */
  confirmations?: AiConfirmationView[];
  fallback?: AiFallbackNotice;
};

export type AiStreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'tool.start'; id: string; name: string }
  | { type: 'tool.result'; id: string; name: string; ok: boolean; error?: string }
  | { type: 'ui'; patch: AiUiPatch }
  | { type: 'confirmation.required'; confirmation: AiConfirmationView }
  | { type: 'usage'; inputTokens: number; outputTokens: number; costMicros: number; model: string }
  | { type: 'fallback'; notice: AiFallbackNotice }
  | { type: 'done'; done: AiStreamDone }
  | { type: 'error'; error: AiStreamErrorInfo };

/** Incremental parser: feed decoded text in any chunking; frames are emitted per blank line. */
export function createSseParser(onFrame: (frame: SseFrame) => void) {
  let buffer = '';
  let eventName = '';
  let dataLines: string[] = [];

  const dispatch = () => {
    if (dataLines.length > 0)
      onFrame({ event: eventName || 'message', data: dataLines.join('\n') });
    eventName = '';
    dataLines = [];
  };

  const handleLine = (line: string) => {
    if (line === '') return dispatch();
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') eventName = value;
    else if (field === 'data') dataLines.push(value);
  };

  return {
    push(chunk: string) {
      buffer += chunk;
      let match: RegExpExecArray | null;
      const lineEnd = /\r\n|\n|\r/;
      while ((match = lineEnd.exec(buffer))) {
        // A trailing lone CR may be the first half of CRLF; wait for more input.
        if (match[0] === '\r' && match.index === buffer.length - 1) break;
        const line = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        handleLine(line);
      }
    },
    end() {
      if (buffer) handleLine(buffer.replace(/\r$/, ''));
      buffer = '';
      dispatch();
    },
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const num = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

export function normalizeStreamError(value: unknown, fallbackStatus = 500): AiStreamErrorInfo {
  const record = isRecord(value) ? value : {};
  const message =
    typeof record.message === 'string'
      ? record.message
      : typeof record.error === 'string'
        ? record.error
        : '';
  return {
    code: typeof record.code === 'string' && record.code ? record.code : 'internal',
    message,
    retryable: record.retryable === true,
    status: typeof record.status === 'number' ? record.status : fallbackStatus,
    ...(typeof record.provider === 'string' ? { provider: record.provider } : {}),
    ...(isRecord(record.details)
      ? { details: record.details as Record<string, string | number | boolean> }
      : {}),
  };
}

/** Decode one frame into a typed event; unknown or malformed frames return null. */
export function decodeAiStreamFrame(frame: SseFrame): AiStreamEvent | null {
  let data: unknown;
  try {
    data = JSON.parse(frame.data);
  } catch {
    return null;
  }
  if (!isRecord(data)) return null;
  switch (frame.event) {
    case 'delta':
      return typeof data.text === 'string' ? { type: 'delta', text: data.text } : null;
    case 'tool.start':
      return typeof data.id === 'string' && typeof data.name === 'string'
        ? { type: 'tool.start', id: data.id, name: data.name }
        : null;
    case 'tool.result':
      return typeof data.id === 'string' && typeof data.name === 'string'
        ? {
            type: 'tool.result',
            id: data.id,
            name: data.name,
            ok: data.ok === true,
            ...(typeof data.error === 'string' ? { error: data.error } : {}),
          }
        : null;
    case 'ui':
      return (data.op === 'replace' || data.op === 'add') && typeof data.path === 'string'
        ? { type: 'ui', patch: data as unknown as AiUiPatch }
        : null;
    case 'confirmation.required':
      return typeof data.id === 'string' && typeof data.toolId === 'string'
        ? { type: 'confirmation.required', confirmation: data as unknown as AiConfirmationView }
        : null;
    case 'usage':
      return {
        type: 'usage',
        inputTokens: num(data.inputTokens),
        outputTokens: num(data.outputTokens),
        costMicros: num(data.costMicros),
        model: typeof data.model === 'string' ? data.model : '',
      };
    case 'fallback':
      return typeof data.from === 'string' && typeof data.to === 'string'
        ? { type: 'fallback', notice: data as unknown as AiFallbackNotice }
        : null;
    case 'done':
      return typeof data.message === 'string'
        ? { type: 'done', done: data as unknown as AiStreamDone }
        : null;
    case 'error':
      return { type: 'error', error: normalizeStreamError(data) };
    default:
      return null;
  }
}
