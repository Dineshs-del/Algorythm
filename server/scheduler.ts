import {
  canSendProactiveUpdate,
  composeProactiveMessage,
  computeIdleStatus,
  getIstDayStartIso,
  isQuietHoursIst,
  makeProactiveChatMessage,
  shouldAskSolveExplanation,
  type ProactiveMessage,
} from '../shared/algorythm.ts';
import type { CoachStore } from '../shared/db-interface.ts';
import { isExamModeActive } from '../shared/learning-system.ts';
import { ensureDailyPlan, ensureWeeklyPlan, finalizeWeekAndPlanNext } from '../shared/planner.ts';
import { sendProactiveToTelegram } from '../shared/telegram.ts';
import {
  addDays,
  buildReminderDedupeKey,
  getIstDateKey,
  isWithinReminderWindow,
} from '../shared/timezone.ts';
import type { DailyAssignment, SyncResult } from '../shared/types.ts';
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
  const [pushRes, tgSent] = await Promise.all([
    sendPushToAll(store, {
      title: msg.title,
      body: msg.body,
      url: msg.url,
      tag: dedupeKey,
    }),
    sendProactiveToTelegram(
      {
        botToken: process.env.TELEGRAM_BOT_TOKEN,
        chatId: process.env.TELEGRAM_CHAT_ID,
      },
      msg.chatText
    ),
  ]);
  await store.appendChatMessage(makeProactiveChatMessage(msg.chatText, msg.mood, nowIso));
  await store.recordNotificationSent(dedupeKey, kind, pushRes.sent + tgSent);
  recentKeys.push(dedupeKey);
}

async function handleSyncProactiveUpdates(
  store: CoachStore,
  syncResult: SyncResult | null,
  recentKeys: string[],
  todayKey: string,
  now: Date
): Promise<void> {
  const settings = await store.getSettings();
  if (
    !syncResult ||
    !syncResult.ok ||
    isQuietHoursIst(now, settings) ||
    isExamModeActive(settings, todayKey)
  ) {
    return;
  }
  const nowIso = now.toISOString();

  // 1. Celebrate newly solved problems (at most once/day, ask approach + time complexity)
  if (syncResult.newlyMarkedSolved.length > 0) {
    const firstSlug = syncResult.newlyMarkedSolved[0];
    const [probs, recs] = await Promise.all([
      store.getProblemsBySlugs(syncResult.newlyMarkedSolved),
      store.getSolvedRecordsBySlugs([firstSlug]),
    ]);
    const titleBySlug = new Map(probs.map((p) => [p.slug, p.title]));
    const firstProb = probs.find((p) => p.slug === firstSlug);
    const askExplain = shouldAskSolveExplanation(recentKeys, todayKey, firstSlug, {
      difficulty: firstProb?.difficulty,
      failedAttempts: recs[0]?.failedAttempts ?? 0,
    });
    const solvedKey = askExplain
      ? `solved:${todayKey}:${firstSlug}:explain`
      : `solved:${todayKey}:${firstSlug}`;
    if (canSendProactiveUpdate(recentKeys, solvedKey, todayKey)) {
      const titles = syncResult.newlyMarkedSolved.map((s) => titleBySlug.get(s) ?? s);
      const msg = composeProactiveMessage({ kind: 'solved', solvedTitles: titles, askExplain });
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

async function loadIdleContext(
  store: CoachStore,
  todayKey: string,
  now: Date,
  weekTopicName: string | undefined,
  pendingAssignments: DailyAssignment[]
) {
  const [settings, syncLogs, acceptedTs, checkIns] = await Promise.all([
    store.getSettings(),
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
    leetcodeConfigured: isLeetCodeConfigured(settings.leetcodeUsername),
    pendingAssignments,
    weekTopicName: weekTopicName ?? null,
  });
  const hasCheckInToday = checkIns.some((c) => c.dateKey === todayKey);
  return { idleStatus, checkIns, hasCheckInToday };
}

export async function runSchedulerTick(store: CoachStore, now: Date = new Date()): Promise<void> {
  if (tickInFlight) return;
  tickInFlight = true;

  try {
    const todayKey = getIstDateKey(now);
    const nowIso = now.toISOString();
    const settings = await store.getSettings();
    const recentKeys = await store.getRecentNotificationKeys(getIstDayStartIso(todayKey));

    // 1. Every 30 minutes: incremental LeetCode sync (works with cookie OR saved username)
    let syncResult: SyncResult | null = null;
    const thirtyMinMs = 30 * 60 * 1000;
    if (isLeetCodeConfigured(settings.leetcodeUsername) && now.getTime() - lastSyncRunMs >= thirtyMinMs) {
      lastSyncRunMs = now.getTime();
      syncResult = await runIncrementalSync(store, 'incremental');
      await handleSyncProactiveUpdates(store, syncResult, recentKeys, todayKey, now);
    }

    // Respect quiet hours (default 22:00–07:30 IST) and Exam Mode for all proactive messages
    if (isQuietHoursIst(now, settings) || isExamModeActive(settings, todayKey)) return;

    const needMorning = isWithinReminderWindow(now, settings.morningReminderTime, 20);
    const needEveningPlan = isWithinReminderWindow(now, settings.eveningPlanTime || '18:30', 20);
    const needEvening = isWithinReminderWindow(now, settings.eveningReminderTime, 20);
    const needMondaySummary = isWithinReminderWindow(now, settings.mondaySummaryTime, 20, 1);
    if (!needMorning && !needEveningPlan && !needEvening && !needMondaySummary) return;

    // 2. Morning reminder (default 08:00 IST): Today's problems + idle-tier voice
    if (needMorning && settings.importCompleted) {
      const key = buildReminderDedupeKey('morning', todayKey);
      if (canSendProactiveUpdate(recentKeys, key, todayKey)) {
        const [weekPlan, today] = await Promise.all([
          ensureWeeklyPlan(store, todayKey),
          ensureDailyPlan(store, todayKey, nowIso),
        ]);
        const pending = today.filter((a) => a.status === 'pending');
        const { idleStatus } = await loadIdleContext(store, todayKey, now, weekPlan.topicName, today);
        const msg = composeProactiveMessage({
          kind: 'morning',
          topicName: weekPlan.topicName,
          pendingTitles: pending.map((a) => a.problem?.title ?? a.slug),
          idleStatus,
        });
        await deliverProactive(store, recentKeys, key, 'morning', msg, nowIso);
      }
    }

    // 2b. Evening plan (default 18:30 IST): tonight's lineup
    if (needEveningPlan && settings.importCompleted) {
      const key = buildReminderDedupeKey('evening_plan', todayKey);
      if (canSendProactiveUpdate(recentKeys, key, todayKey)) {
        const [weekPlan, today] = await Promise.all([
          ensureWeeklyPlan(store, todayKey),
          ensureDailyPlan(store, todayKey, nowIso),
        ]);
        const pending = today.filter((a) => a.status === 'pending');
        const { idleStatus } = await loadIdleContext(store, todayKey, now, weekPlan.topicName, today);
        const msg = composeProactiveMessage({
          kind: 'evening_plan',
          topicName: weekPlan.topicName,
          pendingTitles: pending.map((a) => a.problem?.title ?? a.slug),
          idleStatus,
        });
        await deliverProactive(store, recentKeys, key, 'evening_plan', msg, nowIso);
      }
    }

    // 3. Evening check-in (default 21:00 IST): sync first, ask what was learned/built + idle-tier voice
    if (needEvening && settings.importCompleted) {
      const key = buildReminderDedupeKey('evening', todayKey);
      if (!recentKeys.includes(key)) {
        if (isLeetCodeConfigured(settings.leetcodeUsername) && !syncResult) {
          syncResult = await runIncrementalSync(store, 'incremental');
          await handleSyncProactiveUpdates(store, syncResult, recentKeys, todayKey, now);
        }
        const [weekPlan, today] = await Promise.all([
          ensureWeeklyPlan(store, todayKey),
          ensureDailyPlan(store, todayKey, nowIso),
        ]);
        const pending = today.filter((a) => a.status === 'pending');
        const { idleStatus, hasCheckInToday } = await loadIdleContext(
          store,
          todayKey,
          now,
          weekPlan.topicName,
          today
        );
        const shouldSend = pending.length > 0 || !hasCheckInToday;
        if (shouldSend && canSendProactiveUpdate(recentKeys, key, todayKey)) {
          const msg = composeProactiveMessage({
            kind: 'evening',
            pendingTitles: pending.map((a) => a.problem?.title ?? a.slug),
            hasCheckInToday,
            idleStatus,
          });
          await deliverProactive(store, recentKeys, key, 'evening', msg, nowIso);
        } else if (!shouldSend) {
          await store.recordNotificationSent(key, 'evening_all_done', 0);
          recentKeys.push(key);
        }
      }
    }

    // 4. Monday morning weekly review (default Monday 08:00 IST, summarizes completed previous week)
    if (needMondaySummary) {
      const key = buildReminderDedupeKey('monday_summary', todayKey);
      if (canSendProactiveUpdate(recentKeys, key, todayKey)) {
        const [weekPlan, today] = await Promise.all([
          ensureWeeklyPlan(store, todayKey),
          ensureDailyPlan(store, todayKey, nowIso),
        ]);
        const { idleStatus, checkIns } = await loadIdleContext(
          store,
          todayKey,
          now,
          weekPlan.topicName,
          today
        );
        const { summary, nextPlan } = await finalizeWeekAndPlanNext(store, todayKey, {
          settings,
          checkIns,
          idleStatus,
        });
        const msg = composeProactiveMessage({
          kind: 'weekly_summary',
          summary,
          nextTopicName: nextPlan.topicName,
        });
        await deliverProactive(store, recentKeys, key, 'monday_summary', msg, nowIso);
      }
    }
  } finally {
    tickInFlight = false;
  }
}

export function startScheduler(store: CoachStore): NodeJS.Timeout {
  setTimeout(() => {
    void runSchedulerTick(store).catch(() => {});
  }, 5000);
  return setInterval(() => {
    void runSchedulerTick(store).catch(() => {});
  }, 60 * 1000);
}
