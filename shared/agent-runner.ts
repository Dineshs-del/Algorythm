import {
  buildPatternStruggleSummary,
  computeIdleStatus,
  formatIdleStatusForPrompt,
  formatLearnerNotesForPrompt,
} from './algorythm.ts';
import {
  GEMINI_FUNCTION_TOOLS,
  executeCoachTool,
} from './agent-tools.ts';
import type { CoachStore } from './db-interface.ts';
import { ensureDailyPlan, ensureWeeklyPlan } from './planner.ts';
import { buildCoachSystemInstruction } from './system-prompt.ts';
import { addDays, getIstDateKey } from './timezone.ts';
import type { ChatMessage, SyncResult, ToolEvent } from './types.ts';

export const MAX_TOOL_ROUNDS = 5;

export interface StreamEventLike {
  event_type: string;
  index?: number;
  step?: Record<string, unknown>;
  delta?: {
    type?: string;
    text?: string;
    arguments?: string;
    signature?: string;
    content?: Record<string, unknown>;
  };
  interaction?: {
    steps?: Array<Record<string, unknown>>;
  };
}

export interface AgentStreamCallbacks {
  onUserSaved?: (message: ChatMessage) => void;
  onDelta?: (text: string) => void;
  onToolStart?: (name: string, args: Record<string, unknown>) => void;
  onToolEnd?: (event: ToolEvent, changedEntity: string | null) => void;
  onDone?: (message: ChatMessage) => void;
  onError?: (message: string) => void;
}

export interface ReconstructedTurn {
  steps: Array<Record<string, unknown>>;
  functionCalls: Array<{
    id: string;
    name: string;
    arguments: Record<string, unknown>;
  }>;
  text: string;
}

interface StepAccumulator {
  index: number;
  base: Record<string, unknown>;
  argChunks: string[];
  textChunks: string[];
  summary: Array<Record<string, unknown>>;
  signature?: string;
}

function safeParseArguments(raw: string, fallback: unknown): Record<string, unknown> {
  const trimmed = raw.trim();
  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // fall through to fallback
    }
  }
  if (fallback && typeof fallback === 'object' && !Array.isArray(fallback)) {
    return fallback as Record<string, unknown>;
  }
  return {};
}

function makeMessageId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `msg_${globalThis.crypto.randomUUID()}`;
  }
  const bytes = new Uint8Array(10);
  globalThis.crypto.getRandomValues(bytes);
  return `msg_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Consumes a Gemini Interactions API SSE stream and accurately reconstructs:
 * - `model_output` text steps (emitting live text deltas)
 * - `function_call` steps built from `step.start` + `arguments_delta` chunks
 * - `thought` steps including `thought_signature` and `thought_summary` chunks
 *
 * If `interaction.completed` provides canonical `interaction.steps`, those
 * steps are merged/preferred so backend thought signatures and finalized call
 * arguments are never lost when replaying stateless continuation turns.
 */
export async function consumeInteractionStream(
  stream: AsyncIterable<StreamEventLike>,
  onTextDelta?: (text: string) => void
): Promise<ReconstructedTurn> {
  const accumulators = new Map<number, StepAccumulator>();
  let fallbackIndex = 0;
  let completedSteps: Array<Record<string, unknown>> | null = null;
  let streamedText = '';

  const getOrCreate = (idx: number): StepAccumulator => {
    let acc = accumulators.get(idx);
    if (!acc) {
      acc = { index: idx, base: {}, argChunks: [], textChunks: [], summary: [] };
      accumulators.set(idx, acc);
    }
    return acc;
  };

  for await (const event of stream) {
    if (event.event_type === 'step.start' && event.step) {
      const idx = typeof event.index === 'number' ? event.index : fallbackIndex++;
      const stepCopy = { ...event.step };
      const acc = getOrCreate(idx);
      acc.base = stepCopy;
      if (typeof stepCopy.signature === 'string') {
        acc.signature = stepCopy.signature;
      }
      if (Array.isArray(stepCopy.summary)) {
        acc.summary = [...(stepCopy.summary as Array<Record<string, unknown>>)];
      }
    } else if (event.event_type === 'step.delta' && event.delta) {
      const idx = typeof event.index === 'number' ? event.index : Math.max(0, accumulators.size - 1);
      const acc = getOrCreate(idx);
      const delta = event.delta;

      if (delta.type === 'text' && typeof delta.text === 'string' && delta.text.length > 0) {
        acc.textChunks.push(delta.text);
        streamedText += delta.text;
        onTextDelta?.(delta.text);
      } else if (delta.type === 'arguments_delta' && typeof delta.arguments === 'string') {
        acc.argChunks.push(delta.arguments);
      } else if (delta.type === 'thought_signature' && typeof delta.signature === 'string') {
        acc.signature = (acc.signature ?? '') + delta.signature;
      } else if (delta.type === 'thought_summary' && delta.content) {
        acc.summary.push(delta.content);
      }
    } else if (
      event.event_type === 'interaction.completed' &&
      Array.isArray(event.interaction?.steps) &&
      event.interaction.steps.length > 0
    ) {
      completedSteps = event.interaction.steps.map((s) => ({ ...s }));
    }
  }

  // Build steps from stream accumulators (sorted by index)
  const orderedAccs = Array.from(accumulators.values()).sort((a, b) => a.index - b.index);
  const builtSteps: Array<Record<string, unknown>> = orderedAccs.map((acc) => {
    const stepType = String(acc.base.type ?? '');
    if (stepType === 'function_call') {
      const args = safeParseArguments(acc.argChunks.join(''), acc.base.arguments);
      return {
        ...acc.base,
        type: 'function_call',
        id: String(acc.base.id ?? ''),
        name: String(acc.base.name ?? ''),
        arguments: args,
      };
    }
    if (stepType === 'thought') {
      const thought: Record<string, unknown> = {
        ...acc.base,
        type: 'thought',
      };
      if (acc.signature !== undefined) thought.signature = acc.signature;
      if (acc.summary.length > 0) thought.summary = acc.summary;
      return thought;
    }
    if (stepType === 'model_output' || (!stepType && acc.textChunks.length > 0)) {
      const existingContent = Array.isArray(acc.base.content)
        ? (acc.base.content as Array<Record<string, unknown>>)
        : [];
      const textJoined = acc.textChunks.join('');
      const content =
        textJoined.length > 0
          ? [{ type: 'text', text: textJoined }]
          : existingContent;
      return {
        ...acc.base,
        type: 'model_output',
        content,
      };
    }
    return acc.base;
  });

  // Prefer canonical completed steps when present (keeps server-issued thought signatures),
  // falling back to stream-reconstructed steps.
  const finalSteps = completedSteps && completedSteps.length > 0 ? completedSteps : builtSteps;

  const functionCalls: ReconstructedTurn['functionCalls'] = [];
  for (const step of finalSteps) {
    if (step.type === 'function_call') {
      functionCalls.push({
        id: String(step.id ?? ''),
        name: String(step.name ?? ''),
        arguments:
          step.arguments && typeof step.arguments === 'object' && !Array.isArray(step.arguments)
            ? (step.arguments as Record<string, unknown>)
            : {},
      });
    }
  }

  // If completedSteps lacked a call that stream accumulators did capture, merge it in.
  if (functionCalls.length === 0 && completedSteps) {
    for (const step of builtSteps) {
      if (step.type === 'function_call') {
        functionCalls.push({
          id: String(step.id ?? ''),
          name: String(step.name ?? ''),
          arguments:
            step.arguments && typeof step.arguments === 'object' && !Array.isArray(step.arguments)
              ? (step.arguments as Record<string, unknown>)
              : {},
        });
      }
    }
  }

  return {
    steps: finalSteps,
    functionCalls,
    text: streamedText,
  };
}

export function formatAgentError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (/429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(raw)) {
    return 'The AI model hit its rate limit right now. Please wait a minute and try again, or switch AI_PROVIDER / model in server settings.';
  }
  if (/401|403|PERMISSION_DENIED|API_KEY_INVALID/i.test(raw)) {
    return 'The AI API key was rejected. Check GEMINI_API_KEY (or AI_API_KEY) in server secrets.';
  }
  if (/not configured|No AI model/i.test(raw)) {
    return 'No AI model is configured right now. You can still manage Today, Progress, Settings, sync, and reminders without AI.';
  }
  return raw;
}

export interface RunAgentOptions {
  store: CoachStore;
  runSync: () => Promise<SyncResult>;
  userMessage: string;
  createStream: (params: {
    input: Array<Record<string, unknown>>;
    systemInstruction: string;
    tools: typeof GEMINI_FUNCTION_TOOLS;
  }) => Promise<AsyncIterable<StreamEventLike>>;
  callbacks: AgentStreamCallbacks;
}

/**
 * Runtime-agnostic coach agent loop (works identically in Express and Cloudflare Workers).
 * Preserves thought steps, thought signatures, function calls, and function results across turns.
 */
export async function runCoachAgentTurn(opts: RunAgentOptions): Promise<ChatMessage> {
  const { store, runSync, userMessage, createStream, callbacks } = opts;

  const userMsg: ChatMessage = {
    id: makeMessageId(),
    role: 'user',
    content: userMessage,
    toolEvents: [],
    changedEntities: [],
    origin: 'user',
    mood: null,
    createdAt: new Date().toISOString(),
  };
  await store.appendChatMessage(userMsg);
  callbacks.onUserSaved?.(userMsg);

  const todayKey = getIstDateKey();
  const [
    history,
    problems,
    solvedRecords,
    revisions,
    notes,
    checkIns,
    acceptedTs,
    settings,
    syncLogs,
    weekPlan,
    todayItems,
  ] = await Promise.all([
    store.listChatMessages(16),
    store.listProblems(),
    store.listSolvedRecords(),
    store.listRevisions(),
    store.listLearnerNotes(15),
    store.listDailyCheckIns(addDays(todayKey, -60), todayKey),
    store.listAcceptedSubmissionTimestamps(),
    store.getSettings(),
    store.listSyncLogs(1),
    ensureWeeklyPlan(store, todayKey),
    ensureDailyPlan(store, todayKey),
  ]);
  const prior = history.slice(0, -1);
  const patternMemory = buildPatternStruggleSummary(problems, solvedRecords, revisions).summaryText;
  const idleStatus = computeIdleStatus({
    todayKey,
    acceptedTimestamps: acceptedTs,
    checkIns,
    settings,
    latestSync: syncLogs[0] ?? null,
    pendingAssignments: todayItems,
    weekTopicName: weekPlan.topicName,
  });
  const systemInstruction = buildCoachSystemInstruction({
    patternMemory,
    learnerNotes: formatLearnerNotesForPrompt(notes),
    idleStatus: formatIdleStatusForPrompt(idleStatus),
  });

  let workingInput: Array<Record<string, unknown>> = prior.map((m) => ({
    type: m.role === 'user' ? 'user_input' : 'model_output',
    content: [{ type: 'text', text: m.content }],
  }));
  workingInput.push({
    type: 'user_input',
    content: [{ type: 'text', text: userMessage }],
  });

  const toolEvents: ToolEvent[] = [];
  const changedEntities: string[] = [];
  let assistantText = '';

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const stream = await createStream({
      input: workingInput,
      systemInstruction,
      tools: GEMINI_FUNCTION_TOOLS,
    });

    const turn = await consumeInteractionStream(stream, (chunk) => {
      assistantText += chunk;
      callbacks.onDelta?.(chunk);
    });

    if (turn.functionCalls.length === 0) {
      break;
    }

    const resultSteps: Array<Record<string, unknown>> = [];
    for (const call of turn.functionCalls) {
      callbacks.onToolStart?.(call.name, call.arguments);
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
      callbacks.onToolEnd?.(trace, output.changedEntity ?? null);
      resultSteps.push({
        type: 'function_result',
        call_id: call.id,
        name: call.name,
        result: JSON.stringify(output.data),
      });
    }

    if (turn.text && !assistantText.endsWith('\n')) {
      assistantText += '\n\n';
      callbacks.onDelta?.('\n\n');
    }

    // Preserve ALL steps from the model turn (including thought steps & signatures!)
    const replaySteps =
      turn.steps.length > 0
        ? turn.steps
        : turn.functionCalls.map((c) => ({
            type: 'function_call',
            id: c.id,
            name: c.name,
            arguments: c.arguments,
          }));

    workingInput = [...workingInput, ...replaySteps, ...resultSteps];
  }

  if (!assistantText.trim()) {
    assistantText =
      changedEntities.length > 0
        ? `Updated: ${changedEntities.join(' · ')}.`
        : "I couldn't put a reply together just now. Try asking once more.";
    callbacks.onDelta?.(assistantText);
  }

  const assistantMsg: ChatMessage = {
    id: makeMessageId(),
    role: 'assistant',
    content: assistantText.trim(),
    toolEvents,
    changedEntities,
    origin: 'assistant',
    mood: 'waiting',
    createdAt: new Date().toISOString(),
  };
  await store.appendChatMessage(assistantMsg);
  callbacks.onDone?.(assistantMsg);
  return assistantMsg;
}
