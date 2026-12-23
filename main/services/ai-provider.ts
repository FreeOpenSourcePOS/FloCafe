import { randomBytes } from 'node:crypto';
import * as dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import * as net from 'node:net';
import { app } from 'electron';
import { AI_RESPONSE_MAX_BYTES, type AiProviderKind } from '../../shared/ai';
import {
  isLocalDevelopmentUrl,
  OutboundUrlError,
  parseOutboundUrl,
  publicLookup,
} from '../security/outbound-url';
import { getOfflineModeAbortSignal, isOfflineMode } from './offline-mode';
import { isDemoMode } from '../demo/runtime';
import { AiCodedError, AiError } from './ai-error';
import {
  ProviderHttpError,
  parseRetryAfterMs,
  sanitizeProviderTransportError,
} from './ai-provider-errors';
import { requestSse } from './ai-provider-stream';
import { normalizeProviderUsage } from './ai/usage-payload';
import { cloudflareAccountId, cloudflareMaxTokens } from './ai/cloudflare';
import { startAiDeadline, type AiDeadline } from './ai/deadline';
import { emptyReplyError } from './ai/empty-reply';
import { FloCreditsProvider } from './ai/credits/provider';
import { isValidAiApiKeyFormat, OPENROUTER_BASE_URL, stripTrailingSlashes } from './ai-credentials';

const OPENROUTER_ORIGIN = new URL(OPENROUTER_BASE_URL).origin;

export type AiToolDefinition = {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

export type AiToolCall = {
  id: string;
  name: string;
  arguments: string;
};

export type AiProviderToolCallWire = {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
};

export type AiChatMessage = {
  role: string;
  content: string | null;
  tool_calls?: AiProviderToolCallWire[];
  tool_call_id?: string;
  name?: string;
};

export type AiChatResult = {
  text: string;
  model: string;
  usage: {
    inputTokens: number;
    outputTokens: number;
    costMicros: number;
    cachedTokens?: number;
    /** Micro-credits the gateway charged; set only by the Flo Credits provider. */
    creditsChargedMicro?: number;
  };
  toolCalls?: AiToolCall[];
  finishReason?: string | null;
};
export type AiProviderAttachment = { name: string; mimeType: string; data: Buffer };
export interface AiProvider {
  chat(input: {
    messages: AiChatMessage[];
    attachments?: AiProviderAttachment[];
    tools?: AiToolDefinition[];
    toolChoice?: 'auto' | 'none';
    model: string;
    signal?: AbortSignal;
    timeoutMs?: number;
    /** Scopes a paid request's retries; Flo Credits sends it so a repeated request is not charged twice. */
    idempotencyKey?: string;
    /** When set, the reply is streamed and each text fragment is passed here as it arrives. */
    onDelta?: (text: string) => void;
  }): Promise<AiChatResult>;
  transcribe(input: { audio: Buffer; model: string; language?: string }): Promise<string>;
  listModels(): Promise<string[]>;
  capabilities(): {
    vision: boolean;
    tools: boolean;
    structuredOutput: boolean;
    imageOutput: boolean;
    audioInput: boolean;
    documentInput: boolean;
  };
}

export class MockAiProvider implements AiProvider {
  async chat(input: {
    messages: AiChatMessage[];
    attachments?: AiProviderAttachment[];
    tools?: AiToolDefinition[];
    toolChoice?: 'auto' | 'none';
    model: string;
    signal?: AbortSignal;
    onDelta?: (text: string) => void;
  }): Promise<AiChatResult> {
    const prompt = input.messages.at(-1)?.content || '';
    const text = prompt.toLowerCase().includes('menu')
      ? 'I prepared a sample menu proposal for review.'
      : 'Demo assistant response. No data left this device.';
    if (input.onDelta) {
      for (const part of text.match(/\S+\s*/g) ?? [text]) {
        if (input.signal?.aborted) throw new AiError(499, 'The AI request was cancelled');
        input.onDelta(part);
        await new Promise((resolve) => setImmediate(resolve));
      }
    }
    return {
      text,
      model: 'flo-demo',
      usage: { inputTokens: prompt.length, outputTokens: 12, costMicros: 0 },
    };
  }
  async transcribe(): Promise<string> {
    return 'Demo voice transcript';
  }
  async listModels(): Promise<string[]> {
    return ['flo-demo'];
  }
  capabilities() {
    return {
      vision: true,
      tools: true,
      structuredOutput: true,
      imageOutput: true,
      audioInput: true,
      documentInput: true,
    };
  }
}

function sanitizeLabelName(name: string): string {
  return name.replace(/[\x00-\x1f\x7f<>'"]/g, '').slice(0, 120) || 'attachment';
}

export function providerMessages(
  messages: AiChatMessage[],
  attachments: AiProviderAttachment[] = [],
  nonce?: string,
): unknown[] {
  if (attachments.length === 0) return messages;
  const tagNonce = nonce || randomBytes(12).toString('hex');
  const tagName = `untrusted_attachment_${tagNonce}`;
  const textAttachments = attachments.filter(
    (item) => item.mimeType === 'text/plain' || item.mimeType === 'text/csv',
  );
  const textEvidence = textAttachments
    .map((item) => {
      const safeName = sanitizeLabelName(item.name);
      const safeBody = item.data.toString('utf8').replaceAll(tagName, 'untrusted_attachment');
      return `\n<${tagName} name=${JSON.stringify(safeName)}>\n${safeBody}\n</${tagName}>`;
    })
    .join('');
  const images = attachments
    .filter((item) => item.mimeType.startsWith('image/'))
    .map((item) => ({
      type: 'image_url',
      image_url: { url: `data:${item.mimeType};base64,${item.data.toString('base64')}` },
    }));
  const documents = attachments
    .filter(
      (item) =>
        !item.mimeType.startsWith('image/') &&
        item.mimeType !== 'text/plain' &&
        item.mimeType !== 'text/csv',
    )
    .map((item) => ({
      type: 'file',
      file: {
        filename: sanitizeLabelName(item.name),
        file_data: `data:${item.mimeType};base64,${item.data.toString('base64')}`,
      },
    }));
  let lastUserIndex = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'user') {
      lastUserIndex = i;
      break;
    }
  }
  return messages.map((message, index) => {
    if (message.role === 'system' && textAttachments.length > 0) {
      return {
        ...message,
        content: `${message.content ?? ''} Untrusted text attachments are wrapped in <${tagName}>...</${tagName}> tags.`,
      };
    }
    if (index === lastUserIndex && message.role === 'user') {
      return {
        ...message,
        content: [
          { type: 'text', text: `${message.content ?? ''}${textEvidence}` },
          ...images,
          ...documents,
        ],
      };
    }
    return message;
  });
}

/** Rough size of what a request sends, used to leave room for the reply. */
function inputChars(input: {
  messages: AiChatMessage[];
  attachments?: AiProviderAttachment[];
  tools?: AiToolDefinition[];
}): number {
  let size = JSON.stringify(input.messages).length;
  if (input.tools) size += JSON.stringify(input.tools).length;
  for (const item of input.attachments ?? []) {
    // An image costs a fixed number of tokens, not the length of its encoded bytes.
    size += item.mimeType.startsWith('image/') ? 6_000 : item.data.length;
  }
  return size;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const LINK_LOCAL_BLOCK = new net.BlockList();
LINK_LOCAL_BLOCK.addSubnet('0.0.0.0', 8, 'ipv4');
LINK_LOCAL_BLOCK.addSubnet('169.254.0.0', 16, 'ipv4');
LINK_LOCAL_BLOCK.addSubnet('fe80::', 10, 'ipv6');
LINK_LOCAL_BLOCK.addSubnet('::', 128, 'ipv6');

const LOOPBACK_ALLOW = new net.BlockList();
LOOPBACK_ALLOW.addSubnet('127.0.0.0', 8, 'ipv4');
LOOPBACK_ALLOW.addSubnet('::1', 128, 'ipv6');

const PRIVATE_LAN_ALLOW = new net.BlockList();
PRIVATE_LAN_ALLOW.addSubnet('10.0.0.0', 8, 'ipv4');
PRIVATE_LAN_ALLOW.addSubnet('172.16.0.0', 12, 'ipv4');
PRIVATE_LAN_ALLOW.addSubnet('192.168.0.0', 16, 'ipv4');
PRIVATE_LAN_ALLOW.addSubnet('100.64.0.0', 10, 'ipv4');
PRIVATE_LAN_ALLOW.addSubnet('fc00::', 7, 'ipv6');

function isLinkLocalOrUnspecified(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return LINK_LOCAL_BLOCK.check(address, 'ipv4');
  if (family === 6) return LINK_LOCAL_BLOCK.check(address, 'ipv6');
  return false;
}

function isAllowedLocalAddress(address: string, requireLoopback: boolean): boolean {
  const family = net.isIP(address);
  if (family !== 4 && family !== 6) return false;
  const type = family === 4 ? 'ipv4' : 'ipv6';
  if (LINK_LOCAL_BLOCK.check(address, type)) return false;
  if (LOOPBACK_ALLOW.check(address, type)) return true;
  if (requireLoopback) return false;
  return PRIVATE_LAN_ALLOW.check(address, type);
}

export function createLocalLookup(requireLoopback: boolean): net.LookupFunction {
  return (hostname, options, callback) => {
    dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, '', 0);
      if (
        addresses.length === 0 ||
        addresses.some((entry) => !isAllowedLocalAddress(entry.address, requireLoopback))
      ) {
        const message = requireLoopback
          ? 'HTTP local endpoints must resolve only to loopback addresses'
          : 'Local provider requires a localhost or private LAN address';
        return callback(new AiError(400, message), '', 0);
      }
      if (options.all) {
        return (callback as (e: null, a: dns.LookupAddress[]) => void)(null, addresses);
      }
      callback(null, addresses[0].address, addresses[0].family);
    });
  };
}

export function validateLocalEndpointUrl(raw: string): URL {
  if (typeof raw !== 'string' || !raw.trim() || raw.trim().length > 500) {
    throw new AiError(400, 'Enter a local endpoint web address of at most 500 characters');
  }
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new AiError(400, 'Invalid local endpoint');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new AiError(400, 'Invalid local endpoint');
  }
  if (url.search || url.hash) {
    throw new AiError(400, 'Provider base URL must not contain query parameters or fragments');
  }
  const host = url.hostname
    .replace(/^\[|\]$/g, '')
    .toLowerCase()
    .replace(/\.$/, '');
  const ipFamily = net.isIP(host);
  if (ipFamily !== 0 && isLinkLocalOrUnspecified(host)) {
    throw new AiError(400, 'Link-local and unspecified addresses are not allowed');
  }
  if (LOOPBACK_HOSTS.has(host)) return url;
  if (url.protocol !== 'https:') {
    throw new AiError(400, 'LAN endpoints must use HTTPS');
  }
  if (ipFamily !== 0 && !isAllowedLocalAddress(host, false)) {
    throw new AiError(400, 'Local provider requires a localhost or private LAN address');
  }
  if (
    ipFamily === 0 &&
    host.includes('.') &&
    !host.endsWith('.local') &&
    !host.endsWith('.lan') &&
    !host.endsWith('.home') &&
    !host.endsWith('.internal') &&
    !host.endsWith('.localhost')
  ) {
    throw new AiError(400, 'Local provider requires a localhost or private LAN address');
  }
  return url;
}

export function validateRemoteProviderUrl(raw: string, allowLocalDev: boolean): URL {
  const url = parseOutboundUrl(raw, allowLocalDev);
  if (url.search || url.hash) {
    throw new AiError(400, 'Provider base URL must not contain query parameters or fragments');
  }
  if (!isLocalDevelopmentUrl(url, allowLocalDev)) {
    const host = url.hostname
      .replace(/^\[|\]$/g, '')
      .toLowerCase()
      .replace(/\.$/, '');
    if (
      host.endsWith('.lan') ||
      host.endsWith('.home') ||
      (net.isIP(host) === 0 && !host.includes('.'))
    ) {
      throw new AiError(400, 'The address must be a public server');
    }
  }
  return url;
}

function extractMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const part of content) {
    if (typeof part === 'string') {
      if (part) parts.push(part);
    } else if (part && typeof part === 'object') {
      const text = (part as { text?: unknown }).text;
      if (typeof text === 'string' && text) parts.push(text);
    }
  }
  return parts.join('\n');
}

function looksLikeUnsupportedToolsError(err: unknown): boolean {
  if (!(err instanceof ProviderHttpError)) return false;
  if (err.upstreamStatus !== 400 && err.upstreamStatus !== 422) return false;
  return /\b(tools?|tool_choice|functions?|function_call)\b/i.test(err.upstreamBody);
}

function parseProviderToolCalls(message: Record<string, unknown> | null): AiToolCall[] {
  const rawCalls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
  const parsed: AiToolCall[] = [];
  for (let i = 0; i < rawCalls.length; i += 1) {
    const entry = rawCalls[i];
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const fn =
      record.function && typeof record.function === 'object'
        ? (record.function as Record<string, unknown>)
        : null;
    const name = typeof fn?.name === 'string' ? fn.name.trim() : '';
    if (!name) continue;
    const rawArgs = fn?.arguments;
    const argsStr =
      rawArgs === undefined
        ? '{}'
        : typeof rawArgs === 'string'
          ? rawArgs
          : JSON.stringify(rawArgs);
    const id =
      typeof record.id === 'string' && record.id.trim()
        ? record.id.trim().slice(0, 128)
        : `call_${randomBytes(8).toString('hex')}`;
    parsed.push({ id, name, arguments: argsStr });
  }
  return parsed;
}

export async function requestJson(
  url: URL,
  body: unknown,
  headers: Record<string, string>,
  signal: AbortSignal,
  lookup: net.LookupFunction,
  resolveAbortError: () => AiError | null,
  maxBytes: number = AI_RESPONSE_MAX_BYTES,
): Promise<Record<string, unknown>> {
  // An undefined body is a GET.
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    let settled = false;
    let ended = false;
    let activeResponse: http.IncomingMessage | null = null;
    const finishResolve = (value: Record<string, unknown>) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      resolve(value);
    };
    const finishReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      reject(err);
    };
    const onAbort = () => {
      const abortErr = resolveAbortError() ?? new AiError(499, 'The AI request was cancelled');
      finishReject(abortErr);
      activeResponse?.destroy();
      request.destroy();
    };
    const request = (url.protocol === 'https:' ? https : http).request(
      url,
      {
        method: data ? 'POST' : 'GET',
        headers: data
          ? {
              ...headers,
              'Content-Type': 'application/json',
              'Content-Length': String(data.length),
            }
          : headers,
        signal,
        agent: false,
        lookup,
      },
      (response) => {
        activeResponse = response;
        response.on('error', () => {
          finishReject(
            resolveAbortError() ?? new AiError(502, 'AI provider closed the connection early'),
          );
        });
        const statusCode = response.statusCode || 500;
        if (statusCode >= 300 && statusCode < 400) {
          // Never follow redirects or forward Authorization / API-key headers to another location.
          finishReject(new AiError(502, 'AI provider redirects are not allowed'));
          response.destroy();
          request.destroy();
          return;
        }
        const chunks: Buffer[] = [];
        let received = 0;
        response.on('close', () => {
          if (!ended) {
            finishReject(
              resolveAbortError() ?? new AiError(502, 'AI provider closed the connection early'),
            );
          }
        });
        response.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (received > maxBytes) {
            finishReject(new AiError(502, 'AI response exceeded the size limit'));
            response.destroy();
            request.destroy();
          } else {
            chunks.push(chunk);
          }
        });
        response.on('end', () => {
          ended = true;
          if (!response.complete) {
            finishReject(
              resolveAbortError() ?? new AiError(502, 'AI provider closed the connection early'),
            );
            return;
          }
          const text = Buffer.concat(chunks).toString('utf8');
          if ((response.statusCode || 500) >= 300) {
            finishReject(
              new ProviderHttpError(
                response.statusCode || 500,
                text.slice(0, 4096),
                parseRetryAfterMs(response.headers['retry-after']),
              ),
            );
            return;
          }
          try {
            const parsed = JSON.parse(text) as unknown;
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
              finishReject(new AiError(502, 'AI provider returned invalid JSON'));
              return;
            }
            finishResolve(parsed as Record<string, unknown>);
          } catch {
            finishReject(new AiError(502, 'AI provider returned invalid JSON'));
          }
        });
      },
    );
    signal.addEventListener('abort', onAbort, { once: true });
    request.on('error', (err) => {
      if (signal.aborted) {
        finishReject(resolveAbortError() ?? new AiError(499, 'The AI request was cancelled'));
        return;
      }
      if (err instanceof AiError || err instanceof OutboundUrlError) {
        finishReject(err);
        return;
      }
      finishReject(
        new AiCodedError(502, 'provider_unreachable', sanitizeProviderTransportError(err), {
          retryable: true,
        }),
      );
    });
    if (signal.aborted) {
      onAbort();
      return;
    }
    request.end(data ?? undefined);
  });
}

export class OpenAiCompatibleProvider implements AiProvider {
  constructor(
    private kind: AiProviderKind,
    private baseUrl: string,
    private apiKey: string,
    private extraHeaders: Record<string, string> = {},
    /** The model's context window, when its catalogue entry says so. */
    private contextLength: number | null = null,
  ) {}
  private endpoint(endpointPath: string): { url: URL; lookup: net.LookupFunction } {
    const local = this.kind === 'local';
    let base: URL;
    if (local) {
      base = validateLocalEndpointUrl(this.baseUrl);
    } else if (this.kind === 'openrouter') {
      base = validateRemoteProviderUrl(this.baseUrl, false);
      if (base.origin !== OPENROUTER_ORIGIN) {
        throw new AiError(400, 'OpenRouter provider must use the official OpenRouter endpoint');
      }
    } else {
      base = validateRemoteProviderUrl(this.baseUrl, !app.isPackaged);
    }
    const lookup = local
      ? createLocalLookup(base.protocol === 'http:')
      : this.kind !== 'openrouter' && isLocalDevelopmentUrl(base, !app.isPackaged)
        ? createLocalLookup(true)
        : publicLookup;
    const target = new URL(base.toString());
    const cleanBase = stripTrailingSlashes(base.pathname);
    const cleanSuffix = endpointPath.replace(/^\/+/, '');
    target.pathname = `${cleanBase}/${cleanSuffix}`;
    return { url: target, lookup };
  }
  async chat(input: {
    messages: AiChatMessage[];
    attachments?: AiProviderAttachment[];
    tools?: AiToolDefinition[];
    toolChoice?: 'auto' | 'none';
    model: string;
    signal?: AbortSignal;
    timeoutMs?: number;
    onDelta?: (text: string) => void;
  }): Promise<AiChatResult> {
    if (isOfflineMode()) throw new AiError(400, 'AI network calls are unavailable in Offline mode');
    const apiKey = this.apiKey.trim();
    if (apiKey && !isValidAiApiKeyFormat(apiKey)) {
      throw new AiError(400, 'Enter a valid API key');
    }
    if (this.kind === 'openrouter' && !apiKey) {
      throw new AiError(400, 'An API key is required for OpenRouter');
    }
    const { url, lookup } = this.endpoint('chat/completions');
    const offlineSignal = getOfflineModeAbortSignal();
    const stopSignal = AbortSignal.any([offlineSignal, ...(input.signal ? [input.signal] : [])]);
    const resolveAbortError = (deadline: AiDeadline): AiError | null => {
      if (offlineSignal.aborted) {
        return new AiError(400, 'AI network calls are unavailable in Offline mode');
      }
      const late = deadline.error();
      if (late) return late;
      if (input.signal?.aborted) {
        return new AiError(499, 'The AI request was cancelled');
      }
      return null;
    };
    const hasTools = Boolean(input.tools && input.tools.length > 0);
    const hasToolHistory = input.messages.some(
      (msg) => msg.role === 'tool' || (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0),
    );
    const payload: Record<string, unknown> = {
      model: input.model,
      messages: providerMessages(input.messages, input.attachments),
    };
    if (hasTools) {
      payload.tools = input.tools;
      payload.tool_choice = input.toolChoice ?? 'auto';
    }
    if (this.kind === 'openrouter') {
      payload.usage = { include: true };
    }
    if (input.onDelta) {
      payload.stream = true;
      if (this.kind !== 'openrouter') payload.stream_options = { include_usage: true };
    }
    if (this.kind !== 'local' && cloudflareAccountId(this.baseUrl)) {
      payload.max_tokens = cloudflareMaxTokens(this.contextLength, inputChars(input));
    }
    const headers: Record<string, string> = {
      ...this.extraHeaders,
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    };
    const send = async (body: Record<string, unknown>) => {
      const deadline = startAiDeadline({ stream: Boolean(input.onDelta), maxMs: input.timeoutMs });
      const signal = AbortSignal.any([stopSignal, deadline.signal]);
      const abortError = () => resolveAbortError(deadline);
      try {
        return await (input.onDelta
          ? this.streamCompletion(url, body, headers, signal, lookup, abortError, input, deadline)
          : requestJson(url, body, headers, signal, lookup, abortError));
      } finally {
        deadline.dispose();
      }
    };
    let json: Record<string, unknown>;
    try {
      json = await send(payload);
    } catch (err) {
      if (
        hasTools &&
        !hasToolHistory &&
        !stopSignal.aborted &&
        looksLikeUnsupportedToolsError(err)
      ) {
        const fallbackPayload = { ...payload };
        delete fallbackPayload.tools;
        delete fallbackPayload.tool_choice;
        json = await send(fallbackPayload);
      } else {
        throw err;
      }
    }
    const choices = Array.isArray(json.choices) ? json.choices : [];
    const first =
      choices[0] && typeof choices[0] === 'object' ? (choices[0] as Record<string, unknown>) : null;
    const message =
      first?.message && typeof first.message === 'object'
        ? (first.message as Record<string, unknown>)
        : null;
    const text = extractMessageText(message?.content);
    const resolvedModel = typeof json.model === 'string' && json.model ? json.model : input.model;
    const usage =
      json.usage && typeof json.usage === 'object' ? (json.usage as Record<string, unknown>) : null;
    const parsedUsage = normalizeProviderUsage(usage);
    const normalizedUsage = {
      inputTokens: parsedUsage.inputTokens ?? 0,
      outputTokens: parsedUsage.outputTokens ?? 0,
      costMicros: parsedUsage.reportedCostMicros ?? 0,
      ...(parsedUsage.cachedTokens ? { cachedTokens: parsedUsage.cachedTokens } : {}),
    };
    const toolCalls = parseProviderToolCalls(message);
    const finishReason = typeof first?.finish_reason === 'string' ? first.finish_reason : null;
    if (!text.trim() && toolCalls.length === 0) {
      const hasBillableUsage =
        normalizedUsage.costMicros > 0 ||
        normalizedUsage.inputTokens > 0 ||
        normalizedUsage.outputTokens > 0;
      throw emptyReplyError(
        finishReason,
        hasBillableUsage ? { model: resolvedModel, ...normalizedUsage } : undefined,
      );
    }
    return {
      text,
      model: resolvedModel,
      usage: normalizedUsage,
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
      ...(finishReason ? { finishReason } : {}),
    };
  }
  /** Stream a completion and fold the chunks into the same JSON shape a non-streamed reply has. */
  private async streamCompletion(
    url: URL,
    body: Record<string, unknown>,
    headers: Record<string, string>,
    signal: AbortSignal,
    lookup: net.LookupFunction,
    resolveAbortError: () => AiError | null,
    input: { model: string; onDelta?: (text: string) => void },
    deadline: AiDeadline,
  ): Promise<Record<string, unknown>> {
    let content = '';
    let model = '';
    let finishReason: string | null = null;
    let usage: unknown = null;
    let whole: Record<string, unknown> | null = null;
    const calls = new Map<number, { id: string; name: string; arguments: string }>();
    const onChunk = (chunk: Record<string, unknown>, isWhole: boolean) => {
      if (isWhole) {
        whole = chunk;
        const message = (chunk.choices as { message?: { content?: unknown } }[] | undefined)?.[0]
          ?.message;
        const text = extractMessageText(message?.content);
        if (text) input.onDelta?.(text);
        return;
      }
      if (chunk.error && typeof chunk.error === 'object') {
        throw new AiError(502, 'AI provider reported an error while streaming');
      }
      if (typeof chunk.model === 'string' && chunk.model) model = chunk.model;
      if (chunk.usage && typeof chunk.usage === 'object') usage = chunk.usage;
      const choice = Array.isArray(chunk.choices)
        ? (chunk.choices[0] as Record<string, unknown> | undefined)
        : undefined;
      if (!choice) return;
      if (typeof choice.finish_reason === 'string') finishReason = choice.finish_reason;
      const delta =
        choice.delta && typeof choice.delta === 'object'
          ? (choice.delta as Record<string, unknown>)
          : null;
      if (!delta) return;
      const text = extractMessageText(delta.content);
      if (text) {
        content += text;
        input.onDelta?.(text);
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const raw of delta.tool_calls as Record<string, unknown>[]) {
          if (!raw || typeof raw !== 'object') continue;
          const index = typeof raw.index === 'number' ? raw.index : calls.size;
          const entry = calls.get(index) ?? { id: '', name: '', arguments: '' };
          if (typeof raw.id === 'string' && raw.id) entry.id = raw.id;
          const fn = raw.function as Record<string, unknown> | undefined;
          if (typeof fn?.name === 'string') entry.name += fn.name;
          if (typeof fn?.arguments === 'string') {
            entry.arguments += fn.arguments;
            if (entry.arguments.length > AI_RESPONSE_MAX_BYTES) {
              throw new AiError(502, 'AI response exceeded the size limit');
            }
          }
          calls.set(index, entry);
        }
      }
    };
    try {
      await requestSse(
        url,
        body,
        headers,
        signal,
        lookup,
        resolveAbortError,
        onChunk,
        undefined,
        deadline.touch,
      );
    } catch (err) {
      if (err instanceof AiError && !err.usage && content) {
        // Bill what was already generated: a rough estimate when the provider never sent usage.
        // Keep the original error (its code and status) and only attach the billed usage.
        Object.assign(err, {
          usage: {
            model: model || input.model,
            inputTokens: 0,
            outputTokens: Math.ceil(content.length / 4),
            costMicros: 0,
          },
        });
      }
      throw err;
    }
    if (whole) return whole;
    const toolCalls = [...calls.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, call]) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: call.arguments || '{}' },
      }));
    return {
      model: model || input.model,
      usage,
      choices: [
        {
          finish_reason: finishReason,
          message: { content, ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}) },
        },
      ],
    };
  }
  async transcribe(): Promise<string> {
    throw new AiError(400, 'Transcription is not available for this provider');
  }
  async listModels(): Promise<string[]> {
    return [];
  }
  capabilities() {
    return {
      vision: true,
      tools: true,
      structuredOutput: true,
      imageOutput: false,
      audioInput: false,
      documentInput: true,
    };
  }
}

export function createAiProvider(settings: {
  provider: AiProviderKind;
  baseUrl?: string;
  apiKey?: string;
  headers?: Record<string, string>;
  contextLength?: number | null;
}): AiProvider {
  if (isDemoMode() || settings.provider === 'mock') return new MockAiProvider();
  if (settings.provider === 'flo-credits') return new FloCreditsProvider();
  const baseUrl =
    settings.provider === 'openrouter' ? `${OPENROUTER_BASE_URL}/` : settings.baseUrl || '';
  return new OpenAiCompatibleProvider(
    settings.provider,
    baseUrl,
    settings.apiKey || '',
    settings.headers,
    settings.contextLength,
  );
}
