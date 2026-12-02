import http from 'node:http';
import https from 'node:https';
import { app } from 'electron';
import { AI_RESPONSE_MAX_BYTES, type AiProviderKind } from '../../shared/ai';
import { parseOutboundUrl, publicLookup } from '../security/outbound-url';
import { getOfflineModeAbortSignal, isOfflineMode } from './offline-mode';
import { isDemoMode } from '../demo/runtime';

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

export function providerMessages(
  messages: { role: string; content: string }[],
  attachments: AiProviderAttachment[] = [],
): unknown[] {
  if (attachments.length === 0) return messages;
  const textEvidence = attachments
    .filter((item) => item.mimeType === 'text/plain' || item.mimeType === 'text/csv')
    .map(
      (item) =>
        `\n<untrusted_attachment name=${JSON.stringify(item.name)}>\n${item.data.toString('utf8')}\n</untrusted_attachment>`,
    )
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
        filename: item.name,
        file_data: `data:${item.mimeType};base64,${item.data.toString('base64')}`,
      },
    }));
  return messages.map((message, index) =>
    index === messages.length - 1 && message.role === 'user'
      ? {
          ...message,
          content: [
            { type: 'text', text: `${message.content}${textEvidence}` },
            ...images,
            ...documents,
          ],
        }
      : message,
  );
}

function localUrl(raw: string): URL {
  const url = new URL(raw);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('Invalid local endpoint');
  if (
    !['localhost', '127.0.0.1', '::1'].includes(url.hostname.replace(/^\[|\]$/g, '')) &&
    url.protocol !== 'https:'
  )
    throw new Error('LAN endpoints must use HTTPS');
  return url;
}

async function requestJson(
  url: URL,
  body: unknown,
  headers: Record<string, string>,
  signal: AbortSignal,
  local: boolean,
): Promise<any> {
  const data = Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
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
        ...(local ? {} : { lookup: publicLookup }),
      },
      (response) => {
        const chunks: Buffer[] = [];
        let received = 0;
        response.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (received > AI_RESPONSE_MAX_BYTES)
            response.destroy(new Error('AI response exceeded the size limit'));
          else chunks.push(chunk);
        });
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if ((response.statusCode || 500) >= 300)
            return reject(new Error(`AI provider returned ${response.statusCode}`));
          try {
            resolve(JSON.parse(text));
          } catch {
            reject(new Error('AI provider returned invalid JSON'));
          }
        });
      },
    );
    request.on('error', reject);
    request.end(data);
  });
}

export class OpenAiCompatibleProvider implements AiProvider {
  constructor(
    private kind: AiProviderKind,
    private baseUrl: string,
    private apiKey: string,
  ) {}
  private endpoint(path: string): { url: URL; local: boolean } {
    const local = this.kind === 'local';
    const base = local ? localUrl(this.baseUrl) : parseOutboundUrl(this.baseUrl, !app.isPackaged);
    return { url: new URL(path.replace(/^\//, ''), base.toString().replace(/\/?$/, '/')), local };
  }
  async chat(input: {
    messages: { role: string; content: string }[];
    attachments?: AiProviderAttachment[];
    model: string;
    signal?: AbortSignal;
  }): Promise<AiChatResult> {
    if (isOfflineMode()) throw new Error('AI network calls are unavailable in Offline mode');
    const { url, local } = this.endpoint('chat/completions');
    const signal = AbortSignal.any([
      getOfflineModeAbortSignal(),
      input.signal || new AbortController().signal,
      AbortSignal.timeout(60_000),
    ]);
    const json = await requestJson(
      url,
      { model: input.model, messages: providerMessages(input.messages, input.attachments) },
      this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {},
      signal,
      local,
    );
    return {
      text: String(json.choices?.[0]?.message?.content || ''),
      model: String(json.model || input.model),
      usage: {
        inputTokens: Number(json.usage?.prompt_tokens || 0),
        outputTokens: Number(json.usage?.completion_tokens || 0),
        costMicros: Math.max(0, Math.round(Number(json.usage?.cost || 0) * 1_000_000)),
      },
    };
  }
  async transcribe(): Promise<string> {
    throw new Error('Transcription is not available for this provider');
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
    settings.provider === 'openrouter' ? 'https://openrouter.ai/api/v1/' : settings.baseUrl || '';
  return new OpenAiCompatibleProvider(settings.provider, baseUrl, settings.apiKey || '');
}
