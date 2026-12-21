import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import type { Response } from 'express';
import {
  GEMINI_FUNCTION_TOOLS,
  executeCoachTool,
} from '../shared/agent-tools.ts';
import type { CoachStore } from '../shared/db-interface.ts';
import { COACH_SYSTEM_INSTRUCTION } from '../shared/system-prompt.ts';
import type { ChatMessage, SyncResult, ToolEvent } from '../shared/types.ts';

const MAX_TOOL_ROUNDS = 5;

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

function formatFriendlyError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (/429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(raw)) {
    return 'Gemini hit its rate limit right now. Please wait a minute and try again (or switch GEMINI_MODEL / upgrade your API tier).';
  }
  if (/401|403|PERMISSION_DENIED|API_KEY_INVALID/i.test(raw)) {
    return 'Gemini API key was rejected. Check GEMINI_API_KEY in Settings > Secrets.';
  }
  if (/not configured/i.test(raw)) {
    return 'GEMINI_API_KEY is not configured. You can still manage Today, Progress, Settings, and sync without AI.';
  }
  return raw;
}

type InteractionInputStep = Record<string, unknown>;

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

  const nowIso = new Date().toISOString();
  const userMsg: ChatMessage = {
    id: `msg_${crypto.randomUUID()}`,
    role: 'user',
    content: userMessage,
    toolEvents: [],
    changedEntities: [],
    createdAt: nowIso,
  };
  await store.appendChatMessage(userMsg);
  writeSse(res, 'user_saved', { message: userMsg });

  if (!isGeminiConfigured()) {
    const errText =
      'Gemini is not configured right now (missing GEMINI_API_KEY). Today, Progress, Settings, and LeetCode sync keep working without it.';
    writeSse(res, 'error', { message: errText });
    res.end();
    return;
  }

  const ai = createAiClient();
  const model = getConfiguredModel();
  const history = await store.listChatMessages(16);
  // Exclude the message we just persisted at the end; we replay prior context cleanly
  const prior = history.slice(0, -1);

  const conversationInput: InteractionInputStep[] = prior.map((m) => ({
    type: m.role === 'user' ? 'user_input' : 'model_output',
    content: [{ type: 'text', text: m.content }],
  }));
  conversationInput.push({
    type: 'user_input',
    content: [{ type: 'text', text: userMessage }],
  });

  const toolEvents: ToolEvent[] = [];
  const changedEntities: string[] = [];
  let assistantText = '';

  try {
    let workingInput: unknown = conversationInput;

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const stream = await ai.interactions.create({
        model,
        input: workingInput as never,
        system_instruction: COACH_SYSTEM_INSTRUCTION,
        tools: GEMINI_FUNCTION_TOOLS as never,
        stream: true,
        store: false,
      });

      const collectedSteps: Array<Record<string, unknown>> = [];
      const pendingCalls: Array<{
        id: string;
        name: string;
        arguments: Record<string, unknown>;
      }> = [];
      let roundText = '';

      for await (const event of stream) {
        if (event.event_type === 'step.delta' && event.delta.type === 'text' && event.delta.text) {
          roundText += event.delta.text;
          assistantText += event.delta.text;
          writeSse(res, 'delta', { text: event.delta.text });
        } else if (event.event_type === 'step.stop' && 'step' in event && event.step) {
          const stepObj = event.step as unknown as Record<string, unknown>;
          collectedSteps.push(stepObj);
          if (stepObj.type === 'function_call') {
            pendingCalls.push({
              id: String(stepObj.id ?? ''),
              name: String(stepObj.name ?? ''),
              arguments:
                stepObj.arguments && typeof stepObj.arguments === 'object'
                  ? (stepObj.arguments as Record<string, unknown>)
                  : {},
            });
          }
        } else if (
          event.event_type === 'interaction.completed' &&
          pendingCalls.length === 0 &&
          Array.isArray(event.interaction?.steps)
        ) {
          for (const step of event.interaction.steps) {
            const stepObj = step as unknown as Record<string, unknown>;
            if (stepObj.type === 'function_call') {
              pendingCalls.push({
                id: String(stepObj.id ?? ''),
                name: String(stepObj.name ?? ''),
                arguments:
                  stepObj.arguments && typeof stepObj.arguments === 'object'
                    ? (stepObj.arguments as Record<string, unknown>)
                    : {},
              });
            }
          }
          if (collectedSteps.length === 0) {
            collectedSteps.push(
              ...event.interaction.steps.map((s) => s as unknown as Record<string, unknown>)
            );
          }
        }
      }

      if (pendingCalls.length === 0) {
        // Turn complete
        break;
      }

      // Execute requested tools server-side
      const resultSteps: Array<Record<string, unknown>> = [];
      for (const call of pendingCalls) {
        writeSse(res, 'tool_start', { name: call.name, args: call.arguments });
        const output = await executeCoachTool(call.name, call.arguments, { store, runSync });
        const trace: ToolEvent = {
          name: call.name as ToolEvent['name'],
          args: call.arguments,
          ok: output.ok,
          summary: output.summary,
        };
        toolEvents.push(trace);
        if (output.changedEntity) {
          changedEntities.push(output.changedEntity);
        }
        writeSse(res, 'tool_end', { event: trace, changedEntity: output.changedEntity ?? null });
        resultSteps.push({
          type: 'function_result',
          call_id: call.id,
          name: call.name,
          result: JSON.stringify(output.data),
        });
      }

      // Add a clean separator if the model already emitted prose before calling a tool
      if (roundText && !assistantText.endsWith('\n')) {
        assistantText += '\n\n';
        writeSse(res, 'delta', { text: '\n\n' });
      }

      // Stateless continuation preserves thought signatures and tool steps
      const nextInput: InteractionInputStep[] = [
        ...(Array.isArray(workingInput) ? (workingInput as InteractionInputStep[]) : []),
        ...(collectedSteps.length > 0
          ? collectedSteps
          : pendingCalls.map((c) => ({
              type: 'function_call',
              id: c.id,
              name: c.name,
              arguments: c.arguments,
            }))),
        ...resultSteps,
      ];
      workingInput = nextInput;
    }

    if (!assistantText.trim()) {
      assistantText =
        changedEntities.length > 0
          ? `Done. ${changedEntities.join(' · ')}`
          : 'Done. Let me know what you want to check next.';
      writeSse(res, 'delta', { text: assistantText });
    }

    const assistantMsg: ChatMessage = {
      id: `msg_${crypto.randomUUID()}`,
      role: 'assistant',
      content: assistantText.trim(),
      toolEvents,
      changedEntities,
      createdAt: new Date().toISOString(),
    };
    await store.appendChatMessage(assistantMsg);
    writeSse(res, 'done', { message: assistantMsg });
  } catch (err) {
    const friendly = formatFriendlyError(err);
    writeSse(res, 'error', { message: friendly });
  } finally {
    res.end();
  }
}
