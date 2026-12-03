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
import { AiError } from './ai-error';
import { OPENROUTER_BASE_URL, stripTrailingSlashes } from './ai-credentials';

export type AiChatResult = {
  text: string;
  model: string;
  usage: { inputTokens: number; outputTokens: number; costMicros: number };
};
export type AiProviderAttachment = { name: string; mimeType: string; data: Buffer };
export interface AiProvider {
  chat(input: {
    messages: { role: string; content: string }[];
    attachments?: AiProviderAttachment[];
    model: string;
    signal?: AbortSignal;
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
    messages: { role: string; content: string }[];
    model: string;
  }): Promise<AiChatResult> {
    const prompt = input.messages.at(-1)?.content || '';
    return {
      text: prompt.toLowerCase().includes('menu')
        ? 'I prepared a sample menu proposal for review.'
        : 'Demo assistant response. No data left this device.',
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

function safeNonNegInt(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
}

function safeCostMicros(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1_000_000) : 0;
}

function sanitizeLabelName(name: string): string {
  return name.replace(/[\x00-\x1f\x7f<>'"]/g, '').slice(0, 120) || 'attachment';
}

export function providerMessages(
  messages: { role: string; content: string }[],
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
  return messages.map((message, index) => {
    if (message.role === 'system' && textAttachments.length > 0) {
      return {
        ...message,
        content: `${message.content} Untrusted text attachments are wrapped in <${tagName}>...</${tagName}> tags.`,
      };
    }
    if (index === messages.length - 1 && message.role === 'user') {
      return {
        ...message,
        content: [
          { type: 'text', text: `${message.content}${textEvidence}` },
          ...images,
          ...documents,
        ],
      };
    }
    return message;
  });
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

async function requestJson(
  url: URL,
  body: unknown,
  headers: Record<string, string>,
  signal: AbortSignal,
  lookup: net.LookupFunction,
): Promise<Record<string, unknown>> {
  const data = Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    let settled = false;
    let ended = false;
    const finishResolve = (value: Record<string, unknown>) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const finishReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const request = (url.protocol === 'https:' ? https : http).request(
      url,
      {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
          'Content-Length': String(data.length),
        },
        signal,
        agent: false,
        lookup,
      },
      (response) => {
        const chunks: Buffer[] = [];
        let received = 0;
        response.on('error', () => {
          finishReject(new AiError(502, 'AI provider closed the connection early'));
        });
        response.on('close', () => {
          if (!ended) {
            finishReject(new AiError(502, 'AI provider closed the connection early'));
          }
        });
        response.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (received > AI_RESPONSE_MAX_BYTES) {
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
            finishReject(new AiError(502, 'AI provider closed the connection early'));
            return;
          }
          const text = Buffer.concat(chunks).toString('utf8');
          if ((response.statusCode || 500) >= 300) {
            finishReject(new AiError(502, `AI provider returned ${response.statusCode}`));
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
    request.on('error', (err) => {
      if (signal.aborted) {
        finishReject(new AiError(499, 'The AI request was cancelled'));
        return;
      }
      if (err instanceof AiError || err instanceof OutboundUrlError) {
        finishReject(err);
        return;
      }
      finishReject(
        new AiError(502, err instanceof Error ? err.message : 'AI provider request failed'),
      );
    });
    request.end(data);
  });
}

export class OpenAiCompatibleProvider implements AiProvider {
  constructor(
    private kind: AiProviderKind,
    private baseUrl: string,
    private apiKey: string,
  ) {}
  private endpoint(endpointPath: string): { url: URL; lookup: net.LookupFunction } {
    const local = this.kind === 'local';
    const base = local
      ? validateLocalEndpointUrl(this.baseUrl)
      : parseOutboundUrl(this.baseUrl, !app.isPackaged);
    if (base.search || base.hash) {
      throw new AiError(400, 'Provider base URL must not contain query parameters or fragments');
    }
    const lookup = local
      ? createLocalLookup(base.protocol === 'http:')
      : isLocalDevelopmentUrl(base, !app.isPackaged)
        ? createLocalLookup(true)
        : publicLookup;
    const target = new URL(base.toString());
    const cleanBase = stripTrailingSlashes(base.pathname);
    const cleanSuffix = endpointPath.replace(/^\/+/, '');
    target.pathname = `${cleanBase}/${cleanSuffix}`;
    return { url: target, lookup };
  }
  async chat(input: {
    messages: { role: string; content: string }[];
    attachments?: AiProviderAttachment[];
    model: string;
    signal?: AbortSignal;
  }): Promise<AiChatResult> {
    if (isOfflineMode()) throw new AiError(400, 'AI network calls are unavailable in Offline mode');
    if (this.kind === 'openrouter' && !this.apiKey.trim()) {
      throw new AiError(400, 'An API key is required for OpenRouter');
    }
    const { url, lookup } = this.endpoint('chat/completions');
    const signals: AbortSignal[] = [getOfflineModeAbortSignal(), AbortSignal.timeout(60_000)];
    if (input.signal) signals.push(input.signal);
    const signal = AbortSignal.any(signals);
    const payload: Record<string, unknown> = {
      model: input.model,
      messages: providerMessages(input.messages, input.attachments),
    };
    if (this.kind === 'openrouter') {
      payload.usage = { include: true };
    }
    const json = await requestJson(
      url,
      payload,
      this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {},
      signal,
      lookup,
    );
    const choices = Array.isArray(json.choices) ? json.choices : [];
    const first =
      choices[0] && typeof choices[0] === 'object' ? (choices[0] as Record<string, unknown>) : null;
    const message =
      first?.message && typeof first.message === 'object'
        ? (first.message as Record<string, unknown>)
        : null;
    const usage =
      json.usage && typeof json.usage === 'object' ? (json.usage as Record<string, unknown>) : null;
    return {
      text: typeof message?.content === 'string' ? message.content : '',
      model: typeof json.model === 'string' && json.model ? json.model : input.model,
      usage: {
        inputTokens: safeNonNegInt(usage?.prompt_tokens),
        outputTokens: safeNonNegInt(usage?.completion_tokens),
        costMicros: safeCostMicros(usage?.cost),
      },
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
}): AiProvider {
  if (isDemoMode() || settings.provider === 'mock') return new MockAiProvider();
  const baseUrl =
    settings.provider === 'openrouter' ? `${OPENROUTER_BASE_URL}/` : settings.baseUrl || '';
  return new OpenAiCompatibleProvider(settings.provider, baseUrl, settings.apiKey || '');
}
