import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { test } from 'node:test';
import {
  ALGORYTHM_PROACTIVE_DAILY_CAP,
  buildPatternStruggleSummary,
  canSendProactiveUpdate,
  composeProactiveMessage,
  isQuietHoursIst,
} from '../shared/algorythm.ts';
import {
  consumeInteractionStream,
  runCoachAgentTurn,
  type StreamEventLike,
} from '../shared/agent-runner.ts';
import { executeCoachTool } from '../shared/agent-tools.ts';
import {
  runFullImportBatchCore,
  runIncrementalSyncCore,
} from '../shared/leetcode-core.ts';
import { resolveAiProvider } from '../shared/llm-provider.ts';
import {
  computeProgress,
  ensureDailyPlan,
  ensureWeeklyPlan,
  finalizeWeekAndPlanNext,
  markProblemHard,
  reconcileSolvedAssignments,
  setWeekTopicAndReplan,
  skipTodayProblems,
  swapAssignedProblem,
} from '../shared/planner.ts';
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
      data = {
        problemsetQuestionList: {
          total: opts.totalQuestions ?? (opts.questions?.length ?? 0),
          questions: opts.questions ?? [],
        },
      };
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
    await store.updateSettings({ morningReminderTime: nowIstTime });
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
  assert.equal(defaultGem.model, 'gemini-helium');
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
