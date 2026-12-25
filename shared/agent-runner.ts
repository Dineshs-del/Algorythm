import {
  computeIdleStatus,
  formatIdleStatusForPrompt,
  formatLearnerNotesForPrompt,
} from './algorythm.ts';
import {
  GEMINI_FUNCTION_TOOLS,
  TOOL_DEFINITIONS,
  executeCoachTool,
} from './agent-tools.ts';
import type { CoachStore } from './db-interface.ts';
import type { ThinkingLevel } from './llm-provider.ts';
import { ensureDailyPlan, ensureWeeklyPlan } from './planner.ts';
import { TOPIC_TAG_ALIASES } from './seed.ts';
import { buildCoachSystemInstruction } from './system-prompt.ts';
import { addDays, formatIstTimestamp, getIstDateKey, getWeekStartIst } from './timezone.ts';
import type {
  ChatMessage,
  CoachSettings,
  CompactPracticeSummary,
  DailyAssignment,
  DailyCheckIn,
  Problem,
  SyncLogEntry,
  SyncResult,
  ToolEvent,
  TopicDefinition,
} from './types.ts';

export const MAX_TOOL_ROUNDS = 5;
export const DEFAULT_CHAT_TIMEOUT_MS = 28_000;
const MAX_INLINE_SOLVED_PROBLEMS = 600;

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

export interface AgentErrorMeta {
  timedOut: boolean;
  aborted: boolean;
  mutated: boolean;
  changedEntities: string[];
  userSaved: boolean;
}

export type ChatTimingEvent =
  | {
      phase: 'context';
      ms: number;
      historyCount: number;
      todayCount: number;
      generatedPlan: boolean;
    }
  | {
      phase: 'model';
      round: number;
      thinkingLevel: ThinkingLevel;
      firstTextMs: number | null;
      totalMs: number;
      toolCallCount: number;
      textChars: number;
    }
  | {
      phase: 'tool';
      round: number;
      name: string;
      ms: number;
      parallel: boolean;
      mutates: boolean;
      ok: boolean;
      skipped?: boolean;
    }
  | {
      phase: 'turn';
      totalMs: number;
      rounds: number;
      toolCount: number;
      thinkingLevel: ThinkingLevel;
      aborted: boolean;
      timedOut: boolean;
      mutated: boolean;
    };

export interface AgentStreamCallbacks {
  onStatus?: (phase: 'thinking' | 'checking' | 'writing') => void;
  onUserSaved?: (message: ChatMessage) => void;
  onDelta?: (text: string) => void;
  onToolStart?: (name: string, args: Record<string, unknown>) => void;
  onToolEnd?: (event: ToolEvent, changedEntity: string | null) => void;
  onDone?: (message: ChatMessage) => void;
  onError?: (message: string, meta?: AgentErrorMeta) => void;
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

class AgentTimeoutError extends Error {
  readonly isTimeout = true;
  constructor(message: string) {
    super(message);
    this.name = 'AgentTimeoutError';
  }
}

class AgentAbortError extends Error {
  readonly isAbort = true;
  constructor(message = 'Request cancelled.') {
    super(message);
    this.name = 'AgentAbortError';
  }
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function elapsedMs(start: number): number {
  return Math.max(0, Math.round(nowMs() - start));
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
 * Picks a Gemini thinking_level based on user intent so normal chat stays fast ('low'),
 * while detailed explanations use 'medium' and explicit full code/solution requests use 'high'.
 */
export function chooseThinkingLevel(userMessage: string): ThinkingLevel {
  const text = userMessage.toLowerCase();

  // Explicit requests for complete code or full solutions
  const wantsFullSolutionOrCode =
    /\b(full|complete|working|entire|optimal)\s+(solution|code|implementation|answer)\b/.test(text) ||
    /\b(write|give me|show me|provide)\s+(the\s+)?(code|solution|implementation)\b/.test(text) ||
    /\b(solve\s+(this|it)\s+(in|using|with)|code\s+in\s+(python|java|c\+\+|cpp|javascript|typescript|js|ts|go|rust))\b/.test(text) ||
    /\b(just\s+give\s+me\s+the\s+(code|answer|solution))\b/.test(text);
  if (wantsFullSolutionOrCode) {
    return 'high';
  }

  // Requests for detailed explanations, walkthroughs, proofs, or trade-offs
  const wantsDeepExplanation =
    /\b(detailed|in[- ]depth|deep\s+dive|thorough|step[- ]by[- ]step|walk\s+me\s+through|full\s+explanation)\b/.test(text) ||
    /\b(explain\s+(why|how|the\s+intuition|the\s+proof|the\s+complexity|time\s+complexity|space\s+complexity))\b/.test(text) ||
    /\b(prove|derivation|compare\s+approaches|why\s+does\s+this\s+work)\b/.test(text);
  if (wantsDeepExplanation) {
    return 'medium';
  }

  return 'low';
}

function isToolMutating(name: string): boolean {
  const def = TOOL_DEFINITIONS.find((t) => t.name === name);
  return def ? def.mutates : true;
}

function formatCompactPatternMemory(summary: CompactPracticeSummary): string {
  const buckets = new Map<string, { pattern: string; score: number; failed: number; revs: number }>();
  const ensure = (pattern: string) => {
    let b = buckets.get(pattern);
    if (!b) {
      b = { pattern, score: 0, failed: 0, revs: 0 };
      buckets.set(pattern, b);
    }
    return b;
  };
  for (const row of summary.struggledProblems) {
    const b = ensure(row.pattern || 'General');
    b.failed += row.failedAttempts;
    b.score += row.status === 'solved' ? row.failedAttempts : row.failedAttempts * 2;
  }
  for (const row of summary.activeRevisionProblems) {
    const b = ensure(row.pattern || 'General');
    b.revs += 1;
    b.score += 2;
  }
  const top = Array.from(buckets.values())
    .sort((a, b) => b.score - a.score || b.failed - a.failed)
    .slice(0, 5);
  if (top.length === 0) return '';
  const lines = top.map((e) => {
    const parts: string[] = [];
    if (e.failed > 0) parts.push(`${e.failed} failed tries`);
    if (e.revs > 0) parts.push(`${e.revs} active revision(s)`);
    return `- ${e.pattern}: ${parts.join(', ')}`;
  });
  return `Patterns worth extra patience (based on recent retries and revisions):\n${lines.join('\n')}`;
}

function formatTodaySnapshot(
  todayKey: string,
  weekTopicName: string,
  importCompleted: boolean,
  todayItems: DailyAssignment[]
): string {
  if (!importCompleted && todayItems.length === 0) {
    return `Today's plan (${todayKey} IST, week topic: ${weekTopicName}): waiting for the initial full LeetCode history import to finish before assigning new problems.`;
  }
  if (todayItems.length === 0) {
    return `Today's plan (${todayKey} IST, week topic: ${weekTopicName}): no problems assigned yet.`;
  }
  const lines = todayItems.map((item, idx) => {
    const title = item.problem?.title ?? item.slug;
    const diff = item.problem?.validatedAt ? item.problem.difficulty : null;
    const diffPart = diff ? `, ${diff}` : '';
    const srcPart =
      item.source === 'revision'
        ? `, revision stage ${item.revisionStage ?? 1}`
        : item.source === 'carry_over'
          ? ', carried over'
          : ', new';
    return `${idx + 1}. ${title} (${item.slug}${diffPart}${srcPart}) — ${item.status}`;
  });
  return `Today's plan (${todayKey} IST, week topic: ${weekTopicName}):\n${lines.join('\n')}`;
}

function formatProgressSnapshot(
  summary: CompactPracticeSummary,
  profileTotalSolved: number | null,
  importCompleted: boolean
): string {
  const parts: string[] = [];
  const totalLabel =
    profileTotalSolved !== null
      ? `${summary.solvedTracked} tracked solved (LeetCode profile total: ${profileTotalSolved})`
      : `${summary.solvedTracked} tracked solved`;
  parts.push(totalLabel);
  const diffParts: string[] = [
    `${summary.easySolved} Easy`,
    `${summary.mediumSolved} Medium`,
    `${summary.hardSolved} Hard`,
  ];
  if (summary.unknownDifficultySolved > 0) {
    diffParts.push(`${summary.unknownDifficultySolved} unverified difficulty`);
  }
  parts.push(diffParts.join(', '));
  parts.push(`${summary.attemptedCount} attempted (unsolved)`);
  parts.push(`${summary.pendingRevisionsCount} pending revision(s)`);
  if (!importCompleted) {
    parts.push('initial full import still in progress');
  }
  return `Progress snapshot: ${parts.join(' · ')}. (For searching specific timestamps/URLs or pulling guaranteed unsolved catalog problems, use the lookup tools.)`;
}

function diffLetter(diff: string | null): string {
  if (diff === 'Easy') return 'E';
  if (diff === 'Medium') return 'M';
  if (diff === 'Hard') return 'H';
  return '?';
}

function formatSyncStatusSnapshot(
  settings: CoachSettings,
  latestSync: SyncLogEntry | null
): string {
  const parts: string[] = [];
  if (settings.importCompleted) {
    parts.push('Full LeetCode history import: complete');
  } else {
    const progress =
      settings.profileTotalSolved != null && settings.profileTotalSolved > 0
        ? `${settings.importCursorSkip}/${settings.profileTotalSolved} imported so far`
        : `${settings.importCursorSkip} imported so far`;
    parts.push(`Full LeetCode history import: IN PROGRESS (${progress})`);
  }
  parts.push(`Last successful sync: ${formatIstTimestamp(settings.lastSuccessfulSyncAt)}`);
  if (latestSync) {
    parts.push(`Latest sync status: ${latestSync.status}`);
  }
  if (settings.authWarning) {
    parts.push(`Auth warning: ${settings.authWarning}`);
  }
  return `LeetCode sync status: ${parts.join(' · ')}.`;
}

function formatTopicCoverageSnapshot(
  summary: CompactPracticeSummary,
  topics: TopicDefinition[]
): string {
  if (topics.length === 0) return '';
  const counts = new Map<string, number>();
  for (const t of topics) counts.set(t.topicSlug, 0);

  for (const item of summary.solvedItems) {
    const matched = new Set<string>();
    if (item.curatedTopic && counts.has(item.curatedTopic)) {
      matched.add(item.curatedTopic);
    }
    if (item.topicTags.length > 0) {
      const lower = new Set(item.topicTags.map((tg) => tg.toLowerCase()));
      for (const t of topics) {
        const aliases = TOPIC_TAG_ALIASES[t.topicSlug] ?? [t.topicSlug];
        if (aliases.some((a) => lower.has(a.toLowerCase()))) {
          matched.add(t.topicSlug);
        }
      }
    }
    for (const slug of matched) {
      counts.set(slug, (counts.get(slug) ?? 0) + 1);
    }
  }

  const ordered = [...topics]
    .map((t) => ({ name: t.name, count: counts.get(t.topicSlug) ?? 0 }))
    .sort((a, b) => a.count - b.count);
  return `Topic coverage (weakest to strongest, solved exposure only): ${ordered
    .map((r) => `${r.name}: ${r.count}`)
    .join(', ')}.`;
}

function formatSolvedProblemsSnapshot(
  summary: CompactPracticeSummary,
  importCompleted: boolean
): string {
  const items = summary.solvedItems;
  if (items.length === 0) {
    return importCompleted
      ? 'Already solved problems (0 tracked): none recorded yet.'
      : 'Already solved problems (0 tracked so far — initial full import is still running).';
  }
  const shown = items.slice(0, MAX_INLINE_SOLVED_PROBLEMS);
  const compact = shown
    .map((it) => {
      const prefix = it.frontendId != null ? `#${it.frontendId} ` : '';
      return `${prefix}${it.slug}(${diffLetter(it.difficulty)})`;
    })
    .join(', ');
  const completeness =
    items.length > MAX_INLINE_SOLVED_PROBLEMS
      ? `showing ${shown.length} of ${items.length}; call search_solved_problems for the rest`
      : importCompleted
        ? 'COMPLETE LIST — never suggest solving any of these again unless in Active revisions'
        : 'partial list while initial import finishes — never suggest solving any of these again';
  return `Already solved problems (${items.length} tracked; ${completeness}):\n${compact}`;
}

function formatAttemptedSnapshot(summary: CompactPracticeSummary): string {
  const items = summary.attemptedItems;
  if (items.length === 0) return '';
  const shown = items.slice(0, 30);
  const compact = shown
    .map((it) => {
      const prefix = it.frontendId != null ? `#${it.frontendId} ` : '';
      return `${prefix}${it.slug}(${diffLetter(it.difficulty)}, ${it.failedAttempts} fails)`;
    })
    .join(', ');
  const tail = items.length > shown.length ? ` (+${items.length - shown.length} more)` : '';
  return `Attempted but NOT yet solved (${items.length}): ${compact}${tail}.`;
}

function formatActiveRevisionsSnapshot(summary: CompactPracticeSummary): string {
  const items = summary.activeRevisionItems;
  if (items.length === 0) return 'Active revisions: none due or queued.';
  const lines = items.slice(0, 20).map((it) => {
    const prefix = it.frontendId != null ? `#${it.frontendId} ` : '';
    const title = it.title ?? it.slug;
    return `- ${prefix}${title} (${it.slug}, stage ${it.stage}, due ${it.dueDate}, ${it.reason})`;
  });
  return `Active revisions (ONLY solved problems allowed to be scheduled again):\n${lines.join('\n')}`;
}

function formatRecentCheckInsSnapshot(checkIns: DailyCheckIn[], todayKey: string): string {
  const cutoff = addDays(todayKey, -7);
  const recent = checkIns.filter((c) => c.dateKey >= cutoff).slice(0, 7);
  if (recent.length === 0) return '';
  const lines = recent.map((c) => `- ${c.dateKey} [${c.kind}]: ${c.summary.slice(0, 140)}`);
  return `Recent check-ins (last 7 days):\n${lines.join('\n')}`;
}

function formatPriorChatMessage(msg: ChatMessage, indexFromEnd: number): string {
  let content = msg.content;
  // Gently trim older proactive broadcasts so user conversation stays sharp & fast.
  if (msg.origin === 'proactive' && indexFromEnd > 6 && content.length > 320) {
    content = `${content.slice(0, 320)}…`;
  }
  if (msg.role === 'assistant' && msg.changedEntities.length > 0) {
    content += `\n(Saved earlier: ${msg.changedEntities.join(' · ')})`;
  }
  return content;
}

function mergeAbortSignals(
  externalSignal: AbortSignal | undefined,
  timeoutMs: number
): { signal: AbortSignal; didTimeout: () => boolean; cleanup: () => void } {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new AgentAbortError());
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason ?? new AgentAbortError());
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort(new AgentTimeoutError('Algorythm took too long to reply.'));
        }, timeoutMs)
      : null;

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      if (timer) clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

function throwIfAborted(signal: AbortSignal | undefined, didTimeout: () => boolean): void {
  if (!signal?.aborted) return;
  if (didTimeout() || signal.reason instanceof AgentTimeoutError) {
    throw signal.reason instanceof AgentTimeoutError
      ? signal.reason
      : new AgentTimeoutError('Algorythm took too long to reply.');
  }
  throw new AgentAbortError();
}

function isAbortLikeError(err: unknown): boolean {
  if (err instanceof AgentAbortError || err instanceof AgentTimeoutError) return true;
  if (err instanceof Error) {
    return err.name === 'AbortError' || /abort(ed)?|timeout|timed out/i.test(err.message);
  }
  return false;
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
  onTextDelta?: (text: string) => void,
  signal?: AbortSignal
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
    if (signal?.aborted) {
      throw signal.reason instanceof Error ? signal.reason : new AgentAbortError();
    }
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
  if (err instanceof AgentTimeoutError) {
    return err.message;
  }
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
    thinkingLevel: ThinkingLevel;
    signal: AbortSignal;
    timeoutMs: number;
  }) => Promise<AsyncIterable<StreamEventLike>>;
  callbacks: AgentStreamCallbacks;
  signal?: AbortSignal;
  timeoutMs?: number;
  readOnlyContinuation?: boolean;
  alreadyChanged?: string[];
  skipAppendUserMessage?: boolean;
  onTiming?: (event: ChatTimingEvent) => void;
  logTimings?: boolean;
}

/**
 * Runtime-agnostic coach agent loop (works identically in Express and Cloudflare Workers).
 * Preserves thought steps, thought signatures, function calls, and function results across turns.
 */
export async function runCoachAgentTurn(opts: RunAgentOptions): Promise<ChatMessage> {
  const {
    store,
    runSync,
    userMessage,
    createStream,
    callbacks,
    readOnlyContinuation = false,
    alreadyChanged = [],
    skipAppendUserMessage = false,
    onTiming,
    logTimings = true,
  } = opts;

  const turnStart = nowMs();
  const timeoutMs = opts.timeoutMs ?? DEFAULT_CHAT_TIMEOUT_MS;
  const thinkingLevel = chooseThinkingLevel(userMessage);
  const { signal, didTimeout, cleanup } = mergeAbortSignals(opts.signal, timeoutMs);

  const emitTiming = (ev: ChatTimingEvent) => {
    onTiming?.(ev);
    if (logTimings) {
      // Zero message text, prompt content, tool arguments, or secrets logged here.
      console.log(JSON.stringify({ tag: 'chat_timing', ...ev }));
    }
  };

  let userSaved = skipAppendUserMessage;
  const toolEvents: ToolEvent[] = [];
  const changedEntities: string[] = [...alreadyChanged];
  let mutated = alreadyChanged.length > 0;
  let assistantText = '';
  let roundsCompleted = 0;

  try {
    callbacks.onStatus?.('thinking');

    if (!skipAppendUserMessage) {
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
      userSaved = true;
      callbacks.onUserSaved?.(userMsg);
    }

    throwIfAborted(signal, didTimeout);

    const ctxStart = nowMs();
    const todayKey = getIstDateKey();
    const weekStart = getWeekStartIst(todayKey);
    const lookbackIso = `${addDays(todayKey, -60)}T00:00:00.000Z`;

    // Compact, non-redundant read batch (no full catalog, solved history, or unbounded submission scan).
    const [
      history,
      notes,
      checkIns,
      acceptedTs,
      settings,
      syncLogs,
      existingWeekPlan,
      topics,
      existingToday,
      practiceSummary,
    ] = await Promise.all([
      store.listChatMessages(24),
      store.listLearnerNotes(15),
      store.listDailyCheckIns(addDays(todayKey, -60), todayKey),
      store.listAcceptedSubmissionTimestamps(lookbackIso),
      store.getSettings(),
      store.listSyncLogs(1),
      store.getWeeklyPlan(weekStart),
      store.listTopics(),
      store.listAssignmentsByDate(todayKey),
      store.getCompactPracticeSummary(),
    ]);

    const topicNameBySlug = new Map(topics.map((t) => [t.topicSlug, t.name]));
    let weekPlan = existingWeekPlan
      ? {
          ...existingWeekPlan,
          topicName:
            existingWeekPlan.topicName ||
            topicNameBySlug.get(existingWeekPlan.topicSlug) ||
            existingWeekPlan.topicSlug,
        }
      : await ensureWeeklyPlan(store, todayKey, { settings });

    let todayItems: DailyAssignment[] = [];
    let generatedPlan = false;
    if (existingToday.length > 0) {
      const todaySlugs = Array.from(new Set(existingToday.map((i) => i.slug)));
      const todayProblems = todaySlugs.length > 0 ? await store.getProblemsBySlugs(todaySlugs) : [];
      const probMap = new Map<string, Problem>(todayProblems.map((p) => [p.slug, p]));
      todayItems = existingToday.map((item) => ({
        ...item,
        problem: probMap.get(item.slug),
      }));
    } else if (settings.importCompleted) {
      generatedPlan = true;
      todayItems = await ensureDailyPlan(store, todayKey, new Date().toISOString(), {
        skipReconcile: false,
        settings,
        weekPlan,
      });
    }

    const contextMs = elapsedMs(ctxStart);
    emitTiming({
      phase: 'context',
      ms: contextMs,
      historyCount: history.length,
      todayCount: todayItems.length,
      generatedPlan,
    });

    const prior =
      !skipAppendUserMessage && history.length > 0
        ? history.slice(0, -1)
        : history.slice();

    const patternMemory = formatCompactPatternMemory(practiceSummary);
    const idleStatus = computeIdleStatus({
      todayKey,
      acceptedTimestamps: acceptedTs,
      checkIns,
      settings,
      latestSync: syncLogs[0] ?? null,
      pendingAssignments: todayItems,
      weekTopicName: weekPlan.topicName,
    });
    const todaySummary = formatTodaySnapshot(
      todayKey,
      weekPlan.topicName ?? weekPlan.topicSlug,
      settings.importCompleted,
      todayItems
    );
    const progressSummary = formatProgressSnapshot(
      practiceSummary,
      settings.profileTotalSolved,
      settings.importCompleted
    );
    const syncStatusSummary = formatSyncStatusSnapshot(settings, syncLogs[0] ?? null);
    const topicCoverageSummary = formatTopicCoverageSnapshot(practiceSummary, topics);
    const solvedProblemsSummary = formatSolvedProblemsSnapshot(
      practiceSummary,
      settings.importCompleted
    );
    const attemptedSummary = formatAttemptedSnapshot(practiceSummary);
    const revisionsSummary = formatActiveRevisionsSnapshot(practiceSummary);
    const recentCheckInsSummary = formatRecentCheckInsSnapshot(checkIns, todayKey);
    const systemInstruction = buildCoachSystemInstruction({
      syncStatusSummary,
      todaySummary,
      progressSummary,
      topicCoverageSummary,
      revisionsSummary,
      attemptedSummary,
      solvedProblemsSummary,
      patternMemory,
      recentCheckInsSummary,
      learnerNotes: formatLearnerNotesForPrompt(notes),
      idleStatus: formatIdleStatusForPrompt(idleStatus),
      readOnlyContinuation,
      alreadyChanged,
    });

    let workingInput: Array<Record<string, unknown>> = prior.map((m, i) => ({
      type: m.role === 'user' ? 'user_input' : 'model_output',
      content: [{ type: 'text', text: formatPriorChatMessage(m, prior.length - 1 - i) }],
    }));

    if (!skipAppendUserMessage) {
      workingInput.push({
        type: 'user_input',
        content: [{ type: 'text', text: userMessage }],
      });
    } else if (readOnlyContinuation) {
      const changedHint =
        alreadyChanged.length > 0 ? ` Already completed: ${alreadyChanged.join(' · ')}.` : '';
      workingInput.push({
        type: 'user_input',
        content: [
          {
            type: 'text',
            text: `Please finish your reply without repeating any changes.${changedHint}`,
          },
        ],
      });
    } else if (
      workingInput.length === 0 ||
      workingInput[workingInput.length - 1]?.type !== 'user_input'
    ) {
      workingInput.push({
        type: 'user_input',
        content: [{ type: 'text', text: userMessage }],
      });
    }

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      throwIfAborted(signal, didTimeout);
      const roundStart = nowMs();
      let firstTextMs: number | null = null;
      let roundTextChars = 0;

      const stream = await createStream({
        input: workingInput,
        systemInstruction,
        tools: GEMINI_FUNCTION_TOOLS,
        thinkingLevel,
        signal,
        timeoutMs: Math.max(1000, timeoutMs - elapsedMs(turnStart)),
      });

      const turn = await consumeInteractionStream(
        stream,
        (chunk) => {
          if (firstTextMs === null) {
            firstTextMs = elapsedMs(roundStart);
            callbacks.onStatus?.('writing');
          }
          roundTextChars += chunk.length;
          assistantText += chunk;
          callbacks.onDelta?.(chunk);
        },
        signal
      );

      roundsCompleted = round + 1;
      emitTiming({
        phase: 'model',
        round: round + 1,
        thinkingLevel,
        firstTextMs,
        totalMs: elapsedMs(roundStart),
        toolCallCount: turn.functionCalls.length,
        textChars: roundTextChars,
      });

      if (turn.functionCalls.length === 0) {
        break;
      }

      throwIfAborted(signal, didTimeout);
      callbacks.onStatus?.('checking');

      // Run contiguous read-only calls in parallel; keep mutating calls strictly sequential in order.
      // Preserve exact call ordering in `resultSteps`.
      const resultSteps = new Array<Record<string, unknown>>(turn.functionCalls.length);
      let idx = 0;
      while (idx < turn.functionCalls.length) {
        const call = turn.functionCalls[idx];
        if (!isToolMutating(call.name)) {
          let endIdx = idx + 1;
          while (endIdx < turn.functionCalls.length && !isToolMutating(turn.functionCalls[endIdx].name)) {
            endIdx++;
          }
          const batch = turn.functionCalls.slice(idx, endIdx);
          const isParallel = batch.length > 1;
          for (const c of batch) {
            callbacks.onToolStart?.(c.name, c.arguments);
          }
          const settled = await Promise.all(
            batch.map(async (c) => {
              const t0 = nowMs();
              const output = await executeCoachTool(c.name, c.arguments, { store, runSync });
              return { c, output, ms: elapsedMs(t0) };
            })
          );
          for (let offset = 0; offset < settled.length; offset++) {
            const { c, output, ms } = settled[offset];
            const trace: ToolEvent = {
              name: c.name as ToolEvent['name'],
              args: c.arguments,
              ok: output.ok,
              summary: output.summary,
            };
            toolEvents.push(trace);
            if (output.changedEntity) {
              changedEntities.push(output.changedEntity);
              mutated = true;
            }
            callbacks.onToolEnd?.(trace, output.changedEntity ?? null);
            emitTiming({
              phase: 'tool',
              round: round + 1,
              name: c.name,
              ms,
              parallel: isParallel,
              mutates: false,
              ok: output.ok,
            });
            resultSteps[idx + offset] = {
              type: 'function_result',
              call_id: c.id,
              name: c.name,
              result: JSON.stringify(output.data),
            };
          }
          idx = endIdx;
        } else {
          callbacks.onToolStart?.(call.name, call.arguments);
          const t0 = nowMs();
          if (readOnlyContinuation) {
            const skippedData = {
              skipped: true,
              reason: 'Skipped during retry so already-saved changes are not repeated.',
            };
            const trace: ToolEvent = {
              name: call.name as ToolEvent['name'],
              args: call.arguments,
              ok: true,
              summary: `Skipped ${call.name} during retry`,
            };
            toolEvents.push(trace);
            callbacks.onToolEnd?.(trace, null);
            emitTiming({
              phase: 'tool',
              round: round + 1,
              name: call.name,
              ms: elapsedMs(t0),
              parallel: false,
              mutates: true,
              ok: true,
              skipped: true,
            });
            resultSteps[idx] = {
              type: 'function_result',
              call_id: call.id,
              name: call.name,
              result: JSON.stringify(skippedData),
            };
          } else {
            const output = await executeCoachTool(call.name, call.arguments, { store, runSync });
            const ms = elapsedMs(t0);
            const trace: ToolEvent = {
              name: call.name as ToolEvent['name'],
              args: call.arguments,
              ok: output.ok,
              summary: output.summary,
            };
            toolEvents.push(trace);
            if (output.changedEntity) {
              changedEntities.push(output.changedEntity);
              mutated = true;
            }
            callbacks.onToolEnd?.(trace, output.changedEntity ?? null);
            emitTiming({
              phase: 'tool',
              round: round + 1,
              name: call.name,
              ms,
              parallel: false,
              mutates: true,
              ok: output.ok,
            });
            resultSteps[idx] = {
              type: 'function_result',
              call_id: call.id,
              name: call.name,
              result: JSON.stringify(output.data),
            };
          }
          idx++;
        }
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
    emitTiming({
      phase: 'turn',
      totalMs: elapsedMs(turnStart),
      rounds: roundsCompleted,
      toolCount: toolEvents.length,
      thinkingLevel,
      aborted: false,
      timedOut: false,
      mutated,
    });
    callbacks.onDone?.(assistantMsg);
    return assistantMsg;
  } catch (err) {
    const timedOut = didTimeout() || err instanceof AgentTimeoutError;
    const aborted = !timedOut && (opts.signal?.aborted || isAbortLikeError(err));
    emitTiming({
      phase: 'turn',
      totalMs: elapsedMs(turnStart),
      rounds: roundsCompleted,
      toolCount: toolEvents.length,
      thinkingLevel,
      aborted: Boolean(aborted),
      timedOut,
      mutated,
    });

    if (timedOut) {
      const msg = mutated
        ? 'Algorythm took too long to finish replying. Any changes shown above are already saved—tap Retry to finish without repeating them.'
        : 'Algorythm took too long to reply. Tap Retry to try again.';
      const meta: AgentErrorMeta = {
        timedOut: true,
        aborted: false,
        mutated,
        changedEntities,
        userSaved,
      };
      callbacks.onError?.(msg, meta);
      throw new AgentTimeoutError(msg);
    }

    if (aborted) {
      const msg = 'Reply was stopped before it finished.';
      callbacks.onError?.(msg, {
        timedOut: false,
        aborted: true,
        mutated,
        changedEntities,
        userSaved,
      });
      throw new AgentAbortError(msg);
    }

    throw err;
  } finally {
    cleanup();
  }
}
