import type { AiContextKind, AiPageDescriptor } from '@/store/ai-page-context';
import {
  createSseParser,
  decodeAiStreamFrame,
  normalizeStreamError,
  type AiStreamEvent,
} from './ai-sse';

export type AiStreamContext = {
  contextKind?: AiContextKind;
  /** Omitted when the user turned page context off for this message. */
  pageContext?: AiPageDescriptor;
};

export type AiStreamBody =
  | ({
      message: string;
      conversationId?: string;
      attachments?: { name: string; dataBase64: string }[];
    } & AiStreamContext)
  | ({ retryOf: string; conversationId?: string } & AiStreamContext);

/**
 * Runs one streamed chat turn. Resolves after the terminal event (`done` or `error`);
 * rejects with an AbortError when `signal` aborts. Transport failures arrive as an `error` event.
 */
export async function streamAiChat(
  body: AiStreamBody,
  signal: AbortSignal,
  onEvent: (event: AiStreamEvent) => void,
): Promise<void> {
  const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
  let response: Response;
  try {
    response = await fetch(`${window.location.origin}/api/ai/chat/stream`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    onEvent({
      type: 'error',
      error: normalizeStreamError({ code: 'network', retryable: true }, 0),
    });
    return;
  }

  const contentType = response.headers.get('content-type') || '';
  if (!response.ok || !contentType.includes('text/event-stream') || !response.body) {
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      /* not JSON */
    }
    const failure = normalizeStreamError(payload, response.status || 500);
    if (response.status === 401) failure.code = 'unauthorized';
    onEvent({ type: 'error', error: { ...failure, status: response.status || failure.status } });
    return;
  }

  let terminal = false;
  const parser = createSseParser((frame) => {
    const event = decodeAiStreamFrame(frame);
    if (!event) return;
    if (event.type === 'done' || event.type === 'error') terminal = true;
    onEvent(event);
  });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parser.push(decoder.decode(value, { stream: true }));
    }
    parser.push(decoder.decode());
    parser.end();
  } catch (error) {
    if (signal.aborted) throw error;
    if (!terminal) {
      onEvent({
        type: 'error',
        error: normalizeStreamError({ code: 'network', retryable: true }, 0),
      });
    }
    return;
  }
  if (!terminal) {
    onEvent({
      type: 'error',
      error: normalizeStreamError({ code: 'network', retryable: true }, 0),
    });
  }
}
