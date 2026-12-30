import {
  canSendProactiveUpdate,
  composeProactiveMessage,
  computeIdleStatus,
  containsLikelySecret,
  getIstDayStartIso,
  isQuietHoursIst,
  makeProactiveChatMessage,
  shouldAskSolveExplanation,
  type ProactiveMessage,
} from '../shared/algorythm.ts';
import {
  formatAgentError,
  runCoachAgentTurn,
} from '../shared/agent-runner.ts';
import {
  ensureTutorThreadForProblem,
  routeIncomingChatMessage,
  syncRevisionFoldingForThread,
} from '../shared/agent-router.ts';
import { TOOL_DEFINITIONS, executeCoachTool } from '../shared/agent-tools.ts';
import {
  ensureProblemStatement,
  probeLeetCodeCore,
  runFullImportBatchCore,
  runIncrementalSyncCore,
} from '../shared/leetcode-core.ts';
import {
  createProviderStream,
  resolveAiProvider,
} from '../shared/llm-provider.ts';
import { HINT_LADDER_STEPS, checkNeedsPatternLesson } from '../shared/tutor-pedagogy.ts';
import {
  checkLoginLockout,
  clearFailedLogins,
  hashClientIdentifier,
  recordFailedLogin,
} from '../shared/auth-lockout.ts';
import {
  buildOnboardingProfile,
  buildRoadmap,
  computeTopicMastery,
  generatePatternQuiz,
  getNextUnmasteredTopicSlug,
  gradePatternQuiz,
  isExamModeActive,
  normalizeExamModeRange,
} from '../shared/learning-system.ts';
import {
  applyDailyTargetChange,
  computeProgress,
  computeSolvedOverview,
  ensureDailyPlan,
  ensureWeeklyPlan,
  finalizeWeekAndPlanNext,
  getSkipDayStatus,
  listBacklogAssignments,
  markProblemHard,
  setWeekTopicAndReplan,
  skipTodayProblems,
  swapAssignedProblem,
} from '../shared/planner.ts';
import { resolveTopicSlug } from '../shared/seed.ts';
import {
  addDays,
  buildReminderDedupeKey,
  formatIstTimestamp,
  getIstDateKey,
  isWithinReminderWindow,
  parseHHMM,
} from '../shared/timezone.ts';
import {
  isAuthorizedPrivateChat,
  processTelegramUpdate,
  sendProactiveToTelegram,
  validateTelegramInitData,
  verifyWebhookSecret,
  type TelegramUpdate,
} from '../shared/telegram.ts';
import type {
  AgentRole,
  ChatMessage,
  ChatRequestRecord,
  ChatRoutingInfo,
  LearnerNoteCategory,
  SyncResult,
  TutorThread,
} from '../shared/types.ts';
import { sendWebPushViaFetch } from '../shared/webpush-crypto.ts';
import { D1CoachStore, type D1Database } from './d1-store.ts';

export interface Env {
  DB: D1Database;
  ASSETS: { fetch(req: Request): Promise<Response> };
  LEETCODE_SESSION?: string;
  LEETCODE_CSRF_TOKEN?: string;
  AI_PROVIDER?: string;
  AI_API_KEY?: string;
  AI_BASE_URL?: string;
  AI_MODEL?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  APP_PASSPHRASE?: string;
  MCP_TOKEN?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  TELEGRAM_CHAT_ID?: string;
}

interface WorkerExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

const SESSION_COOKIE_NAME = 'lc_coach_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30;
const MCP_PROTOCOL_VERSION = '2025-03-26';

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(Math.floor(hex.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return bytesToHex(new Uint8Array(digest));
}

async function hashPassphraseWeb(
  passphrase: string,
  saltHex?: string
): Promise<{ hash: string; salt: string }> {
  const saltBytes = saltHex ? hexToBytes(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const saltBuffer = new Uint8Array(saltBytes).buffer;
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derived = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBuffer, iterations: 100_000, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  return { hash: bytesToHex(new Uint8Array(derived)), salt: bytesToHex(saltBytes) };
}

function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function makeSessionCookie(token: string, clear = false): string {
  if (clear) {
    return `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`;
  }
  const expires = new Date(Date.now() + SESSION_TTL_MS).toUTCString();
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${Math.floor(
    SESSION_TTL_MS / 1000
  )}; Expires=${expires}; HttpOnly; Secure; SameSite=None; Partitioned`;
}

function isSameOriginOrCustomHeader(req: Request, url: URL): boolean {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return true;
  if (req.headers.get('x-requested-with') === 'LeetCodeCoach') return true;
  const origin = req.headers.get('origin');
  if (!origin) return true;
  try {
    return new URL(origin).host.toLowerCase() === url.host.toLowerCase();
  } catch {
    return false;
  }
}

async function isAuthenticated(store: D1CoachStore, req: Request): Promise<boolean> {
  const nowIso = new Date().toISOString();
  const auth = req.headers.get('authorization');
  if (auth?.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    if (token && (await store.hasValidSession(await sha256Hex(token), nowIso))) return true;
  }
  const cookies = parseCookies(req.headers.get('cookie'));
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  if (cookieToken && (await store.hasValidSession(await sha256Hex(cookieToken), nowIso))) {
    return true;
  }
  return false;
}

async function issueSession(store: D1CoachStore): Promise<{ cookie: string; rawToken: string }> {
  const rawToken = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  await store.createSession(await sha256Hex(rawToken), expiresAt);
  return { cookie: makeSessionCookie(rawToken), rawToken };
}

async function issueSessionCookie(store: D1CoachStore): Promise<string> {
  return (await issueSession(store)).cookie;
}

function jsonResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return Response.json(data, { status, headers: extraHeaders });
}

function getPushEnv(env: Env) {
  return {
    publicKey: env.VAPID_PUBLIC_KEY,
    privateKey: env.VAPID_PRIVATE_KEY,
    subject: env.VAPID_SUBJECT,
  };
}

function getLeetCodeCreds(env: Env, savedUsername?: string | null) {
  return {
    session: env.LEETCODE_SESSION,
    csrf: env.LEETCODE_CSRF_TOKEN,
    username: savedUsername ?? null,
  };
}

function createAuthFailureHandler(store: D1CoachStore, env: Env) {
  return async (message: string) => {
    const settings = await store.getSettings();
    await store.updateSettings({ authWarning: message.slice(0, 300) });
    const lastNotified = settings.lastCookieWarningNotifiedAt
      ? new Date(settings.lastCookieWarningNotifiedAt).getTime()
      : 0;
    if (Date.now() - lastNotified > 12 * 60 * 60 * 1000) {
      await sendWebPushViaFetch(store, getPushEnv(env), {
        title: 'LeetCode cookie needs refresh',
        body: settings.leetcodeUsername
          ? 'Full-import cookie expired. Regular sync continues using your public username.'
          : 'Sync paused because LEETCODE_SESSION expired or was blocked. Existing solved data is preserved.',
        url: '/?screen=settings',
        tag: 'leetcode-auth-warning',
      });
      await store.updateSettings({ lastCookieWarningNotifiedAt: new Date().toISOString() });
    }
  };
}

async function runSync(
  store: D1CoachStore,
  env: Env,
  mode: 'incremental' | 'manual',
  savedUsername?: string | null
) {
  const username =
    savedUsername !== undefined ? savedUsername : (await store.getSettings()).leetcodeUsername;
  return runIncrementalSyncCore(store, getLeetCodeCreds(env, username), mode, {
    onAuthFailure: createAuthFailureHandler(store, env),
  });
}

function verifyMcpAuth(request: Request, url: URL, env: Env): { ok: boolean; status: number; error?: string } {
  const configured = env.MCP_TOKEN?.trim();
  if (!configured) {
    return { ok: false, status: 503, error: 'MCP_TOKEN is not configured.' };
  }
  // Option 1: Secret URL path (/mcp/<MCP_TOKEN>) — works with Claude custom connectors without beta headers
  if (url.pathname.startsWith('/mcp/')) {
    let presented = '';
    try {
      presented = decodeURIComponent(url.pathname.slice('/mcp/'.length)).trim();
    } catch {
      return { ok: false, status: 401, error: 'Invalid MCP secret URL.' };
    }
    return constantTimeEquals(presented, configured)
      ? { ok: true, status: 200 }
      : { ok: false, status: 401, error: 'Invalid MCP secret URL.' };
  }
  // Option 2: Bearer / x-mcp-token header on /mcp
  const authHeader = request.headers.get('authorization');
  const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const custom = request.headers.get('x-mcp-token')?.trim() ?? '';
  const presented = bearer || custom;
  return constantTimeEquals(presented, configured)
    ? { ok: true, status: 200 }
    : { ok: false, status: 401, error: 'Invalid or missing MCP bearer token.' };
}

async function handleMcpRequest(
  request: Request,
  url: URL,
  store: D1CoachStore,
  env: Env
): Promise<Response> {
  const auth = verifyMcpAuth(request, url, env);
  if (!auth.ok) return jsonResponse({ error: auth.error }, auth.status);
  if (request.method === 'DELETE') return new Response(null, { status: 204 });
  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Use POST for stateless MCP requests.' }, 405);
  }

  const body = (await request.json()) as
    | { jsonrpc: '2.0'; id?: string | number | null; method: string; params?: Record<string, unknown> }
    | Array<{ jsonrpc: '2.0'; id?: string | number | null; method: string; params?: Record<string, unknown> }>;

  const handleOne = async (msg: {
    jsonrpc: '2.0';
    id?: string | number | null;
    method: string;
    params?: Record<string, unknown>;
  }) => {
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return { jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32600, message: 'Invalid JSON-RPC request' } };
    }
    switch (msg.method) {
      case 'initialize':
        return {
          jsonrpc: '2.0',
          id: msg.id ?? null,
          result: {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'leetcode-coach-mcp', version: '1.0.0' },
          },
        };
      case 'notifications/initialized':
        return null;
      case 'ping':
        return { jsonrpc: '2.0', id: msg.id ?? null, result: {} };
      case 'tools/list':
        return {
          jsonrpc: '2.0',
          id: msg.id ?? null,
          result: {
            tools: TOOL_DEFINITIONS.map((t) => ({
              name: t.name,
              description: t.description,
              inputSchema: t.jsonSchema,
            })),
          },
        };
      case 'tools/call': {
        const out = await executeCoachTool(
          String(msg.params?.name ?? ''),
          msg.params?.arguments ?? {},
          { store, runSync: () => runSync(store, env, 'manual') }
        );
        return {
          jsonrpc: '2.0',
          id: msg.id ?? null,
          result: {
            content: [{ type: 'text', text: JSON.stringify(out.data, null, 2) }],
            isError: !out.ok,
          },
        };
      }
      default:
        return { jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32601, message: `Method not found: ${msg.method}` } };
    }
  };

  if (Array.isArray(body)) {
    const results = (await Promise.all(body.map(handleOne))).filter(Boolean);
    return results.length === 0 ? new Response(null, { status: 202 }) : jsonResponse(results);
  }
  const result = await handleOne(body);
  return result === null ? new Response(null, { status: 202 }) : jsonResponse(result);
}

interface ChatStreamOptions {
  requestId?: string;
  readOnlyContinuation?: boolean;
  alreadyChanged?: string[];
  skipAppendUserMessage?: boolean;
  role?: AgentRole;
  problemSlug?: string | null;
  thread?: TutorThread | null;
  routing?: ChatRoutingInfo;
  ctx?: WorkerExecutionContext;
}

function handleDirectChatReply(
  text: string,
  options: { requestId?: string; routing?: ChatRoutingInfo; thread?: TutorThread | null }
): Response {
  const requestId = options.requestId?.trim() || `req_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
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
  const parts = [
    `event: status\ndata: ${JSON.stringify({ phase: 'writing', requestId, routing: options.routing })}\n\n`,
    options.thread
      ? `event: thread_updated\ndata: ${JSON.stringify({ thread: options.thread, requestId })}\n\n`
      : '',
    `event: delta\ndata: ${JSON.stringify({ text, requestId })}\n\n`,
    `event: done\ndata: ${JSON.stringify({ message, requestId, routing: options.routing, direct: true })}\n\n`,
  ];
  return new Response(parts.join(''), {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}

function handleChatStream(
  store: D1CoachStore,
  env: Env,
  userMessage: string,
  options: ChatStreamOptions = {}
): Response {
  const encoder = new TextEncoder();
  const provider = resolveAiProvider(env);
  const requestId = options.requestId?.trim() || `req_${crypto.randomUUID()}`;
  const createdAt = new Date().toISOString();

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  let writerClosed = false;

  const safeClose = async () => {
    if (writerClosed) return;
    writerClosed = true;
    try {
      await writer.close();
    } catch {
      // client disconnected
    }
  };

  const writeSse = (event: string, data: unknown) => {
    if (writerClosed) return;
    writer
      .write(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
      .catch(() => {
        // Client closed tab/app — keep Worker task running via waitUntil!
        writerClosed = true;
      });
  };

  const runTask = async () => {
    const role: AgentRole = options.role === 'tutor' && options.problemSlug ? 'tutor' : 'main';
    const problemSlug = role === 'tutor' ? (options.problemSlug ?? null) : null;

    // Flush immediately so Cloudflare starts streaming bytes right away.
    writeSse('status', { phase: 'thinking', requestId, routing: options.routing });
    if (options.thread) {
      writeSse('thread_updated', { thread: options.thread, requestId });
    }

    if (!provider.configured) {
      writeSse('error', {
        requestId,
        message:
          provider.kind === 'none'
            ? 'AI chat is turned off (AI_PROVIDER=none). Sync, planning, proactive check-ins, and reminders still work normally.'
            : 'No AI model key is configured right now. Sync, planning, proactive check-ins, and reminders keep working without it.',
      });
      await safeClose();
      return;
    }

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

    // Never tie abortController to request.signal; only explicit POST /api/chat/stop cancels via D1 status.
    const abortController = new AbortController();
    let errorEmitted = false;
    try {
      await runCoachAgentTurn({
        store,
        runSync: () => runSync(store, env, 'manual'),
        userMessage,
        createStream: (params) => createProviderStream(provider, params),
        signal: abortController.signal,
        readOnlyContinuation: options.readOnlyContinuation,
        alreadyChanged: options.alreadyChanged,
        skipAppendUserMessage: options.skipAppendUserMessage,
        role,
        problemSlug,
        thread: options.thread,
        leetcodeCreds: {
          session: env.LEETCODE_SESSION,
          csrf: env.LEETCODE_CSRF_TOKEN,
        },
        onThreadUpdated: (thread) => writeSse('thread_updated', { thread, requestId }),
        shouldCancel: async () => {
          const latest = await store.getChatRequest(requestId);
          if (latest?.status === 'cancelled') {
            abortController.abort();
            return true;
          }
          return false;
        },
        callbacks: {
          onStatus: (phase) => writeSse('status', { phase, requestId, routing: options.routing }),
          onUserSaved: (message) => {
            reqRecord.userMessageId = message.id;
            reqRecord.updatedAt = new Date().toISOString();
            void store.upsertChatRequest({ ...reqRecord }).catch(() => {});
            writeSse('user_saved', { message, requestId, routing: options.routing });
          },
          onDelta: (text) => writeSse('delta', { text, requestId }),
          onToolStart: (name, args) => writeSse('tool_start', { name, args, requestId }),
          onToolEnd: (event, changedEntity) => {
            if (changedEntity) {
              reqRecord.changedEntities = [...reqRecord.changedEntities, changedEntity];
              reqRecord.updatedAt = new Date().toISOString();
              void store.upsertChatRequest({ ...reqRecord }).catch(() => {});
            }
            writeSse('tool_end', { event, changedEntity, requestId });
          },
          onDone: (message) => {
            reqRecord.status = 'done';
            reqRecord.changedEntities = [...message.changedEntities];
            reqRecord.errorMessage = null;
            reqRecord.updatedAt = new Date().toISOString();
            void store.upsertChatRequest({ ...reqRecord }).catch(() => {});
            writeSse('done', { message, requestId, routing: options.routing });
          },
          onError: (message, meta) => {
            errorEmitted = true;
            reqRecord.status = meta?.aborted ? 'cancelled' : 'error';
            reqRecord.changedEntities = meta?.changedEntities ?? reqRecord.changedEntities;
            reqRecord.errorMessage = message;
            reqRecord.updatedAt = new Date().toISOString();
            void store.upsertChatRequest({ ...reqRecord }).catch(() => {});
            writeSse('error', { message, requestId, ...(meta ?? {}) });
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
        writeSse('error', {
          requestId,
          message: msg,
          aborted: abortController.signal.aborted,
          mutated: reqRecord.changedEntities.length > 0,
          changedEntities: reqRecord.changedEntities,
        });
      }
    } finally {
      await safeClose();
    }
  };

  const taskPromise = runTask();
  if (options.ctx?.waitUntil) {
    options.ctx.waitUntil(taskPromise);
  } else {
    void taskPromise;
  }

  return new Response(readable, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}

function getCapabilities(
  env: Env,
  settings: { lastSuccessfulSyncAt: string | null; leetcodeUsername?: string | null },
  pushDeviceCount: number
) {
  const provider = resolveAiProvider(env);
  const fullImportConfigured = Boolean(env.LEETCODE_SESSION?.trim());
  return {
    geminiConfigured: provider.configured,
    geminiModel: provider.model,
    aiProvider: provider.kind,
    leetcodeConfigured: fullImportConfigured || Boolean(settings.leetcodeUsername?.trim()),
    fullImportConfigured,
    pushConfigured: Boolean(env.VAPID_PUBLIC_KEY?.trim() && env.VAPID_PRIVATE_KEY?.trim()),
    vapidPublicKey: env.VAPID_PUBLIC_KEY?.trim() || null,
    mcpConfigured: Boolean(env.MCP_TOKEN?.trim()),
    telegramConfigured: Boolean(
      env.TELEGRAM_BOT_TOKEN?.trim() && env.TELEGRAM_CHAT_ID?.trim()
    ),
    pushDeviceCount,
    lastSuccessfulSyncLabel: formatIstTimestamp(settings.lastSuccessfulSyncAt),
  };
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx?: WorkerExecutionContext
  ): Promise<Response> {
    const url = new URL(request.url);
    const store = new D1CoachStore(env.DB);

    // 1. Remote MCP Streamable HTTP (/mcp or /mcp/<MCP_TOKEN>)
    if (url.pathname === '/mcp' || url.pathname.startsWith('/mcp/')) {
      await store.ensureSeeded();
      return handleMcpRequest(request, url, store, env);
    }

    // 1b. Private Telegram Bot webhook — verify secret & chat ID BEFORE any DB access
    if (url.pathname === '/api/telegram/webhook' && request.method === 'POST') {
      if (!env.TELEGRAM_WEBHOOK_SECRET?.trim()) {
        return jsonResponse({ error: 'Telegram webhook is not configured.' }, 503);
      }
      const presentedSecret = request.headers.get('x-telegram-bot-api-secret-token');
      if (!verifyWebhookSecret(presentedSecret, env.TELEGRAM_WEBHOOK_SECRET)) {
        return jsonResponse({ error: 'Unauthorized' }, 401);
      }

      let update: TelegramUpdate;
      try {
        update = (await request.json()) as TelegramUpdate;
      } catch {
        return jsonResponse({ error: 'Invalid JSON payload.' }, 400);
      }

      // Silently ignore any other user/chat with zero replies and zero DB writes
      if (!isAuthorizedPrivateChat(update, env.TELEGRAM_CHAT_ID)) {
        return jsonResponse({ ok: true });
      }

      await store.ensureSeeded();
      const claimed = await store.tryClaimTelegramUpdate(update.update_id);
      if (!claimed) {
        return jsonResponse({ ok: true, duplicate: true });
      }

      const provider = resolveAiProvider(env);
      const task = processTelegramUpdate(update, {
        store,
        config: {
          botToken: env.TELEGRAM_BOT_TOKEN,
          webhookSecret: env.TELEGRAM_WEBHOOK_SECRET,
          chatId: env.TELEGRAM_CHAT_ID,
        },
        runSync: () => runSync(store, env, 'manual'),
        leetcodeCreds: {
          session: env.LEETCODE_SESSION,
          csrf: env.LEETCODE_CSRF_TOKEN,
        },
        createAiStream: provider.configured
          ? (params) => createProviderStream(provider, params)
          : null,
      }).catch(() => {
        // Never leak internal errors or tokens to Telegram webhook responses
      });

      if (ctx?.waitUntil) {
        ctx.waitUntil(task);
      } else {
        await task;
      }
      return jsonResponse({ ok: true });
    }

    // 2. Step 1 LeetCode egress connectivity probe
    if (url.pathname === '/api/probe-leetcode') {
      const auth = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim() ?? '';
      if (!env.MCP_TOKEN || !constantTimeEquals(auth, env.MCP_TOKEN)) {
        return jsonResponse({ error: 'Unauthorized' }, 401);
      }
      return jsonResponse(await probeLeetCodeCore(getLeetCodeCreds(env)));
    }

    if (!url.pathname.startsWith('/api/')) {
      return env.ASSETS.fetch(request);
    }

    await store.ensureSeeded();

    if (!isSameOriginOrCustomHeader(request, url)) {
      return jsonResponse({ error: 'Cross-origin request rejected.' }, 403);
    }

    // --- Unauthenticated auth routes ---
    if (url.pathname === '/api/auth/status' && request.method === 'GET') {
      const envPass = env.APP_PASSPHRASE?.trim() || null;
      const stored = await store.getAuthConfig();
      return jsonResponse({
        authenticated: await isAuthenticated(store, request),
        needsSetup: !envPass && !stored,
        passphraseSource: envPass ? 'env' : stored ? 'setup' : 'unset',
      });
    }

    if (url.pathname === '/api/auth/setup' && request.method === 'POST') {
      if (env.APP_PASSPHRASE?.trim()) {
        return jsonResponse({ error: 'Passphrase is managed by APP_PASSPHRASE secret.' }, 409);
      }
      if (await store.getAuthConfig()) {
        return jsonResponse({ error: 'Passphrase has already been configured.' }, 409);
      }
      const body = (await request.json()) as { passphrase?: string };
      const pass = String(body?.passphrase ?? '').trim();
      if (pass.length < 6) {
        return jsonResponse({ error: 'Choose a passphrase of at least 6 characters.' }, 400);
      }
      const { hash, salt } = await hashPassphraseWeb(pass);
      await store.setAuthConfig(hash, salt);
      const cookie = await issueSessionCookie(store);
      return jsonResponse({ ok: true }, 201, { 'Set-Cookie': cookie });
    }

    if (url.pathname === '/api/auth/login' && request.method === 'POST') {
      const body = (await request.json()) as { passphrase?: string };
      const pass = String(body?.passphrase ?? '');
      const clientIp =
        request.headers.get('cf-connecting-ip') ||
        request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
        'unknown';
      const ipKey = await hashClientIdentifier(clientIp);
      const lock = await checkLoginLockout(store, ipKey);
      if (lock.locked) {
        return jsonResponse({ error: lock.message }, 429, {
          'Retry-After': String(lock.retryAfterSeconds),
        });
      }
      const envPass = env.APP_PASSPHRASE?.trim();
      let valid = false;
      if (envPass) {
        valid = constantTimeEquals(pass, envPass);
      } else {
        const stored = await store.getAuthConfig();
        if (stored) {
          const { hash } = await hashPassphraseWeb(pass, stored.salt);
          valid = constantTimeEquals(hash, stored.passphraseHash);
        }
      }
      if (!valid) {
        const nextLock = await recordFailedLogin(store, ipKey);
        if (nextLock.locked) {
          return jsonResponse({ error: nextLock.message }, 429, {
            'Retry-After': String(nextLock.retryAfterSeconds),
          });
        }
        return jsonResponse({ error: 'Incorrect passphrase.' }, 401);
      }
      await clearFailedLogins(store, ipKey);
      const cookie = await issueSessionCookie(store);
      return jsonResponse({ ok: true }, 200, { 'Set-Cookie': cookie });
    }

    if (url.pathname === '/api/auth/telegram' && request.method === 'POST') {
      let body: { initData?: string };
      try {
        body = (await request.json()) as { initData?: string };
      } catch {
        return jsonResponse({ error: 'Invalid JSON payload.' }, 400);
      }
      const check = await validateTelegramInitData(
        String(body?.initData ?? ''),
        env.TELEGRAM_BOT_TOKEN,
        env.TELEGRAM_CHAT_ID
      );
      if (!check.ok) {
        return jsonResponse({ error: check.reason }, 401);
      }
      const { cookie, rawToken } = await issueSession(store);
      return jsonResponse({ ok: true, sessionToken: rawToken }, 200, { 'Set-Cookie': cookie });
    }

    if (url.pathname === '/api/auth/logout' && request.method === 'POST') {
      const cookies = parseCookies(request.headers.get('cookie'));
      const rawToken = cookies[SESSION_COOKIE_NAME];
      if (rawToken) await store.deleteSession(await sha256Hex(rawToken));
      const authHeader = request.headers.get('authorization');
      if (authHeader?.startsWith('Bearer ')) {
        const bearer = authHeader.slice(7).trim();
        if (bearer) await store.deleteSession(await sha256Hex(bearer));
      }
      return jsonResponse({ ok: true }, 200, { 'Set-Cookie': makeSessionCookie('', true) });
    }

    // --- Protected API routes ---
    if (!(await isAuthenticated(store, request))) {
      return jsonResponse({ error: 'Authentication required.' }, 401);
    }

    const todayKey = getIstDateKey();

    try {
      if (url.pathname === '/api/state/summary' && request.method === 'GET') {
        const [today, progress, settings, syncLogs, topics, subs, skipDayStatus, problems, solvedList, tutorThreads, masteryRecords] = await Promise.all([
          ensureDailyPlan(store, todayKey),
          computeProgress(store, todayKey),
          store.getSettings(),
          store.listSyncLogs(10),
          store.listTopics(),
          store.listPushSubscriptions(),
          getSkipDayStatus(store, todayKey),
          store.listProblems(),
          store.listSolvedRecords(),
          store.listTutorThreads(),
          store.listPatternMastery(),
        ]);
        const backlog = await listBacklogAssignments(store, todayKey, { todayItems: today });
        const topicMastery = computeTopicMastery({
          topics,
          problems,
          solvedRecords: solvedList,
          tutorThreads,
          masteryRecords,
          overrides: settings.masteredTopicOverrides ?? [],
          activeTopicSlug: progress.weekPlan.topicSlug,
        });
        const roadmap = buildRoadmap({
          todayKey,
          settings,
          topics,
          problems,
          solvedRecords: solvedList,
          masteryStatuses: topicMastery,
        });
        return jsonResponse({
          dateKey: todayKey,
          today,
          backlog,
          skipDayStatus,
          examModeActive: isExamModeActive(settings, todayKey),
          topicMastery,
          roadmap,
          progress,
          settings,
          topics,
          lastSync: syncLogs[0] ?? null,
          syncLogs,
          capabilities: getCapabilities(env, settings, subs.length),
        });
      }

      if (url.pathname === '/api/today' && request.method === 'GET') {
        const [today, weekPlan, settings, skipDayStatus] = await Promise.all([
          ensureDailyPlan(store, todayKey),
          ensureWeeklyPlan(store, todayKey),
          store.getSettings(),
          getSkipDayStatus(store, todayKey),
        ]);
        const backlog = await listBacklogAssignments(store, todayKey, { todayItems: today });
        return jsonResponse({
          dateKey: todayKey,
          weekPlan,
          items: today,
          backlog,
          skipDayStatus,
          authWarning: settings.authWarning,
          publicSyncWarning: settings.publicSyncWarning,
        });
      }

      const todayAction = /^\/api\/today\/([^/]+)\/(hard|swap|skip)$/.exec(url.pathname);
      if (todayAction && request.method === 'POST') {
        const id = decodeURIComponent(todayAction[1]);
        const action = todayAction[2];
        if (action === 'hard') {
          const result = await markProblemHard(store, id, todayKey);
          return jsonResponse({
            ok: true,
            revision: result.revision,
            rampUpAssignment: result.rampUpAssignment,
            today: await ensureDailyPlan(store, todayKey),
          });
        }
        if (action === 'swap') {
          return jsonResponse({ ok: true, ...(await swapAssignedProblem(store, id, todayKey)) });
        }
        return jsonResponse({ ok: true, ...(await skipTodayProblems(store, todayKey, id)) });
      }

      if (url.pathname === '/api/today/skip-all' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          recordSkipDay?: boolean;
          force?: boolean;
          reason?: string;
        };
        if (body?.recordSkipDay) {
          const skipStatus = await getSkipDayStatus(store, todayKey);
          if (skipStatus.usedThisWeek && !skipStatus.usedToday && !body.force) {
            return jsonResponse(
              {
                needsConfirm: true,
                usedOn: skipStatus.usedOn,
                message: `You already used this week's free skip day on ${skipStatus.usedOn}. Skipping again will count as an idle day unless you cancel.`,
              },
              409
            );
          }
          const nowIso = new Date().toISOString();
          await store.upsertDailyCheckIn({
            dateKey: todayKey,
            kind: 'skip',
            summary: typeof body.reason === 'string' && body.reason.trim()
              ? body.reason.trim().slice(0, 240)
              : 'Skip day used from Today',
            createdAt: nowIso,
            updatedAt: nowIso,
          });
        }
        const result = await skipTodayProblems(store, todayKey);
        const skipDayStatus = await getSkipDayStatus(store, todayKey);
        return jsonResponse({ ok: true, ...result, skipDayStatus });
      }

      if (url.pathname === '/api/progress' && request.method === 'GET') {
        return jsonResponse(await computeProgress(store, todayKey));
      }

      if (url.pathname === '/api/solved' && request.method === 'GET') {
        const q = url.searchParams.get('q') ?? undefined;
        const topic = url.searchParams.get('topic') ?? undefined;
        const difficulty = url.searchParams.get('difficulty') ?? undefined;
        return jsonResponse(await computeSolvedOverview(store, { q, topic, difficulty }));
      }

      if (url.pathname === '/api/week/topic' && request.method === 'POST') {
        const body = (await request.json()) as { topic?: string };
        const slug = resolveTopicSlug(String(body?.topic ?? ''));
        if (!slug) return jsonResponse({ error: `Unknown topic "${body?.topic ?? ''}".` }, 400);
        return jsonResponse({ ok: true, ...(await setWeekTopicAndReplan(store, slug, todayKey)) });
      }

      if (url.pathname === '/api/settings' && request.method === 'GET') {
        const [settings, topics, syncLogs, subs] = await Promise.all([
          store.getSettings(),
          store.listTopics(),
          store.listSyncLogs(15),
          store.listPushSubscriptions(),
        ]);
        return jsonResponse({
          settings,
          topics,
          syncLogs,
          capabilities: getCapabilities(env, settings, subs.length),
        });
      }

      if (url.pathname === '/api/settings' && request.method === 'PUT') {
        const body = (await request.json()) as Record<string, unknown>;
        const patch: Record<string, unknown> = {};
        const needTopics = Array.isArray(body.topicOrder) || Array.isArray(body.masteredTopicOverrides);
        const validTopics = needTopics
          ? new Set((await store.listTopics()).map((t) => t.topicSlug))
          : null;
        if (Array.isArray(body.topicOrder) && validTopics) {
          patch.topicOrder = body.topicOrder.map(String).filter((s) => validTopics.has(s));
        }
        if (Array.isArray(body.masteredTopicOverrides) && validTopics) {
          patch.masteredTopicOverrides = Array.from(
            new Set(body.masteredTopicOverrides.map(String).filter((s) => validTopics.has(s)))
          );
        }
        for (const k of ['morningReminderTime', 'eveningPlanTime', 'eveningReminderTime', 'quietStartTime', 'quietEndTime'] as const) {
          if (typeof body[k] === 'string') {
            if (parseHHMM(String(body[k])) === null) {
              return jsonResponse({ error: `${k} must be HH:MM (24-hour IST).` }, 400);
            }
            patch[k] = body[k];
          }
        }
        const summaryTime =
          typeof body.mondaySummaryTime === 'string'
            ? body.mondaySummaryTime
            : typeof body.sundaySummaryTime === 'string'
              ? body.sundaySummaryTime
              : undefined;
        if (summaryTime !== undefined) {
          if (parseHHMM(summaryTime) === null) {
            return jsonResponse({ error: 'Monday summary time must be HH:MM (24-hour IST).' }, 400);
          }
          patch.mondaySummaryTime = summaryTime;
        }
        if (body.examMode && typeof body.examMode === 'object') {
          const em = body.examMode as Record<string, unknown>;
          const dateRe = /^\d{4}-\d{2}-\d{2}$/;
          const startDate = typeof em.startDate === 'string' && dateRe.test(em.startDate) ? em.startDate : null;
          const endDate = typeof em.endDate === 'string' && dateRe.test(em.endDate) ? em.endDate : null;
          const label = typeof em.label === 'string' ? em.label.trim().slice(0, 80) || null : null;
          patch.examMode = normalizeExamModeRange({
            enabled: Boolean(em.enabled),
            startDate,
            endDate,
            label,
          });
        }
        if (body.leetcodeUsername !== undefined) {
          const raw = body.leetcodeUsername === null ? '' : String(body.leetcodeUsername).trim();
          if (raw && (raw.length > 50 || !/^[A-Za-z0-9_-]+$/.test(raw))) {
            return jsonResponse(
              { error: 'LeetCode username can only contain letters, numbers, _ and -.' },
              400
            );
          }
          patch.leetcodeUsername = raw || null;
          patch.publicSyncWarning = null;
        }
        let updated = await store.updateSettings(patch);
        let today = undefined;
        let backlog = undefined;
        if (typeof body.dailyTarget === 'number' && Number.isInteger(body.dailyTarget)) {
          const clamped = Math.max(1, Math.min(6, body.dailyTarget));
          const targetResult = await applyDailyTargetChange(store, clamped, todayKey);
          updated = await store.getSettings();
          today = targetResult.today;
          backlog = await listBacklogAssignments(store, todayKey, { todayItems: today });
        }
        return jsonResponse({ ok: true, settings: updated, ...(today ? { today, backlog } : {}) });
      }

      if (url.pathname === '/api/onboarding/complete' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        if (body.skip === true) {
          const settings = await store.updateSettings({ onboardingCompleted: true });
          return jsonResponse({ ok: true, settings });
        }
        const dateRe = /^\d{4}-\d{2}-\d{2}$/;
        const javaConfidence = body.javaConfidence;
        if (javaConfidence !== 'beginner' && javaConfidence !== 'comfortable' && javaConfidence !== 'strong') {
          return jsonResponse({ error: 'Invalid Java confidence level.' }, 400);
        }
        const placementStart = typeof body.placementStart === 'string' && dateRe.test(body.placementStart)
          ? body.placementStart
          : '';
        const placementEnd = typeof body.placementEnd === 'string' && dateRe.test(body.placementEnd)
          ? body.placementEnd
          : '';
        if (!placementStart || !placementEnd) {
          return jsonResponse({ error: 'Please provide valid placement start and end dates (YYYY-MM-DD).' }, 400);
        }
        const minutesPerEvening = Math.max(20, Math.min(240, Math.round(Number(body.minutesPerEvening ?? 60))));
        const topicConfidence: Record<string, 'new' | 'rusty' | 'comfortable'> = {};
        if (body.topicConfidence && typeof body.topicConfidence === 'object') {
          for (const [k, v] of Object.entries(body.topicConfidence as Record<string, unknown>)) {
            if (v === 'new' || v === 'rusty' || v === 'comfortable') topicConfidence[k] = v;
          }
        }
        const quizAnswers: Record<string, string> = {};
        if (body.quizAnswers && typeof body.quizAnswers === 'object') {
          for (const [k, v] of Object.entries(body.quizAnswers as Record<string, unknown>)) {
            if (typeof v === 'string') quizAnswers[k] = v;
          }
        }
        const levelOverride =
          body.levelOverride === 'beginner' || body.levelOverride === 'intermediate' || body.levelOverride === 'advanced'
            ? body.levelOverride
            : null;
        const [topics, problems, solvedRecords] = await Promise.all([
          store.listTopics(),
          store.listProblems(),
          store.listSolvedRecords(),
        ]);
        const { profile, estimate } = buildOnboardingProfile({
          javaConfidence,
          topicConfidence,
          quizAnswers,
          minutesPerEvening,
          placementStart,
          placementEnd,
          levelOverride,
          solvedRecords,
          problems,
          topics,
        });
        const settings = await store.updateSettings({
          onboardingCompleted: true,
          onboardingProfile: profile,
          dailyTarget: estimate.recommendedDailyTarget,
          topicOrder: estimate.suggestedTopicOrder,
        });
        return jsonResponse({ ok: true, settings, profile, estimate });
      }

      if (url.pathname === '/api/roadmap' && request.method === 'GET') {
        const [settings, topics, problems, solvedRecords, tutorThreads, masteryRecords, weekPlan] =
          await Promise.all([
            store.getSettings(),
            store.listTopics(),
            store.listProblems(),
            store.listSolvedRecords(),
            store.listTutorThreads(),
            store.listPatternMastery(),
            ensureWeeklyPlan(store, todayKey),
          ]);
        const topicMastery = computeTopicMastery({
          topics,
          problems,
          solvedRecords,
          tutorThreads,
          masteryRecords,
          overrides: settings.masteredTopicOverrides ?? [],
          activeTopicSlug: weekPlan.topicSlug,
        });
        const roadmap = buildRoadmap({
          todayKey,
          settings,
          topics,
          problems,
          solvedRecords,
          masteryStatuses: topicMastery,
        });
        return jsonResponse({ roadmap, topicMastery, examModeActive: isExamModeActive(settings, todayKey) });
      }

      if (url.pathname === '/api/mastery/override' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          topicSlug?: string;
          mastered?: boolean;
          advanceWeek?: boolean;
        };
        const rawSlug = String(body.topicSlug ?? '').trim();
        if (!rawSlug) return jsonResponse({ error: 'topicSlug is required.' }, 400);
        const [settings, topics, problems, solvedRecords, tutorThreads, masteryRecords] =
          await Promise.all([
            store.getSettings(),
            store.listTopics(),
            store.listProblems(),
            store.listSolvedRecords(),
            store.listTutorThreads(),
            store.listPatternMastery(),
          ]);
        const resolved = resolveTopicSlug(rawSlug) ?? rawSlug;
        if (!topics.some((t) => t.topicSlug === resolved)) {
          return jsonResponse({ error: `Unknown topic "${rawSlug}".` }, 400);
        }
        const nextOverrides = new Set(settings.masteredTopicOverrides ?? []);
        if (body.mastered) nextOverrides.add(resolved);
        else nextOverrides.delete(resolved);
        const updatedSettings = await store.updateSettings({
          masteredTopicOverrides: Array.from(nextOverrides),
        });
        const weekPlan = await ensureWeeklyPlan(store, todayKey, { settings: updatedSettings, topics });
        const topicMastery = computeTopicMastery({
          topics,
          problems,
          solvedRecords,
          tutorThreads,
          masteryRecords,
          overrides: updatedSettings.masteredTopicOverrides ?? [],
          activeTopicSlug: weekPlan.topicSlug,
        });
        let nextWeekPlan = weekPlan;
        let today = undefined;
        if (body.mastered && body.advanceWeek && weekPlan.topicSlug === resolved) {
          const nextSlug = getNextUnmasteredTopicSlug(
            updatedSettings.topicOrder,
            resolved,
            topicMastery
          );
          if (nextSlug && nextSlug !== resolved) {
            const replanned = await setWeekTopicAndReplan(store, nextSlug, todayKey);
            nextWeekPlan = replanned.plan;
            today = replanned.today;
          }
        }
        return jsonResponse({
          ok: true,
          settings: updatedSettings,
          weekPlan: nextWeekPlan,
          topicMastery,
          ...(today ? { today } : {}),
        });
      }

      if (url.pathname === '/api/quiz/generate' && request.method === 'GET') {
        const questions = generatePatternQuiz(`${Date.now()}-${Math.random()}`, 5);
        return jsonResponse({ questions });
      }

      if (url.pathname === '/api/quiz/submit' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          questions?: Array<{
            id: string;
            clue: string;
            options: string[];
            correctPattern: string;
            explanation: string;
          }>;
          answers?: Record<string, string>;
        };
        if (!Array.isArray(body.questions) || body.questions.length === 0) {
          return jsonResponse({ error: 'Quiz questions are required.' }, 400);
        }
        const answers: Record<string, string> = {};
        if (body.answers && typeof body.answers === 'object') {
          for (const [k, v] of Object.entries(body.answers)) {
            if (typeof v === 'string') answers[k] = v;
          }
        }
        const graded = gradePatternQuiz(body.questions, answers);
        const session = {
          id: `quiz_${crypto.randomUUID()}`,
          score: graded.score,
          total: graded.total,
          results: graded.results,
          completedAt: new Date().toISOString(),
        };
        await store.insertQuizSession(session);
        const history = await store.listQuizSessions(10);
        return jsonResponse({ ok: true, session, history });
      }

      if (url.pathname === '/api/quiz/history' && request.method === 'GET') {
        const history = await store.listQuizSessions(10);
        return jsonResponse({ history });
      }

      if (url.pathname === '/api/sync' && request.method === 'POST') {
        return jsonResponse(await runSync(store, env, 'manual'));
      }

      if (url.pathname === '/api/sync/full-import' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as { reset?: boolean };
        return jsonResponse(
          await runFullImportBatchCore(store, getLeetCodeCreds(env), {
            batchSize: 50,
            resetCursor: Boolean(body?.reset),
            callbacks: { onAuthFailure: createAuthFailureHandler(store, env) },
          })
        );
      }

      if (url.pathname === '/api/push/subscribe' && request.method === 'POST') {
        const body = (await request.json()) as {
          endpoint?: string;
          keys?: { p256dh?: string; auth?: string };
          deviceLabel?: string;
        };
        if (!body?.endpoint || !body?.keys?.p256dh || !body?.keys?.auth) {
          return jsonResponse({ error: 'Invalid push subscription payload.' }, 400);
        }
        const now = new Date().toISOString();
        await store.upsertPushSubscription({
          endpoint: body.endpoint,
          p256dh: body.keys.p256dh,
          auth: body.keys.auth,
          deviceLabel: body.deviceLabel ?? null,
          createdAt: now,
          lastUsedAt: now,
        });
        return jsonResponse({ ok: true }, 201);
      }

      if (url.pathname === '/api/push/unsubscribe' && request.method === 'POST') {
        const body = (await request.json()) as { endpoint?: string };
        if (!body?.endpoint) return jsonResponse({ error: 'Endpoint required.' }, 400);
        await store.deletePushSubscription(body.endpoint);
        return jsonResponse({ ok: true });
      }

      if (url.pathname === '/api/push/test' && request.method === 'POST') {
        return jsonResponse(
          await sendWebPushViaFetch(store, getPushEnv(env), {
            title: 'Algorythm test notification',
            body: 'Notifications are working. Tapping opens Today.',
            url: '/?screen=today',
            tag: 'test-push',
          })
        );
      }

      if (url.pathname === '/api/tutor/threads' && request.method === 'GET') {
        const todayKey = getIstDateKey();
        const [threads, revisions, todayItems] = await Promise.all([
          store.listTutorThreads(50),
          store.listRevisions(),
          store.listAssignmentsByDate(todayKey),
        ]);
        const synced = await Promise.all(
          threads.map((t) => syncRevisionFoldingForThread(store, t, todayKey, revisions, todayItems))
        );
        return jsonResponse({ threads: synced });
      }

      const buildTutorDetailPayload = async (slug: string, markOpen: boolean) => {
        const todayKey = getIstDateKey();
        const thread = await ensureTutorThreadForProblem(store, slug, todayKey);
        if (markOpen) {
          await store.upsertChatRoutingState({
            channel: 'web',
            activeAgent: 'tutor',
            activeProblemSlug: thread.problemSlug,
            lastProblemSlug: thread.problemSlug,
            updatedAt: new Date().toISOString(),
          });
        }
        const [messages, foldedMessages, problem, statementRes] = await Promise.all([
          store.listTutorMessages(thread.id, { cycle: thread.activeCycle, limit: 80 }),
          thread.revisionFolded
            ? Promise.resolve([])
            : store.listTutorMessages(thread.id, { excludeCycle: thread.activeCycle, limit: 80 }),
          store.getProblem(thread.problemSlug),
          ensureProblemStatement(store, thread.problemSlug, {
            session: env.LEETCODE_SESSION,
            csrf: env.LEETCODE_CSRF_TOKEN,
          }),
        ]);
        const patternLesson = await checkNeedsPatternLesson(store, problem, thread.problemSlug);
        return {
          thread,
          messages,
          foldedMessages,
          revisionFolded: thread.revisionFolded,
          activeCycle: thread.activeCycle,
          statement: statementRes.record,
          statementError: statementRes.error,
          patternLesson,
          hintLadderSteps: HINT_LADDER_STEPS,
        };
      };

      if (url.pathname === '/api/tutor/threads/open' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as { slug?: string };
        const slug = String(body?.slug ?? '').trim();
        if (!slug) return jsonResponse({ error: 'Problem slug is required.' }, 400);
        return jsonResponse(await buildTutorDetailPayload(slug, true));
      }

      const stmtSaveMatch = /^\/api\/tutor\/threads\/([^/]+)\/statement$/.exec(url.pathname);
      if (stmtSaveMatch && request.method === 'POST') {
        const slug = decodeURIComponent(stmtSaveMatch[1]).trim().toLowerCase();
        if (!slug) return jsonResponse({ error: 'Problem slug is required.' }, 400);
        const body = (await request.json().catch(() => ({}))) as {
          statementText?: string;
          examplesText?: string;
          constraintsText?: string;
        };
        const statementText = String(body?.statementText ?? '').trim().slice(0, 12_000);
        const examplesText = String(body?.examplesText ?? '').trim().slice(0, 4_000);
        const constraintsText = String(body?.constraintsText ?? '').trim().slice(0, 2_000);
        if (statementText.length < 10) {
          return jsonResponse(
            { error: 'Please paste the problem statement (at least 10 characters).' },
            400
          );
        }
        if (
          containsLikelySecret(statementText) ||
          (examplesText && containsLikelySecret(examplesText)) ||
          (constraintsText && containsLikelySecret(constraintsText))
        ) {
          return jsonResponse(
            { error: 'Cannot save text that looks like a password, token, or API key.' },
            400
          );
        }
        const now = new Date().toISOString();
        const record = {
          slug,
          statementText,
          examplesText,
          constraintsText,
          sampleTestCase: '',
          source: 'user_pasted' as const,
          fetchedAt: now,
          updatedAt: now,
        };
        await store.upsertProblemStatement(record);
        return jsonResponse({ ok: true, statement: record });
      }

      const threadMatch = /^\/api\/tutor\/threads\/([^/]+)$/.exec(url.pathname);
      if (threadMatch && request.method === 'GET') {
        const slug = decodeURIComponent(threadMatch[1]).trim();
        if (!slug) return jsonResponse({ error: 'Problem slug is required.' }, 400);
        return jsonResponse(await buildTutorDetailPayload(slug, false));
      }

      if (url.pathname === '/api/chat' && request.method === 'GET') {
        const provider = resolveAiProvider(env);
        const [messages, latestRequest, routing, tutorThreads] = await Promise.all([
          store.listChatMessages(80),
          store.getLatestChatRequest(),
          store.getChatRoutingState('web'),
          store.listTutorThreads(30),
        ]);
        const activeRequest = latestRequest?.status === 'running' ? latestRequest : null;
        return jsonResponse({
          messages,
          activeRequest,
          latestRequest,
          routing,
          tutorThreads,
          geminiConfigured: provider.configured,
          geminiModel: provider.model,
          aiProvider: provider.kind,
        });
      }

      if (url.pathname === '/api/chat' && request.method === 'DELETE') {
        await store.clearChatMessages();
        return jsonResponse({ ok: true });
      }

      if (url.pathname === '/api/chat/stop' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as { requestId?: string };
        const requestId = String(body?.requestId ?? '').trim();
        if (!requestId) return jsonResponse({ error: 'requestId is required.' }, 400);
        const existing = await store.getChatRequest(requestId);
        if (existing && existing.status === 'running') {
          await store.upsertChatRequest({
            ...existing,
            status: 'cancelled',
            errorMessage: 'Stopped by user.',
            updatedAt: new Date().toISOString(),
          });
        }
        return jsonResponse({ ok: true, stopped: Boolean(existing) });
      }

      if (url.pathname === '/api/chat' && request.method === 'POST') {
        const body = (await request.json()) as {
          message?: string;
          requestId?: string;
          readOnlyRetry?: boolean;
          alreadyChanged?: string[];
          skipAppendUser?: boolean;
          agentRole?: 'main' | 'tutor';
          problemSlug?: string | null;
        };
        const msg = String(body?.message ?? '').trim();
        if (!msg) return jsonResponse({ error: 'Message cannot be empty.' }, 400);
        const alreadyChanged = Array.isArray(body?.alreadyChanged)
          ? body.alreadyChanged.map((v) => String(v)).filter(Boolean).slice(0, 20)
          : [];
        const todayKey = getIstDateKey();
        const decision = await routeIncomingChatMessage(
          store,
          'web',
          msg,
          todayKey,
          body?.agentRole === 'main' || body?.agentRole === 'tutor'
            ? { agentRole: body.agentRole, problemSlug: typeof body.problemSlug === 'string' ? body.problemSlug : null }
            : undefined
        );
        if (decision.kind === 'direct_reply') {
          return handleDirectChatReply(decision.text, {
            requestId: typeof body?.requestId === 'string' ? body.requestId : undefined,
            routing: decision.routing,
            thread: decision.thread,
          });
        }
        return handleChatStream(store, env, decision.message, {
          requestId: typeof body?.requestId === 'string' ? body.requestId : undefined,
          readOnlyContinuation: Boolean(body?.readOnlyRetry),
          alreadyChanged,
          skipAppendUserMessage: Boolean(body?.skipAppendUser),
          role: decision.role,
          problemSlug: decision.problemSlug,
          thread: decision.thread,
          routing: decision.routing,
          ctx,
        });
      }

      if (url.pathname === '/api/notes' && request.method === 'GET') {
        return jsonResponse({ notes: await store.listLearnerNotes(50) });
      }

      if (url.pathname === '/api/notes' && request.method === 'POST') {
        const body = (await request.json()) as {
          category?: string;
          content?: string;
          topic?: string | null;
        };
        const validCategories = new Set(['goal', 'weak_spot', 'stuck_reason', 'general']);
        const category = validCategories.has(String(body?.category ?? ''))
          ? (String(body.category) as LearnerNoteCategory)
          : 'general';
        const content = String(body?.content ?? '').trim().slice(0, 500);
        const topic = body?.topic ? String(body.topic).trim().slice(0, 80) : null;
        if (!content) return jsonResponse({ error: 'Note content cannot be empty.' }, 400);
        if (containsLikelySecret(content) || (topic && containsLikelySecret(topic))) {
          return jsonResponse(
            { error: "I can't save passwords, tokens, cookies, or API keys in learner notes." },
            400
          );
        }
        const now = new Date().toISOString();
        const note = {
          id: `note_${crypto.randomUUID()}`,
          category,
          content,
          topic,
          createdAt: now,
          updatedAt: now,
        };
        await store.upsertLearnerNote(note);
        return jsonResponse({ ok: true, note }, 201);
      }

      const noteMatch = /^\/api\/notes\/([^/]+)$/.exec(url.pathname);
      if (noteMatch && request.method === 'DELETE') {
        const id = decodeURIComponent(noteMatch[1]);
        const deleted = await store.deleteLearnerNote(id);
        return jsonResponse({ ok: true, deleted }, deleted ? 200 : 404);
      }

      return jsonResponse({ error: 'Not found' }, 404);
    } catch (err) {
      return jsonResponse(
        { error: err instanceof Error ? err.message : 'Internal server error' },
        500
      );
    }
  },

  async scheduled(_event: unknown, env: Env): Promise<void> {
    const store = new D1CoachStore(env.DB);
    await store.ensureSeeded();
    const now = new Date();
    const nowIso = now.toISOString();
    const todayKey = getIstDateKey(now);
    const settings = await store.getSettings();

    // 1. Every 30-min cron: incremental read-only LeetCode sync (cookie OR public username)
    const leetcodeConfigured = Boolean(
      env.LEETCODE_SESSION?.trim() || settings.leetcodeUsername?.trim()
    );
    let didSync = false;
    let syncResult: SyncResult | null = null;
    if (leetcodeConfigured) {
      syncResult = await runSync(store, env, 'incremental', settings.leetcodeUsername);
      didSync = true;
    }

    const needMorning = isWithinReminderWindow(now, settings.morningReminderTime, 30);
    const needEveningPlan = isWithinReminderWindow(now, settings.eveningPlanTime || '18:30', 30);
    const needEvening = isWithinReminderWindow(now, settings.eveningReminderTime, 30);
    const needMondaySummary = isWithinReminderWindow(now, settings.mondaySummaryTime, 30, 1);

    const topics = await store.listTopics();
    const weekPlan = await ensureWeeklyPlan(store, todayKey, { settings, topics });
    const today = await ensureDailyPlan(store, todayKey, nowIso, {
      skipReconcile: didSync,
      settings,
      weekPlan,
    });

    // Single D1 query covers both deduplication and daily proactive cap (max 4/day).
    const recentKeys = await store.getRecentNotificationKeys(getIstDayStartIso(todayKey));

    const sendProactive = async (
      dedupeKey: string,
      kind: string,
      msg: ProactiveMessage
    ) => {
      const [res, tgSent] = await Promise.all([
        sendWebPushViaFetch(store, getPushEnv(env), {
          title: msg.title,
          body: msg.body,
          url: msg.url,
          tag: dedupeKey,
        }),
        sendProactiveToTelegram(
          {
            botToken: env.TELEGRAM_BOT_TOKEN,
            chatId: env.TELEGRAM_CHAT_ID,
          },
          msg.chatText
        ),
      ]);
      await store.appendChatMessage(makeProactiveChatMessage(msg.chatText, msg.mood, nowIso));
      await store.recordNotificationSent(dedupeKey, kind, res.sent + tgSent);
      recentKeys.push(dedupeKey);
    };

    const examPaused = isExamModeActive(settings, todayKey);

    // 1b. Event-driven proactive check-ins (only outside IST quiet hours and exam mode)
    if (syncResult?.ok && !isQuietHoursIst(now, settings) && !examPaused) {
      if (syncResult.newlyMarkedSolved.length > 0) {
        const firstSlug = syncResult.newlyMarkedSolved[0];
        const [solvedProbs, solvedRecs] = await Promise.all([
          store.getProblemsBySlugs(syncResult.newlyMarkedSolved),
          store.getSolvedRecordsBySlugs([firstSlug]),
        ]);
        const titleBySlug = new Map(solvedProbs.map((p) => [p.slug, p.title]));
        const firstProb = solvedProbs.find((p) => p.slug === firstSlug);
        const askExplain = shouldAskSolveExplanation(recentKeys, todayKey, firstSlug, {
          difficulty: firstProb?.difficulty,
          failedAttempts: solvedRecs[0]?.failedAttempts ?? 0,
        });
        const solvedKey = askExplain
          ? `solved:${todayKey}:${firstSlug}:explain`
          : `solved:${todayKey}:${firstSlug}`;
        if (canSendProactiveUpdate(recentKeys, solvedKey, todayKey)) {
          const solvedTitles = syncResult.newlyMarkedSolved.map((s) => titleBySlug.get(s) ?? s);
          const msg = composeProactiveMessage({ kind: 'solved', solvedTitles, askExplain });
          await sendProactive(solvedKey, 'solved', msg);
        }
      }

      if (syncResult.failedAttemptSlugs.length > 0) {
        const uniqueFailed = Array.from(new Set(syncResult.failedAttemptSlugs));
        const failedRecords = await store.getSolvedRecordsBySlugs(uniqueFailed);
        const stuck = failedRecords.find((r) => r.status !== 'solved' && r.failedAttempts >= 2);
        if (stuck) {
          const hintKey = `stuck_hint:${todayKey}:${stuck.slug}`;
          if (canSendProactiveUpdate(recentKeys, hintKey, todayKey)) {
            const prob = await store.getProblem(stuck.slug);
            const msg = composeProactiveMessage({
              kind: 'stuck_hint',
              title: prob?.title ?? stuck.slug,
              slug: stuck.slug,
              pattern: prob?.curatedPattern || prob?.topicTags[0] || null,
              failedAttempts: stuck.failedAttempts,
            });
            await sendProactive(hintKey, 'stuck_hint', msg);
          }
        }
      }
    }

    // Respect quiet hours (default 22:00–07:30 IST) and Exam Mode for all scheduled proactive messages
    if (
      isQuietHoursIst(now, settings) ||
      examPaused ||
      (!needMorning && !needEveningPlan && !needEvening && !needMondaySummary)
    ) {
      return;
    }

    // Load idle-day & check-in state once for all windows in this tick (stays well under 50 D1 queries)
    const [syncLogs, acceptedTs, checkIns] = await Promise.all([
      store.listSyncLogs(1),
      store.listAcceptedSubmissionTimestamps(),
      store.listDailyCheckIns(addDays(todayKey, -60), todayKey),
    ]);
    const idleStatus = computeIdleStatus({
      todayKey,
      now,
      acceptedTimestamps: acceptedTs,
      checkIns,
      settings,
      latestSync: syncLogs[0] ?? null,
      leetcodeConfigured,
      pendingAssignments: today,
      weekTopicName: weekPlan.topicName,
    });
    const hasCheckInToday = checkIns.some((c) => c.dateKey === todayKey);

    // 2. Morning reminder (only after initial full import completes)
    if (needMorning && settings.importCompleted) {
      const key = buildReminderDedupeKey('morning', todayKey);
      if (canSendProactiveUpdate(recentKeys, key, todayKey)) {
        const pending = today.filter((a) => a.status === 'pending');
        const msg = composeProactiveMessage({
          kind: 'morning',
          topicName: weekPlan.topicName,
          pendingTitles: pending.map((a) => a.problem?.title ?? a.slug),
          idleStatus,
        });
        await sendProactive(key, 'morning', msg);
      }
    }

    // 2b. Evening plan (default 18:30 IST)
    if (needEveningPlan && settings.importCompleted) {
      const key = buildReminderDedupeKey('evening_plan', todayKey);
      if (canSendProactiveUpdate(recentKeys, key, todayKey)) {
        const pending = today.filter((a) => a.status === 'pending');
        const msg = composeProactiveMessage({
          kind: 'evening_plan',
          topicName: weekPlan.topicName,
          pendingTitles: pending.map((a) => a.problem?.title ?? a.slug),
          idleStatus,
        });
        await sendProactive(key, 'evening_plan', msg);
      }
    }

    // 3. Evening check-in (only after initial full import completes)
    if (needEvening && settings.importCompleted) {
      const key = buildReminderDedupeKey('evening', todayKey);
      if (!recentKeys.includes(key)) {
        const pending = today.filter((a) => a.status === 'pending');
        const shouldSend = pending.length > 0 || !hasCheckInToday;
        if (shouldSend && canSendProactiveUpdate(recentKeys, key, todayKey)) {
          const msg = composeProactiveMessage({
            kind: 'evening',
            pendingTitles: pending.map((a) => a.problem?.title ?? a.slug),
            hasCheckInToday,
            idleStatus,
          });
          await sendProactive(key, 'evening', msg);
        } else if (!shouldSend) {
          await store.recordNotificationSent(key, 'evening_all_done', 0);
          recentKeys.push(key);
        }
      }
    }

    // 4. Monday morning weekly review of the completed previous week
    // Do NOT pass Monday's weekPlan so finalizeWeekAndPlanNext summarizes the previous week!
    if (needMondaySummary) {
      const key = buildReminderDedupeKey('monday_summary', todayKey);
      if (canSendProactiveUpdate(recentKeys, key, todayKey)) {
        const { summary, nextPlan } = await finalizeWeekAndPlanNext(store, todayKey, {
          settings,
          topics,
          checkIns,
          idleStatus,
        });
        const msg = composeProactiveMessage({
          kind: 'weekly_summary',
          summary,
          nextTopicName: nextPlan.topicName,
        });
        await sendProactive(key, 'monday_summary', msg);
      }
    }
  },
};
