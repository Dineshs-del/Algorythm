import { useState } from 'react';
import { formatDateKeyShort } from '../../shared/timezone.ts';
import type { AppSummaryResponse } from '../lib/api.ts';
import { api } from '../lib/api.ts';

interface ProgressViewProps {
  data: AppSummaryResponse;
  onRefresh: () => Promise<void>;
}

export function ProgressView({ data, onRefresh }: ProgressViewProps) {
  const { progress, topics } = data;
  const [changingTopic, setChangingTopic] = useState(false);
  const [selectedTopic, setSelectedTopic] = useState(progress.weekPlan.topicSlug);
  const [notice, setNotice] = useState<string | null>(null);

  const totalCatalog =
    progress.totals.easyTotal + progress.totals.mediumTotal + progress.totals.hardTotal;
  const displaySolved = progress.totals.profileTotalSolved ?? progress.totals.solved;

  const handleTopicChange = async () => {
    if (!selectedTopic || selectedTopic === progress.weekPlan.topicSlug) return;
    setChangingTopic(true);
    setNotice(null);
    try {
      await api.setWeekTopic(selectedTopic);
      const topicName = topics.find((t) => t.topicSlug === selectedTopic)?.name ?? selectedTopic;
      setNotice(`Updated this week's focus to ${topicName} and replanned pending slots.`);
      await onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to change week topic.');
    } finally {
      setChangingTopic(false);
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-[#111827] sm:text-3xl">
          Progress
        </h1>
        <p className="mt-1 text-sm text-[#6B7280]">
          Week of {formatDateKeyShort(progress.weekPlan.weekStart)}
          <span className="mx-2 text-[#D1D5DB]" aria-hidden="true">·</span>
          Focus: {progress.weekPlan.topicName}
        </p>
      </div>

      {/* Top stats row */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="rounded-xl border border-[#E4E7EC] bg-white p-5">
          <p className="text-xs text-[#6B7280]">Total solved</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#111827]">
            {displaySolved}
          </p>
          <p className="mt-1 text-xs text-[#6B7280] tabular-nums">
            {progress.totals.solved} of {totalCatalog} curated
          </p>
        </div>

        <div className="rounded-xl border border-[#E4E7EC] bg-white p-5">
          <p className="text-xs text-[#6B7280]">This week</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#111827]">
            {progress.weekStats.solved}/{progress.weekStats.assigned}
          </p>
          <p className="mt-1 text-xs text-[#6B7280] tabular-nums">
            {progress.weekStats.pending} pending
          </p>
        </div>

        <div className="rounded-xl border border-[#E4E7EC] bg-white p-5">
          <p className="text-xs text-[#6B7280]">Current streak</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#111827]">
            {progress.streakDays}d
          </p>
          <p className="mt-1 text-xs text-[#6B7280] tabular-nums">
            Best {progress.longestStreakDays}d
          </p>
        </div>

        <div className="rounded-xl border border-[#E4E7EC] bg-white p-5">
          <p className="text-xs text-[#6B7280]">Revisions queued</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#111827]">
            {progress.revisionsDue.length}
          </p>
          <p className="mt-1 text-xs text-[#6B7280]">3 · 7 · 21 day cadence</p>
        </div>
      </div>

      {/* Week topic switcher + Difficulty breakdown */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-[#E4E7EC] bg-white p-6">
          <h2 className="text-base font-semibold text-[#111827]">This week&apos;s plan</h2>
          <p className="mt-1 text-sm text-[#6B7280]">
            Change the active topic by tapping below. Solved problems and revisions stay intact.
          </p>

          <div className="mt-4 flex flex-col gap-2 sm:flex-row">
            <label htmlFor="week-topic-select" className="sr-only">
              Weekly topic
            </label>
            <select
              id="week-topic-select"
              value={selectedTopic}
              onChange={(e) => setSelectedTopic(e.target.value)}
              className="min-h-[42px] flex-1 rounded-lg border border-[#D0D5DD] bg-white px-3 py-2 text-sm text-[#111827] focus:border-[#1D4ED8] focus:outline-none"
            >
              {topics.map((t) => (
                <option key={t.topicSlug} value={t.topicSlug}>
                  {t.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={changingTopic || selectedTopic === progress.weekPlan.topicSlug}
              onClick={() => void handleTopicChange()}
              className="min-h-[42px] rounded-lg bg-[#0F172A] px-4 py-2 text-sm font-medium text-white hover:bg-[#1E293B] disabled:opacity-45 whitespace-nowrap shrink-0"
            >
              {changingTopic ? 'Updating…' : 'Switch topic'}
            </button>
          </div>

          {notice && <p className="mt-3 text-sm text-[#1D4ED8]">{notice}</p>}

          <ul className="mt-5 divide-y divide-[#F0F2F5] border-t border-[#F0F2F5] text-sm">
            {progress.weekAssignments.length === 0 ? (
              <li className="py-3 text-[#6B7280]">No assignments recorded this week yet.</li>
            ) : (
              progress.weekAssignments.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-[#111827]">
                      {a.problem?.title ?? a.slug}
                    </p>
                    <p className="text-xs text-[#6B7280]">
                      {formatDateKeyShort(a.dateKey)} · {a.problem?.difficulty ?? 'Medium'}
                    </p>
                  </div>
                  <span
                    className={`shrink-0 text-xs font-medium capitalize ${
                      a.status === 'solved'
                        ? 'text-[#047857]'
                        : a.status === 'skipped'
                          ? 'text-[#6B7280]'
                          : 'text-[#1D4ED8]'
                    }`}
                  >
                    {a.status}
                  </span>
                </li>
              ))
            )}
          </ul>
        </section>

        <section className="rounded-xl border border-[#E4E7EC] bg-white p-6">
          <h2 className="text-base font-semibold text-[#111827]">Solved by difficulty</h2>
          <div className="mt-5 space-y-4">
            {[
              {
                label: 'Easy',
                solved: progress.totals.easySolved,
                total: progress.totals.easyTotal,
                barClass: 'bg-[#059669]',
              },
              {
                label: 'Medium',
                solved: progress.totals.mediumSolved,
                total: progress.totals.mediumTotal,
                barClass: 'bg-[#D97706]',
              },
              {
                label: 'Hard',
                solved: progress.totals.hardSolved,
                total: progress.totals.hardTotal,
                barClass: 'bg-[#DC2626]',
              },
            ].map((row) => {
              const pct = row.total > 0 ? Math.min(100, Math.round((row.solved / row.total) * 100)) : 0;
              return (
                <div key={row.label}>
                  <div className="flex items-center justify-between text-sm">
                    <span className="font-medium text-[#374151]">{row.label}</span>
                    <span className="font-mono text-xs tabular-nums text-[#6B7280]">
                      {row.solved} / {row.total}
                    </span>
                  </div>
                  <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-[#F0F2F5]">
                    <div
                      className={`h-full rounded-full ${row.barClass}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {progress.revisionsDue.length > 0 && (
            <div className="mt-6 border-t border-[#F0F2F5] pt-5">
              <h3 className="text-sm font-semibold text-[#111827]">Upcoming revisions</h3>
              <ul className="mt-2 divide-y divide-[#F0F2F5] text-sm">
                {progress.revisionsDue.slice(0, 5).map((rev) => (
                  <li key={rev.id} className="flex items-center justify-between py-2">
                    <span className="truncate text-[#374151]">
                      {rev.problem?.title ?? rev.slug}
                    </span>
                    <span className="ml-3 shrink-0 font-mono text-xs tabular-nums text-[#6B7280]">
                      {rev.dueDate} · stage {rev.stage}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </div>

      {/* Topic mastery table */}
      <section className="rounded-xl border border-[#E4E7EC] bg-white p-6">
        <h2 className="text-base font-semibold text-[#111827]">Solved by topic</h2>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[460px] text-left text-sm">
            <thead>
              <tr className="border-b border-[#E4E7EC] text-xs font-medium text-[#6B7280]">
                <th className="py-2.5 pr-4">Topic</th>
                <th className="py-2.5 px-3 text-right">Solved</th>
                <th className="py-2.5 px-3 text-right">Curated</th>
                <th className="py-2.5 pl-3 text-right">Revisions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0F2F5]">
              {progress.topics.map((row) => (
                <tr key={row.topicSlug} className="hover:bg-[#F9FAFB]">
                  <td className="py-3 pr-4 font-medium text-[#111827]">
                    {row.name}
                    {row.topicSlug === progress.weekPlan.topicSlug && (
                      <span className="ml-2 text-xs font-normal text-[#1D4ED8]">(This week)</span>
                    )}
                  </td>
                  <td className="py-3 px-3 text-right font-mono tabular-nums text-[#111827]">
                    {row.solvedCount}
                  </td>
                  <td className="py-3 px-3 text-right font-mono tabular-nums text-[#6B7280]">
                    {row.totalCurated}
                  </td>
                  <td className="py-3 pl-3 text-right font-mono tabular-nums text-[#6B7280]">
                    {row.pendingRevisionCount}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
