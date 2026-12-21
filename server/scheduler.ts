import type { CoachStore } from '../shared/db-interface.ts';
import { ensureDailyPlan, finalizeWeekAndPlanNext } from '../shared/planner.ts';
import {
  buildReminderDedupeKey,
  getIstDateKey,
  isWithinReminderWindow,
} from '../shared/timezone.ts';
import { isLeetCodeConfigured, runIncrementalSync } from './leetcode.ts';
import { sendPushToAll } from './push.ts';

let lastSyncRunMs = 0;
let tickInFlight = false;

export async function runSchedulerTick(store: CoachStore, now: Date = new Date()): Promise<void> {
  if (tickInFlight) return;
  tickInFlight = true;

  try {
    const todayKey = getIstDateKey(now);
    const settings = await store.getSettings();

    // 1. Every 30 minutes: incremental LeetCode sync (read-only)
    const thirtyMinMs = 30 * 60 * 1000;
    if (isLeetCodeConfigured() && now.getTime() - lastSyncRunMs >= thirtyMinMs) {
      lastSyncRunMs = now.getTime();
      await runIncrementalSync(store, 'incremental');
    }

    // 2. Morning reminder (default 08:00 IST): Today's problems
    if (isWithinReminderWindow(now, settings.morningReminderTime, 20)) {
      const key = buildReminderDedupeKey('morning', todayKey);
      if (!(await store.hasNotificationBeenSent(key))) {
        const today = await ensureDailyPlan(store, todayKey, now.toISOString());
        const pending = today.filter((a) => a.status === 'pending');
        const names = pending.map((a) => a.problem?.title ?? a.slug).join(', ');
        const body =
          pending.length > 0
            ? `Today's ${pending.length} problems: ${names}`
            : "Today's plan is ready. Open LeetCode Coach to review.";
        const res = await sendPushToAll(store, {
          title: "Today's LeetCode plan",
          body,
          url: '/?screen=today',
          tag: key,
        });
        await store.recordNotificationSent(key, 'morning', res.sent);
      }
    }

    // 3. Evening reminder (default 21:00 IST): Sync first, send ONLY if something is unsolved
    if (isWithinReminderWindow(now, settings.eveningReminderTime, 20)) {
      const key = buildReminderDedupeKey('evening', todayKey);
      if (!(await store.hasNotificationBeenSent(key))) {
        if (isLeetCodeConfigured()) {
          await runIncrementalSync(store, 'incremental');
        }
        const today = await ensureDailyPlan(store, todayKey, now.toISOString());
        const pending = today.filter((a) => a.status === 'pending');
        if (pending.length > 0) {
          const names = pending.map((a) => a.problem?.title ?? a.slug).join(', ');
          const res = await sendPushToAll(store, {
            title: `${pending.length} problem(s) left today`,
            body: `Still unsolved: ${names}`,
            url: '/?screen=today',
            tag: key,
          });
          await store.recordNotificationSent(key, 'evening', res.sent);
        } else {
          // Record slot so we don't re-check repeatedly tonight
          await store.recordNotificationSent(key, 'evening_all_done', 0);
        }
      }
    }

    // 4. Sunday evening summary (default Sunday 19:00 IST)
    if (isWithinReminderWindow(now, settings.sundaySummaryTime, 20, 0)) {
      const key = buildReminderDedupeKey('sunday_summary', todayKey);
      if (!(await store.hasNotificationBeenSent(key))) {
        const { summary, nextPlan } = await finalizeWeekAndPlanNext(store, todayKey);
        const res = await sendPushToAll(store, {
          title: `Week wrapped · Next: ${nextPlan.topicName}`,
          body: summary,
          url: '/?screen=progress',
          tag: key,
        });
        await store.recordNotificationSent(key, 'sunday_summary', res.sent);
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
