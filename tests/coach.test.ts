import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computeProgress,
  ensureDailyPlan,
  ensureWeeklyPlan,
  finalizeWeekAndPlanNext,
  markProblemHard,
  reconcileSolvedAssignments,
  setWeekTopicAndReplan,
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
