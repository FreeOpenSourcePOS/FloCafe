import http from 'node:http';
import https from 'node:https';
import type * as net from 'node:net';
import { StringDecoder } from 'node:string_decoder';
import { AI_RESPONSE_MAX_BYTES } from '../../shared/ai';
import { OutboundUrlError } from '../security/outbound-url';
import { AiCodedError, AiError } from './ai-error';
import {
  ProviderHttpError,
  parseRetryAfterMs,
  sanitizeProviderTransportError,
} from './ai-provider-errors';

/**
 * POST a JSON body and read the reply as server-sent events, calling `onChunk` for each JSON `data:`
 * payload. Same rules as `requestJson`: pinned lookup, no redirects, total size cap, abort handling.
 * A server that ignores `stream: true` and answers with plain JSON arrives as one `whole` chunk.
 */
export function requestSse(
  url: URL,
  body: unknown,
  headers: Record<string, string>,
  signal: AbortSignal,
  lookup: net.LookupFunction,
  resolveAbortError: () => AiError | null,
  onChunk: (chunk: Record<string, unknown>, whole: boolean) => void,
  maxBytes: number = AI_RESPONSE_MAX_BYTES,
  onActivity?: () => void,
): Promise<void> {
  const data = Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    let settled = false;
    let activeResponse: http.IncomingMessage | null = null;
    const finish = (err?: unknown) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve();
    };
    const onAbort = () => {
      finish(resolveAbortError() ?? new AiError(499, 'The AI request was cancelled'));
      activeResponse?.destroy();
      request.destroy();
    };
    const fail = (err: unknown) => {
      finish(err);
      activeResponse?.destroy();
      request.destroy();
    };
    const request = (url.protocol === 'https:' ? https : http).request(
      url,
      {
        method: 'POST',
        headers: {
          ...headers,
          Accept: 'text/event-stream',
          'Content-Type': 'application/json',
          'Content-Length': String(data.length),
        },
        signal,
        agent: false,
        lookup,
      },
      (response) => {
        activeResponse = response;
        const early = () =>
          resolveAbortError() ?? new AiError(502, 'AI provider closed the connection early');
        response.on('error', () => fail(early()));
        const statusCode = response.statusCode || 500;
        if (statusCode >= 300 && statusCode < 400) {
          fail(new AiError(502, 'AI provider redirects are not allowed'));
          return;
        }
        const isSse = /text\/event-stream/i.test(String(response.headers['content-type'] || ''));
        const decoder = new StringDecoder('utf8');
        let received = 0;
        let buffer = '';
        let done = false;
        const whole: Buffer[] = [];
        const handleEvent = (block: string) => {
          for (const rawLine of block.split('\n')) {
            const line = rawLine;
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (!payload) continue;
            if (payload === '[DONE]') {
              done = true;
              return;
            }
            let parsed: unknown;
            try {
              parsed = JSON.parse(payload);
            } catch {
              continue;
            }
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              onChunk(parsed as Record<string, unknown>, false);
            }
          }
        };
        response.on('data', (chunk: Buffer) => {
          onActivity?.();
          received += chunk.length;
          if (received > maxBytes) {
            fail(new AiError(502, 'AI response exceeded the size limit'));
            return;
          }
          if (statusCode >= 300 || !isSse) {
            whole.push(chunk);
            return;
          }
          buffer += decoder.write(chunk).replace(/\r/g, '');
          let split = buffer.indexOf('\n\n');
          while (split !== -1 && !done) {
            const block = buffer.slice(0, split);
            buffer = buffer.slice(split + 2);
            try {
              handleEvent(block);
            } catch (err) {
              fail(err);
              return;
            }
            split = buffer.indexOf('\n\n');
          }
        });
        response.on('end', () => {
          if (settled) return;
          if (!response.complete) {
            fail(early());
            return;
          }
          const text = Buffer.concat(whole).toString('utf8');
          if (statusCode >= 300) {
            finish(
              new ProviderHttpError(
                statusCode,
                text.slice(0, 4096),
                parseRetryAfterMs(response.headers['retry-after']),
              ),
            );
            return;
          }
          try {
            if (!isSse) {
              const parsed = JSON.parse(text) as unknown;
              if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                throw new AiError(502, 'AI provider returned invalid JSON');
              }
              onChunk(parsed as Record<string, unknown>, true);
            } else {
              const tail = buffer + decoder.end().replace(/\r/g, '');
              if (!done && tail.trim()) handleEvent(tail);
            }
            finish();
          } catch (err) {
            finish(
              err instanceof AiError ? err : new AiError(502, 'AI provider returned invalid JSON'),
            );
          }
        });
        response.on('close', () => {
          if (!settled && !response.complete) fail(early());
        });
      },
    );
    signal.addEventListener('abort', onAbort, { once: true });
    request.on('error', (err) => {
      if (signal.aborted) {
        finish(resolveAbortError() ?? new AiError(499, 'The AI request was cancelled'));
        return;
      }
      if (err instanceof AiError || err instanceof OutboundUrlError) {
        finish(err);
        return;
      }
      finish(
        new AiCodedError(502, 'provider_unreachable', sanitizeProviderTransportError(err), {
          retryable: true,
        }),
      );
    });
    if (signal.aborted) {
      onAbort();
      return;
    }
    request.end(data);
  });
}
