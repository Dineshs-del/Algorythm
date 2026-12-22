import type { Response } from 'express';
import { formatAgentError, runCoachAgentTurn } from '../shared/agent-runner.ts';
import type { CoachStore } from '../shared/db-interface.ts';
import {
  createProviderStream,
  resolveAiProvider,
  type ResolvedAiProvider,
} from '../shared/llm-provider.ts';
import type { SyncResult } from '../shared/types.ts';

export function getActiveAiProvider(): ResolvedAiProvider {
  return resolveAiProvider({
    AI_PROVIDER: process.env.AI_PROVIDER,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    GEMINI_MODEL: process.env.GEMINI_MODEL,
    AI_API_KEY: process.env.AI_API_KEY,
    AI_BASE_URL: process.env.AI_BASE_URL,
    AI_MODEL: process.env.AI_MODEL,
  });
}

export function getConfiguredModel(): string {
  return getActiveAiProvider().model;
}

export function isGeminiConfigured(): boolean {
  return getActiveAiProvider().configured;
}

function writeSse(res: Response, event: string, data: unknown): void {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

export async function streamCoachReply(
  store: CoachStore,
  runSync: () => Promise<SyncResult>,
  userMessage: string,
  res: Response
): Promise<void> {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const provider = getActiveAiProvider();
  if (!provider.configured) {
    writeSse(res, 'error', {
      message:
        provider.kind === 'none'
          ? 'AI chat is turned off (AI_PROVIDER=none). Sync, planning, proactive check-ins, and reminders still work normally.'
          : 'No AI model key is configured right now. Sync, planning, proactive check-ins, and reminders keep working without it.',
    });
    res.end();
    return;
  }

  try {
    await runCoachAgentTurn({
      store,
      runSync,
      userMessage,
      createStream: (params) => createProviderStream(provider, params),
      callbacks: {
        onUserSaved: (message) => writeSse(res, 'user_saved', { message }),
        onDelta: (text) => writeSse(res, 'delta', { text }),
        onToolStart: (name, args) => writeSse(res, 'tool_start', { name, args }),
        onToolEnd: (event, changedEntity) => writeSse(res, 'tool_end', { event, changedEntity }),
        onDone: (message) => writeSse(res, 'done', { message }),
        onError: (message) => writeSse(res, 'error', { message }),
      },
    });
  } catch (err) {
    writeSse(res, 'error', { message: formatAgentError(err) });
  } finally {
    res.end();
  }
}
