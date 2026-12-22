import {
  canSendProactiveUpdate,
  composeProactiveMessage,
  getIstDayStartIso,
  isQuietHoursIst,
  makeProactiveChatMessage,
  type ProactiveMessage,
} from '../shared/algorythm.ts';
import type { CoachStore } from '../shared/db-interface.ts';
import { ensureDailyPlan, ensureWeeklyPlan, finalizeWeekAndPlanNext } from '../shared/planner.ts';
import {
  buildReminderDedupeKey,
  getIstDateKey,
  isWithinReminderWindow,
} from '../shared/timezone.ts';
import type { SyncResult } from '../shared/types.ts';
import { isLeetCodeConfigured, runIncrementalSync } from './leetcode.ts';
import { sendPushToAll } from './push.ts';

let lastSyncRunMs = 0;
let tickInFlight = false;

async function deliverProactive(
  store: CoachStore,
  recentKeys: string[],
  dedupeKey: string,
  kind: string,
  msg: ProactiveMessage,
  nowIso: string
): Promise<void> {
  const pushRes = await sendPushToAll(store, {
    title: msg.title,
    body: msg.body,
    url: msg.url,
    tag: dedupeKey,
  });
  await store.appendChatMessage(makeProactiveChatMessage(msg.chatText, msg.mood, nowIso));
  await store.recordNotificationSent(dedupeKey, kind, pushRes.sent);
  recentKeys.push(dedupeKey);
}

async function handleSyncProactiveUpdates(
  store: CoachStore,
  syncResult: SyncResult | null,
  recentKeys: string[],
  todayKey: string,
  now: Date
): Promise<void> {
  if (!syncResult || !syncResult.ok || isQuietHoursIst(now)) return;
  const nowIso = now.toISOString();

  // 1. Celebrate newly solved problems
  if (syncResult.newlyMarkedSolved.length > 0) {
    const solvedKey = `solved:${todayKey}:${syncResult.newlyMarkedSolved[0]}`;
    if (canSendProactiveUpdate(recentKeys, solvedKey, todayKey)) {
      const probs = await store.getProblemsBySlugs(syncResult.newlyMarkedSolved);
      const titleBySlug = new Map(probs.map((p) => [p.slug, p.title]));
      const titles = syncResult.newlyMarkedSolved.map((s) => titleBySlug.get(s) ?? s);
      const msg = composeProactiveMessage({ kind: 'solved', solvedTitles: titles });
      await deliverProactive(store, recentKeys, solvedKey, 'solved', msg, nowIso);
    }
  }

  // 2. Offer a gentle first hint when stuck (2+ failed attempts on an unsolved problem)
  if (syncResult.failedAttemptSlugs.length > 0) {
    const uniqueFailed = Array.from(new Set(syncResult.failedAttemptSlugs));
    const records = await store.getSolvedRecordsBySlugs(uniqueFailed);
    const stuck = records.find((r) => r.status !== 'solved' && r.failedAttempts >= 2);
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
        await deliverProactive(store, recentKeys, hintKey, 'stuck_hint', msg, nowIso);
      }
    }
  }
}

export async function runSchedulerTick(store: CoachStore, now: Date = new Date()): Promise<void> {
  if (tickInFlight) return;
  tickInFlight = true;

  try {
    const todayKey = getIstDateKey(now);
    const nowIso = now.toISOString();
    const settings = await store.getSettings();
    const recentKeys = await store.getRecentNotificationKeys(getIstDayStartIso(todayKey));

    // 1. Every 30 minutes: incremental LeetCode sync (read-only)
    let syncResult: SyncResult | null = null;
    const thirtyMinMs = 30 * 60 * 1000;
    if (isLeetCodeConfigured() && now.getTime() - lastSyncRunMs >= thirtyMinMs) {
      lastSyncRunMs = now.getTime();
      syncResult = await runIncrementalSync(store, 'incremental');
      await handleSyncProactiveUpdates(store, syncResult, recentKeys, todayKey, now);
    }

    // 2. Morning reminder (default 08:00 IST): Today's problems
    if (isWithinReminderWindow(now, settings.morningReminderTime, 20)) {
      const key = buildReminderDedupeKey('morning', todayKey);
      if (canSendProactiveUpdate(recentKeys, key, todayKey)) {
        const [weekPlan, today] = await Promise.all([
          ensureWeeklyPlan(store, todayKey),
          ensureDailyPlan(store, todayKey, nowIso),
        ]);
        const pending = today.filter((a) => a.status === 'pending');
        const msg = composeProactiveMessage({
          kind: 'morning',
          topicName: weekPlan.topicName,
          pendingTitles: pending.map((a) => a.problem?.title ?? a.slug),
        });
        await deliverProactive(store, recentKeys, key, 'morning', msg, nowIso);
      }
    }

    // 3. Evening reminder (default 21:00 IST): Sync first, send ONLY if something is unsolved
    if (isWithinReminderWindow(now, settings.eveningReminderTime, 20)) {
      const key = buildReminderDedupeKey('evening', todayKey);
      if (!recentKeys.includes(key)) {
        if (isLeetCodeConfigured() && !syncResult) {
          syncResult = await runIncrementalSync(store, 'incremental');
          await handleSyncProactiveUpdates(store, syncResult, recentKeys, todayKey, now);
        }
        const today = await ensureDailyPlan(store, todayKey, nowIso);
        const pending = today.filter((a) => a.status === 'pending');
        if (pending.length > 0 && canSendProactiveUpdate(recentKeys, key, todayKey)) {
          const msg = composeProactiveMessage({
            kind: 'evening',
            pendingTitles: pending.map((a) => a.problem?.title ?? a.slug),
          });
          await deliverProactive(store, recentKeys, key, 'evening', msg, nowIso);
        } else if (pending.length === 0) {
          await store.recordNotificationSent(key, 'evening_all_done', 0);
          recentKeys.push(key);
        }
      }
    }

    // 4. Sunday evening summary (default Sunday 19:00 IST)
    if (isWithinReminderWindow(now, settings.sundaySummaryTime, 20, 0)) {
      const key = buildReminderDedupeKey('sunday_summary', todayKey);
      if (canSendProactiveUpdate(recentKeys, key, todayKey)) {
        const { summary, nextPlan } = await finalizeWeekAndPlanNext(store, todayKey);
        const msg = composeProactiveMessage({
          kind: 'weekly_summary',
          summary,
          nextTopicName: nextPlan.topicName,
        });
        await deliverProactive(store, recentKeys, key, 'sunday_summary', msg, nowIso);
      }
    }
  } finally {
    tickInFlight = false;
  }
}

export function startScheduler(store: CoachStore): NodeJS.Timeout {
  // Run once shortly after boot, then every 60 seconds
  setTimeout(() => {
    void runSchedulerTick(store).catch(() => {});
  }, 5000);
  return setInterval(() => {
    void runSchedulerTick(store).catch(() => {});
  }, 60 * 1000);
}
