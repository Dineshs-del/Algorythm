import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { test } from 'node:test';
import {
  ALGORYTHM_PROACTIVE_DAILY_CAP,
  buildPatternStruggleSummary,
  buildWeeklyReview,
  canSendProactiveUpdate,
  composeProactiveMessage,
  computeIdleStatus,
  containsLikelySecret,
  isQuietHoursIst,
  shouldAskSolveExplanation,
} from '../shared/algorythm.ts';
import {
  chooseThinkingLevel,
  consumeInteractionStream,
  runCoachAgentTurn,
  type ChatTimingEvent,
  type StreamEventLike,
} from '../shared/agent-runner.ts';
import { TOOL_DEFINITIONS, executeCoachTool } from '../shared/agent-tools.ts';
import {
  probeLeetCodeCore,
  runFullImportBatchCore,
  runIncrementalSyncCore,
} from '../shared/leetcode-core.ts';
import { createProviderStream, resolveAiProvider } from '../shared/llm-provider.ts';
import { parseChatMarkdown } from '../shared/markdown.ts';
import {
  COACH_SYSTEM_INSTRUCTION,
  buildCoachSystemInstruction,
} from '../shared/system-prompt.ts';
import {
  computeProgress,
  computeSolvedOverview,
  computeTopicCoverage,
  ensureDailyPlan,
  ensureWeeklyPlan,
  finalizeWeekAndPlanNext,
  getVerifiedDifficulty,
  markProblemHard,
  reconcileSolvedAssignments,
  replacePreSolvedTodayAssignments,
  searchSolvedProblems,
  setWeekTopicAndReplan,
  skipTodayProblems,
  swapAssignedProblem,
} from '../shared/planner.ts';
import {
  TELEGRAM_MAX_MESSAGE_LENGTH,
  formatProgressTelegram,
  formatTodayTelegram,
  isAuthorizedPrivateChat,
  markdownToTelegramHtml,
  processTelegramUpdate,
  splitTelegramMessage,
  validateTelegramInitData,
  verifyWebhookSecret,
} from '../shared/telegram.ts';
import {
  AUTO_SYNC_COOLDOWN_MS,
  BUNNY_FRAME_FOV_DEG,
  clampBunnyPosition,
  computeBunnyFraming,
  computeSafeInsets,
  shouldAutoSync,
  snapBunnyToNearestEdge,
} from '../src/lib/bunny-layout.ts';
import {
  addDays,
  buildReminderDedupeKey,
  getIstDateKey,
  getIstDayOfWeek,
  getIstTimeString,
  getWeekStartIst,
  isWithinReminderWindow,
} from '../shared/timezone.ts';
import { hashPassphrase, safeCompareHex } from '../server/auth.ts';
import { createMcpHandler } from '../server/mcp.ts';
import { SqliteCoachStore } from '../server/sqlite-store.ts';
import { D1CoachStore, type D1Database } from '../worker/d1-store.ts';
import worker from '../worker/index.ts';

async function makeTestStore(): Promise<SqliteCoachStore> {
  const store = new SqliteCoachStore(':memory:');
  await store.ensureSeeded();
  // Offline planner unit tests assume initial LeetCode import has already completed.
  await store.updateSettings({ importCompleted: true });
  return store;
}

test('IST timezone conversion and UTC boundary handling', () => {
  // 2026-12-20 19:00 UTC === 2026-12-21 00:30 IST (next calendar day!)
  const utc = new Date('2026-12-20T19:00:00.000Z');
  assert.equal(getIstDateKey(utc), '2026-12-21');
  assert.equal(getIstTimeString(utc), '00:30');
  assert.equal(getIstDayOfWeek(utc), 1); // Monday in IST (Sunday in UTC)
  assert.equal(getWeekStartIst('2026-12-21'), '2026-12-21');
  assert.equal(getWeekStartIst('2026-12-20'), '2026-12-14'); // Sunday belongs to previous Mon week
});

test('IST reminder windows and Sunday 7 PM summary check', () => {
  // 08:05 IST === 02:35 UTC
  const morningUtc = new Date('2026-12-21T02:35:00.000Z');
  assert.equal(isWithinReminderWindow(morningUtc, '08:00', 15), true);
  assert.equal(isWithinReminderWindow(morningUtc, '21:00', 15), false);

  // Sunday 19:05 IST === Sunday 13:35 UTC
  const sundayEveUtc = new Date('2026-12-20T13:35:00.000Z');
  assert.equal(getIstDayOfWeek(sundayEveUtc), 0);
  assert.equal(isWithinReminderWindow(sundayEveUtc, '19:00', 15, 0), true);
  assert.equal(isWithinReminderWindow(morningUtc, '19:00', 15, 0), false);

  assert.equal(buildReminderDedupeKey('evening', '2026-12-21'), 'evening:2026-12-21');
});

test('Planner assigns only unsolved, free problems starting with Strings', async () => {
  const store = await makeTestStore();
  // Mark the first curated Strings problem solved and another one paid-only
  await store.upsertSolvedRecord({
    slug: 'valid-anagram',
    status: 'solved',
    firstAcceptedAt: '2026-12-01T10:00:00.000Z',
    lastAcceptedAt: '2026-12-01T10:00:00.000Z',
    failedAttempts: 0,
    lastFailedAt: null,
    updatedAt: '2026-12-01T10:00:00.000Z',
  });
  const ransom = await store.getProblem('ransom-note');
  assert.ok(ransom);
  await store.upsertProblem({ ...ransom, paidOnly: true });

  const plan = await ensureWeeklyPlan(store, '2026-12-21');
  assert.equal(plan.topicSlug, 'strings');

  const today = await ensureDailyPlan(store, '2026-12-21', '2026-12-21T02:30:00.000Z');
  assert.equal(today.length, 3);
  assert.ok(!today.some((a) => a.slug === 'valid-anagram'), 'Must not assign already-solved problem');
  assert.ok(!today.some((a) => a.slug === 'ransom-note'), 'Must not assign paid-only problem');
  store.close();
});

test('Carry-over preserves unfinished problems and never exceeds 3 in one day', async () => {
  const store = await makeTestStore();
  const day1 = await ensureDailyPlan(store, '2026-12-21', '2026-12-21T02:30:00.000Z');
  assert.equal(day1.length, 3);

  // Leave all 3 unfinished; day 2 should carry over all 3 and NOT add a 4th
  const day2 = await ensureDailyPlan(store, '2026-12-22', '2026-12-22T02:30:00.000Z');
  assert.equal(day2.length, 3);
  assert.ok(day2.every((a) => a.source === 'carry_over'));
  assert.deepEqual(
    day2.map((a) => a.slug).sort(),
    day1.map((a) => a.slug).sort()
  );
  store.close();
});

test('Revision requires a NEW accepted submission after scheduled_at and advances 3 -> 7 -> 21', async () => {
  const store = await makeTestStore();
  const day1 = await ensureDailyPlan(store, '2026-12-21', '2026-12-21T02:30:00.000Z');
  const slug = day1[0].slug;

  // Previously solved on Dec 10
  await store.upsertSolvedRecord({
    slug,
    status: 'solved',
    firstAcceptedAt: '2026-12-10T10:00:00.000Z',
    lastAcceptedAt: '2026-12-10T10:00:00.000Z',
    failedAttempts: 0,
    lastFailedAt: null,
    updatedAt: '2026-12-10T10:00:00.000Z',
  });

  // Mark hard on Dec 21 -> due Dec 24 (stage 1, +3 days)
  const { revision } = await markProblemHard(store, slug, '2026-12-21', '2026-12-21T05:00:00.000Z');
  assert.equal(revision.dueDate, addDays('2026-12-21', 3));
  assert.equal(revision.stage, 1);

  // Skip Dec 21 assignments so Dec 24 starts clean and picks the revision
  const d1List = await store.listAssignmentsByDate('2026-12-21');
  for (const item of d1List) {
    await store.upsertAssignment({ ...item, status: 'skipped' });
  }

  const dec24 = await ensureDailyPlan(store, '2026-12-24', '2026-12-24T02:30:00.000Z');
  const revSlot = dec24.find((a) => a.slug === slug && a.source === 'revision');
  assert.ok(revSlot, 'Revision problem must be assigned on due date');

  // Reconciling with ONLY the old Dec 10 acceptance must NOT mark it solved
  const beforeNewAc = await reconcileSolvedAssignments(store, '2026-12-24T04:00:00.000Z');
  assert.ok(!beforeNewAc.includes(slug));

  // New acceptance on Dec 24 AFTER scheduledAt SHOULD mark it solved and queue stage 2 (+7 days)
  await store.upsertSolvedRecord({
    slug,
    status: 'solved',
    firstAcceptedAt: '2026-12-10T10:00:00.000Z',
    lastAcceptedAt: '2026-12-24T06:00:00.000Z',
    failedAttempts: 0,
    lastFailedAt: null,
    updatedAt: '2026-12-24T06:00:00.000Z',
  });
  const afterNewAc = await reconcileSolvedAssignments(store, '2026-12-24T06:30:00.000Z');
  assert.ok(afterNewAc.includes(slug));

  const nextRevs = await store.listRevisions();
  const stage2 = nextRevs.find((r) => r.slug === slug && r.stage === 2);
  assert.ok(stage2, 'Stage 2 revision should be scheduled');
  assert.equal(stage2.dueDate, addDays('2026-12-24', 7));
  store.close();
});

test('Changing week topic replans pending new problems and swap replaces one item', async () => {
  const store = await makeTestStore();
  await ensureDailyPlan(store, '2026-12-21', '2026-12-21T02:30:00.000Z');

  const changed = await setWeekTopicAndReplan(store, 'sliding-window', '2026-12-21');
  assert.equal(changed.plan.topicSlug, 'sliding-window');
  assert.equal(changed.today.length, 3);
  assert.equal(changed.today[0].problem?.curatedTopic, 'sliding-window');

  const target = changed.today[0];
  const swapped = await swapAssignedProblem(store, target.id, '2026-12-21');
  assert.ok(swapped.added);
  assert.notEqual(swapped.added.slug, target.slug);

  const progress = await computeProgress(store, '2026-12-21');
  assert.equal(progress.weekPlan.topicSlug, 'sliding-window');

  const finalized = await finalizeWeekAndPlanNext(store, '2026-12-27');
  assert.equal(finalized.nextPlan.topicSlug, 'stack'); // follows sliding-window
  store.close();
});

test('Passphrase scrypt hashing and constant-time compare work correctly', () => {
  const first = hashPassphrase('my-study-secret-2026');
  const match = hashPassphrase('my-study-secret-2026', first.salt);
  const wrong = hashPassphrase('wrong-secret', first.salt);
  assert.equal(safeCompareHex(first.hash, match.hash), true);
  assert.equal(safeCompareHex(first.hash, wrong.hash), false);
});

async function* fakeStream(events: StreamEventLike[]): AsyncIterable<StreamEventLike> {
  for (const ev of events) {
    yield ev;
  }
}

test('Streaming agent reconstructs tool calls from step.start + arguments_delta and preserves thought signatures', async () => {
  const store = await makeTestStore();
  await ensureDailyPlan(store, getIstDateKey());

  const seenInputs: Array<Array<Record<string, unknown>>> = [];
  let callIndex = 0;

  const assistantMsg = await runCoachAgentTurn({
    store,
    runSync: async () => ({
      ok: false,
      status: 'not_configured',
      mode: 'manual',
      fetchedCount: 0,
      solvedCount: 0,
      newlyMarkedSolved: [],
      failedAttemptSlugs: [],
      hasMore: false,
      cursorSkip: 0,
      message: 'not configured',
    }),
    userMessage: 'Change this week to sliding window',
    createStream: async ({ input }) => {
      seenInputs.push(input);
      if (callIndex++ === 0) {
        // Real SDK wire format: step.stop has NO `step` field!
        return fakeStream([
          { event_type: 'step.start', index: 0, step: { type: 'thought' } },
          { event_type: 'step.delta', index: 0, delta: { type: 'thought_summary', content: { type: 'text', text: 'Switching topic' } } },
          { event_type: 'step.delta', index: 0, delta: { type: 'thought_signature', signature: 'sig_abc123' } },
          { event_type: 'step.stop', index: 0 },
          { event_type: 'step.start', index: 1, step: { type: 'function_call', id: 'call_1', name: 'set_week_topic' } },
          { event_type: 'step.delta', index: 1, delta: { type: 'arguments_delta', arguments: '{"topic":"slid' } },
          { event_type: 'step.delta', index: 1, delta: { type: 'arguments_delta', arguments: 'ing window"}' } },
          { event_type: 'step.stop', index: 1 },
          { event_type: 'interaction.completed' },
        ]);
      }
      return fakeStream([
        { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
        { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Switched this week to Sliding Window.' } },
        { event_type: 'step.stop', index: 0 },
        { event_type: 'interaction.completed' },
      ]);
    },
    callbacks: {},
  });

  // 1. Tool actually ran with reconstructed streamed JSON args
  assert.equal(assistantMsg.toolEvents.length, 1);
  assert.equal(assistantMsg.toolEvents[0].name, 'set_week_topic');
  assert.equal(assistantMsg.toolEvents[0].ok, true);
  assert.deepEqual(assistantMsg.toolEvents[0].args, { topic: 'sliding window' });
  assert.equal(assistantMsg.changedEntities.length, 1);
  assert.equal(assistantMsg.content, 'Switched this week to Sliding Window.');

  // 2. Database actually updated
  const weekPlan = await ensureWeeklyPlan(store, getIstDateKey());
  assert.equal(weekPlan.topicSlug, 'sliding-window');

  // 3. Second turn input preserved thought step + signature + function_call + function_result
  assert.equal(seenInputs.length, 2);
  const continuation = seenInputs[1];
  const thoughtStep = continuation.find((s) => s.type === 'thought');
  assert.ok(thoughtStep, 'Thought step must be preserved across continuation');
  assert.equal(thoughtStep.signature, 'sig_abc123');
  assert.ok(continuation.some((s) => s.type === 'function_call' && s.id === 'call_1'));
  assert.ok(continuation.some((s) => s.type === 'function_result' && s.call_id === 'call_1'));

  // Sanity check standalone consumer too
  const parsed = await consumeInteractionStream(
    fakeStream([
      { event_type: 'step.start', index: 0, step: { type: 'function_call', id: 'c2', name: 'get_today' } },
      { event_type: 'step.delta', index: 0, delta: { type: 'arguments_delta', arguments: '{}' } },
      { event_type: 'step.stop', index: 0 },
    ])
  );
  assert.equal(parsed.functionCalls.length, 1);
  assert.equal(parsed.functionCalls[0].name, 'get_today');
  store.close();
});

test('Changing week topic preserves carried-over pending problems', async () => {
  const store = await makeTestStore();
  const day1 = await ensureDailyPlan(store, '2026-12-21', '2026-12-21T02:30:00.000Z');
  // Mark 2 solved so only 1 problem carries over to Dec 22
  await store.upsertAssignment({ ...day1[1], status: 'solved', completedAt: '2026-12-21T04:00:00.000Z' });
  await store.upsertAssignment({ ...day1[2], status: 'solved', completedAt: '2026-12-21T04:10:00.000Z' });
  const carriedSlug = day1[0].slug;

  const day2 = await ensureDailyPlan(store, '2026-12-22', '2026-12-22T02:30:00.000Z');
  assert.ok(day2.some((a) => a.slug === carriedSlug && a.source === 'carry_over'));

  const changed = await setWeekTopicAndReplan(store, 'binary-search', '2026-12-22');
  assert.ok(
    changed.today.some((a) => a.slug === carriedSlug && a.source === 'carry_over' && a.status === 'pending'),
    'Carried-over problem must NOT be deleted when switching week topic'
  );
  const newSlots = changed.today.filter((a) => a.source === 'new' && a.status === 'pending');
  assert.equal(newSlots.length, 2);
  assert.ok(newSlots.every((a) => a.problem?.curatedTopic === 'binary-search'));
  store.close();
});

test('Skipping or swapping a revision resets it to pending so it returns the next day', async () => {
  const store = await makeTestStore();
  const slug = 'valid-anagram';
  await markProblemHard(store, slug, '2026-12-21', '2026-12-21T05:00:00.000Z');

  // Assign revision on due date (Dec 24)
  const dec24 = await ensureDailyPlan(store, '2026-12-24', '2026-12-24T02:30:00.000Z');
  const revSlot = dec24.find((a) => a.slug === slug && a.source === 'revision');
  assert.ok(revSlot && revSlot.revisionId);
  assert.equal((await store.getRevision(revSlot.revisionId))?.status, 'assigned');

  // Skip the revision -> must return to pending
  await skipTodayProblems(store, '2026-12-24', revSlot.id);
  assert.equal((await store.getRevision(revSlot.revisionId))?.status, 'pending');

  // Next day (Dec 25) should pick it again, then swap it -> must return to pending again
  const dec25 = await ensureDailyPlan(store, '2026-12-25', '2026-12-25T02:30:00.000Z');
  const revSlot2 = dec25.find((a) => a.slug === slug && a.source === 'revision');
  assert.ok(revSlot2 && revSlot2.revisionId);
  await swapAssignedProblem(store, revSlot2.id, '2026-12-25');
  assert.equal((await store.getRevision(revSlot2.revisionId))?.status, 'pending');
  store.close();
});

test('Failed sync and unmatched skip do not report changedEntity', async () => {
  const store = await makeTestStore();
  await ensureDailyPlan(store, getIstDateKey());

  const unmatchedSkip = await executeCoachTool(
    'skip_today',
    { problem: 'does-not-exist-slug' },
    {
      store,
      runSync: async () => ({
        ok: false,
        status: 'auth_error',
        mode: 'manual',
        fetchedCount: 0,
        solvedCount: 0,
        newlyMarkedSolved: [],
        failedAttemptSlugs: [],
        hasMore: false,
        cursorSkip: 0,
        message: 'expired cookie',
      }),
    }
  );
  assert.equal(unmatchedSkip.ok, true);
  assert.equal(unmatchedSkip.changedEntity, undefined);

  const failedSync = await executeCoachTool(
    'sync_now',
    {},
    {
      store,
      runSync: async () => ({
        ok: false,
        status: 'auth_error',
        mode: 'manual',
        fetchedCount: 0,
        solvedCount: 0,
        newlyMarkedSolved: [],
        failedAttemptSlugs: [],
        hasMore: false,
        cursorSkip: 0,
        message: 'expired cookie',
      }),
    }
  );
  assert.equal(failedSync.ok, false);
  assert.equal(failedSync.changedEntity, undefined);
  store.close();
});

test('MCP handler accepts secret URL path token and rejects wrong secret', async () => {
  const store = await makeTestStore();
  const prev = process.env.MCP_TOKEN;
  process.env.MCP_TOKEN = 'super-long-secret-mcp-token-value-123456';
  try {
    const handler = createMcpHandler(store, async () => ({
      ok: false,
      status: 'not_configured',
      mode: 'manual',
      fetchedCount: 0,
      solvedCount: 0,
      newlyMarkedSolved: [],
      failedAttemptSlugs: [],
      hasMore: false,
      cursorSkip: 0,
      message: 'not configured',
    }));

    const callHandler = async (secret: string) => {
      let statusCode = 200;
      let payload: unknown = null;
      const req = {
        method: 'POST',
        params: { secret },
        headers: {},
        body: { jsonrpc: '2.0', id: 1, method: 'ping' },
      } as unknown as Parameters<typeof handler>[0];
      const res = {
        status(code: number) {
          statusCode = code;
          return this;
        },
        json(data: unknown) {
          payload = data;
          return this;
        },
        end() {
          return this;
        },
      } as unknown as Parameters<typeof handler>[1];
      await handler(req, res);
      return { statusCode, payload };
    };

    const bad = await callHandler('wrong-token');
    assert.equal(bad.statusCode, 401);

    const good = await callHandler('super-long-secret-mcp-token-value-123456');
    assert.equal(good.statusCode, 200);
    assert.deepEqual(good.payload, { jsonrpc: '2.0', id: 1, result: {} });
  } finally {
    if (prev === undefined) delete process.env.MCP_TOKEN;
    else process.env.MCP_TOKEN = prev;
    store.close();
  }
});

// ---- Fake D1 backed by node:sqlite that counts queries (batch() = 1 query) ----

interface CountingD1 extends D1Database {
  getQueryCount(): number;
  resetQueryCount(): void;
  close(): void;
}

function createCountingD1(): CountingD1 {
  const sqlite = new DatabaseSync(':memory:');
  const schema = fs.readFileSync(path.resolve(process.cwd(), 'migrations', '0001_init.sql'), 'utf-8');
  sqlite.exec(schema);
  const schema2 = fs.readFileSync(path.resolve(process.cwd(), 'migrations', '0002_algorythm_chat.sql'), 'utf-8');
  sqlite.exec(schema2);
  const schema3 = fs.readFileSync(path.resolve(process.cwd(), 'migrations', '0003_tutor_notes_checkins.sql'), 'utf-8');
  sqlite.exec(schema3);
  const schema4 = fs.readFileSync(path.resolve(process.cwd(), 'migrations', '0004_telegram_updates.sql'), 'utf-8');
  sqlite.exec(schema4);
  let queryCount = 0;

  const makeStmt = (sql: string, params: SQLInputValue[] = []) => {
    const assertParamLimit = () => {
      assert.ok(
        params.length <= 100,
        `D1 allows at most 100 bound parameters per query (got ${params.length}): ${sql.slice(0, 80)}`
      );
    };
    const execRunSync = () => {
      assertParamLimit();
      const res = sqlite.prepare(sql).run(...params);
      return { success: true, meta: { changes: Number(res.changes) } };
    };
    const stmt = {
      _execRunSync: execRunSync,
      bind(...values: unknown[]) {
        return makeStmt(sql, values as SQLInputValue[]);
      },
      async all<T = Record<string, unknown>>() {
        queryCount++;
        assertParamLimit();
        const rows = sqlite.prepare(sql).all(...params) as T[];
        return { results: rows };
      },
      async first<T = Record<string, unknown>>() {
        queryCount++;
        assertParamLimit();
        const row = sqlite.prepare(sql).get(...params) as T | undefined;
        return row ?? null;
      },
      async run() {
        queryCount++;
        return execRunSync();
      },
    };
    return stmt;
  };

  return {
    prepare(query: string) {
      return makeStmt(query);
    },
    async batch(statements) {
      queryCount++;
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const out = statements.map((s) =>
          (s as unknown as { _execRunSync: () => unknown })._execRunSync()
        );
        sqlite.exec('COMMIT');
        return out;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },
    getQueryCount: () => queryCount,
    resetQueryCount: () => {
      queryCount = 0;
    },
    close: () => sqlite.close(),
  };
}

function makeLeetCodeFetchMock(opts: {
  submissions?: Array<{
    id: string;
    title: string;
    titleSlug: string;
    timestamp: string;
    statusDisplay: string;
    lang: string;
  }>;
  questions?: Array<{
    frontendQuestionId: string;
    title: string;
    titleSlug: string;
    difficulty: 'Easy' | 'Medium' | 'Hard';
    paidOnly: boolean;
    status: string;
    topicTags: Array<{ slug: string; name: string }>;
  }>;
  totalQuestions?: number;
  onQuestionMetadata?: (body: { query?: string; variables?: Record<string, unknown> }) => Response;
}) {
  return async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { query?: string };
    const q = body.query ?? '';
    let data: unknown;
    if (q.includes('userStatus')) {
      data = { userStatus: { isSignedIn: true, username: 'test-coder' } };
    } else if (q.includes('userProblemsSolved')) {
      data = { matchedUser: { submitStatsGlobal: { acSubmissionNum: [{ difficulty: 'All', count: 120 }] } } };
    } else if (q.includes('submissionList')) {
      data = { submissionList: { hasNext: false, submissions: opts.submissions ?? [] } };
    } else if (q.includes('questionList')) {
      if (!/questions\s*:\s*data\s*\{/.test(q)) {
        return new Response(
          JSON.stringify({
            errors: [{ message: "Cannot query field 'questions' on type 'QuestionListNode'. Did you mean 'data'?" }],
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      data = {
        problemsetQuestionList: {
          total: opts.totalQuestions ?? (opts.questions?.length ?? 0),
          questions: opts.questions ?? [],
        },
      };
    } else if (q.includes('questionMetadataBatch')) {
      if (opts.onQuestionMetadata) {
        return opts.onQuestionMetadata(body);
      }
      const vars = (body as { variables?: Record<string, string> }).variables ?? {};
      const aliasMatches = Array.from(q.matchAll(/\b(q\d+)\s*:\s*question\s*\(/g));
      const out: Record<string, unknown> = {};
      for (const m of aliasMatches) {
        const alias = m[1];
        const idx = Number(alias.slice(1));
        const slug = vars[`s${idx}`];
        out[alias] = {
          frontendQuestionId: String(900 + idx),
          title: slug ? slug.replace(/-/g, ' ') : `Problem ${idx}`,
          titleSlug: slug ?? `problem-${idx}`,
          difficulty: idx % 3 === 0 ? 'Easy' : idx % 3 === 1 ? 'Medium' : 'Hard',
          paidOnly: false,
          topicTags: [{ slug: 'array', name: 'Array' }],
        };
      }
      data = out;
    } else {
      throw new Error(`Unexpected GraphQL query in mock: ${q}`);
    }
    return new Response(JSON.stringify({ data }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
}

test('D1 free-plan query budgets and sync invariants', async () => {
  const realFetch = globalThis.fetch;
  const db = createCountingD1();
  const store = new D1CoachStore(db);
  await store.ensureSeeded();

  try {
    // Prepare 40 new accepted submissions on 40 different problems (including 1 curated problem)
    const baseTs = Math.floor(Date.parse('2026-12-20T10:00:00.000Z') / 1000);
    const fortyAccepted = Array.from({ length: 40 }, (_, i) => ({
      id: `sub_ac_${i + 1}`,
      title: i === 0 ? 'Valid Anagram' : `Mock Problem ${i + 1}`,
      titleSlug: i === 0 ? 'valid-anagram' : `mock-problem-${i + 1}`,
      timestamp: String(baseTs + i * 10),
      statusDisplay: 'Accepted',
      lang: 'typescript',
    }));

    // 1. Sync with 40 new accepted submissions on 40 different problems
    globalThis.fetch = makeLeetCodeFetchMock({ submissions: fortyAccepted }) as typeof fetch;
    db.resetQueryCount();
    const res1 = await runIncrementalSyncCore(store, { session: 'fake-session' }, 'incremental');
    const qSync40 = db.getQueryCount();
    console.log(`[D1 query count] 40 new accepted submissions: ${qSync40}`);
    assert.equal(res1.ok, true);
    assert.equal(res1.solvedCount, 40);
    assert.ok(qSync40 <= 45, `Expected <= 45 queries, got ${qSync40}`);

    // Curated fields must never be overwritten with null
    const anagramAfter = await store.getProblem('valid-anagram');
    assert.ok(anagramAfter?.curatedTopic);
    assert.ok(anagramAfter?.curatedPattern);
    assert.ok(anagramAfter?.curatedOrder != null);

    // 2. Same sync run again (idempotent, no unchanged writes)
    db.resetQueryCount();
    const res2 = await runIncrementalSyncCore(store, { session: 'fake-session' }, 'incremental');
    const qResync40 = db.getQueryCount();
    console.log(`[D1 query count] Re-sync same 40 submissions: ${qResync40}`);
    assert.equal(res2.ok, true);
    assert.ok(qResync40 <= 45, `Expected <= 45 queries, got ${qResync40}`);
    const ac1 = await store.getSolvedRecord('mock-problem-2');
    assert.equal(ac1?.status, 'solved');
    assert.equal(ac1?.failedAttempts, 0);
    assert.equal((await store.listRevisions()).length, 0);

    // 3. Sync with fail-then-accept pairs (sent newest-first to verify oldest->newest sort)
    const pairSubs = [
      // Later failed attempt on an already-solved problem -> must stay solved & keep firstAcceptedAt
      {
        id: 'sub_late_fail_solved',
        title: 'Valid Anagram',
        titleSlug: 'valid-anagram',
        timestamp: String(baseTs + 9000),
        statusDisplay: 'Wrong Answer',
        lang: 'typescript',
      },
    ];
    for (let i = 0; i < 10; i++) {
      const slug = `pair-problem-${i + 1}`;
      // Push accept BEFORE fail in input array to test sorting oldest-to-newest
      pairSubs.push({
        id: `sub_pair_ac_${i + 1}`,
        title: `Pair Problem ${i + 1}`,
        titleSlug: slug,
        timestamp: String(baseTs + 1000 + i * 20 + 10),
        statusDisplay: 'Accepted',
        lang: 'typescript',
      });
      pairSubs.push({
        id: `sub_pair_wa_${i + 1}`,
        title: `Pair Problem ${i + 1}`,
        titleSlug: slug,
        timestamp: String(baseTs + 1000 + i * 20),
        statusDisplay: 'Wrong Answer',
        lang: 'typescript',
      });
    }
    globalThis.fetch = makeLeetCodeFetchMock({ submissions: pairSubs }) as typeof fetch;
    db.resetQueryCount();
    const resPairs = await runIncrementalSyncCore(store, { session: 'fake-session' }, 'incremental');
    const qPairs = db.getQueryCount();
    console.log(`[D1 query count] Fail-then-accept pairs (21 subs): ${qPairs}`);
    assert.equal(resPairs.ok, true);
    assert.ok(qPairs <= 45, `Expected <= 45 queries, got ${qPairs}`);

    // Solved problem never reverts to attempted; firstAcceptedAt preserved
    const anagramCheck = await store.getSolvedRecord('valid-anagram');
    assert.equal(anagramCheck?.status, 'solved');
    assert.equal(anagramCheck?.firstAcceptedAt, new Date(baseTs * 1000).toISOString());
    assert.equal(anagramCheck?.failedAttempts, 1);

    // Exactly 1 revision per fail-then-accept pair
    const revsAfterPairs = await store.listRevisions();
    assert.equal(revsAfterPairs.length, 10);
    for (let i = 0; i < 10; i++) {
      const slug = `pair-problem-${i + 1}`;
      const rec = await store.getSolvedRecord(slug);
      assert.equal(rec?.status, 'solved');
      assert.equal(rec?.failedAttempts, 1);
      assert.equal(revsAfterPairs.filter((r) => r.slug === slug).length, 1);
    }

    // Re-sync fail-then-accept pairs: never increments failedAttempts or creates another revision
    db.resetQueryCount();
    await runIncrementalSyncCore(store, { session: 'fake-session' }, 'incremental');
    assert.ok(db.getQueryCount() <= 45);
    assert.equal((await store.listRevisions()).length, 10);
    assert.equal((await store.getSolvedRecord('pair-problem-1'))?.failedAttempts, 1);

    // 4. Full-import batch of 50 (includes valid-anagram to verify curated fields & firstAcceptedAt preserved)
    const fiftyQuestions = Array.from({ length: 50 }, (_, i) => ({
      frontendQuestionId: String(1000 + i),
      title: i === 0 ? 'Valid Anagram' : `Imported Problem ${i + 1}`,
      titleSlug: i === 0 ? 'valid-anagram' : `imported-problem-${i + 1}`,
      difficulty: (i % 3 === 0 ? 'Easy' : i % 3 === 1 ? 'Medium' : 'Hard') as 'Easy' | 'Medium' | 'Hard',
      paidOnly: false,
      status: 'AC',
      topicTags: [{ slug: 'string', name: 'String' }],
    }));
    globalThis.fetch = makeLeetCodeFetchMock({ questions: fiftyQuestions, totalQuestions: 100 }) as typeof fetch;
    db.resetQueryCount();
    const resImport = await runFullImportBatchCore(store, { session: 'fake-session' }, { batchSize: 50, resetCursor: true });
    const qImport50 = db.getQueryCount();
    console.log(`[D1 query count] Full-import batch of 50: ${qImport50}`);
    assert.equal(resImport.ok, true);
    assert.equal(resImport.fetchedCount, 50);
    assert.equal(resImport.solvedCount, 50);
    assert.ok(qImport50 <= 45, `Expected <= 45 queries, got ${qImport50}`);

    const anagramImported = await store.getProblem('valid-anagram');
    assert.ok(anagramImported?.curatedTopic);
    assert.ok(anagramImported?.curatedPattern);
    assert.ok(anagramImported?.curatedOrder != null);
    const anagramSolvedImported = await store.getSolvedRecord('valid-anagram');
    assert.equal(anagramSolvedImported?.firstAcceptedAt, new Date(baseTs * 1000).toISOString());

    // 5. Revision counts as done ONLY with an accepted submission AFTER it was scheduled
    const revSlug = 'pair-problem-1';
    const rev = revsAfterPairs.find((r) => r.slug === revSlug)!;
    const nowMs = Date.now();
    const revDate = getIstDateKey(new Date(nowMs));
    const scheduledIso = new Date(nowMs - 2 * 60 * 60 * 1000).toISOString();
    const beforeAcCheckIso = new Date(nowMs - 1 * 60 * 60 * 1000).toISOString();
    const newAcTs = Math.floor((nowMs - 30 * 60 * 1000) / 1000);
    await store.upsertAssignment({
      id: 'asgn_rev_check',
      dateKey: revDate,
      slug: revSlug,
      source: 'revision',
      status: 'pending',
      carryOverFrom: null,
      revisionId: rev.id,
      revisionStage: 1,
      scheduledAt: scheduledIso,
      completedAt: null,
      position: 0,
      notes: null,
    });
    const beforeNewRevAc = await reconcileSolvedAssignments(store, beforeAcCheckIso);
    assert.ok(!beforeNewRevAc.includes(revSlug), 'Old AC must not complete revision');

    // Sync a new AC after scheduledAt
    globalThis.fetch = makeLeetCodeFetchMock({
      submissions: [
        {
          id: 'sub_rev_done',
          title: 'Pair Problem 1',
          titleSlug: revSlug,
          timestamp: String(newAcTs),
          statusDisplay: 'Accepted',
          lang: 'typescript',
        },
      ],
    }) as typeof fetch;
    await runIncrementalSyncCore(store, { session: 'fake-session' }, 'incremental');
    assert.equal((await store.getAssignment('asgn_rev_check'))?.status, 'solved');
    assert.equal((await store.getRevision(rev.id))?.status, 'completed');

    // 6. Chunking check: > 100 slugs in bulk reads must never exceed 100 bound params per statement
    const manySlugs = Array.from({ length: 135 }, (_, i) => `imported-problem-${i + 1}`);
    const fetchedMany = await store.getProblemsBySlugs(manySlugs);
    assert.equal(fetchedMany.length, 49);

    // 7. Whole scheduled() handler during a reminder window (with 40 new submissions)
    const nowIstTime = getIstTimeString(new Date());
    await store.updateSettings({ morningReminderTime: nowIstTime, importCompleted: true });
    const cronSubs = Array.from({ length: 40 }, (_, i) => ({
      id: `sub_cron_${i + 1}`,
      title: `Cron Problem ${i + 1}`,
      titleSlug: `cron-problem-${i + 1}`,
      timestamp: String(baseTs + 5000 + i),
      statusDisplay: 'Accepted',
      lang: 'typescript',
    }));
    globalThis.fetch = makeLeetCodeFetchMock({ submissions: cronSubs }) as typeof fetch;
    db.resetQueryCount();
    await worker.scheduled({}, {
      DB: db,
      ASSETS: { fetch: async () => new Response('ok') },
      LEETCODE_SESSION: 'fake-session',
    });
    const qScheduled = db.getQueryCount();
    console.log(`[D1 query count] Whole scheduled() in morning reminder window (40 new subs): ${qScheduled}`);
    assert.ok(qScheduled <= 45, `Expected <= 45 queries, got ${qScheduled}`);

    // 8. Chat turn calling sync_now stays under 45 queries
    db.resetQueryCount();
    let turnIdx = 0;
    await runCoachAgentTurn({
      store,
      runSync: () => runIncrementalSyncCore(store, { session: 'fake-session' }, 'manual'),
      userMessage: 'sync now',
      createStream: async () => {
        if (turnIdx++ === 0) {
          return fakeStream([
            { event_type: 'step.start', index: 0, step: { type: 'function_call', id: 'c_sync', name: 'sync_now' } },
            { event_type: 'step.delta', index: 0, delta: { type: 'arguments_delta', arguments: '{}' } },
            { event_type: 'step.stop', index: 0 },
          ]);
        }
        return fakeStream([
          { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
          { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Synced!' } },
          { event_type: 'step.stop', index: 0 },
        ]);
      },
      callbacks: {},
    });
    const qChatSync = db.getQueryCount();
    console.log(`[D1 query count] Chat turn calling sync_now (40 subs re-sync): ${qChatSync}`);
    assert.ok(qChatSync <= 45, `Expected <= 45 queries, got ${qChatSync}`);

    // Verify scheduled() posted proactive messages into unified chat_messages
    const chatAfterCron = await store.listChatMessages(20);
    assert.ok(
      chatAfterCron.some((m) => m.origin === 'proactive' && m.mood === 'waiting'),
      'Morning proactive message should be saved in unified chat'
    );
  } finally {
    globalThis.fetch = realFetch;
    db.close();
  }
});

test('Algorythm pattern memory, proactive cap, quiet hours, and swappable AI providers', async () => {
  // 1. Pattern struggle memory
  const store = await makeTestStore();
  const problems = await store.listProblems();
  const summary = buildPatternStruggleSummary(
    problems,
    [
      {
        slug: 'valid-anagram',
        status: 'attempted',
        firstAcceptedAt: null,
        lastAcceptedAt: null,
        failedAttempts: 3,
        lastFailedAt: '2026-12-21T10:00:00.000Z',
        updatedAt: '2026-12-21T10:00:00.000Z',
      },
    ],
    [
      {
        id: 'rev_1',
        slug: 'valid-anagram',
        stage: 1,
        dueDate: '2026-12-24',
        scheduledAt: '2026-12-21T10:00:00.000Z',
        reason: 'failed_before_solve',
        status: 'pending',
        completedAt: null,
      },
    ]
  );
  assert.ok(summary.topPatterns.length >= 1);
  assert.equal(summary.topPatterns[0].failedAttempts, 3);
  assert.equal(summary.topPatterns[0].pendingRevisions, 1);
  assert.ok(summary.summaryText.includes(summary.topPatterns[0].pattern));
  store.close();

  // 2. Deterministic proactive messages work with zero AI model
  const morning = composeProactiveMessage({ kind: 'morning', topicName: 'Strings', pendingTitles: ['Valid Anagram'] });
  assert.equal(morning.mood, 'waiting');
  assert.ok(morning.chatText.includes('Valid Anagram'));

  const solved = composeProactiveMessage({ kind: 'solved', solvedTitles: ['Valid Anagram'] });
  assert.equal(solved.mood, 'solved');

  const stuck = composeProactiveMessage({
    kind: 'stuck_hint',
    title: 'Two Sum',
    slug: 'two-sum',
    pattern: 'Hash Map',
    failedAttempts: 2,
  });
  assert.equal(stuck.mood, 'nudge');
  assert.ok(stuck.chatText.includes('hint'));

  const weekly = composeProactiveMessage({
    kind: 'weekly_summary',
    summary: 'Solved 8 problems.',
    nextTopicName: 'Sliding Window',
  });
  assert.equal(weekly.mood, 'solved');
  assert.ok(weekly.chatText.includes('Sliding Window'));

  // 3. Proactive daily cap & dedupe
  const day = '2026-12-22';
  const keys = [
    `morning:${day}`,
    `solved:${day}:a`,
    `stuck_hint:${day}:b`,
    `evening:${day}`,
  ];
  assert.equal(keys.length, ALGORYTHM_PROACTIVE_DAILY_CAP);
  assert.equal(canSendProactiveUpdate(keys, `solved:${day}:c`, day), false);
  assert.equal(canSendProactiveUpdate(keys.slice(0, 2), `solved:${day}:a`, day), false);
  assert.equal(canSendProactiveUpdate(keys.slice(0, 2), `solved:${day}:c`, day), true);

  // 4. IST quiet hours: 23:00 IST (17:30 UTC) quiet, 10:00 IST (04:30 UTC) active
  assert.equal(isQuietHoursIst(new Date('2026-12-22T17:30:00.000Z')), true);
  assert.equal(isQuietHoursIst(new Date('2026-12-22T04:30:00.000Z')), false);

  // 5. Swappable AI providers
  const defaultGem = resolveAiProvider({ GEMINI_API_KEY: 'k' });
  assert.equal(defaultGem.kind, 'gemini');
  assert.equal(defaultGem.model, 'gemini-3.5-flash-lite');
  assert.equal(defaultGem.configured, true);

  const openai = resolveAiProvider({
    AI_PROVIDER: 'openai_compatible',
    AI_BASE_URL: 'https://openrouter.ai/api/v1/',
    AI_API_KEY: 'sk-test',
    AI_MODEL: 'gpt-4.1-mini',
  });
  assert.equal(openai.kind, 'openai_compatible');
  assert.equal(openai.baseUrl, 'https://openrouter.ai/api/v1');
  assert.equal(openai.model, 'gpt-4.1-mini');
  assert.equal(openai.configured, true);

  const disabled = resolveAiProvider({ AI_PROVIDER: 'none', GEMINI_API_KEY: 'k' });
  assert.equal(disabled.kind, 'none');
  assert.equal(disabled.configured, false);
});

test('System instruction encodes Algorythm voice, safety rules, and 5 style-only examples', () => {
  const base = COACH_SYSTEM_INSTRUCTION;

  // Voice rules
  assert.match(base, /1 to 4 short sentences/i);
  assert.match(base, /Great question/i);
  assert.match(base, /Certainly/i);
  assert.match(base, /As an AI/i);
  assert.match(base, /repeat or paraphrase the user's question/i);
  assert.match(base, /closing offer/i);
  assert.match(base, /No markdown headings/i);
  assert.match(base, /no tables/i);
  assert.match(base, /tool names.*model names.*JSON/i);
  assert.match(base, /do not know/i);
  assert.match(base, /at most one concrete next step or one short question/i);

  // Preserved operating rules
  assert.match(base, /No invented status/i);
  assert.match(base, /Read before changing/i);
  assert.match(base, /Confirm before replacing a whole week/i);
  assert.match(base, /Hints one step at a time/i);
  assert.match(base, /Read-only LeetCode/i);
  assert.match(base, /Say what changed/i);

  // 5 style-only examples
  assert.match(base, /Style examples only/i);
  for (const label of ['Example 1 (plan):', 'Example 2 (progress):', 'Example 3 (hint):', 'Example 4 (low energy):', 'Example 5 (solved):']) {
    assert.ok(base.includes(label), `Missing style example: ${label}`);
  }
  assert.match(base, /I don't feel like it/i);

  // Learner memory injection
  assert.equal(buildCoachSystemInstruction('   '), base);
  const withMem = buildCoachSystemInstruction('Sliding Window: 2 failed tries');
  assert.ok(withMem.startsWith(base));
  assert.ok(withMem.includes('Sliding Window: 2 failed tries'));
});

test('All providers receive Algorythm system instruction and empty replies avoid robotic closing', async () => {
  const store = await makeTestStore();
  await store.upsertSolvedRecord({
    slug: 'valid-anagram',
    status: 'attempted',
    firstAcceptedAt: null,
    lastAcceptedAt: null,
    failedAttempts: 2,
    lastFailedAt: '2026-12-21T10:00:00.000Z',
    updatedAt: '2026-12-21T10:00:00.000Z',
  });

  // Verify runCoachAgentTurn passes system instruction with practice memory and uses clean fallback
  let capturedPrompt = '';
  const fallbackMsg = await runCoachAgentTurn({
    store,
    runSync: async () => ({
      ok: false,
      status: 'not_configured',
      mode: 'manual',
      fetchedCount: 0,
      solvedCount: 0,
      newlyMarkedSolved: [],
      failedAttemptSlugs: [],
      hasMore: false,
      cursorSkip: 0,
      message: 'not configured',
    }),
    userMessage: 'Hey',
    createStream: async ({ systemInstruction }) => {
      capturedPrompt = systemInstruction;
      return fakeStream([{ event_type: 'interaction.completed' }]);
    },
    callbacks: {},
  });
  assert.ok(capturedPrompt.includes('You are Algorythm'));
  assert.ok(capturedPrompt.includes('2 failed tries'));
  assert.doesNotMatch(fallbackMsg.content, /Let me know what you want to check next/i);

  // Verify OpenAI-compatible provider sends the exact system instruction and streams text
  const realFetch = globalThis.fetch;
  const capturedBodies: Array<{ messages?: Array<{ role: string; content: string }> }> = [];
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    capturedBodies.push(JSON.parse(String(init?.body ?? '{}')));
    const sse = [
      'data: {"choices":[{"delta":{"content":"**Ready** to start."}}]}\n\n',
      'data: [DONE]\n\n',
    ].join('');
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(sse));
          controller.close();
        },
      }),
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
    );
  }) as typeof fetch;

  try {
    const provider = resolveAiProvider({
      AI_PROVIDER: 'openai_compatible',
      AI_API_KEY: 'sk-test',
      AI_BASE_URL: 'https://example.invalid/v1',
      AI_MODEL: 'test-model',
    });
    const stream = await createProviderStream(provider, {
      input: [{ type: 'user_input', content: [{ type: 'text', text: 'Plan?' }] }],
      systemInstruction: capturedPrompt,
      tools: [],
    });
    const turn = await consumeInteractionStream(stream);
    assert.equal(turn.text, '**Ready** to start.');
    assert.equal(capturedBodies.length, 1);
    assert.equal(capturedBodies[0].messages?.[0]?.role, 'system');
    assert.equal(capturedBodies[0].messages?.[0]?.content, capturedPrompt);
  } finally {
    globalThis.fetch = realFetch;
  }

  // Verify disabled provider rejects cleanly
  const off = resolveAiProvider({ AI_PROVIDER: 'none' });
  await assert.rejects(
    () =>
      createProviderStream(off, {
        input: [],
        systemInstruction: capturedPrompt,
        tools: [],
      }),
    /No AI model is configured/i
  );
  store.close();
});

test('Safe chat markdown parser handles bold, lists, code blocks, streaming partials, and XSS', () => {
  // Finalized mixed markdown
  const md = [
    'Start with **Use `HashMap` here** and aim for `O(n)`.',
    '',
    '- Step one',
    '* Step two',
    '',
    '1. First check',
    '2. Second check',
    '',
    '```ts',
    'const x = "**not bold**";',
    '```',
  ].join('\n');

  const blocks = parseChatMarkdown(md);
  assert.equal(blocks.length, 4);
  assert.equal(blocks[0].type, 'paragraph');
  if (blocks[0].type === 'paragraph') {
    assert.equal(blocks[0].children[1].type, 'bold');
    if (blocks[0].children[1].type === 'bold') {
      assert.deepEqual(blocks[0].children[1].children, [
        { type: 'text', text: 'Use ' },
        { type: 'code', text: 'HashMap' },
        { type: 'text', text: ' here' },
      ]);
    }
    assert.deepEqual(blocks[0].children[3], { type: 'code', text: 'O(n)' });
  }
  assert.equal(blocks[1].type, 'unordered_list');
  if (blocks[1].type === 'unordered_list') assert.equal(blocks[1].items.length, 2);
  assert.equal(blocks[2].type, 'ordered_list');
  if (blocks[2].type === 'ordered_list') assert.equal(blocks[2].items.length, 2);
  assert.equal(blocks[3].type, 'code_block');
  if (blocks[3].type === 'code_block') {
    assert.equal(blocks[3].language, 'ts');
    assert.equal(blocks[3].closed, true);
    assert.equal(blocks[3].code, 'const x = "**not bold**";');
  }

  // XSS payloads remain plain text nodes
  const xss = parseChatMarkdown('<script>alert(1)</script> and <img src=x onerror=alert(2)>');
  assert.equal(xss.length, 1);
  assert.equal(xss[0].type, 'paragraph');
  if (xss[0].type === 'paragraph') {
    assert.deepEqual(xss[0].children, [
      { type: 'text', text: '<script>alert(1)</script> and <img src=x onerror=alert(2)>' },
    ]);
  }

  // Streaming partials render cleanly without flashing raw markers
  const streamingFence = parseChatMarkdown('Try this:\n```py\nprint(1)', { streaming: true });
  assert.equal(streamingFence.length, 2);
  assert.equal(streamingFence[1].type, 'code_block');
  if (streamingFence[1].type === 'code_block') {
    assert.equal(streamingFence[1].language, 'py');
    assert.equal(streamingFence[1].closed, false);
    assert.equal(streamingFence[1].code, 'print(1)');
  }

  const streamingInline = parseChatMarkdown('Use **sliding win', { streaming: true });
  assert.equal(streamingInline[0].type, 'paragraph');
  if (streamingInline[0].type === 'paragraph') {
    assert.deepEqual(streamingInline[0].children[1], {
      type: 'bold',
      children: [{ type: 'text', text: 'sliding win' }],
    });
  }

  const streamingHalfClose = parseChatMarkdown('Check **edge*', { streaming: true });
  if (streamingHalfClose[0].type === 'paragraph') {
    assert.deepEqual(streamingHalfClose[0].children[1], {
      type: 'bold',
      children: [{ type: 'text', text: 'edge' }],
    });
  }

  const streamingCode = parseChatMarkdown('Run `seen.add(x)', { streaming: true });
  if (streamingCode[0].type === 'paragraph') {
    assert.deepEqual(streamingCode[0].children[1], { type: 'code', text: 'seen.add(x)' });
  }

  // Non-streaming unmatched markers remain literal text
  const literal = parseChatMarkdown('Literal **stars and `tick');
  if (literal[0].type === 'paragraph') {
    assert.deepEqual(literal[0].children, [{ type: 'text', text: 'Literal **stars and `tick' }]);
  }
});

test('Idle-day tiers, IST day boundaries, stale sync safety, and weekly skip allowance', async () => {
  const freshSettings = {
    authWarning: null,
    lastSuccessfulSyncAt: '2026-12-24T04:00:00.000Z', // 09:30 IST
  };
  const now = new Date('2026-12-24T04:30:00.000Z'); // 2026-12-24 10:00 IST
  const pending = [
    {
      id: 'asgn_1',
      dateKey: '2026-12-24',
      slug: 'valid-anagram',
      source: 'new' as const,
      status: 'pending' as const,
      carryOverFrom: null,
      revisionId: null,
      revisionStage: null,
      scheduledAt: '2026-12-24T02:30:00.000Z',
      completedAt: null,
      position: 0,
      notes: null,
      problem: {
        slug: 'valid-anagram',
        frontendId: 242,
        title: 'Valid Anagram',
        difficulty: 'Easy' as const,
        topicTags: ['string'],
        paidOnly: false,
        curatedTopic: 'strings',
        curatedPattern: 'Frequency Counting',
        curatedOrder: 1,
        validatedAt: null,
      },
    },
  ];

  // 1. Tier 0: accepted submission after midnight IST (2026-12-23T19:00Z === 2026-12-24 00:30 IST!)
  const t0 = computeIdleStatus({
    todayKey: '2026-12-24',
    now,
    acceptedTimestamps: ['2026-12-23T19:00:00.000Z'],
    checkIns: [],
    settings: freshSettings,
    pendingAssignments: pending,
    weekTopicName: 'Strings',
  });
  assert.equal(t0.idleDays, 0);
  assert.equal(t0.tier, 'normal');
  assert.equal(t0.lastActiveDate, '2026-12-24');

  // 2. Tier 1: accepted submission just before midnight IST (2026-12-23T18:20Z === 2026-12-23 23:50 IST)
  const t1 = computeIdleStatus({
    todayKey: '2026-12-24',
    now,
    acceptedTimestamps: ['2026-12-23T18:20:00.000Z'],
    checkIns: [],
    settings: freshSettings,
    pendingAssignments: pending,
    weekTopicName: 'Strings',
  });
  assert.equal(t1.idleDays, 1);
  assert.equal(t1.tier, 'normal');
  assert.equal(t1.lastActiveDate, '2026-12-23');
  const m1 = composeProactiveMessage({ kind: 'morning', topicName: 'Strings', pendingTitles: ['Valid Anagram'], idleStatus: t1 });
  assert.equal(m1.mood, 'waiting');

  // 3. Tier 2-3 (gentle)
  const t2 = computeIdleStatus({
    todayKey: '2026-12-24',
    now,
    acceptedTimestamps: ['2026-12-22T10:00:00.000Z'],
    checkIns: [],
    settings: freshSettings,
    pendingAssignments: pending,
    weekTopicName: 'Strings',
  });
  assert.equal(t2.idleDays, 2);
  assert.equal(t2.tier, 'gentle');
  const m2 = composeProactiveMessage({ kind: 'morning', topicName: 'Strings', pendingTitles: ['Valid Anagram'], idleStatus: t2 });
  assert.equal(m2.mood, 'nudge');
  assert.match(m2.chatText, /Two quiet days\. One easy problem today\?/);

  const t3 = computeIdleStatus({
    todayKey: '2026-12-24',
    now,
    acceptedTimestamps: ['2026-12-21T10:00:00.000Z'],
    checkIns: [],
    settings: freshSettings,
    pendingAssignments: pending,
    weekTopicName: 'Strings',
  });
  assert.equal(t3.idleDays, 3);
  assert.equal(t3.tier, 'gentle');

  // 4. Tier 4-6 (firm and direct — names exact days + specific problem)
  const t4 = computeIdleStatus({
    todayKey: '2026-12-24',
    now,
    acceptedTimestamps: ['2026-12-20T10:00:00.000Z'],
    checkIns: [],
    settings: freshSettings,
    pendingAssignments: pending,
    weekTopicName: 'Strings',
  });
  assert.equal(t4.idleDays, 4);
  assert.equal(t4.tier, 'firm');
  const m4 = composeProactiveMessage({ kind: 'morning', topicName: 'Strings', pendingTitles: ['Valid Anagram'], idleStatus: t4 });
  assert.match(m4.chatText, /4 days/);
  assert.match(m4.chatText, /Valid Anagram/);

  const t6 = computeIdleStatus({
    todayKey: '2026-12-24',
    now,
    acceptedTimestamps: ['2026-12-18T10:00:00.000Z'],
    checkIns: [],
    settings: freshSettings,
    pendingAssignments: pending,
    weekTopicName: 'Strings',
  });
  assert.equal(t6.idleDays, 6);
  assert.equal(t6.tier, 'firm');

  // 5. Tier 7+ (blunt — plainly says lazy + cost to plan, no insults)
  const t8 = computeIdleStatus({
    todayKey: '2026-12-24',
    now,
    acceptedTimestamps: ['2026-12-16T10:00:00.000Z'],
    checkIns: [],
    settings: freshSettings,
    pendingAssignments: pending,
    weekTopicName: 'Strings',
  });
  assert.equal(t8.idleDays, 8);
  assert.equal(t8.tier, 'blunt');
  const m8 = composeProactiveMessage({ kind: 'morning', topicName: 'Strings', pendingTitles: ['Valid Anagram'], idleStatus: t8 });
  assert.match(m8.chatText, /being lazy/i);
  assert.match(m8.chatText, /8 days/);
  assert.match(m8.chatText, /Strings/);
  assert.match(m8.chatText, /Valid Anagram/);

  // 6. Work check-in breaks idle streak (even without LeetCode solves)
  const withWorkCheckIn = computeIdleStatus({
    todayKey: '2026-12-24',
    now,
    acceptedTimestamps: ['2026-12-16T10:00:00.000Z'],
    checkIns: [
      {
        dateKey: '2026-12-23',
        kind: 'work',
        summary: 'Built OS scheduler lab for college',
        createdAt: '2026-12-23T16:00:00.000Z',
        updatedAt: '2026-12-23T16:00:00.000Z',
      },
    ],
    settings: freshSettings,
    pendingAssignments: pending,
    weekTopicName: 'Strings',
  });
  assert.equal(withWorkCheckIn.idleDays, 1);
  assert.equal(withWorkCheckIn.tier, 'normal');

  // 7. Weekly skip allowance: 1 excused per IST week; 2nd in same week counts as idle
  const withOneSkip = computeIdleStatus({
    todayKey: '2026-12-24', // Thursday
    now,
    acceptedTimestamps: ['2026-12-21T10:00:00.000Z'], // Monday (active)
    checkIns: [
      {
        dateKey: '2026-12-22', // Tuesday (skip #1 in week of Dec 21)
        kind: 'skip',
        summary: 'Exam prep',
        createdAt: '2026-12-22T10:00:00.000Z',
        updatedAt: '2026-12-22T10:00:00.000Z',
      },
    ],
    settings: freshSettings,
    pendingAssignments: pending,
    weekTopicName: 'Strings',
  });
  assert.equal(withOneSkip.idleDays, 2); // Wed + Thu quiet; Tue excused!
  assert.deepEqual(withOneSkip.skipDaysExcused, ['2026-12-22']);
  assert.equal(withOneSkip.skipDayUsedThisWeek, true);

  const withTwoSkips = computeIdleStatus({
    todayKey: '2026-12-24', // Thursday
    now,
    acceptedTimestamps: ['2026-12-21T10:00:00.000Z'], // Monday
    checkIns: [
      {
        dateKey: '2026-12-22', // Tuesday skip #1
        kind: 'skip',
        summary: 'Exam prep',
        createdAt: '2026-12-22T10:00:00.000Z',
        updatedAt: '2026-12-22T10:00:00.000Z',
      },
      {
        dateKey: '2026-12-23', // Wednesday skip #2 (same week — NOT excused!)
        kind: 'skip',
        summary: 'Rest again',
        createdAt: '2026-12-23T10:00:00.000Z',
        updatedAt: '2026-12-23T10:00:00.000Z',
      },
    ],
    settings: freshSettings,
    pendingAssignments: pending,
    weekTopicName: 'Strings',
  });
  // Walk backwards: Thu(1), Wed(excused=0), Tue(unexcused=+1 => 2), Mon(active) => 2 idle days!
  assert.equal(withTwoSkips.idleDays, 2);

  // 8. Stale or failing sync: never counts days after last successful sync and never accuses
  const staleSync = computeIdleStatus({
    todayKey: '2026-12-24',
    now,
    acceptedTimestamps: ['2026-12-16T10:00:00.000Z'],
    checkIns: [],
    settings: {
      authWarning: null,
      lastSuccessfulSyncAt: '2026-12-17T06:00:00.000Z', // 7 days ago
    },
    pendingAssignments: pending,
    weekTopicName: 'Strings',
  });
  assert.equal(staleSync.syncStale, true);
  assert.equal(staleSync.idleDays, 1); // Only Dec 17 counted since last sync; Dec 18..24 NOT counted!
  assert.equal(staleSync.uncountedDays, 7);
  assert.equal(staleSync.tier, 'normal'); // Never accuses!
  const mStale = composeProactiveMessage({ kind: 'morning', topicName: 'Strings', pendingTitles: ['Valid Anagram'], idleStatus: staleSync });
  assert.doesNotMatch(mStale.chatText, /lazy/i);
  assert.equal(mStale.mood, 'waiting');

  const failingSync = computeIdleStatus({
    todayKey: '2026-12-24',
    now,
    acceptedTimestamps: ['2026-12-10T10:00:00.000Z'],
    checkIns: [],
    settings: {
      authWarning: 'Cookie expired',
      lastSuccessfulSyncAt: '2026-12-24T01:00:00.000Z',
    },
    pendingAssignments: pending,
    weekTopicName: 'Strings',
  });
  assert.equal(failingSync.syncStale, true);
  assert.equal(failingSync.tier, 'normal');

  const neverSynced = computeIdleStatus({
    todayKey: '2026-12-24',
    now,
    acceptedTimestamps: [],
    checkIns: [],
    settings: { authWarning: null, lastSuccessfulSyncAt: null },
    pendingAssignments: pending,
    weekTopicName: 'Strings',
  });
  assert.equal(neverSynced.syncStale, true);
  assert.equal(neverSynced.idleDays, 0);
  assert.equal(neverSynced.tier, 'normal');

  // Verify the actual second-skip-in-same-week assertion (Thu=1, Wed=excused, Tue=unexcused=>2)
  assert.equal(withTwoSkips.idleDays, 2);
});

test('Learner notes CRUD, secret blocking, check-in/skip tools, solve explain cap, and real-data weekly review', async () => {
  const store = await makeTestStore();
  const stubSync = async () => ({
    ok: false,
    status: 'not_configured' as const,
    mode: 'manual' as const,
    fetchedCount: 0,
    solvedCount: 0,
    newlyMarkedSolved: [],
    failedAttemptSlugs: [],
    hasMore: false,
    cursorSkip: 0,
    message: 'not configured',
  });

  // 1. Secret detection blocks secrets and permits normal study text
  assert.equal(containsLikelySecret('sk-proj-1234567890abcdef1234567890'), true);
  assert.equal(containsLikelySecret('LEETCODE_SESSION=abcdef1234567890'), true);
  assert.equal(containsLikelySecret('my password: supersecretvalue'), true);
  assert.equal(containsLikelySecret('Got stuck on token parsing edge case in strings'), false);

  const blocked = await executeCoachTool(
    'save_learner_note',
    { category: 'general', content: 'api_key=AIzaSyFakeKey12345678901234567890' },
    { store, runSync: stubSync }
  );
  assert.equal(blocked.ok, false);
  assert.equal((await store.listLearnerNotes()).length, 0);

  // 2. Save, list, and delete learner notes
  const saved = await executeCoachTool(
    'save_learner_note',
    { category: 'weak_spot', content: 'Keep forgetting off-by-one when shrinking window', topic: 'sliding window' },
    { store, runSync: stubSync }
  );
  assert.equal(saved.ok, true);
  assert.ok(saved.changedEntity);
  const noteId = (saved.data as { id: string }).id;

  const listed = await executeCoachTool('list_learner_notes', { category: 'weak_spot' }, { store, runSync: stubSync });
  assert.equal(listed.ok, true);
  assert.equal((listed.data as { notes: unknown[] }).notes.length, 1);

  const deleted = await executeCoachTool('delete_learner_note', { id: noteId }, { store, runSync: stubSync });
  assert.equal(deleted.ok, true);
  assert.equal((await store.listLearnerNotes()).length, 0);

  // 3. Check-in tool saves work (college/project) and skip day enforces 1/week
  const ci = await executeCoachTool(
    'log_check_in',
    { summary: 'Built REST API auth middleware for college project', dateKey: '2026-12-24' },
    { store, runSync: stubSync }
  );
  assert.equal(ci.ok, true);
  assert.equal((await store.getDailyCheckIn('2026-12-24'))?.kind, 'work');

  const todayKey = getIstDateKey();
  const skip1 = await executeCoachTool('use_skip_day', { reason: 'University exam' }, { store, runSync: stubSync });
  assert.equal(skip1.ok, true);
  // Simulate a previous skip day in the same week -> second skip must be rejected
  const weekStart = getIstDateKey(new Date(Date.parse(`${todayKey}T00:00:00Z`)));
  const altDay = addDays(weekStart, 0) === todayKey ? addDays(todayKey, -1) : weekStart;
  await store.upsertDailyCheckIn({
    dateKey: altDay,
    kind: 'skip',
    summary: 'Earlier skip',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  // Only test rejection if altDay is inside the same IST week
  const { getWeekStartIst } = await import('../shared/timezone.ts');
  if (getWeekStartIst(altDay) === getWeekStartIst(todayKey)) {
    const skip2 = await executeCoachTool('use_skip_day', { reason: 'Another skip' }, { store, runSync: stubSync });
    assert.equal(skip2.ok, false);
  }

  // 4. Evening check-in asks about learned/built (college & project) even when all problems are solved
  const eveMsg = composeProactiveMessage({ kind: 'evening', pendingTitles: [], hasCheckInToday: false });
  assert.match(eveMsg.chatText, /college|project/i);
  assert.match(eveMsg.chatText, /learn or build/i);

  // 5. Explain-after-solve happens at most once per IST day
  assert.equal(
    shouldAskSolveExplanation([], '2026-12-24', 'longest-substring', { difficulty: 'Medium' }),
    true
  );
  assert.equal(
    shouldAskSolveExplanation(['solved:2026-12-24:longest-substring:explain'], '2026-12-24', 'two-sum', {
      difficulty: 'Hard',
    }),
    false
  );
  const explainPrompt = composeProactiveMessage({
    kind: 'solved',
    solvedTitles: ['Valid Anagram'],
    askExplain: true,
  });
  assert.match(explainPrompt.chatText, /approach/i);
  assert.match(explainPrompt.chatText, /time complexity/i);

  // 6. Real-data weekly review reports improved, avoided, and one focus for next week
  const review = buildWeeklyReview({
    weekStart: '2026-12-21',
    topicName: 'Strings',
    nextTopicName: 'Sliding Window',
    weekAssignments: [
      {
        id: 'a1',
        dateKey: '2026-12-21',
        slug: 'valid-anagram',
        source: 'new',
        status: 'solved',
        carryOverFrom: null,
        revisionId: null,
        revisionStage: null,
        scheduledAt: '2026-12-21T02:30:00.000Z',
        completedAt: '2026-12-21T08:00:00.000Z',
        position: 0,
        notes: null,
      },
      {
        id: 'a2',
        dateKey: '2026-12-22',
        slug: 'ransom-note',
        source: 'new',
        status: 'pending',
        carryOverFrom: null,
        revisionId: null,
        revisionStage: null,
        scheduledAt: '2026-12-22T02:30:00.000Z',
        completedAt: null,
        position: 1,
        notes: null,
      },
    ],
    prevWeekAssignments: [],
    checkIns: [
      {
        dateKey: '2026-12-23',
        kind: 'work',
        summary: 'College DBMS indexing lab',
        createdAt: '2026-12-23T15:00:00.000Z',
        updatedAt: '2026-12-23T15:00:00.000Z',
      },
    ],
  });
  assert.ok(review.improved.some((line) => line.includes('1/2')));
  assert.ok(review.improved.some((line) => line.includes('check-in')));
  assert.ok(review.avoided.some((line) => line.includes('ransom-note')));
  assert.ok(review.nextFocus.includes('ransom-note'));
  assert.match(review.summaryText, /Improved:/);
  assert.match(review.summaryText, /Avoided:/);
  assert.match(review.summaryText, /Focus for next week:/);

  store.close();
});

test('Bunny bounding-box framing fits ears and hop across aspect ratios, auto-sync enforces 5m cooldown, and corner clamping respects safe areas', () => {
  const tanHalfV = Math.tan(((BUNNY_FRAME_FOV_DEG / 2) * Math.PI) / 180);
  const aspects = [
    { label: 'mobile hero 118x128', aspect: 118 / 128, mode: 'large' as const },
    { label: 'desktop hero 216x188', aspect: 216 / 188, mode: 'large' as const },
    { label: 'chat header 48x48', aspect: 1, mode: 'header' as const },
    { label: 'corner badge 64x64', aspect: 1, mode: 'compact' as const },
    { label: 'tall portrait phone', aspect: 390 / 760, mode: 'preview' as const },
    { label: 'wide desktop strip', aspect: 2.2, mode: 'large' as const },
  ];

  for (const c of aspects) {
    const f = computeBunnyFraming(c.aspect, c.mode);
    // Frustum half-height/half-width at bunny's center plane (z=0)
    const visibleHalfH = f.distance * tanHalfV;
    const visibleHalfW = visibleHalfH * c.aspect;
    const topY = f.targetY + visibleHalfH;
    const bottomY = f.targetY - visibleHalfH;
    const leftX = f.targetX - visibleHalfW;
    const rightX = f.targetX + visibleHalfW;

    // Standing ear peak is ~2.30, solved hop peak is ~2.66; dome+ear width is [-1.08, 1.18]
    assert.ok(topY >= 2.66, `${c.label}: topY ${topY.toFixed(2)} must clear hop peak 2.66`);
    assert.ok(bottomY <= -0.05, `${c.label}: bottomY ${bottomY.toFixed(2)} must clear shadow below 0`);
    assert.ok(leftX <= -1.1, `${c.label}: leftX ${leftX.toFixed(2)} must clear dome left -1.1`);
    assert.ok(rightX >= 1.2, `${c.label}: rightX ${rightX.toFixed(2)} must clear right ear 1.2`);
  }

  // Auto-sync 5-minute cooldown & guards
  const t0 = Date.parse('2026-12-24T10:00:00.000Z');
  assert.equal(
    shouldAutoSync({
      nowMs: t0,
      lastAttemptMs: 0,
      lastSuccessfulSyncIso: null,
      isAuthenticated: true,
      isOnline: true,
      leetcodeConfigured: true,
      isSyncing: false,
    }),
    true
  );
  // Blocked inside 5-minute cooldown from lastAttemptMs
  assert.equal(
    shouldAutoSync({
      nowMs: t0 + AUTO_SYNC_COOLDOWN_MS - 1000,
      lastAttemptMs: t0,
      lastSuccessfulSyncIso: null,
      isAuthenticated: true,
      isOnline: true,
      leetcodeConfigured: true,
      isSyncing: false,
    }),
    false
  );
  // Blocked inside 5-minute cooldown from server lastSuccessfulSyncAt
  assert.equal(
    shouldAutoSync({
      nowMs: t0 + AUTO_SYNC_COOLDOWN_MS - 1000,
      lastAttemptMs: 0,
      lastSuccessfulSyncIso: '2026-12-24T10:00:00.000Z',
      isAuthenticated: true,
      isOnline: true,
      leetcodeConfigured: true,
      isSyncing: false,
    }),
    false
  );
  // Allowed once 5 minutes elapsed
  assert.equal(
    shouldAutoSync({
      nowMs: t0 + AUTO_SYNC_COOLDOWN_MS + 1,
      lastAttemptMs: t0,
      lastSuccessfulSyncIso: '2026-12-24T10:00:00.000Z',
      isAuthenticated: true,
      isOnline: true,
      leetcodeConfigured: true,
      isSyncing: false,
    }),
    true
  );
  // Blocked when offline, unauthenticated, unconfigured, or already syncing
  assert.equal(
    shouldAutoSync({
      nowMs: t0 + AUTO_SYNC_COOLDOWN_MS + 1,
      lastAttemptMs: t0,
      isAuthenticated: true,
      isOnline: false,
      leetcodeConfigured: true,
      isSyncing: false,
    }),
    false
  );
  assert.equal(
    shouldAutoSync({
      nowMs: t0 + AUTO_SYNC_COOLDOWN_MS + 1,
      lastAttemptMs: t0,
      isAuthenticated: true,
      isOnline: true,
      leetcodeConfigured: true,
      isSyncing: true,
    }),
    false
  );

  // Corner bunny clamping on 390x760 phone stays clear of top bar (54px) & bottom tabs (62px)
  const phoneInsets = computeSafeInsets(390, 'today');
  const clampedPhone = clampBunnyPosition({
    x: 999,
    y: 999,
    size: 64,
    viewportWidth: 390,
    viewportHeight: 760,
    insets: phoneInsets,
  });
  assert.ok(clampedPhone.y + 64 <= 760 - 62, 'must clear mobile bottom tab bar');
  assert.ok(clampedPhone.x + 64 <= 390 - 10, 'must stay within right edge');

  const clampedTop = clampBunnyPosition({
    x: -50,
    y: -50,
    size: 64,
    viewportWidth: 390,
    viewportHeight: 760,
    insets: phoneInsets,
  });
  assert.ok(clampedTop.y >= 54, 'must clear mobile top bar');
  assert.ok(clampedTop.x >= 10, 'must stay within left edge');

  // Desktop clamping stays clear of 248px sidebar
  const deskInsets = computeSafeInsets(1280, 'progress');
  const snappedLeft = snapBunnyToNearestEdge({
    x: 300,
    size: 76,
    viewportWidth: 1280,
    insets: deskInsets,
  });
  assert.equal(snappedLeft.side, 'left');
  assert.ok(snappedLeft.x >= 248, 'desktop left snap must clear sidebar');
});

function buildSignedTelegramInitData(params: {
  botToken: string;
  user: { id: number; first_name?: string; username?: string };
  authDate: number;
  chatType?: string;
}): string {
  const kv: Array<[string, string]> = [
    ['auth_date', String(params.authDate)],
    ['user', JSON.stringify(params.user)],
  ];
  if (params.chatType) {
    kv.push(['chat_type', params.chatType]);
  }
  kv.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const dataCheckString = kv.map(([k, v]) => `${k}=${v}`).join('\n');
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(params.botToken).digest();
  const hash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

  const sp = new URLSearchParams();
  for (const [k, v] of kv) sp.set(k, v);
  sp.set('hash', hash);
  return sp.toString();
}

test('Telegram webhook secret, private chat guard, initData HMAC validation, dedupe, formatting, and splitting', async () => {
  const botToken = '123456:TEST_BOT_TOKEN_FOR_UNIT_TESTS';
  const webhookSecret = 'super-random-webhook-secret-value';
  const ownerId = '987654321';

  // 1. Secret check
  assert.equal(verifyWebhookSecret(webhookSecret, webhookSecret), true);
  assert.equal(verifyWebhookSecret('wrong-secret', webhookSecret), false);
  assert.equal(verifyWebhookSecret(null, webhookSecret), false);
  assert.equal(verifyWebhookSecret('', webhookSecret), false);
  assert.equal(verifyWebhookSecret(webhookSecret, ''), false);

  // 2. Private chat ID guard (fails closed)
  assert.equal(
    isAuthorizedPrivateChat(
      {
        update_id: 1,
        message: {
          message_id: 10,
          chat: { id: Number(ownerId), type: 'private' },
          from: { id: Number(ownerId) },
          text: '/today',
        },
      },
      ownerId
    ),
    true
  );
  assert.equal(
    isAuthorizedPrivateChat(
      {
        update_id: 2,
        message: {
          message_id: 11,
          chat: { id: 111111, type: 'private' },
          from: { id: 111111 },
          text: '/today',
        },
      },
      ownerId
    ),
    false
  );
  assert.equal(
    isAuthorizedPrivateChat(
      {
        update_id: 3,
        message: {
          message_id: 12,
          chat: { id: Number(ownerId), type: 'group' },
          from: { id: Number(ownerId) },
          text: '/today',
        },
      },
      ownerId
    ),
    false
  );
  assert.equal(
    isAuthorizedPrivateChat(
      {
        update_id: 4,
        message: {
          message_id: 13,
          chat: { id: Number(ownerId), type: 'private' },
          from: { id: 222222 },
          text: '/today',
        },
      },
      ownerId
    ),
    false
  );
  assert.equal(
    isAuthorizedPrivateChat(
      {
        update_id: 5,
        message: {
          message_id: 14,
          chat: { id: Number(ownerId), type: 'private' },
          from: { id: Number(ownerId) },
          text: '/today',
        },
      },
      ''
    ),
    false
  );

  // 3. initData validation: valid, forged, expired, future, wrong user, group chat, duplicate param
  const nowSec = 1_800_000_000;
  const validInit = buildSignedTelegramInitData({
    botToken,
    user: { id: Number(ownerId), first_name: 'Owner' },
    authDate: nowSec - 120,
    chatType: 'sender',
  });
  const okRes = await validateTelegramInitData(validInit, botToken, ownerId, { nowUnixSec: nowSec });
  assert.equal(okRes.ok, true);
  if (okRes.ok) assert.equal(okRes.userId, ownerId);

  const forgedInit = validInit.replace('Owner', 'Hacker');
  assert.equal(
    (await validateTelegramInitData(forgedInit, botToken, ownerId, { nowUnixSec: nowSec })).ok,
    false
  );

  const expiredInit = buildSignedTelegramInitData({
    botToken,
    user: { id: Number(ownerId) },
    authDate: nowSec - 4000,
  });
  assert.equal(
    (await validateTelegramInitData(expiredInit, botToken, ownerId, { nowUnixSec: nowSec })).ok,
    false
  );

  const futureInit = buildSignedTelegramInitData({
    botToken,
    user: { id: Number(ownerId) },
    authDate: nowSec + 600,
  });
  assert.equal(
    (await validateTelegramInitData(futureInit, botToken, ownerId, { nowUnixSec: nowSec })).ok,
    false
  );

  const wrongUserInit = buildSignedTelegramInitData({
    botToken,
    user: { id: 555555 },
    authDate: nowSec - 10,
  });
  assert.equal(
    (await validateTelegramInitData(wrongUserInit, botToken, ownerId, { nowUnixSec: nowSec })).ok,
    false
  );

  const groupInit = buildSignedTelegramInitData({
    botToken,
    user: { id: Number(ownerId) },
    authDate: nowSec - 10,
    chatType: 'group',
  });
  assert.equal(
    (await validateTelegramInitData(groupInit, botToken, ownerId, { nowUnixSec: nowSec })).ok,
    false
  );

  assert.equal(
    (await validateTelegramInitData(`${validInit}&auth_date=${nowSec}`, botToken, ownerId, { nowUnixSec: nowSec })).ok,
    false
  );

  // 4. Duplicate update_id claim in SQLite store
  const store = await makeTestStore();
  assert.equal(await store.tryClaimTelegramUpdate(9001), true);
  assert.equal(await store.tryClaimTelegramUpdate(9001), false);
  assert.equal(await store.tryClaimTelegramUpdate(9002), true);

  // 5. Message splitting (<= 4096) and safe HTML rendering
  assert.deepEqual(splitTelegramMessage('Short reply'), ['Short reply']);
  const longText = Array.from({ length: 120 }, (_, i) => `Paragraph ${i + 1}: practice sliding window carefully.`).join('\n\n');
  const chunks = splitTelegramMessage(longText, TELEGRAM_MAX_MESSAGE_LENGTH);
  assert.ok(chunks.length >= 2);
  for (const ch of chunks) {
    assert.ok(ch.length > 0 && ch.length <= TELEGRAM_MAX_MESSAGE_LENGTH);
  }
  const safeHtml = markdownToTelegramHtml('Use **HashMap** & `<script>alert(1)</script>`\n- Step 1');
  assert.match(safeHtml, /<b>HashMap<\/b>/);
  assert.match(safeHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(safeHtml, /<script>/i);
  assert.match(safeHtml, /• Step 1/);

  // 6. /today & /progress formatting with NO AI model + inline buttons <= 64 bytes
  const todayKey = getIstDateKey();
  const weekPlan = await ensureWeeklyPlan(store, todayKey);
  const today = await ensureDailyPlan(store, todayKey);
  assert.ok(today.length > 0);
  const todayMsg = formatTodayTelegram(todayKey, weekPlan.topicName ?? 'Practice', today);
  assert.match(todayMsg.text, /leetcode\.com\/problems\//);
  assert.ok(todayMsg.replyMarkup && todayMsg.replyMarkup.inline_keyboard.length > 0);
  const flatButtons = todayMsg.replyMarkup!.inline_keyboard.flat();
  assert.ok(flatButtons.some((b) => b.url?.includes('leetcode.com/problems/')));
  for (const label of ['Too hard', 'Swap', 'Skip']) {
    const btn = flatButtons.find((b) => b.text === label);
    assert.ok(btn?.callback_data, `Missing button ${label}`);
    assert.ok(btn!.callback_data!.length <= 64, `callback_data too long for ${label}`);
  }
  const progMsg = formatProgressTelegram(await computeProgress(store, todayKey), todayKey);
  assert.match(progMsg, /Progress/);
  assert.match(progMsg, /Total solved/);

  // 7. No-AI /today command & callback action via processTelegramUpdate
  const realFetch = globalThis.fetch;
  const sentCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    sentCalls.push({
      url: String(url),
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  try {
    await processTelegramUpdate(
      {
        update_id: 9100,
        message: {
          message_id: 1,
          chat: { id: Number(ownerId), type: 'private' },
          from: { id: Number(ownerId) },
          text: '/today',
        },
      },
      {
        store,
        config: { botToken, webhookSecret, chatId: ownerId },
        runSync: async () => ({
          ok: true,
          status: 'ok',
          mode: 'manual',
          fetchedCount: 0,
          solvedCount: 0,
          newlyMarkedSolved: [],
          failedAttemptSlugs: [],
          hasMore: false,
          cursorSkip: 0,
          message: 'ok',
        }),
        createAiStream: null,
      }
    );
    assert.equal(sentCalls.length, 1);
    assert.ok(sentCalls[0].url.endsWith('/sendMessage'));
    assert.equal(sentCalls[0].body.chat_id, ownerId);
    assert.equal(sentCalls[0].body.parse_mode, 'HTML');
    assert.ok(sentCalls[0].body.reply_markup);

    // 8. Worker fetch integration: unauthorized hits do ZERO DB queries and ZERO outbound calls
    const db = createCountingD1();
    const { default: worker } = await import('../worker/index.ts');
    const env = {
      DB: db,
      ASSETS: { fetch: async () => new Response('ok') },
      TELEGRAM_BOT_TOKEN: botToken,
      TELEGRAM_WEBHOOK_SECRET: webhookSecret,
      TELEGRAM_CHAT_ID: ownerId,
    };

    sentCalls.length = 0;
    db.resetQueryCount();
    const badSecretRes = await worker.fetch(
      new Request('https://example.test/api/telegram/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': 'nope',
        },
        body: JSON.stringify({ update_id: 1 }),
      }),
      env
    );
    assert.equal(badSecretRes.status, 401);
    assert.equal(db.getQueryCount(), 0);
    assert.equal(sentCalls.length, 0);

    const wrongChatRes = await worker.fetch(
      new Request('https://example.test/api/telegram/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': webhookSecret,
        },
        body: JSON.stringify({
          update_id: 2,
          message: {
            message_id: 99,
            chat: { id: 999, type: 'private' },
            from: { id: 999 },
            text: '/today',
          },
        }),
      }),
      env
    );
    assert.equal(wrongChatRes.status, 200);
    assert.equal(db.getQueryCount(), 0);
    assert.equal(sentCalls.length, 0);

    // Authorized /today + duplicate update_id ignored
    const authRes1 = await worker.fetch(
      new Request('https://example.test/api/telegram/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': webhookSecret,
        },
        body: JSON.stringify({
          update_id: 50001,
          message: {
            message_id: 100,
            chat: { id: Number(ownerId), type: 'private' },
            from: { id: Number(ownerId) },
            text: '/today',
          },
        }),
      }),
      env
    );
    assert.equal(authRes1.status, 200);
    assert.equal(sentCalls.length, 1);

    const authResDup = await worker.fetch(
      new Request('https://example.test/api/telegram/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': webhookSecret,
        },
        body: JSON.stringify({
          update_id: 50001,
          message: {
            message_id: 100,
            chat: { id: Number(ownerId), type: 'private' },
            from: { id: Number(ownerId) },
            text: '/today',
          },
        }),
      }),
      env
    );
    assert.equal(authResDup.status, 200);
    const dupJson = (await authResDup.json()) as { duplicate?: boolean };
    assert.equal(dupJson.duplicate, true);
    assert.equal(sentCalls.length, 1);

    // Telegram Mini App auth endpoint issues sessionToken + cookie only for valid signed initData
    const freshNow = Math.floor(Date.now() / 1000);
    const liveValidInit = buildSignedTelegramInitData({
      botToken,
      user: { id: Number(ownerId), first_name: 'Owner' },
      authDate: freshNow - 5,
      chatType: 'sender',
    });
    const badMiniAuth = await worker.fetch(
      new Request('https://example.test/api/auth/telegram', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LeetCodeCoach' },
        body: JSON.stringify({ initData: `${liveValidInit}x` }),
      }),
      env
    );
    assert.equal(badMiniAuth.status, 401);

    const goodMiniAuth = await worker.fetch(
      new Request('https://example.test/api/auth/telegram', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LeetCodeCoach' },
        body: JSON.stringify({ initData: liveValidInit }),
      }),
      env
    );
    assert.equal(goodMiniAuth.status, 200);
    const goodMiniBody = (await goodMiniAuth.json()) as { ok?: boolean; sessionToken?: string };
    assert.equal(goodMiniBody.ok, true);
    assert.ok(goodMiniBody.sessionToken && goodMiniBody.sessionToken.length >= 32);
    assert.ok(goodMiniAuth.headers.get('set-cookie')?.includes('lc_coach_session='));

    // Bearer token authenticates protected routes even without cookies (Telegram WebView)
    const statusWithBearer = await worker.fetch(
      new Request('https://example.test/api/auth/status', {
        headers: { Authorization: `Bearer ${goodMiniBody.sessionToken}` },
      }),
      env
    );
    const statusJson = (await statusWithBearer.json()) as { authenticated?: boolean };
    assert.equal(statusJson.authenticated, true);

    db.close();
  } finally {
    globalThis.fetch = realFetch;
    store.close();
  }
});

test('Full import gating, resumable batches, pre-solved replacement, and solved-problem search tool', async () => {
  const db = createCountingD1();
  const store = new D1CoachStore(db);
  await store.ensureSeeded();
  const todayKey = getIstDateKey();
  const todayStartIso = new Date().toISOString();

  // 1. Before initial full import completes, daily plan must NOT be created
  const initialSettings = await store.getSettings();
  assert.equal(initialSettings.importCompleted, false);
  const gatedToday = await ensureDailyPlan(store, todayKey, todayStartIso);
  assert.equal(gatedToday.length, 0);
  assert.equal((await store.listAssignmentsByDate(todayKey)).length, 0);

  // Switching week topic before import completes updates topic without assigning problems
  const gatedTopicSwitch = await setWeekTopicAndReplan(store, 'strings', todayKey, todayStartIso);
  assert.equal(gatedTopicSwitch.plan.topicSlug, 'strings');
  assert.equal(gatedTopicSwitch.today.length, 0);

  // get_today tool reports import-in-progress state instead of creating problems
  const stubSync = async () => ({
    ok: true,
    status: 'ok' as const,
    mode: 'manual' as const,
    fetchedCount: 0,
    solvedCount: 0,
    newlyMarkedSolved: [],
    failedAttemptSlugs: [],
    hasMore: false,
    cursorSkip: 0,
    message: 'ok',
  });
  const toolBefore = await executeCoachTool('get_today', {}, { store, runSync: stubSync });
  assert.equal(toolBefore.ok, true);
  assert.equal((toolBefore.data as { importCompleted?: boolean }).importCompleted, false);
  assert.equal((toolBefore.data as { problems: unknown[] }).problems.length, 0);

  // Telegram /today shows import progress message before import finishes
  const tgBefore = formatTodayTelegram(todayKey, 'Strings', [], {
    importCompleted: false,
    importCursorSkip: 50,
    profileTotalSolved: 150,
  });
  assert.match(tgBefore.text, /Importing your LeetCode history/i);
  assert.match(tgBefore.text, /50 of 150/);

  // 2. Seed pre-existing Today assignments (simulating the user's bug before this fix):
  //    - valid-anagram: `new`, pending -> solved earlier (in batch 1) => MUST BE REPLACED
  //    - ransom-note: `carry_over`, pending -> solved earlier (in batch 2) => MUST BE REPLACED
  //    - isomorphic-strings: `new`, solved today => MUST BE KEPT
  //    - longest-substring-without-repeating-characters: `revision`, pending -> solved earlier => MUST BE KEPT
  await store.upsertProblemsBulk([
    {
      slug: 'isomorphic-strings',
      frontendId: 205,
      title: 'Isomorphic Strings',
      difficulty: 'Easy',
      topicTags: ['string', 'hash-table'],
      paidOnly: false,
      curatedTopic: 'strings',
      curatedPattern: 'Hash Map',
      curatedOrder: null,
      validatedAt: todayStartIso,
    },
  ]);
  await store.upsertSolvedRecord({
    slug: 'isomorphic-strings',
    status: 'solved',
    firstAcceptedAt: todayStartIso,
    lastAcceptedAt: todayStartIso,
    failedAttempts: 0,
    lastFailedAt: null,
    updatedAt: todayStartIso,
  });
  const rev = {
    id: 'rev_keep_1',
    slug: 'longest-substring-without-repeating-characters',
    stage: 1,
    dueDate: todayKey,
    scheduledAt: addDays(todayKey, -3) + 'T10:00:00.000Z',
    reason: 'marked_hard' as const,
    status: 'assigned' as const,
    completedAt: null,
  };
  await store.upsertRevision(rev);
  await store.upsertAssignmentsBulk([
    {
      id: 'a_presolved_new',
      dateKey: todayKey,
      slug: 'valid-anagram',
      source: 'new',
      status: 'pending',
      carryOverFrom: null,
      revisionId: null,
      revisionStage: null,
      scheduledAt: todayStartIso,
      completedAt: null,
      position: 0,
      notes: null,
    },
    {
      id: 'a_presolved_carry',
      dateKey: todayKey,
      slug: 'ransom-note',
      source: 'carry_over',
      status: 'pending',
      carryOverFrom: addDays(todayKey, -1),
      revisionId: null,
      revisionStage: null,
      scheduledAt: todayStartIso,
      completedAt: null,
      position: 1,
      notes: null,
    },
    {
      id: 'a_solved_today',
      dateKey: todayKey,
      slug: 'isomorphic-strings',
      source: 'new',
      status: 'solved',
      carryOverFrom: null,
      revisionId: null,
      revisionStage: null,
      scheduledAt: todayStartIso,
      completedAt: todayStartIso,
      position: 2,
      notes: null,
    },
    {
      id: 'a_revision_keep',
      dateKey: todayKey,
      slug: rev.slug,
      source: 'revision',
      status: 'pending',
      carryOverFrom: null,
      revisionId: rev.id,
      revisionStage: 1,
      scheduledAt: rev.scheduledAt,
      completedAt: null,
      position: 3,
      notes: 'Revision stage 1 (3d)',
    },
  ]);

  // Set dailyTarget to 3 so we can test filling replaced slots cleanly:
  // Kept active = 2 (isomorphic-strings solved today + revision), so 1 fresh unsolved problem fills to 3.
  await store.updateSettings({ dailyTarget: 3 });

  // 3. Run resumable 2-batch full import (batchSize=2, total=4 solved problems)
  const allAc = [
    {
      frontendQuestionId: '242',
      title: 'Valid Anagram',
      titleSlug: 'valid-anagram',
      difficulty: 'Easy',
      paidOnly: false,
      status: 'ac',
      topicTags: [{ slug: 'string', name: 'String' }, { slug: 'hash-table', name: 'Hash Table' }],
    },
    {
      frontendQuestionId: '3',
      title: 'Longest Substring Without Repeating Characters',
      titleSlug: 'longest-substring-without-repeating-characters',
      difficulty: 'Medium',
      paidOnly: false,
      status: 'ac',
      topicTags: [{ slug: 'sliding-window', name: 'Sliding Window' }, { slug: 'string', name: 'String' }],
    },
    {
      frontendQuestionId: '383',
      title: 'Ransom Note',
      titleSlug: 'ransom-note',
      difficulty: 'Easy',
      paidOnly: false,
      status: 'ac',
      topicTags: [{ slug: 'string', name: 'String' }, { slug: 'hash-table', name: 'Hash Table' }],
    },
    {
      frontendQuestionId: '205',
      title: 'Isomorphic Strings',
      titleSlug: 'isomorphic-strings',
      difficulty: 'Easy',
      paidOnly: false,
      status: 'ac',
      topicTags: [{ slug: 'string', name: 'String' }, { slug: 'hash-table', name: 'Hash Table' }],
    },
  ];
  const seenSkips: number[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body ?? '{}')) as {
      query: string;
      variables?: { skip?: number; limit?: number };
    };
    if (parsed.query.includes('userStatus')) {
      return new Response(JSON.stringify({ data: { userStatus: { isSignedIn: true, username: 'demo' } } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (parsed.query.includes('userProblemsSolved')) {
      return new Response(
        JSON.stringify({
          data: { matchedUser: { submitStatsGlobal: { acSubmissionNum: [{ difficulty: 'All', count: 4 }] } } },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    const skip = parsed.variables?.skip ?? 0;
    const limit = parsed.variables?.limit ?? 2;
    seenSkips.push(skip);
    if (!/questions\s*:\s*data\s*\{/.test(parsed.query)) {
      return new Response(
        JSON.stringify({
          errors: [{ message: "Cannot query field 'questions' on type 'QuestionListNode'." }],
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        data: {
          problemsetQuestionList: {
            total: allAc.length,
            questions: allAc.slice(skip, skip + limit),
          },
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    // Batch 1 (imports 2/4, pauses with cursorSkip=2, importCompleted=false)
    db.resetQueryCount();
    const b1 = await runFullImportBatchCore(store, { session: 'fake' }, { batchSize: 2 });
    assert.equal(b1.ok, true);
    assert.equal(b1.hasMore, true);
    assert.equal(b1.cursorSkip, 2);
    assert.equal(b1.totalSolved, 4);
    assert.equal(b1.importCompleted, false);
    assert.ok(db.getQueryCount() <= 40, `Batch 1 D1 queries ${db.getQueryCount()} exceeded budget`);

    // Must NOT have replaced/reconciled prematurely while import is still incomplete
    assert.equal((await store.getAssignment('a_presolved_new'))?.status, 'pending');
    assert.equal((await store.getSettings()).importCursorSkip, 2);
    assert.equal((await store.getSettings()).importCompleted, false);

    // Batch 2 (resumes automatically at skip=2, finishes import, replaces pre-solved today items!)
    db.resetQueryCount();
    const b2 = await runFullImportBatchCore(store, { session: 'fake' }, { batchSize: 2 });
    assert.equal(b2.ok, true);
    assert.equal(b2.hasMore, false);
    assert.equal(b2.cursorSkip, 0);
    assert.equal(b2.importCompleted, true);
    assert.equal(b2.replacedCount, 2);
    assert.deepEqual(seenSkips, [0, 2]);
    assert.ok(db.getQueryCount() <= 40, `Batch 2 D1 queries ${db.getQueryCount()} exceeded budget`);

    const finalSettings = await store.getSettings();
    assert.equal(finalSettings.importCompleted, true);
    assert.equal(finalSettings.importCursorSkip, 0);

    // Verify replacement rules strictly:
    const afterToday = await store.listAssignmentsByDate(todayKey);
    const afterSlugs = new Set(afterToday.map((a) => a.slug));
    assert.ok(!afterSlugs.has('valid-anagram'), 'Pre-solved new problem must be replaced');
    assert.ok(!afterSlugs.has('ransom-note'), 'Pre-solved carry-over problem must be replaced');
    assert.ok(afterSlugs.has('isomorphic-strings'), 'Problem solved today must be kept');
    assert.ok(
      afterSlugs.has('longest-substring-without-repeating-characters'),
      'Revision must be kept even though solved earlier'
    );
    assert.equal(afterToday.length, 3, 'Should fill back up to dailyTarget=3 with 1 fresh unsolved problem');

    // Direct test: replacePreSolvedTodayAssignments also replaces a status:'solved' item solved on an earlier day
    const earlierDayIso = addDays(todayKey, -5) + 'T10:00:00.000Z';
    await store.upsertSolvedRecord({
      slug: 'two-sum',
      status: 'solved',
      firstAcceptedAt: earlierDayIso,
      lastAcceptedAt: earlierDayIso,
      failedAttempts: 0,
      lastFailedAt: null,
      updatedAt: earlierDayIso,
    });
    await store.upsertAssignment({
      id: 'a_old_solved_flag',
      dateKey: todayKey,
      slug: 'two-sum',
      source: 'new',
      status: 'solved',
      carryOverFrom: null,
      revisionId: null,
      revisionStage: null,
      scheduledAt: todayStartIso,
      completedAt: earlierDayIso,
      position: 0,
      notes: null,
    });
    const r2 = await replacePreSolvedTodayAssignments(store, todayKey, todayStartIso);
    assert.deepEqual(r2.replacedSlugs, ['two-sum']);
    assert.ok(!r2.today.some((a) => a.slug === 'two-sum'));

    // 4. Read-only search_solved_problems tool: filter by name, topic, difficulty, and limit
    db.resetQueryCount();
    const byName = await executeCoachTool(
      'search_solved_problems',
      { query: 'anagram' },
      { store, runSync: stubSync }
    );
    assert.equal(byName.ok, true);
    assert.equal(db.getQueryCount(), 2, 'search_solved_problems must use only 2 D1 queries');
    const byNameData = byName.data as { totalMatches: number; problems: Array<{ slug: string }> };
    assert.equal(byNameData.totalMatches, 1);
    assert.equal(byNameData.problems[0].slug, 'valid-anagram');

    const byTopicDiffLimit = await searchSolvedProblems(store, {
      topic: 'strings',
      difficulty: 'Easy',
      limit: 2,
    });
    assert.equal(byTopicDiffLimit.totalMatches, 3); // valid-anagram, ransom-note, isomorphic-strings
    assert.equal(byTopicDiffLimit.returned, 2);
    assert.equal(byTopicDiffLimit.truncated, true);
    assert.equal(byTopicDiffLimit.problems[0].slug, 'isomorphic-strings', 'Most recently accepted first');

    const byMedium = await searchSolvedProblems(store, {
      topic: 'sliding window',
      difficulty: 'Medium',
    });
    assert.equal(byMedium.totalMatches, 1);
    assert.equal(byMedium.problems[0].slug, 'longest-substring-without-repeating-characters');

    // Attempted (unsolved) problems must NOT appear
    await store.upsertSolvedRecord({
      slug: 'group-anagrams',
      status: 'attempted',
      firstAcceptedAt: null,
      lastAcceptedAt: null,
      failedAttempts: 2,
      lastFailedAt: todayStartIso,
      updatedAt: todayStartIso,
    });
    const noAttempted = await searchSolvedProblems(store, { query: 'group' });
    assert.equal(noAttempted.totalMatches, 0);

    // Invalid limit rejected cleanly by zod
    const badLimit = await executeCoachTool(
      'search_solved_problems',
      { limit: 100 },
      { store, runSync: stubSync }
    );
    assert.equal(badLimit.ok, false);
  } finally {
    globalThis.fetch = realFetch;
    db.close();
  }
});

test('LeetCode non-200 error text, probe import check, metadata backfill, no guessed difficulty, /api/solved, and get_topic_coverage', async () => {
  const realFetch = globalThis.fetch;
  const db = createCountingD1();
  const store = new D1CoachStore(db);
  await store.ensureSeeded();

  try {
    // 1. Non-200 error includes LeetCode's error text
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ errors: [{ message: "Field 'questions' doesn't exist" }] }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    const probeErr = await probeLeetCodeCore({ session: 'fake' });
    assert.equal(probeErr.ok, false);
    assert.match(String(probeErr.error ?? ''), /HTTP 400/);
    assert.match(String(probeErr.error ?? ''), /Field 'questions' doesn't exist/);

    // 2. probeLeetCodeCore runs import query once and reports solved count visible
    let probeImportCalls = 0;
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { query: string };
      if (parsed.query.includes('userStatus')) {
        return new Response(JSON.stringify({ data: { userStatus: { isSignedIn: true, username: 'dinesh' } } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (parsed.query.includes('userProblemsSolved')) {
        return new Response(
          JSON.stringify({
            data: { matchedUser: { submitStatsGlobal: { acSubmissionNum: [{ difficulty: 'All', count: 87 }] } } },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (parsed.query.includes('questionList')) {
        probeImportCalls++;
        assert.match(parsed.query, /questions\s*:\s*data\s*\{/);
        return new Response(
          JSON.stringify({
            data: {
              problemsetQuestionList: {
                total: 87,
                questions: [
                  {
                    frontendQuestionId: '1',
                    title: 'Two Sum',
                    titleSlug: 'two-sum',
                    difficulty: 'Easy',
                    paidOnly: false,
                    status: 'ac',
                    topicTags: [{ slug: 'array', name: 'Array' }],
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected query: ${parsed.query}`);
    }) as typeof fetch;

    const probeOk = await probeLeetCodeCore({ session: 'fake' });
    assert.equal(probeOk.ok, true);
    assert.equal(probeOk.importOk, true);
    assert.equal(probeOk.profileTotal, 87);
    assert.equal(probeOk.importTotalSolved, 87);
    assert.equal(probeOk.importSampleCount, 1);
    assert.equal(probeImportCalls, 1);

    // 3. Seed an old broken row (frontendId: null, topicTags: [], validatedAt set, guessed 'Medium')
    const nowIso = new Date().toISOString();
    await store.upsertProblem({
      slug: 'old-broken-problem',
      frontendId: null,
      title: 'Old Broken Problem',
      difficulty: 'Medium',
      topicTags: [],
      paidOnly: false,
      curatedTopic: null,
      curatedPattern: null,
      curatedOrder: null,
      validatedAt: nowIso,
    });
    await store.upsertSolvedRecord({
      slug: 'old-broken-problem',
      status: 'solved',
      firstAcceptedAt: nowIso,
      lastAcceptedAt: nowIso,
      failedAttempts: 0,
      lastFailedAt: null,
      updatedAt: nowIso,
    });

    // Before backfill, difficulty must NOT be reported as guessed 'Medium'
    assert.equal(getVerifiedDifficulty(await store.getProblem('old-broken-problem')), null);
    const beforeOverview = await computeSolvedOverview(store);
    assert.equal(beforeOverview.totals.medium, 0);
    assert.equal(beforeOverview.totals.unknown, 1);
    assert.equal(beforeOverview.items[0].difficulty, null);

    // 4. Incremental sync backfills BOTH newly solved unknown problem AND old broken row in ONE aliased request
    const baseTs = Math.floor(Date.now() / 1000) - 120;
    let metaBatchRequests = 0;
    let seenMetaSlugs: string[] = [];
    globalThis.fetch = makeLeetCodeFetchMock({
      submissions: [
        {
          id: 'sub_brand_new_1',
          title: 'Brand New Hard',
          titleSlug: 'brand-new-hard',
          timestamp: String(baseTs),
          statusDisplay: 'Accepted',
          lang: 'cpp',
        },
      ],
      onQuestionMetadata: (body) => {
        metaBatchRequests++;
        const vars = (body.variables ?? {}) as Record<string, string>;
        seenMetaSlugs = Object.values(vars);
        const data: Record<string, unknown> = {};
        const matches = Array.from((body.query ?? '').matchAll(/\b(q\d+)\s*:\s*question\s*\(/g));
        for (const m of matches) {
          const alias = m[1];
          const slug = vars[`s${alias.slice(1)}`];
          if (slug === 'old-broken-problem') {
            data[alias] = {
              frontendQuestionId: '777',
              title: 'Old Broken Fixed',
              titleSlug: 'old-broken-problem',
              difficulty: 'Easy',
              paidOnly: false,
              topicTags: [{ slug: 'hash-table', name: 'Hash Table' }],
            };
          } else if (slug === 'brand-new-hard') {
            data[alias] = {
              frontendQuestionId: '888',
              title: 'Brand New Hard',
              titleSlug: 'brand-new-hard',
              difficulty: 'Hard',
              paidOnly: true,
              topicTags: [{ slug: 'dynamic-programming', name: 'Dynamic Programming' }],
            };
          }
        }
        return new Response(JSON.stringify({ data }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    }) as typeof fetch;

    db.resetQueryCount();
    const syncRes = await runIncrementalSyncCore(store, { session: 'fake' }, 'incremental');
    const qWithBackfill = db.getQueryCount();
    console.log(`[D1 query count] Incremental sync with metadata backfill: ${qWithBackfill}`);
    assert.equal(syncRes.ok, true);
    assert.equal(metaBatchRequests, 1);
    assert.ok(seenMetaSlugs.includes('brand-new-hard'));
    assert.ok(seenMetaSlugs.includes('old-broken-problem'));
    assert.equal(syncRes.metadataBackfilledCount, 2);
    assert.ok(qWithBackfill <= 40, `Expected <= 40 D1 queries, got ${qWithBackfill}`);

    const fixedOld = await store.getProblem('old-broken-problem');
    assert.equal(fixedOld?.frontendId, 777);
    assert.equal(fixedOld?.title, 'Old Broken Fixed');
    assert.equal(fixedOld?.difficulty, 'Easy');
    assert.deepEqual(fixedOld?.topicTags, ['hash-table']);

    const fixedNew = await store.getProblem('brand-new-hard');
    assert.equal(fixedNew?.frontendId, 888);
    assert.equal(fixedNew?.difficulty, 'Hard');
    assert.equal(fixedNew?.paidOnly, true);
    assert.deepEqual(fixedNew?.topicTags, ['dynamic-programming']);

    // 5. Metadata fetch failure must NOT fail incremental sync and must leave difficulty unknown
    globalThis.fetch = makeLeetCodeFetchMock({
      submissions: [
        {
          id: 'sub_meta_fail_1',
          title: 'Meta Fail Problem',
          titleSlug: 'meta-fail-problem',
          timestamp: String(baseTs + 30),
          statusDisplay: 'Accepted',
          lang: 'python3',
        },
      ],
      onQuestionMetadata: () =>
        new Response(JSON.stringify({ errors: [{ message: 'Temporary rate limit' }] }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }),
    }) as typeof fetch;

    const syncResFailMeta = await runIncrementalSyncCore(store, { session: 'fake' }, 'incremental');
    assert.equal(syncResFailMeta.ok, true, 'Metadata backfill failure must not fail sync');
    assert.equal(syncResFailMeta.metadataBackfilledCount, 0);
    assert.equal(getVerifiedDifficulty(await store.getProblem('meta-fail-problem')), null);

    // searchSolvedProblems must never report a guessed Medium for meta-fail-problem
    const searchUnverified = await searchSolvedProblems(store, { query: 'meta fail' });
    assert.equal(searchUnverified.totalMatches, 1);
    assert.equal(searchUnverified.problems[0].difficulty, null);
    const searchMedium = await searchSolvedProblems(store, { query: 'meta fail', difficulty: 'Medium' });
    assert.equal(searchMedium.totalMatches, 0);

    // 6. GET /api/solved via Worker returns counts, weakest-to-strongest core topics, and filters cleanly
    const rawToken = 'test-solved-session-token';
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    await store.createSession(tokenHash, new Date(Date.now() + 60_000).toISOString());
    db.resetQueryCount();
    const solvedRes = await worker.fetch(
      new Request('https://example.test/api/solved', {
        headers: { Authorization: `Bearer ${rawToken}` },
      }),
      { DB: db, ASSETS: { fetch: async () => new Response('ok') } }
    );
    const qSolvedApi = db.getQueryCount();
    console.log(`[D1 query count] GET /api/solved: ${qSolvedApi}`);
    assert.equal(solvedRes.status, 200);
    assert.ok(qSolvedApi <= 20, `GET /api/solved used ${qSolvedApi} queries`);
    const solvedJson = (await solvedRes.json()) as {
      totals: { solvedTracked: number; easy: number; medium: number; hard: number; unknown: number };
      coreTopics: Array<{ topicSlug: string; solvedCount: number }>;
      items: Array<{ slug: string; difficulty: string | null }>;
    };
    assert.equal(solvedJson.totals.solvedTracked, 3);
    assert.equal(solvedJson.totals.easy, 1);
    assert.equal(solvedJson.totals.medium, 0);
    assert.equal(solvedJson.totals.hard, 1);
    assert.equal(solvedJson.totals.unknown, 1);
    assert.ok(solvedJson.coreTopics[0].solvedCount <= solvedJson.coreTopics[solvedJson.coreTopics.length - 1].solvedCount);

    const unknownOnly = await computeSolvedOverview(store, { difficulty: 'Unknown' });
    assert.deepEqual(unknownOnly.items.map((i) => i.slug), ['meta-fail-problem']);
    const dpOnly = await computeSolvedOverview(store, { topic: 'dynamic-programming' });
    assert.deepEqual(dpOnly.items.map((i) => i.slug), ['brand-new-hard']);

    // 7. Read-only get_topic_coverage tool + system prompt guidance
    const covDef = TOOL_DEFINITIONS.find((t) => t.name === 'get_topic_coverage');
    assert.ok(covDef);
    assert.equal(covDef.mutates, false);
    const covOut = await executeCoachTool('get_topic_coverage', {}, {
      store,
      runSync: async () => syncRes,
    });
    assert.equal(covOut.ok, true);
    const cov = await computeTopicCoverage(store);
    assert.equal(cov.totals.solvedTracked, 3);
    assert.equal(cov.totals.unknownDifficultySolved, 1);
    assert.match(cov.note, /not proof of mastery/i);
    assert.ok(cov.strongestTopics.some((t) => t.topicSlug === 'dynamic-programming' || t.topicSlug === 'arrays-and-hashing'));

    assert.match(COACH_SYSTEM_INSTRUCTION, /topic coverage/i);
    assert.match(COACH_SYSTEM_INSTRUCTION, /not proof of mastery/i);
    assert.match(COACH_SYSTEM_INSTRUCTION, /similar problem they already solved/i);
  } finally {
    globalThis.fetch = realFetch;
    db.close();
  }
});

test('chat latency optimizations: thinking_level, compact preload, parallel read-only tools, safe timings, timeout, and read-only retry', async () => {
  // 1. chooseThinkingLevel picks low for normal chat, medium for detailed explanation, high for full code/solution
  assert.equal(chooseThinkingLevel("What's my plan today?"), 'low');
  assert.equal(chooseThinkingLevel('How am I doing?'), 'low');
  assert.equal(chooseThinkingLevel('Give me a tiny first hint'), 'low');
  assert.equal(chooseThinkingLevel('Give me a detailed explanation of sliding window'), 'medium');
  assert.equal(chooseThinkingLevel('Walk me through why two pointers works'), 'medium');
  assert.equal(chooseThinkingLevel('Write the full code for Two Sum in Python'), 'high');
  assert.equal(chooseThinkingLevel('Just give me the complete solution'), 'high');

  // 2. Compact preload: no listProblems / listSolvedRecords / listRevisions / unbounded timestamps before model call
  const db = createCountingD1();
  try {
    const store = new D1CoachStore(db as unknown as ConstructorParameters<typeof D1CoachStore>[0]);
    await store.ensureSeeded();
    await store.updateSettings({
      importCompleted: true,
      profileTotalSolved: 42,
      lastSuccessfulSyncAt: new Date().toISOString(),
    });
    const todayKey = getIstDateKey();
    await ensureDailyPlan(store, todayKey);
    await store.upsertSolvedRecord({
      slug: 'two-sum',
      status: 'solved',
      firstAcceptedAt: new Date().toISOString(),
      lastAcceptedAt: new Date().toISOString(),
      failedAttempts: 2,
      lastFailedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const spyCalls: string[] = [];
    const seenTimestampBounds: Array<string | undefined> = [];
    const spyStore = new Proxy(store, {
      get(target, prop) {
        const key = String(prop);
        const val = target[prop as keyof typeof target];
        if (typeof val !== 'function') return val;
        return async (...args: unknown[]) => {
          spyCalls.push(key);
          if (key === 'listAcceptedSubmissionTimestamps') {
            seenTimestampBounds.push(args[0] as string | undefined);
          }
          return (val as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });

    const timings: ChatTimingEvent[] = [];
    let capturedSystem = '';
    let capturedThinkingLevel = '';
    const secretSentinel = 'SECRET_USER_TEXT_DO_NOT_LOG_98765';
    db.resetQueryCount();
    const reply = await runCoachAgentTurn({
      store: spyStore,
      runSync: async () => ({
        ok: true,
        status: 'ok',
        mode: 'manual',
        fetchedCount: 0,
        solvedCount: 0,
        newlyMarkedSolved: [],
        failedAttemptSlugs: [],
        hasMore: false,
        cursorSkip: 0,
        message: 'ok',
      }),
      userMessage: `What's my plan today and how am I doing? ${secretSentinel}`,
      onTiming: (ev) => timings.push(ev),
      logTimings: false,
      createStream: async (params) => {
        capturedSystem = params.systemInstruction;
        capturedThinkingLevel = params.thinkingLevel;
        return (async function* () {
          yield { event_type: 'step.start', index: 0, step: { type: 'model_output' } };
          yield {
            event_type: 'step.delta',
            index: 0,
            delta: { type: 'text', text: 'All good — start with your first pending problem.' },
          };
          yield { event_type: 'interaction.completed' };
        })();
      },
      callbacks: {},
    });

    const qCountAfter = db.getQueryCount();
    console.log(`[D1 query count] Chat 1-call turn (preloaded snapshot): ${qCountAfter}`);
    assert.ok(qCountAfter <= 25, `Chat 1-call turn used ${qCountAfter} D1 queries`);
    assert.equal(capturedThinkingLevel, 'low');
    assert.match(capturedSystem, /Today's plan \(/);
    assert.match(capturedSystem, /Progress snapshot:/);
    assert.match(capturedSystem, /42/);
    assert.equal(reply.toolEvents.length, 0);

    // Ensure full-table reads were NOT executed before the first model call
    assert.ok(!spyCalls.includes('listProblems'), 'should not call listProblems before first model call');
    assert.ok(!spyCalls.includes('listSolvedRecords'), 'should not call listSolvedRecords before first model call');
    assert.ok(!spyCalls.includes('listRevisions'), 'should not call listRevisions before first model call');
    assert.ok(seenTimestampBounds.length === 1 && typeof seenTimestampBounds[0] === 'string', 'accepted timestamps must be bounded by sinceIso');

    // Timing events must contain durations and NO message text / secrets
    assert.ok(timings.some((t) => t.phase === 'context'));
    assert.ok(timings.some((t) => t.phase === 'model' && t.thinkingLevel === 'low' && t.firstTextMs !== null));
    assert.ok(timings.some((t) => t.phase === 'turn' && t.rounds === 1));
    assert.ok(!JSON.stringify(timings).includes(secretSentinel), 'timing logs must never include user message text');

    // 3. Read-only tool calls run in parallel, mutating tool calls stay sequential, thought signatures survive replay
    const originalGetToday = store.getWeeklyPlan.bind(store);
    let inFlightReadTools = 0;
    let maxInFlightReadTools = 0;
    const mutationOrder: string[] = [];
    const parallelStore = new Proxy(store, {
      get(target, prop) {
        const key = String(prop);
        if (key === 'listTopics') {
          return async () => {
            inFlightReadTools++;
            maxInFlightReadTools = Math.max(maxInFlightReadTools, inFlightReadTools);
            await new Promise((r) => setTimeout(r, 25));
            inFlightReadTools--;
            return target.listTopics();
          };
        }
        if (key === 'upsertLearnerNote') {
          return async (...args: unknown[]) => {
            const note = args[0] as { content: string };
            mutationOrder.push(`start:${note.content}`);
            await new Promise((r) => setTimeout(r, 15));
            mutationOrder.push(`end:${note.content}`);
            return target.upsertLearnerNote(note as never);
          };
        }
        const val = target[prop as keyof typeof target];
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });
    assert.ok(originalGetToday);

    let round = 0;
    let replayedThoughtSig: unknown = null;
    const parallelTimings: ChatTimingEvent[] = [];
    await runCoachAgentTurn({
      store: parallelStore,
      runSync: async () => ({
        ok: true,
        status: 'ok',
        mode: 'manual',
        fetchedCount: 0,
        solvedCount: 0,
        newlyMarkedSolved: [],
        failedAttemptSlugs: [],
        hasMore: false,
        cursorSkip: 0,
        message: 'ok',
      }),
      userMessage: 'Check my progress and save two notes',
      onTiming: (ev) => parallelTimings.push(ev),
      logTimings: false,
      createStream: async (params) => {
        round++;
        if (round === 1) {
          return (async function* () {
            yield {
              event_type: 'interaction.completed',
              interaction: {
                steps: [
                  { type: 'thought', signature: 'sig_preserve_me_123' },
                  { type: 'function_call', id: 'ro_1', name: 'get_week_plan', arguments: {} },
                  { type: 'function_call', id: 'ro_2', name: 'get_topic_coverage', arguments: {} },
                  {
                    type: 'function_call',
                    id: 'mut_1',
                    name: 'save_learner_note',
                    arguments: { category: 'goal', content: 'first-note' },
                  },
                  {
                    type: 'function_call',
                    id: 'mut_2',
                    name: 'save_learner_note',
                    arguments: { category: 'goal', content: 'second-note' },
                  },
                ],
              },
            };
          })();
        }
        const thoughtStep = params.input.find((s) => s.type === 'thought');
        replayedThoughtSig = thoughtStep?.signature ?? null;
        return (async function* () {
          yield { event_type: 'step.start', index: 0, step: { type: 'model_output' } };
          yield { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Done!' } };
          yield { event_type: 'interaction.completed' };
        })();
      },
      callbacks: {},
    });

    assert.equal(replayedThoughtSig, 'sig_preserve_me_123');
    assert.ok(maxInFlightReadTools >= 2, `expected parallel read-only tools, got maxInFlight=${maxInFlightReadTools}`);
    assert.deepEqual(mutationOrder, [
      'start:first-note',
      'end:first-note',
      'start:second-note',
      'end:second-note',
    ]);
    assert.ok(parallelTimings.some((t) => t.phase === 'tool' && t.name === 'get_week_plan' && t.parallel === true));
    assert.ok(parallelTimings.some((t) => t.phase === 'tool' && t.name === 'save_learner_note' && t.parallel === false));

    // 4. Timeout reports clear message + readOnlyContinuation refuses mutating tools on retry
    let sawTimeout = false;
    await assert.rejects(
      runCoachAgentTurn({
        store,
        runSync: async () => ({
          ok: true,
          status: 'ok',
          mode: 'manual',
          fetchedCount: 0,
          solvedCount: 0,
          newlyMarkedSolved: [],
          failedAttemptSlugs: [],
          hasMore: false,
          cursorSkip: 0,
          message: 'ok',
        }),
        userMessage: 'Slow message',
        timeoutMs: 40,
        logTimings: false,
        createStream: async ({ signal }) => {
          return (async function* () {
            await new Promise((resolve, reject) => {
              const t = setTimeout(resolve, 500);
              signal.addEventListener('abort', () => {
                clearTimeout(t);
                reject(signal.reason ?? new Error('aborted'));
              });
            });
            yield { event_type: 'interaction.completed' };
          })();
        },
        callbacks: {
          onError: (msg, meta) => {
            sawTimeout = Boolean(meta?.timedOut) && /took too long/i.test(msg);
          },
        },
      }),
      /took too long/i
    );
    assert.equal(sawTimeout, true);

    const notesBeforeRetry = (await store.listLearnerNotes(50)).length;
    let retryRound = 0;
    const retryTimings: ChatTimingEvent[] = [];
    const retryReply = await runCoachAgentTurn({
      store,
      runSync: async () => ({
        ok: true,
        status: 'ok',
        mode: 'manual',
        fetchedCount: 0,
        solvedCount: 0,
        newlyMarkedSolved: [],
        failedAttemptSlugs: [],
        hasMore: false,
        cursorSkip: 0,
        message: 'ok',
      }),
      userMessage: 'Save a note again',
      readOnlyContinuation: true,
      alreadyChanged: ['Saved learner note'],
      skipAppendUserMessage: true,
      onTiming: (ev) => retryTimings.push(ev),
      logTimings: false,
      createStream: async () => {
        retryRound++;
        if (retryRound === 1) {
          return (async function* () {
            yield {
              event_type: 'interaction.completed',
              interaction: {
                steps: [
                  {
                    type: 'function_call',
                    id: 'dup_mut',
                    name: 'save_learner_note',
                    arguments: { category: 'goal', content: 'SHOULD_NOT_SAVE_AGAIN' },
                  },
                ],
              },
            };
          })();
        }
        return (async function* () {
          yield { event_type: 'step.start', index: 0, step: { type: 'model_output' } };
          yield { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Already saved earlier.' } };
          yield { event_type: 'interaction.completed' };
        })();
      },
      callbacks: {},
    });
    const notesAfterRetry = (await store.listLearnerNotes(50)).length;
    assert.equal(notesAfterRetry, notesBeforeRetry, 'readOnlyContinuation must never execute mutating tools');
    assert.ok(retryReply.changedEntities.includes('Saved learner note'));
    assert.ok(retryTimings.some((t) => t.phase === 'tool' && t.skipped === true));

    // 5. Worker /api/chat emits immediate thinking status event and X-Accel-Buffering: no
    const rawToken = 'test-chat-sse-token';
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    await store.createSession(tokenHash, new Date(Date.now() + 60_000).toISOString());
    const chatRes = await worker.fetch(
      new Request('https://example.test/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${rawToken}`,
        },
        body: JSON.stringify({ message: 'hi' }),
      }),
      { DB: db, ASSETS: { fetch: async () => new Response('ok') } }
    );
    assert.equal(chatRes.headers.get('X-Accel-Buffering'), 'no');
    assert.match(chatRes.headers.get('Content-Type') ?? '', /text\/event-stream/);
    const bodyText = await chatRes.text();
    assert.ok(bodyText.startsWith('event: status\ndata: {"phase":"thinking"}\n\n'));
  } finally {
    db.close();
  }
});

test('full solved context, unsolved suggestions tool, conversation memory, and Telegram parity', async () => {
  const db = createCountingD1();
  const realFetch = globalThis.fetch;
  const tgCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    tgCalls.push({
      url: String(url),
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  try {
    const store = new D1CoachStore(db as unknown as ConstructorParameters<typeof D1CoachStore>[0]);
    await store.ensureSeeded();
    await store.updateSettings({
      importCompleted: true,
      profileTotalSolved: 2,
      lastSuccessfulSyncAt: new Date().toISOString(),
    });
    const todayKey = getIstDateKey();
    const nowIso = new Date().toISOString();

    // Seed solved, attempted, revision, and check-in records
    await store.upsertSolvedRecord({
      slug: 'two-sum',
      status: 'solved',
      firstAcceptedAt: nowIso,
      lastAcceptedAt: nowIso,
      failedAttempts: 1,
      lastFailedAt: nowIso,
      updatedAt: nowIso,
    });
    await store.upsertSolvedRecord({
      slug: 'valid-anagram',
      status: 'solved',
      firstAcceptedAt: nowIso,
      lastAcceptedAt: nowIso,
      failedAttempts: 0,
      lastFailedAt: null,
      updatedAt: nowIso,
    });
    await store.upsertSolvedRecord({
      slug: 'contains-duplicate',
      status: 'attempted',
      firstAcceptedAt: null,
      lastAcceptedAt: null,
      failedAttempts: 3,
      lastFailedAt: nowIso,
      updatedAt: nowIso,
    });
    await store.upsertRevision({
      id: 'rev_two_sum',
      slug: 'two-sum',
      stage: 1,
      dueDate: todayKey,
      scheduledAt: nowIso,
      reason: 'failed_before_solve',
      status: 'pending',
      completedAt: null,
    });
    await store.upsertDailyCheckIn({
      dateKey: todayKey,
      summary: 'Reviewed hash maps and edge cases for college lab.',
      kind: 'work',
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    // Prior assistant message with changedEntities — must be preserved in memory
    await store.appendChatMessage({
      id: 'msg_u_prev',
      role: 'user',
      content: 'Note that I struggle with sliding window off-by-one bugs.',
      changedEntities: [],
      toolEvents: [],
      createdAt: nowIso,
      origin: 'user',
    });
    await store.appendChatMessage({
      id: 'msg_a_prev',
      role: 'assistant',
      content: 'Got it, noted for future practice.',
      changedEntities: ['Saved weak spot note: sliding window off-by-one bugs'],
      toolEvents: [],
      createdAt: nowIso,
      origin: 'assistant',
    });

    await ensureDailyPlan(store, todayKey);
    const todayItems = await store.listAssignmentsByDate(todayKey);
    const todayPendingNewSlugs = new Set(
      todayItems
        .filter((a) => a.status === 'pending' && a.source !== 'revision')
        .map((a) => a.slug)
    );

    // 1. Prompt contains complete solved list, attempted, revisions, topic coverage, sync status, check-ins, and saved changes
    let capturedSystem = '';
    let capturedInput: unknown[] = [];
    db.resetQueryCount();
    await runCoachAgentTurn({
      store,
      runSync: async () => ({
        ok: true,
        status: 'ok',
        mode: 'manual',
        fetchedCount: 0,
        solvedCount: 0,
        newlyMarkedSolved: [],
        failedAttemptSlugs: [],
        hasMore: false,
        cursorSkip: 0,
        message: 'ok',
      }),
      userMessage: 'Did I already solve two-sum? What should I try next?',
      logTimings: false,
      createStream: async (params) => {
        capturedSystem = params.systemInstruction;
        capturedInput = params.input;
        return fakeStream([
          { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
          { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Yes, you already solved Two Sum.' } },
          { event_type: 'interaction.completed' },
        ]);
      },
      callbacks: {},
    });
    const warmD1Queries = db.getQueryCount();
    console.log(`[D1 query count] Warm chat turn with FULL solved context: ${warmD1Queries}`);
    assert.ok(warmD1Queries <= 25, `Warm chat turn used ${warmD1Queries} D1 queries`);

    assert.match(capturedSystem, /LeetCode sync status:.*Full LeetCode history import: complete/);
    assert.match(capturedSystem, /Topic coverage \(weakest to strongest/);
    assert.match(capturedSystem, /Already solved problems \(2 tracked; COMPLETE LIST/);
    assert.match(capturedSystem, /two-sum/);
    assert.match(capturedSystem, /valid-anagram/);
    assert.match(capturedSystem, /Attempted but NOT yet solved \(1\):.*contains-duplicate/);
    assert.match(capturedSystem, /Active revisions \(ONLY solved problems allowed to be scheduled again\):/);
    assert.match(capturedSystem, /Recent check-ins \(last 7 days\):/);
    assert.match(capturedSystem, /NEVER repeat already-solved problems/i);

    const historyText = JSON.stringify(capturedInput);
    assert.match(historyText, /Saved earlier: Saved weak spot note: sliding window off-by-one bugs/);

    // 2. get_unsolved_suggestions is read-only and never returns solved or today's pending new assignments
    const toolDef = TOOL_DEFINITIONS.find((t) => t.name === 'get_unsolved_suggestions');
    assert.ok(toolDef);
    assert.equal(toolDef.mutates, false);
    const sugOut = await executeCoachTool(
      'get_unsolved_suggestions',
      { difficulty: 'Easy', limit: 5 },
      {
        store,
        runSync: async () => ({
          ok: true,
          status: 'ok',
          mode: 'manual',
          fetchedCount: 0,
          solvedCount: 0,
          newlyMarkedSolved: [],
          failedAttemptSlugs: [],
          hasMore: false,
          cursorSkip: 0,
          message: 'ok',
        }),
      }
    );
    assert.equal(sugOut.ok, true);
    const sugResult = sugOut.data as {
      problems: Array<{ slug: string; difficulty: string | null }>;
    };
    assert.ok(sugResult.problems.length >= 1);
    assert.ok(sugResult.problems.length <= 5);
    for (const s of sugResult.problems) {
      assert.equal(s.difficulty, 'Easy');
      assert.notEqual(s.slug, 'two-sum');
      assert.notEqual(s.slug, 'valid-anagram');
      assert.ok(!todayPendingNewSlugs.has(s.slug), `Should exclude today's pending new problem ${s.slug}`);
    }

    // 3. Telegram /today never prints guessed "Medium" for unverified problems
    const unverifiedFormatted = formatTodayTelegram(todayKey, 'Practice', [
      {
        id: 'asgn_unv',
        dateKey: todayKey,
        slug: 'mystery-problem',
        source: 'new',
        status: 'pending',
        carryOverFrom: null,
        revisionId: null,
        revisionStage: null,
        scheduledAt: nowIso,
        completedAt: null,
        position: 0,
        notes: null,
        problem: {
          slug: 'mystery-problem',
          frontendId: null,
          title: 'Mystery Problem',
          difficulty: 'Medium',
          topicTags: [],
          paidOnly: false,
          curatedTopic: null,
          curatedPattern: null,
          curatedOrder: null,
          validatedAt: null,
        },
      },
    ]);
    assert.doesNotMatch(unverifiedFormatted.text, /Medium/);

    // 4. Telegram chat turn forwards thinkingLevel/signal/timeoutMs and stays well under D1 50-query limit
    let tgSawThinking = '';
    let tgSawTimeout = 0;
    let tgSawSignal = false;
    tgCalls.length = 0;
    db.resetQueryCount();
    await processTelegramUpdate(
      {
        update_id: 99001,
        message: {
          message_id: 50,
          chat: { id: 123456, type: 'private' },
          from: { id: 123456 },
          text: 'How am I doing today?',
        },
      },
      {
        store,
        config: { botToken: 'tok', webhookSecret: 'sec', chatId: '123456' },
        runSync: async () => ({
          ok: true,
          status: 'ok',
          mode: 'manual',
          fetchedCount: 0,
          solvedCount: 0,
          newlyMarkedSolved: [],
          failedAttemptSlugs: [],
          hasMore: false,
          cursorSkip: 0,
          message: 'ok',
        }),
        createAiStream: async (params) => {
          tgSawThinking = params.thinkingLevel ?? '';
          tgSawTimeout = params.timeoutMs ?? 0;
          tgSawSignal = params.signal instanceof AbortSignal;
          return fakeStream([
            { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
            { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'You solved two-sum and valid-anagram already.' } },
            { event_type: 'interaction.completed' },
          ]);
        },
      }
    );
    const tgD1Queries = db.getQueryCount();
    console.log(`[D1 query count] Telegram chat turn: ${tgD1Queries}`);
    assert.ok(tgD1Queries <= 30, `Telegram chat turn used ${tgD1Queries} D1 queries`);
    assert.equal(tgSawThinking, 'low');
    assert.ok(tgSawTimeout > 20_000 && tgSawTimeout <= 25_000, `Expected remaining timeout in (20000, 25000], got ${tgSawTimeout}`);
    assert.equal(tgSawSignal, true);
    assert.ok(tgCalls.some((c) => c.url.endsWith('/sendMessage')));
  } finally {
    globalThis.fetch = realFetch;
    db.close();
  }
});




