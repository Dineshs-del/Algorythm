import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  HelpCircle,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  SkipForward,
  SlidersHorizontal,
} from 'lucide-react';
import { formatDateKeyShort } from '../../shared/timezone.ts';
import type { AvatarMood, DailyAssignment } from '../../shared/types.ts';
import { api, type AppSummaryResponse } from '../lib/api.ts';
import { openExternalInTelegram } from '../lib/telegram-miniapp.ts';

interface ImportProgressState {
  running: boolean;
  imported: number;
  total: number | null;
  error: string | null;
  statusMessage: string | null;
  interrupted: boolean;
}

interface TodayViewProps {
  data: AppSummaryResponse;
  buddyMood: AvatarMood;
  buddyLine: string;
  bunnyAnchorRef: React.RefObject<HTMLDivElement | null>;
  importState: ImportProgressState;
  onResumeImport: () => void;
  onRefresh: () => Promise<void>;
  onSyncNow: () => Promise<void>;
  syncing: boolean;
  onOpenChat: () => void;
  onOpenProblemHelp: (slug: string) => void;
  onOpenQuiz: () => void;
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

export function TodayView({
  data,
  buddyMood,
  buddyLine,
  bunnyAnchorRef,
  importState,
  onResumeImport,
  onRefresh,
  onSyncNow,
  syncing,
  onOpenChat,
  onOpenProblemHelp,
  onOpenQuiz,
  onNavigateSettings,
}: TodayViewProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [skipConfirmMsg, setSkipConfirmMsg] = useState<string | null>(null);

  const activeItems = data.today.filter((a) => a.status !== 'skipped');
  const skippedItems = data.today.filter((a) => a.status === 'skipped');
  const backlogItems = data.backlog ?? [];
  const skipDayStatus = data.skipDayStatus;
  const pendingCount = activeItems.filter((a) => a.status === 'pending').length;
  const solvedCount = activeItems.filter((a) => a.status === 'solved').length;

  const runAction = async (id: string, action: 'hard' | 'swap' | 'skip') => {
    setBusyId(id);
    setFeedback(null);
    try {
      if (action === 'hard') {
        const res = await api.markHard(id);
        setFeedback(
          res.rampUpAssignment
            ? `Added to revision (3, 7, 21 days) and lined up an easier warm-up: ${res.rampUpAssignment.problem?.title ?? res.rampUpAssignment.slug}.`
            : 'Added to revision queue (comes back in 3, 7, and 21 days).'
        );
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

  const handleSkipDay = async (force = false) => {
    setBusyId('skip-all');
    setFeedback(null);
    setSkipConfirmMsg(null);
    try {
      const res = await api.skipAllToday({ recordSkipDay: true, force });
      if (res.needsConfirm) {
        setSkipConfirmMsg(
          res.message || "You already used this week's free skip day. Skip anyway?"
        );
        return;
      }
      setFeedback(
        force
          ? `Skipped ${res.skippedCount} remaining problem(s). Since your weekly skip was already used, today will count as idle.`
          : `Skip day saved — skipped ${res.skippedCount} remaining problem(s) without hurting your streak.`
      );
      await onRefresh();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Could not skip today.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-3 sm:space-y-5">
      {/* Compact page header so the first problem card fits above the fold on 390x760 */}
      <div className="flex items-center justify-between gap-2 sm:items-end">
        <div className="min-w-0">
          <p className="truncate text-xs text-[#6E4327] sm:text-sm">
            {formatDateKeyShort(data.dateKey)}
            <span className="mx-1.5 text-[#D8B496]" aria-hidden="true">·</span>
            <span className="font-medium text-[#3B2112]">{data.progress.weekPlan.topicName}</span>
          </p>
          <h1 className="text-xl font-bold tracking-tight text-[#3B2112] sm:mt-0.5 sm:text-3xl">
            Today&apos;s practice
          </h1>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
          {pendingCount > 0 && (
            <button
              type="button"
              disabled={busyId === 'skip-all'}
              onClick={() => void handleSkipDay(false)}
              className="inline-flex min-h-[38px] items-center gap-1 rounded-2xl border border-[#E6C7AC] bg-[#FFF9F4] px-2.5 py-1.5 text-xs font-medium text-[#3B2112] transition-colors hover:bg-[#F7E5D5] disabled:opacity-50 whitespace-nowrap sm:min-h-[42px] sm:gap-1.5 sm:px-4 sm:py-2 sm:text-sm"
            >
              <SkipForward className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
              <span className="hidden sm:inline">Skip day</span>
              <span className="sm:hidden">Skip</span>
            </button>
          )}
          <button
            type="button"
            disabled={syncing}
            onClick={() => void onSyncNow()}
            className="inline-flex min-h-[38px] items-center gap-1 rounded-2xl bg-[#BF490E] px-3 py-1.5 text-xs font-semibold text-white shadow-[0_8px_18px_-10px_rgba(191,73,14,0.55)] transition-colors hover:bg-[#A63D0A] disabled:opacity-60 whitespace-nowrap sm:min-h-[42px] sm:gap-1.5 sm:px-4 sm:py-2 sm:text-sm"
          >
            <RefreshCw className={`h-3.5 w-3.5 sm:h-4 sm:w-4 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span className="hidden sm:inline">{syncing ? 'Syncing…' : 'Sync now'}</span>
            <span className="sm:hidden">{syncing ? 'Syncing' : 'Sync'}</span>
          </button>
        </div>
      </div>

      {/* Compact horizontal bunny hero — shared 3D canvas docks right over the anchor */}
      <section
        aria-label={`Algorythm is ${buddyMood}`}
        className="grid grid-cols-[118px_1fr] items-center overflow-hidden rounded-3xl bg-[#FFF9F4] shadow-[0_12px_32px_-16px_rgba(122,62,24,0.18)] sm:grid-cols-[216px_1fr]"
      >
        <div
          ref={bunnyAnchorRef}
          aria-hidden="true"
          className="h-[128px] w-[118px] bg-gradient-to-b from-[#FCEEE1] to-[#FBE4CF] sm:h-[188px] sm:w-[216px]"
        />
        <div className="flex min-w-0 flex-col justify-between gap-2.5 px-3 py-3 sm:gap-4 sm:p-6">
          <div>
            <p className="line-clamp-3 text-sm font-semibold leading-snug text-[#3B2112] sm:text-lg">
              {buddyLine}
            </p>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#6E4327] tabular-nums sm:mt-2 sm:gap-x-3 sm:text-xs">
              <span>
                <strong className="font-semibold text-[#3B2112]">{solvedCount}</strong>/{activeItems.length} solved
              </span>
              <span aria-hidden="true" className="text-[#D8B496]">·</span>
              <span>
                <strong className="font-semibold text-[#3B2112]">{data.progress.streakDays}</strong>d streak
              </span>
              <span className="hidden items-center gap-2 sm:inline-flex">
                <span aria-hidden="true" className="text-[#D8B496]">·</span>
                <span>Last sync: {data.capabilities.lastSuccessfulSyncLabel}</span>
              </span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onOpenChat}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-2xl bg-[#BF490E] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#A63D0A] whitespace-nowrap shrink-0 sm:min-h-[42px] sm:px-4 sm:py-2 sm:text-sm"
            >
              <MessageSquare className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
              <span className="sm:hidden">Chat</span>
              <span className="hidden sm:inline">Chat with Algorythm</span>
            </button>
            <button
              type="button"
              onClick={onOpenQuiz}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-2xl bg-[#FCEEE1] px-3 py-1.5 text-xs font-semibold text-[#9A3808] transition-colors hover:bg-[#F5D8BD] whitespace-nowrap shrink-0 sm:min-h-[42px] sm:px-3.5 sm:py-2 sm:text-sm"
            >
              <HelpCircle className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
              Quiz me
            </button>
          </div>
        </div>
      </section>

      {data.examModeActive && (
        <div
          role="status"
          className="flex flex-col gap-2 rounded-3xl bg-[#FFF2E2] p-4 shadow-[0_8px_24px_-16px_rgba(122,62,24,0.18)] sm:flex-row sm:items-center sm:justify-between"
        >
          <div>
            <p className="text-sm font-semibold text-[#6E3611]">
              Exam mode active{data.settings.examMode?.label ? ` · ${data.settings.examMode.label}` : ''}
            </p>
            <p className="mt-0.5 text-xs text-[#6E4327]">
              Daily plans, reminders, idle warnings, and streak loss are paused
              {data.settings.examMode?.startDate && data.settings.examMode?.endDate
                ? ` (${data.settings.examMode.startDate} to ${data.settings.examMode.endDate}).`
                : '.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onNavigateSettings}
            className="inline-flex min-h-[36px] shrink-0 items-center self-start rounded-2xl border border-[#E6C7AC] bg-[#FFF9F4] px-3 py-1.5 text-xs font-medium text-[#3B2112] hover:bg-white sm:self-center"
          >
            Edit dates
          </button>
        </div>
      )}

      {/* Inline confirmation if weekly free skip day is already used */}
      {skipConfirmMsg && (
        <div
          role="alertdialog"
          aria-label="Confirm extra skip day"
          className="flex flex-col gap-3 rounded-3xl bg-[#FFF2E2] p-4 shadow-[0_8px_24px_-16px_rgba(122,62,24,0.2)] sm:flex-row sm:items-center sm:justify-between"
        >
          <p className="text-sm text-[#6E3611]">{skipConfirmMsg}</p>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busyId === 'skip-all'}
              onClick={() => setSkipConfirmMsg(null)}
              className="min-h-[38px] rounded-2xl border border-[#E6C7AC] bg-[#FFF9F4] px-3.5 py-1.5 text-xs font-medium text-[#3B2112] hover:bg-white"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busyId === 'skip-all'}
              onClick={() => void handleSkipDay(true)}
              className="min-h-[38px] rounded-2xl bg-[#991B1B] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#7F1D1D] disabled:opacity-50"
            >
              Skip anyway
            </button>
          </div>
        </div>
      )}

      {/* Expired cookie / blocked request banner */}
      {data.settings.authWarning && (
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-3xl bg-[#FCECEB] p-4 shadow-[0_8px_24px_-16px_rgba(153,27,27,0.2)] sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[#A12622]" aria-hidden="true" />
            <div>
              <p className="text-sm font-semibold text-[#7F1D1D]">
                {data.settings.leetcodeUsername
                  ? 'Full-import cookie expired'
                  : 'LeetCode sync paused'}
              </p>
              <p className="mt-0.5 text-sm text-[#991B1B]">
                {data.settings.leetcodeUsername
                  ? `Regular sync keeps working using ${data.settings.leetcodeUsername}. Refresh LEETCODE_SESSION only when you want to re-run full history import.`
                  : data.settings.authWarning}
              </p>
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

      {/* Public username sync missed-submissions warning */}
      {data.settings.publicSyncWarning && (
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-3xl bg-[#FFF2E2] p-4 shadow-[0_8px_24px_-16px_rgba(122,62,24,0.18)] sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[#9A3808]" aria-hidden="true" />
            <div>
              <p className="text-sm font-semibold text-[#6E3611]">Some older solves may be missing</p>
              <p className="mt-0.5 text-sm text-[#6E4327]">{data.settings.publicSyncWarning}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onNavigateSettings}
            className="inline-flex min-h-[40px] items-center gap-1.5 self-start rounded-2xl border border-[#E6C7AC] bg-[#FFF9F4] px-3.5 py-2 text-sm font-medium text-[#3B2112] hover:bg-white sm:self-center whitespace-nowrap shrink-0"
          >
            <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
            Open settings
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

      {skipDayStatus?.usedThisWeek && !skipConfirmMsg && (
        <p className="px-1 text-xs text-[#6E4327]">
          Weekly free skip used on{' '}
          <span className="font-medium text-[#3B2112]">
            {skipDayStatus.usedOn ? formatDateKeyShort(skipDayStatus.usedOn) : 'this week'}
          </span>
          {skipDayStatus.usedToday ? ' (today).' : '.'}
        </p>
      )}

      {/* Daily Problem Cards (solved on LeetCode, no in-app editor) */}
      {!data.settings.importCompleted && activeItems.length === 0 ? (
        <section
          aria-label="LeetCode history import progress"
          className="rounded-3xl bg-[#FFF9F4] p-5 shadow-[0_10px_30px_-14px_rgba(122,62,24,0.16)] sm:p-7"
        >
          {(() => {
            const imported =
              importState.imported > 0 ? importState.imported : data.settings.importCursorSkip;
            const total = importState.total ?? data.settings.profileTotalSolved;
            const pct =
              total && total > 0 ? Math.min(100, Math.round((imported / total) * 100)) : null;

            if (!data.capabilities.leetcodeConfigured) {
              return (
                <>
                  <p className="text-base font-semibold text-[#3B2112]">
                    Connect LeetCode to build today&apos;s plan
                  </p>
                  <p className="mt-1.5 text-sm text-[#6E4327]">
                    I hold off on picking problems until your solved history is imported so you never get ones you already finished.
                  </p>
                  <button
                    type="button"
                    onClick={onNavigateSettings}
                    className="mt-4 inline-flex min-h-[42px] items-center gap-1.5 rounded-2xl bg-[#BF490E] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#A63D0A]"
                  >
                    <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                    Open settings
                  </button>
                </>
              );
            }

            return (
              <>
                <div className="flex items-center justify-between gap-3">
                  <p className="text-base font-semibold text-[#3B2112]">
                    {importState.running
                      ? 'Importing your LeetCode history…'
                      : importState.interrupted
                        ? 'Import paused'
                        : 'Ready to import your LeetCode history'}
                  </p>
                  {total != null && total > 0 && (
                    <span className="shrink-0 text-sm font-semibold text-[#9A3808] tabular-nums">
                      {imported}/{total}
                      {pct != null ? ` (${pct}%)` : ''}
                    </span>
                  )}
                </div>

                <div
                  className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-[#F5DECB]"
                  role="progressbar"
                  aria-valuenow={pct ?? undefined}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div
                    className={`h-full rounded-full bg-[#BF490E] transition-all duration-300 ${
                      pct == null && importState.running ? 'w-1/3 animate-pulse' : ''
                    }`}
                    style={pct != null ? { width: `${Math.max(4, pct)}%` } : undefined}
                  />
                </div>

                <p className="mt-2.5 text-sm text-[#6E4327]">
                  {importState.statusMessage ||
                    "Today's plan will appear automatically as soon as your solved problems finish importing so you don't get repeats."}
                </p>

                {importState.error && (
                  <p
                    role="alert"
                    className="mt-3 rounded-2xl bg-[#FCECEB] px-3.5 py-2.5 text-sm text-[#991B1B]"
                  >
                    {importState.error}
                  </p>
                )}

                {!importState.running && (
                  <button
                    type="button"
                    onClick={onResumeImport}
                    className="mt-4 inline-flex min-h-[42px] items-center gap-1.5 rounded-2xl bg-[#BF490E] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#A63D0A]"
                  >
                    <RefreshCw className="h-4 w-4" aria-hidden="true" />
                    {imported > 0 ? `Resume import (${imported}${total ? `/${total}` : ''})` : 'Start import'}
                  </button>
                )}
              </>
            );
          })()}
        </section>
      ) : activeItems.length === 0 ? (
        <div className="rounded-3xl bg-[#FFF9F4] p-8 text-center shadow-[0_10px_30px_-14px_rgba(122,62,24,0.16)]">
          <p className="text-base font-semibold text-[#3B2112]">No active problems left for today</p>
          <p className="mt-1.5 text-sm text-[#6E4327]">
            Everything for {formatDateKeyShort(data.dateKey)} is cleared or skipped. Tomorrow&apos;s plan refreshes automatically in Asia/Kolkata time.
          </p>
        </div>
      ) : (
        <div className="space-y-3 sm:space-y-4">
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
                className="rounded-3xl bg-[#FFF9F4] p-4 shadow-[0_10px_30px_-14px_rgba(122,62,24,0.16)] transition-shadow sm:p-6"
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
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

                    <h2 className="mt-1 text-base font-semibold leading-snug text-[#3B2112] sm:mt-1.5 sm:text-lg">
                      {title}
                    </h2>

                    {item.pickReason && (
                      <p className="mt-1 text-xs font-medium text-[#9A3808] sm:text-sm">
                        Why picked: {item.pickReason}
                      </p>
                    )}

                    {item.notes && (
                      <p className="mt-0.5 text-xs text-[#6E4327] sm:text-sm">{item.notes}</p>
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
                    onClick={(e) => {
                      if (openExternalInTelegram(leetcodeUrl)) {
                        e.preventDefault();
                      }
                    }}
                    className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-2xl bg-[#BF490E] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#A63D0A] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#BF490E] whitespace-nowrap shrink-0 sm:min-h-[44px]"
                  >
                    Open on LeetCode
                    <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                  </a>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[#F1DEC9] pt-3 sm:mt-5 sm:pt-4">
                  <button
                    type="button"
                    onClick={() => onOpenProblemHelp(item.slug)}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-2xl bg-[#FCEEE1] px-3 py-1.5 text-xs font-semibold text-[#9A3808] transition-colors hover:bg-[#F5D8BD] whitespace-nowrap sm:min-h-[42px] sm:px-3.5 sm:py-2 sm:text-sm"
                  >
                    <HelpCircle className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
                    Help
                  </button>
                  {!isSolved && (
                    <>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void runAction(item.id, 'hard')}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-2xl bg-[#F6DEC8] px-3 py-1.5 text-xs font-medium text-[#3B2112] transition-colors hover:bg-[#F0CFB1] disabled:opacity-50 whitespace-nowrap sm:min-h-[42px] sm:px-3.5 sm:py-2 sm:text-sm"
                      >
                        <RotateCcw className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
                        Too hard
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void runAction(item.id, 'swap')}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-2xl bg-[#F6DEC8] px-3 py-1.5 text-xs font-medium text-[#3B2112] transition-colors hover:bg-[#F0CFB1] disabled:opacity-50 whitespace-nowrap sm:min-h-[42px] sm:px-3.5 sm:py-2 sm:text-sm"
                      >
                        <RefreshCw className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
                        Swap
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void runAction(item.id, 'skip')}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-2xl bg-[#F6DEC8] px-3 py-1.5 text-xs font-medium text-[#3B2112] transition-colors hover:bg-[#F0CFB1] disabled:opacity-50 whitespace-nowrap sm:min-h-[42px] sm:px-3.5 sm:py-2 sm:text-sm"
                      >
                        <SkipForward className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
                        Skip
                      </button>
                    </>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {backlogItems.length > 0 && (
        <section
          aria-label="Backlog queue"
          className="rounded-3xl bg-[#FFF9F4] p-4 shadow-[0_10px_30px_-14px_rgba(122,62,24,0.14)] sm:p-6"
        >
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#3B2112]">
              Backlog queue ({backlogItems.length})
            </h3>
            <span className="text-xs text-[#6E4327]">
              Waiting so new problems still fit daily
            </span>
          </div>
          <ul className="mt-3 divide-y divide-[#F1DEC9] border-t border-[#F1DEC9]">
            {backlogItems.map((item) => {
              const title = item.problem?.title ?? item.slug;
              const diff = item.problem?.difficulty ?? 'Medium';
              const leetcodeUrl = `https://leetcode.com/problems/${encodeURIComponent(item.slug)}/`;
              return (
                <li
                  key={item.id}
                  className="flex items-center justify-between gap-3 py-2.5 text-sm"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-[#3B2112]">
                      {item.problem?.frontendId != null ? `#${item.problem.frontendId} ` : ''}
                      {title}
                    </p>
                    <p className="mt-0.5 text-xs text-[#6E4327]">
                      <span className={`font-medium ${difficultyTextClass(diff)}`}>{diff}</span>
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      From {formatDateKeyShort(item.dateKey)}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onOpenProblemHelp(item.slug)}
                      className="inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-xl bg-[#FCEEE1] px-2.5 py-1 text-xs font-semibold text-[#9A3808] hover:bg-[#F5D8BD]"
                    >
                      <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                      Help
                    </button>
                    <a
                      href={leetcodeUrl}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => {
                        if (openExternalInTelegram(leetcodeUrl)) e.preventDefault();
                      }}
                      className="inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-xl bg-[#F6DEC8] px-3 py-1 text-xs font-medium text-[#3B2112] hover:bg-[#F0CFB1]"
                    >
                      Open
                      <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </a>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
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
