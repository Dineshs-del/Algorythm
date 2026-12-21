import { useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  RefreshCw,
  RotateCcw,
  SkipForward,
  SlidersHorizontal,
} from 'lucide-react';
import { formatDateKeyShort } from '../../shared/timezone.ts';
import type { DailyAssignment } from '../../shared/types.ts';
import { api, type AppSummaryResponse } from '../lib/api.ts';

interface TodayViewProps {
  data: AppSummaryResponse;
  onRefresh: () => Promise<void>;
  onSyncNow: () => Promise<void>;
  syncing: boolean;
  onNavigateSettings: () => void;
}

function difficultyTextClass(diff: string): string {
  if (diff === 'Easy') return 'text-[#047857]';
  if (diff === 'Hard') return 'text-[#B91C1C]';
  return 'text-[#B45309]';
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

export function TodayView({
  data,
  onRefresh,
  onSyncNow,
  syncing,
  onNavigateSettings,
}: TodayViewProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const activeItems = data.today.filter((a) => a.status !== 'skipped');
  const skippedItems = data.today.filter((a) => a.status === 'skipped');
  const pendingCount = activeItems.filter((a) => a.status === 'pending').length;
  const solvedCount = activeItems.filter((a) => a.status === 'solved').length;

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
          <p className="text-sm text-[#6B7280]">
            {formatDateKeyShort(data.dateKey)}
            <span className="mx-2 text-[#D1D5DB]" aria-hidden="true">·</span>
            Week topic: <span className="font-medium text-[#111827]">{data.progress.weekPlan.topicName}</span>
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-[#111827] sm:text-3xl">
            Today&apos;s practice
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {pendingCount > 0 && (
            <button
              type="button"
              disabled={busyId === 'skip-all'}
              onClick={() => void handleSkipAll()}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#D0D5DD] bg-white px-3.5 py-2 text-sm font-medium text-[#374151] transition-colors hover:bg-[#F9FAFB] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <SkipForward className="h-4 w-4" aria-hidden="true" />
              Skip day
            </button>
          )}
          <button
            type="button"
            disabled={syncing}
            onClick={() => void onSyncNow()}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#0F172A] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#1E293B] disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
            {syncing ? 'Syncing…' : 'Sync now'}
          </button>
        </div>
      </div>

      {/* Expired cookie / blocked request banner */}
      {data.settings.authWarning && (
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-4 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[#B91C1C]" aria-hidden="true" />
            <div>
              <p className="text-sm font-medium text-[#7F1D1D]">LeetCode sync paused</p>
              <p className="mt-0.5 text-sm text-[#991B1B]">{data.settings.authWarning}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onNavigateSettings}
            className="inline-flex min-h-[40px] items-center gap-1.5 self-start rounded-lg border border-[#FCA5A5] bg-white px-3.5 py-2 text-sm font-medium text-[#991B1B] hover:bg-[#FEF2F2] sm:self-center whitespace-nowrap shrink-0"
          >
            <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
            Sync settings
          </button>
        </div>
      )}

      {/* Quiet status strip */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-[#E4E7EC] pb-4 text-sm text-[#4B5563] tabular-nums">
        <span>
          <strong className="font-semibold text-[#111827]">{solvedCount}</strong> of{' '}
          <strong className="font-semibold text-[#111827]">{activeItems.length}</strong> solved today
        </span>
        <span aria-hidden="true" className="text-[#D1D5DB]">·</span>
        <span>
          <strong className="font-semibold text-[#111827]">{data.progress.streakDays}</strong>-day streak
        </span>
        <span aria-hidden="true" className="text-[#D1D5DB]">·</span>
        <span>
          Last sync: <span className="text-[#111827]">{data.capabilities.lastSuccessfulSyncLabel}</span>
        </span>
      </div>

      {feedback && (
        <div
          role="status"
          className="rounded-lg border border-[#BFDBFE] bg-[#EFF6FF] px-4 py-3 text-sm text-[#1E3A8A]"
        >
          {feedback}
        </div>
      )}

      {/* Daily Problem Cards (max 3) */}
      {activeItems.length === 0 ? (
        <div className="rounded-xl border border-[#E4E7EC] bg-white p-8 text-center">
          <p className="text-base font-medium text-[#111827]">No active problems left for today</p>
          <p className="mt-1.5 text-sm text-[#6B7280]">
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
                className="rounded-xl border border-[#E4E7EC] bg-white p-5 transition-colors sm:p-6"
              >
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#6B7280]">
                      {prob?.frontendId != null && (
                        <span className="font-mono tabular-nums text-[#4B5563]">
                          #{prob.frontendId}
                        </span>
                      )}
                      {prob?.frontendId != null && <span aria-hidden="true">·</span>}
                      <span className={`font-medium ${difficultyTextClass(difficulty)}`}>
                        {difficulty}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{pattern}</span>
                      <span aria-hidden="true">·</span>
                      <span>{sourceLabel(item)}</span>
                    </div>

                    <h2 className="mt-1.5 text-lg font-semibold leading-snug text-[#111827]">
                      {title}
                    </h2>

                    {item.notes && (
                      <p className="mt-1.5 text-sm text-[#4B5563]">{item.notes}</p>
                    )}

                    {isSolved && (
                      <p className="mt-2 inline-flex items-center gap-1.5 text-sm font-medium text-[#047857]">
                        <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                        Solved
                      </p>
                    )}
                  </div>

                  <a
                    href={leetcodeUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-[#1D4ED8] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] whitespace-nowrap shrink-0"
                  >
                    Open on LeetCode
                    <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                  </a>
                </div>

                {!isSolved && (
                  <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-[#F0F2F5] pt-4">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void runAction(item.id, 'hard')}
                      className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[#D0D5DD] bg-white px-3.5 py-2 text-sm font-medium text-[#374151] transition-colors hover:bg-[#F9FAFB] disabled:opacity-50 whitespace-nowrap"
                    >
                      <RotateCcw className="h-4 w-4" aria-hidden="true" />
                      Too hard
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void runAction(item.id, 'swap')}
                      className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[#D0D5DD] bg-white px-3.5 py-2 text-sm font-medium text-[#374151] transition-colors hover:bg-[#F9FAFB] disabled:opacity-50 whitespace-nowrap"
                    >
                      <RefreshCw className="h-4 w-4" aria-hidden="true" />
                      Swap
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void runAction(item.id, 'skip')}
                      className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[#D0D5DD] bg-white px-3.5 py-2 text-sm font-medium text-[#374151] transition-colors hover:bg-[#F9FAFB] disabled:opacity-50 whitespace-nowrap"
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
          <h3 className="text-xs font-medium text-[#6B7280]">Skipped or swapped earlier today</h3>
          <ul className="mt-2 divide-y divide-[#ECEEF2] border-t border-[#ECEEF2] text-sm text-[#6B7280]">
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
