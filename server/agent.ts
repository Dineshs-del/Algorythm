import { GoogleGenAI } from '@google/genai';
import type { Response } from 'express';
import {
  formatAgentError,
  runCoachAgentTurn,
  type StreamEventLike,
} from '../shared/agent-runner.ts';
import type { CoachStore } from '../shared/db-interface.ts';
import type { SyncResult } from '../shared/types.ts';

export function getConfiguredModel(): string {
  return process.env.GEMINI_MODEL?.trim() || 'gemini-helium';
}

export function isGeminiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}

function createAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured. Planning, sync, and reminders still work normally.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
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

  if (!isGeminiConfigured()) {
    writeSse(
      res,
      'error',
      {
        message:
          'Gemini is not configured right now (missing GEMINI_API_KEY). Today, Progress, Settings, and LeetCode sync keep working without it.',
      }
    );
    res.end();
    return;
  }

  const ai = createAiClient();
  const model = getConfiguredModel();

  try {
    await runCoachAgentTurn({
      store,
      runSync,
      userMessage,
      createStream: async ({ input, systemInstruction, tools }) => {
        const stream = await ai.interactions.create({
          model,
          input: input as never,
          system_instruction: systemInstruction,
          tools: tools as never,
          stream: true,
          store: false,
        });
        return stream as unknown as AsyncIterable<StreamEventLike>;
      },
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
