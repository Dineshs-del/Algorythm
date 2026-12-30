import crypto from 'node:crypto';
import type { Response } from 'express';
import { formatAgentError, runCoachAgentTurn } from '../shared/agent-runner.ts';
import type { CoachStore } from '../shared/db-interface.ts';
import type { LeetCodeCreds } from '../shared/leetcode-core.ts';
import {
  createProviderStream,
  resolveAiProvider,
  type ResolvedAiProvider,
} from '../shared/llm-provider.ts';
import type {
  AgentRole,
  ChatMessage,
  ChatRequestRecord,
  ChatRoutingInfo,
  SyncResult,
  TutorThread,
} from '../shared/types.ts';

const activeChatControllers = new Map<string, AbortController>();

export function stopActiveChatRequest(requestId: string): boolean {
  const controller = activeChatControllers.get(requestId);
  if (!controller) return false;
  controller.abort();
  return true;
}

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
  if (res.writableEnded || res.destroyed) return;
  try {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  } catch {
    // Client closed tab/connection; keep server agent running to finish and save reply!
  }
}

export interface StreamCoachOptions {
  requestId?: string;
  readOnlyContinuation?: boolean;
  alreadyChanged?: string[];
  skipAppendUserMessage?: boolean;
  role?: AgentRole;
  problemSlug?: string | null;
  thread?: TutorThread | null;
  routing?: ChatRoutingInfo;
  leetcodeCreds?: LeetCodeCreds;
}

export function streamDirectCoachReply(
  res: Response,
  text: string,
  options: { requestId?: string; routing?: ChatRoutingInfo; thread?: TutorThread | null }
): void {
  const requestId = options.requestId?.trim() || `req_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  writeSse(res, 'status', { phase: 'writing', requestId, routing: options.routing });
  if (options.thread) {
    writeSse(res, 'thread_updated', { thread: options.thread, requestId });
  }
  writeSse(res, 'delta', { text, requestId });
  const message: ChatMessage = {
    id: `msg_${crypto.randomUUID()}`,
    role: 'assistant',
    content: text,
    toolEvents: [],
    changedEntities: [],
    origin: 'assistant',
    mood: 'waiting',
    agentRole: options.routing?.activeAgent ?? 'main',
    problemSlug: options.routing?.activeProblemSlug ?? null,
    createdAt: now,
  };
  writeSse(res, 'done', { message, requestId, routing: options.routing, direct: true });
  res.end();
}

export async function streamCoachReply(
  store: CoachStore,
  runSync: () => Promise<SyncResult>,
  userMessage: string,
  res: Response,
  options: StreamCoachOptions = {}
): Promise<void> {
  const requestId = options.requestId?.trim() || `req_${crypto.randomUUID()}`;
  const createdAt = new Date().toISOString();
  const role: AgentRole = options.role === 'tutor' && options.problemSlug ? 'tutor' : 'main';
  const problemSlug = role === 'tutor' ? (options.problemSlug ?? null) : null;

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  // Flush immediately so the client gets live streaming feedback before DB/model work.
  writeSse(res, 'status', { phase: 'thinking', requestId, routing: options.routing });
  if (options.thread) {
    writeSse(res, 'thread_updated', { thread: options.thread, requestId });
  }

  const provider = getActiveAiProvider();
  if (!provider.configured) {
    writeSse(res, 'error', {
      requestId,
      message:
        provider.kind === 'none'
          ? 'AI chat is turned off (AI_PROVIDER=none). Sync, planning, proactive check-ins, and reminders still work normally.'
          : 'No AI model key is configured right now. Sync, planning, proactive check-ins, and reminders keep working without it.',
    });
    res.end();
    return;
  }

  // IMPORTANT: Do NOT abort when client closes/switches tabs/closes app.
  // Only explicit POST /api/chat/stop cancels this controller.
  const abortController = new AbortController();
  activeChatControllers.set(requestId, abortController);

  const reqRecord: ChatRequestRecord = {
    requestId,
    status: 'running',
    userMessage,
    userMessageId: null,
    changedEntities: [...(options.alreadyChanged ?? [])],
    errorMessage: null,
    agentRole: role,
    problemSlug,
    createdAt,
    updatedAt: createdAt,
  };
  await store.upsertChatRequest(reqRecord);

  let errorEmitted = false;
  try {
    await runCoachAgentTurn({
      store,
      runSync,
      userMessage,
      createStream: (params) => createProviderStream(provider, params),
      signal: abortController.signal,
      readOnlyContinuation: options.readOnlyContinuation,
      alreadyChanged: options.alreadyChanged,
      skipAppendUserMessage: options.skipAppendUserMessage,
      role,
      problemSlug,
      thread: options.thread,
      leetcodeCreds: options.leetcodeCreds,
      onThreadUpdated: (thread) => writeSse(res, 'thread_updated', { thread, requestId }),
      shouldCancel: async () => {
        if (abortController.signal.aborted) return true;
        const latest = await store.getChatRequest(requestId);
        return latest?.status === 'cancelled';
      },
      callbacks: {
        onStatus: (phase) => writeSse(res, 'status', { phase, requestId, routing: options.routing }),
        onUserSaved: (message) => {
          reqRecord.userMessageId = message.id;
          reqRecord.updatedAt = new Date().toISOString();
          void store.upsertChatRequest({ ...reqRecord }).catch(() => {});
          writeSse(res, 'user_saved', { message, requestId, routing: options.routing });
        },
        onDelta: (text) => writeSse(res, 'delta', { text, requestId }),
        onToolStart: (name, args) => writeSse(res, 'tool_start', { name, args, requestId }),
        onToolEnd: (event, changedEntity) => {
          if (changedEntity) {
            reqRecord.changedEntities = [...reqRecord.changedEntities, changedEntity];
            reqRecord.updatedAt = new Date().toISOString();
            void store.upsertChatRequest({ ...reqRecord }).catch(() => {});
          }
          writeSse(res, 'tool_end', { event, changedEntity, requestId });
        },
        onDone: (message) => {
          reqRecord.status = 'done';
          reqRecord.changedEntities = [...message.changedEntities];
          reqRecord.errorMessage = null;
          reqRecord.updatedAt = new Date().toISOString();
          void store.upsertChatRequest({ ...reqRecord }).catch(() => {});
          writeSse(res, 'done', { message, requestId, routing: options.routing });
        },
        onError: (message, meta) => {
          errorEmitted = true;
          reqRecord.status = meta?.aborted ? 'cancelled' : 'error';
          reqRecord.changedEntities = meta?.changedEntities ?? reqRecord.changedEntities;
          reqRecord.errorMessage = message;
          reqRecord.updatedAt = new Date().toISOString();
          void store.upsertChatRequest({ ...reqRecord }).catch(() => {});
          writeSse(res, 'error', { message, requestId, ...(meta ?? {}) });
        },
      },
    });
  } catch (err) {
    if (!errorEmitted) {
      const msg = formatAgentError(err);
      reqRecord.status = abortController.signal.aborted ? 'cancelled' : 'error';
      reqRecord.errorMessage = msg;
      reqRecord.updatedAt = new Date().toISOString();
      await store.upsertChatRequest({ ...reqRecord }).catch(() => {});
      writeSse(res, 'error', {
        requestId,
        message: msg,
        aborted: abortController.signal.aborted,
        mutated: reqRecord.changedEntities.length > 0,
        changedEntities: reqRecord.changedEntities,
      });
    }
  } finally {
    activeChatControllers.delete(requestId);
    if (!res.writableEnded) res.end();
  }
}
