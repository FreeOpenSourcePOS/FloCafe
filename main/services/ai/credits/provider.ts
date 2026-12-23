import { randomUUID } from 'node:crypto';
import { AI_RESPONSE_MAX_BYTES } from '../../../../shared/ai';
import {
  CREDITS_PATHS,
  ChatSseParser,
  CreditsProtocolError,
  type ChatFinalEvent,
  type ChatRequest,
} from '../../../../shared/credits-protocol';
import { AiCodedError, AiError } from '../../ai-error';
import {
  providerMessages,
  type AiChatMessage,
  type AiChatResult,
  type AiProvider,
  type AiProviderAttachment,
  type AiToolCall,
  type AiToolDefinition,
} from '../../ai-provider';
import { ProviderHttpError } from '../../ai-provider-errors';
import { aiDeadlines, startAiDeadline, type AiDeadline } from '../deadline';
import { emptyReplyError } from '../empty-reply';
import { currentMonthStartUtcSql } from '../chat-support';
import { assertCreditsBudget } from '../usage';
import { assertCreditsUsable, creditsSend, mapCreditsError } from './client';
import { creditsModelIds, creditsTranscribe, refreshCreditsBalanceQuietly } from './service';
import { noteServerBalance } from './state';

type ToolCallDelta = {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
};

/** Flattens the text-only wrapper `providerMessages` builds, since protocol messages are strings. */
function wireMessages(messages: AiChatMessage[], attachments: AiProviderAttachment[]) {
  if (attachments.some((a) => a.mimeType !== 'text/plain' && a.mimeType !== 'text/csv')) {
    throw new AiCodedError(
      409,
      'capability_unavailable',
      'Flo Credits chat accepts text attachments only.',
      { retryable: false },
    );
  }
  return (providerMessages(messages, attachments) as { content: unknown }[]).map((m) => ({
    ...m,
    content: Array.isArray(m.content)
      ? m.content
          .flatMap((part: { type?: string; text?: string }) =>
            part?.type === 'text' && typeof part.text === 'string' ? [part.text] : [],
          )
          .join('\n')
      : m.content,
  }));
}

/** The Flo Credits provider: the gateway holds the keys; this side only signs, streams and reports. */
export class FloCreditsProvider implements AiProvider {
  async chat(input: {
    messages: AiChatMessage[];
    attachments?: AiProviderAttachment[];
    tools?: AiToolDefinition[];
    toolChoice?: 'auto' | 'none';
    model: string;
    signal?: AbortSignal;
    timeoutMs?: number;
    idempotencyKey?: string;
    onDelta?: (text: string) => void;
  }): Promise<AiChatResult> {
    assertCreditsUsable();
    assertCreditsBudget(currentMonthStartUtcSql());
    const request = {
      model: input.model,
      messages: wireMessages(input.messages, input.attachments ?? []),
      stream: true,
      ...(input.tools?.length
        ? { tools: input.tools, tool_choice: input.toolChoice ?? 'auto' }
        : {}),
    } as ChatRequest;
    const body = JSON.stringify(request);
    const path = CREDITS_PATHS.chat;
    let reachedServer = false;
    const deadline = startAiDeadline({ stream: true, maxMs: input.timeoutMs });
    try {
      const response = await creditsSend('POST', path, body, {
        signal: AbortSignal.any([deadline.signal, ...(input.signal ? [input.signal] : [])]),
        // The deadline above decides; this only has to outlast it.
        timeoutMs: (input.timeoutMs ?? aiDeadlines.streamMaxMs) + 5_000,
        idempotencyKey: input.idempotencyKey ?? randomUUID(),
      });
      reachedServer = true;
      return await this.readStream(response, input, deadline);
    } catch (error) {
      // A stream that stopped before `final` leaves the charge unknown: ask the server.
      if (reachedServer) refreshCreditsBalanceQuietly();
      throw input.signal?.aborted ? error : (deadline.error() ?? error);
    } finally {
      deadline.dispose();
    }
  }

  private async readStream(
    response: Response,
    input: { model: string; signal?: AbortSignal; onDelta?: (text: string) => void },
    deadline: AiDeadline,
  ): Promise<AiChatResult> {
    if (!response.body) throw new ProviderHttpError(502, '');
    const parser = new ChatSseParser();
    const decoder = new TextDecoder();
    const calls = new Map<number, { id: string; name: string; arguments: string }>();
    let text = '';
    let model = '';
    let finish: string | null = null;
    let final: ChatFinalEvent | null = null;
    let size = 0;
    const apply = (chunk: Record<string, unknown>) => {
      if (typeof chunk.model === 'string' && chunk.model) model = chunk.model;
      const choice = (chunk.choices as Record<string, unknown>[])[0];
      if (!choice) return;
      if (typeof choice.finish_reason === 'string') finish = choice.finish_reason;
      const delta = choice.delta as { content?: unknown; tool_calls?: ToolCallDelta[] } | undefined;
      if (typeof delta?.content === 'string' && delta.content) {
        text += delta.content;
        input.onDelta?.(delta.content);
      }
      for (const raw of delta?.tool_calls ?? []) {
        const index = typeof raw.index === 'number' ? raw.index : calls.size;
        const entry = calls.get(index) ?? { id: '', name: '', arguments: '' };
        if (raw.id) entry.id = raw.id;
        if (raw.function?.name) entry.name += raw.function.name;
        if (raw.function?.arguments) entry.arguments += raw.function.arguments;
        calls.set(index, entry);
      }
    };
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        deadline.touch();
        size += value.byteLength;
        if (size > AI_RESPONSE_MAX_BYTES * 4)
          throw new AiError(502, 'AI response exceeded the size limit');
        for (const event of parser.push(decoder.decode(value, { stream: true }))) {
          if (event.event === 'chunk') apply(event.data);
          else if (event.event === 'final') final = event.data;
          else if (event.event === 'error') {
            throw mapCreditsError(
              new CreditsProtocolError(
                event.data.error.code,
                event.data.error.message,
                undefined,
                event.data.error,
              ),
            );
          }
        }
      }
    } catch (error) {
      if (error instanceof CreditsProtocolError) throw new ProviderHttpError(502, '');
      if (input.signal?.aborted) throw new AiError(499, 'The AI request was cancelled');
      if (error instanceof AiError) throw error;
      throw new AiCodedError(
        502,
        'provider_unreachable',
        'Flo Credits closed the connection early',
        {
          retryable: true,
        },
      );
    } finally {
      reader.releaseLock();
    }
    if (input.signal?.aborted) throw new AiError(499, 'The AI request was cancelled');
    // No `final` means the charge is unknown; nothing is recorded from the client's own count.
    if (!final) {
      throw new AiCodedError(
        502,
        'provider_unreachable',
        'Flo Credits closed the connection early',
        {
          retryable: true,
        },
      );
    }
    const settled: ChatFinalEvent = final;
    noteServerBalance(settled.balance);
    const toolCalls: AiToolCall[] = [...calls.entries()]
      .sort((a, b) => a[0] - b[0])
      .filter(([, call]) => call.name)
      .map(([, call]) => ({
        id: call.id || `call_${settled.request_id}`,
        name: call.name,
        arguments: call.arguments || '{}',
      }));
    if (!text.trim() && toolCalls.length === 0) {
      // The gateway settled this reply, so the charge is kept even though the answer is refused.
      throw emptyReplyError(settled.finish_reason ?? finish, {
        model: model || input.model,
        inputTokens: settled.usage.prompt_tokens,
        outputTokens: settled.usage.completion_tokens,
        costMicros: 0,
        creditsChargedMicro: settled.credits_charged,
      });
    }
    return {
      text,
      model: model || input.model,
      usage: {
        inputTokens: settled.usage.prompt_tokens,
        outputTokens: settled.usage.completion_tokens,
        costMicros: 0,
        creditsChargedMicro: settled.credits_charged,
      },
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
      ...((settled.finish_reason ?? finish)
        ? { finishReason: settled.finish_reason ?? finish }
        : {}),
    };
  }

  async transcribe(input: {
    audio: Buffer;
    model: string;
    language?: string;
    durationSeconds?: number;
    mimeType?: string;
  }): Promise<string> {
    return (await creditsTranscribe(input)).text;
  }

  async listModels(): Promise<string[]> {
    return creditsModelIds();
  }

  capabilities() {
    return {
      vision: false,
      tools: true,
      structuredOutput: true,
      imageOutput: true,
      audioInput: true,
      documentInput: false,
    };
  }
}
