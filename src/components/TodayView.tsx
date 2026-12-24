import { useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  SkipForward,
  SlidersHorizontal,
} from 'lucide-react';
import { formatDateKeyShort, getIstMinutesOfDay } from '../../shared/timezone.ts';
import type { AvatarMood, DailyAssignment } from '../../shared/types.ts';
import { api, type AppSummaryResponse } from '../lib/api.ts';
import { AlgorythmBunnySlot } from './AlgorythmBunnySlot.tsx';

interface TodayViewProps {
  data: AppSummaryResponse;
  onRefresh: () => Promise<void>;
  onSyncNow: () => Promise<void>;
  syncing: boolean;
  recentSolveBoost: boolean;
  onOpenChat: () => void;
  onNavigateSettings: () => void;
}

function difficultyTextClass(diff: string): string {
  if (diff === 'Easy') return 'text-[#1E6B42]';
  if (diff === 'Hard') return 'text-[#A12622]';
  return 'text-[#9A4D0C]';
}

function sourceLabel(item: DailyAssignment): string {
  if (item.source === 'revision') {
    return item.revisionStage ? `Revision stage ${item.revisionStage}` : 'Revision';
  }
  if (item.source === 'carry_over') {
    return 'Carried over';
  }
  return 'New';
}

function deriveTodayMood(
  activeItems: DailyAssignment[],
  pendingCount: number,
  syncing: boolean,
  recentSolveBoost: boolean
): { mood: AvatarMood; line: string } {
  if (syncing) {
    return { mood: 'thinking', line: 'Checking your latest LeetCode submissions…' };
  }
  if (recentSolveBoost) {
    return { mood: 'solved', line: 'Nice solve! Saw your accepted run come through.' };
  }
  if (activeItems.length > 0 && pendingCount === 0) {
    return { mood: 'solved', line: 'All done for today. Take a well-earned breather!' };
  }
  const hasCarryOver = activeItems.some((a) => a.status === 'pending' && a.source === 'carry_over');
  const istMinutes = getIstMinutesOfDay(new Date());
  if (pendingCount > 0 && (istMinutes >= 17 * 60 || hasCarryOver)) {
    return {
      mood: 'nudge',
      line:
        pendingCount === 1
          ? 'One gentle nudge—just 1 problem left whenever you have a moment.'
          : `${pendingCount} left on today's list. Ping me if you want a quick first hint.`,
    };
  }
  return {
    mood: 'waiting',
    line:
      pendingCount === 0
        ? "Today's plan is clear. Ask me anything whenever you're ready."
        : `${pendingCount} lined up today. Solve on LeetCode—no rush.`,
  };
}

export function TodayView({
  data,
  onRefresh,
  onSyncNow,
  syncing,
  recentSolveBoost,
  onOpenChat,
  onNavigateSettings,
}: TodayViewProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const activeItems = data.today.filter((a) => a.status !== 'skipped');
  const skippedItems = data.today.filter((a) => a.status === 'skipped');
  const pendingCount = activeItems.filter((a) => a.status === 'pending').length;
  const solvedCount = activeItems.filter((a) => a.status === 'solved').length;

  const buddy = deriveTodayMood(activeItems, pendingCount, syncing, recentSolveBoost);

  const runAction = async (id: string, action: 'hard' | 'swap' | 'skip') => {
    setBusyId(id);
    setFeedback(null);
    try {
      if (action === 'hard') {
        await api.markHard(id);
        setFeedback('Added to revision queue (comes back in 3, 7, and 21 days).');
      } else if (action === 'swap') {
        const res = await api.swapProblem(id);
        setFeedback(
          res.added
            ? `Swapped for ${res.added.problem?.title ?? res.added.slug}.`
            : 'Skipped problem. No more unsolved free problems remain in this topic.'
        );
      } else {
        await api.skipProblem(id);
        setFeedback('Problem skipped for today.');
      }
      await onRefresh();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleSkipAll = async () => {
    setBusyId('skip-all');
    setFeedback(null);
    try {
      const res = await api.skipAllToday();
      setFeedback(`Skipped ${res.skippedCount} remaining problem(s) for today.`);
      await onRefresh();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Could not skip today.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Page header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-sm text-[#6E4327]">
            {formatDateKeyShort(data.dateKey)}
            <span className="mx-2 text-[#D8B496]" aria-hidden="true">·</span>
            Week topic: <span className="font-medium text-[#3B2112]">{data.progress.weekPlan.topicName}</span>
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-[#3B2112] sm:text-3xl">
            Today&apos;s practice
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {pendingCount > 0 && (
            <button
              type="button"
              disabled={busyId === 'skip-all'}
              onClick={() => void handleSkipAll()}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-2xl border border-[#E6C7AC] bg-[#FFF9F4] px-4 py-2 text-sm font-medium text-[#3B2112] transition-colors hover:bg-[#F7E5D5] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <SkipForward className="h-4 w-4" aria-hidden="true" />
              Skip day
            </button>
          )}
          <button
            type="button"
            disabled={syncing}
            onClick={() => void onSyncNow()}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-2xl bg-[#BF490E] px-4 py-2 text-sm font-semibold text-white shadow-[0_8px_18px_-10px_rgba(191,73,14,0.55)] transition-colors hover:bg-[#A63D0A] disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
            {syncing ? 'Syncing…' : 'Sync now'}
          </button>
        </div>
      </div>

      {/* Option A: Algorythm Bunny lives right above the problem cards */}
      <section className="overflow-hidden rounded-3xl bg-[#FFF9F4] shadow-[0_12px_32px_-16px_rgba(122,62,24,0.18)] sm:grid sm:grid-cols-[240px_1fr] sm:items-center">
        <div className="relative h-[220px] w-full bg-[#FBE9DA] sm:h-[210px]">
          <AlgorythmBunnySlot mood={buddy.mood} embedded />
        </div>
        <div className="flex flex-col justify-between gap-4 p-5 sm:p-6">
          <div>
            <p className="text-base font-semibold leading-snug text-[#3B2112] sm:text-lg">
              {buddy.line}
            </p>
            <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#6E4327] tabular-nums">
              <span>
                <strong className="font-semibold text-[#3B2112]">{solvedCount}</strong> of{' '}
                <strong className="font-semibold text-[#3B2112]">{activeItems.length}</strong> solved
              </span>
              <span aria-hidden="true" className="text-[#D8B496]">·</span>
              <span>
                <strong className="font-semibold text-[#3B2112]">{data.progress.streakDays}</strong>-day streak
              </span>
              <span aria-hidden="true" className="text-[#D8B496]">·</span>
              <span>Last sync: {data.capabilities.lastSuccessfulSyncLabel}</span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={onOpenChat}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-2xl bg-[#BF490E] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#A63D0A] whitespace-nowrap shrink-0"
            >
              <MessageSquare className="h-4 w-4" aria-hidden="true" />
              Chat with Algorythm
            </button>
          </div>
        </div>
      </section>

      {/* Expired cookie / blocked request banner */}
      {data.settings.authWarning && (
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-3xl bg-[#FCECEB] p-4 shadow-[0_8px_24px_-16px_rgba(153,27,27,0.2)] sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[#A12622]" aria-hidden="true" />
            <div>
              <p className="text-sm font-semibold text-[#7F1D1D]">LeetCode sync paused</p>
              <p className="mt-0.5 text-sm text-[#991B1B]">{data.settings.authWarning}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onNavigateSettings}
            className="inline-flex min-h-[40px] items-center gap-1.5 self-start rounded-2xl border border-[#EAB5B0] bg-[#FFF9F4] px-3.5 py-2 text-sm font-medium text-[#991B1B] hover:bg-white sm:self-center whitespace-nowrap shrink-0"
          >
            <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
            Sync settings
          </button>
        </div>
      )}

      {feedback && (
        <div
          role="status"
          className="rounded-2xl bg-[#FFF2E2] px-4 py-3 text-sm text-[#6E3611]"
        >
          {feedback}
        </div>
      )}

      {/* Daily Problem Cards (solved on LeetCode, no in-app editor) */}
      {activeItems.length === 0 ? (
        <div className="rounded-3xl bg-[#FFF9F4] p-8 text-center shadow-[0_10px_30px_-14px_rgba(122,62,24,0.16)]">
          <p className="text-base font-semibold text-[#3B2112]">No active problems left for today</p>
          <p className="mt-1.5 text-sm text-[#6E4327]">
            Everything for {formatDateKeyShort(data.dateKey)} is cleared or skipped. Tomorrow&apos;s plan refreshes automatically in Asia/Kolkata time.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {activeItems.map((item) => {
            const prob = item.problem;
            const title = prob?.title ?? item.slug;
            const difficulty = prob?.difficulty ?? 'Medium';
            const pattern = prob?.curatedPattern ?? data.progress.weekPlan.topicName ?? 'Practice';
            const isSolved = item.status === 'solved';
            const isBusy = busyId === item.id;
            const leetcodeUrl = `https://leetcode.com/problems/${encodeURIComponent(item.slug)}/`;

            return (
              <article
                key={item.id}
                className="rounded-3xl bg-[#FFF9F4] p-5 shadow-[0_10px_30px_-14px_rgba(122,62,24,0.16)] transition-shadow sm:p-6"
              >
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#6E4327]">
                      {prob?.frontendId != null && (
                        <span className="font-mono tabular-nums text-[#6E4327]">
                          #{prob.frontendId}
                        </span>
                      )}
                      {prob?.frontendId != null && <span aria-hidden="true">·</span>}
                      <span className={`font-semibold ${difficultyTextClass(difficulty)}`}>
                        {difficulty}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{pattern}</span>
                      <span aria-hidden="true">·</span>
                      <span>{sourceLabel(item)}</span>
                    </div>

                    <h2 className="mt-1.5 text-lg font-semibold leading-snug text-[#3B2112]">
                      {title}
                    </h2>

                    {item.notes && (
                      <p className="mt-1.5 text-sm text-[#6E4327]">{item.notes}</p>
                    )}

                    {isSolved && (
                      <p className="mt-2 inline-flex items-center gap-1.5 text-sm font-semibold text-[#1E6B42]">
                        <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                        Solved
                      </p>
                    )}
                  </div>

                  <a
                    href={leetcodeUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-2xl bg-[#BF490E] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#A63D0A] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#BF490E] whitespace-nowrap shrink-0"
                  >
                    Open on LeetCode
                    <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                  </a>
                </div>

                {!isSolved && (
                  <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-[#F1DEC9] pt-4">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void runAction(item.id, 'hard')}
                      className="inline-flex min-h-[42px] items-center gap-1.5 rounded-2xl bg-[#F6DEC8] px-3.5 py-2 text-sm font-medium text-[#3B2112] transition-colors hover:bg-[#F0CFB1] disabled:opacity-50 whitespace-nowrap"
                    >
                      <RotateCcw className="h-4 w-4" aria-hidden="true" />
                      Too hard
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void runAction(item.id, 'swap')}
                      className="inline-flex min-h-[42px] items-center gap-1.5 rounded-2xl bg-[#F6DEC8] px-3.5 py-2 text-sm font-medium text-[#3B2112] transition-colors hover:bg-[#F0CFB1] disabled:opacity-50 whitespace-nowrap"
                    >
                      <RefreshCw className="h-4 w-4" aria-hidden="true" />
                      Swap
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void runAction(item.id, 'skip')}
                      className="inline-flex min-h-[42px] items-center gap-1.5 rounded-2xl bg-[#F6DEC8] px-3.5 py-2 text-sm font-medium text-[#3B2112] transition-colors hover:bg-[#F0CFB1] disabled:opacity-50 whitespace-nowrap"
                    >
                      <SkipForward className="h-4 w-4" aria-hidden="true" />
                      Skip
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {skippedItems.length > 0 && (
        <div className="pt-2">
          <h3 className="text-xs font-medium text-[#6E4327]">Skipped or swapped earlier today</h3>
          <ul className="mt-2 divide-y divide-[#EBD1B8] border-t border-[#EBD1B8] text-sm text-[#6E4327]">
            {skippedItems.map((item) => (
              <li key={item.id} className="flex items-center justify-between py-2.5">
                <span className="truncate">{item.problem?.title ?? item.slug}</span>
                <span className="ml-4 shrink-0 text-xs">{item.problem?.difficulty ?? ''}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
