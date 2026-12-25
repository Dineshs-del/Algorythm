import { GoogleGenAI } from '@google/genai';
import type { StreamEventLike } from './agent-runner.ts';
import type { GEMINI_FUNCTION_TOOLS } from './agent-tools.ts';

export type AiProviderKind = 'gemini' | 'openai_compatible' | 'none';

export interface AiEnvConfig {
  AI_PROVIDER?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  AI_API_KEY?: string;
  AI_BASE_URL?: string;
  AI_MODEL?: string;
}

export interface ResolvedAiProvider {
  kind: AiProviderKind;
  configured: boolean;
  model: string;
  apiKey: string | null;
  baseUrl: string | null;
}

export function resolveAiProvider(env: AiEnvConfig): ResolvedAiProvider {
  const raw = env.AI_PROVIDER?.trim().toLowerCase() ?? 'gemini';

  if (raw === 'none' || raw === 'off' || raw === 'disabled') {
    return { kind: 'none', configured: false, model: 'none', apiKey: null, baseUrl: null };
  }

  if (raw === 'openai' || raw === 'openai_compatible' || raw === 'openai-compatible' || raw === 'custom') {
    const apiKey = env.AI_API_KEY?.trim() || null;
    const baseUrl = (env.AI_BASE_URL?.trim() || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const model = env.AI_MODEL?.trim() || 'gpt-4o-mini';
    return {
      kind: 'openai_compatible',
      configured: Boolean(apiKey),
      model,
      apiKey,
      baseUrl,
    };
  }

  const apiKey = env.GEMINI_API_KEY?.trim() || env.AI_API_KEY?.trim() || null;
  const model = env.GEMINI_MODEL?.trim() || env.AI_MODEL?.trim() || 'gemini-3.5-flash-lite';
  return {
    kind: 'gemini',
    configured: Boolean(apiKey),
    model,
    apiKey,
    baseUrl: null,
  };
}

function toOpenAiMessages(
  input: Array<Record<string, unknown>>,
  systemInstruction: string
): Array<Record<string, unknown>> {
  const messages: Array<Record<string, unknown>> = [
    { role: 'system', content: systemInstruction },
  ];
  let pendingToolCalls: Array<Record<string, unknown>> = [];

  const flushToolCalls = () => {
    if (pendingToolCalls.length > 0) {
      messages.push({ role: 'assistant', content: null, tool_calls: pendingToolCalls });
      pendingToolCalls = [];
    }
  };

  for (const step of input) {
    const type = String(step.type ?? '');
    if (type === 'thought') continue;

    if (type === 'function_call') {
      pendingToolCalls.push({
        id: String(step.id ?? `call_${pendingToolCalls.length + 1}`),
        type: 'function',
        function: {
          name: String(step.name ?? ''),
          arguments: JSON.stringify(step.arguments ?? {}),
        },
      });
      continue;
    }

    flushToolCalls();

    if (type === 'function_result') {
      messages.push({
        role: 'tool',
        tool_call_id: String(step.call_id ?? ''),
        content: typeof step.result === 'string' ? step.result : JSON.stringify(step.result ?? {}),
      });
      continue;
    }

    const contentParts = Array.isArray(step.content) ? step.content : [];
    const text = contentParts
      .map((part) => {
        if (part && typeof part === 'object' && 'text' in part) {
          return String((part as { text?: unknown }).text ?? '');
        }
        return '';
      })
      .join('');

    if (!text) continue;
    messages.push({
      role: type === 'user_input' ? 'user' : 'assistant',
      content: text,
    });
  }

  flushToolCalls();
  return messages;
}

function toOpenAiTools(tools: typeof GEMINI_FUNCTION_TOOLS) {
  return tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));
}

async function* parseOpenAiSseToStreamEvents(
  body: ReadableStream<Uint8Array>
): AsyncIterable<StreamEventLike> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let textStarted = false;
  const startedCalls = new Set<number>();

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);
        newlineIdx = buffer.indexOf('\n');

        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;

        let chunk: {
          choices?: Array<{
            delta?: {
              content?: string | null;
              tool_calls?: Array<{
                index?: number;
                id?: string;
                function?: { name?: string; arguments?: string };
              }>;
            };
          }>;
        };
        try {
          chunk = JSON.parse(payload);
        } catch {
          continue;
        }

        const delta = chunk.choices?.[0]?.delta;
        if (!delta) continue;

        if (typeof delta.content === 'string' && delta.content.length > 0) {
          if (!textStarted) {
            textStarted = true;
            yield { event_type: 'step.start', index: 0, step: { type: 'model_output' } };
          }
          yield {
            event_type: 'step.delta',
            index: 0,
            delta: { type: 'text', text: delta.content },
          };
        }

        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const toolIdx = (typeof tc.index === 'number' ? tc.index : 0) + 1;
            if (!startedCalls.has(toolIdx)) {
              startedCalls.add(toolIdx);
              yield {
                event_type: 'step.start',
                index: toolIdx,
                step: {
                  type: 'function_call',
                  id: tc.id || `call_${toolIdx}`,
                  name: tc.function?.name || '',
                },
              };
            }
            if (typeof tc.function?.arguments === 'string' && tc.function.arguments.length > 0) {
              yield {
                event_type: 'step.delta',
                index: toolIdx,
                delta: { type: 'arguments_delta', arguments: tc.function.arguments },
              };
            }
          }
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (textStarted) {
    yield { event_type: 'step.stop', index: 0 };
  }
  for (const idx of startedCalls) {
    yield { event_type: 'step.stop', index: idx };
  }
  yield { event_type: 'interaction.completed' };
}

export type ThinkingLevel = 'minimal' | 'low' | 'medium' | 'high';

export interface ProviderStreamParams {
  input: Array<Record<string, unknown>>;
  systemInstruction: string;
  tools: typeof GEMINI_FUNCTION_TOOLS;
  thinkingLevel?: ThinkingLevel;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export async function createProviderStream(
  provider: ResolvedAiProvider,
  params: ProviderStreamParams
): Promise<AsyncIterable<StreamEventLike>> {
  if (!provider.configured || !provider.apiKey || provider.kind === 'none') {
    throw new Error('No AI model is configured right now. Sync, planning, and reminders still work normally.');
  }

  if (provider.kind === 'gemini') {
    const ai = new GoogleGenAI({
      apiKey: provider.apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const requestOptions: { fetchOptions?: { signal: AbortSignal }; timeout_ms?: number } = {};
    if (params.signal) {
      requestOptions.fetchOptions = { signal: params.signal };
    }
    if (typeof params.timeoutMs === 'number' && params.timeoutMs > 0) {
      requestOptions.timeout_ms = params.timeoutMs;
    }
    const stream = await ai.interactions.create(
      {
        model: provider.model,
        input: params.input as never,
        system_instruction: params.systemInstruction,
        tools: params.tools as never,
        generation_config: {
          thinking_level: params.thinkingLevel ?? 'low',
        },
        stream: true,
        store: false,
      },
      requestOptions
    );
    return stream as unknown as AsyncIterable<StreamEventLike>;
  }

  const endpoint = `${provider.baseUrl}/chat/completions`;
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${provider.apiKey}`,
    },
    signal: params.signal,
    body: JSON.stringify({
      model: provider.model,
      stream: true,
      messages: toOpenAiMessages(params.input, params.systemInstruction),
      tools: toOpenAiTools(params.tools),
    }),
  });

  if (!resp.ok || !resp.body) {
    const detail = await resp.text().catch(() => '');
    throw new Error(`AI provider returned HTTP ${resp.status}${detail ? `: ${detail.slice(0, 180)}` : ''}`);
  }

  return parseOpenAiSseToStreamEvents(resp.body);
}
