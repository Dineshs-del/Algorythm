import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  consumeInteractionStream,
  runCoachAgentTurn,
  type StreamEventLike,
} from '../shared/agent-runner.ts';
import { executeCoachTool } from '../shared/agent-tools.ts';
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
