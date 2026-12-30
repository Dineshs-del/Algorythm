import { useState } from 'react';
import { CheckCircle2, Compass, ShieldCheck } from 'lucide-react';
import { formatDateKeyShort } from '../../shared/timezone.ts';
import type { RoadmapSummary, TopicMasteryStatus } from '../../shared/types.ts';
import { api } from '../lib/api.ts';

interface RoadmapViewProps {
  roadmap: RoadmapSummary;
  topicMastery: TopicMasteryStatus[];
  examModeActive?: boolean;
  onRefresh: () => Promise<void>;
}

export function RoadmapView({
  roadmap,
  topicMastery,
  examModeActive,
  onRefresh,
}: RoadmapViewProps) {
  const [busyTopic, setBusyTopic] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const toggleOverride = async (topic: TopicMasteryStatus) => {
    setBusyTopic(topic.topicSlug);
    setNotice(null);
    try {
      const nextMastered = !topic.overridden;
      await api.overrideTopicMastery({
        topicSlug: topic.topicSlug,
        mastered: nextMastered,
        advanceWeek: nextMastered && topic.isActive,
      });
      setNotice(
        nextMastered
          ? `Marked ${topic.name} as mastered (override)${topic.isActive ? ' and moved to the next topic.' : '.'}`
          : `Cleared mastery override for ${topic.name}.`
      );
      await onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not update mastery override.');
    } finally {
      setBusyTopic(null);
    }
  };

  const paceLabel =
    roadmap.paceStatus === 'behind'
      ? 'Behind pace · Recalculated'
      : roadmap.paceStatus === 'ahead'
        ? 'Ahead of pace'
        : 'On track';
  const paceColor =
    roadmap.paceStatus === 'behind'
      ? 'text-[#A12622]'
      : roadmap.paceStatus === 'ahead'
        ? 'text-[#1E6B42]'
        : 'text-[#9A3808]';

  return (
    <div className="space-y-6">
      {/* Placement summary */}
      <section className="rounded-3xl bg-[#FFF9F4] p-5 shadow-[0_10px_30px_-14px_rgba(122,62,24,0.16)] sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="inline-flex items-center gap-1.5 text-xs font-medium text-[#9A3808]">
              <Compass className="h-3.5 w-3.5" aria-hidden="true" />
              Placement Roadmap · {roadmap.placementStart} to {roadmap.placementEnd}
            </p>
            <h2 className="mt-1 text-lg font-bold text-[#3B2112] sm:text-xl">
              {roadmap.availableDays} study days left
              {roadmap.examDaysPaused > 0 && (
                <span className="ml-2 text-sm font-normal text-[#6E4327]">
                  ({roadmap.examDaysPaused} exam day{roadmap.examDaysPaused === 1 ? '' : 's'} paused)
                </span>
              )}
            </h2>
          </div>
          <span className={`text-sm font-semibold ${paceColor}`}>{paceLabel}</span>
        </div>

        <p className="mt-2 text-sm text-[#6E4327]">{roadmap.summaryNote}</p>
        {examModeActive && (
          <p className="mt-2 rounded-2xl bg-[#FFF2E2] px-3.5 py-2 text-xs font-medium text-[#6E3611]">
            Exam mode is active right now — plans, warnings, and streak loss are paused.
          </p>
        )}

        {/* 4-phase timeline */}
        <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {roadmap.phases.map((phase) => {
            const isCurrent = phase.status === 'current';
            const isDone = phase.status === 'done';
            return (
              <div
                key={phase.id}
                className={`rounded-2xl border p-4 ${
                  isCurrent
                    ? 'border-[#BF490E] bg-[#FCEEE1]'
                    : isDone
                      ? 'border-[#C5E0CE] bg-[#F2FAF4]'
                      : 'border-[#F1DEC9] bg-white'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-bold text-[#3B2112]">{phase.title}</p>
                  <span
                    className={`text-[11px] font-semibold uppercase tracking-wide ${
                      isDone ? 'text-[#1E6B42]' : isCurrent ? 'text-[#BF490E]' : 'text-[#8C6447]'
                    }`}
                  >
                    {isDone ? 'Done' : isCurrent ? 'You are here' : 'Upcoming'}
                  </span>
                </div>
                <p className="mt-1 text-xs text-[#6E4327]">{phase.description}</p>
                <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-[#EFE0D0]">
                  <div
                    className={`h-full rounded-full ${isDone ? 'bg-[#1E6B42]' : 'bg-[#BF490E]'}`}
                    style={{ width: `${Math.max(phase.progressPct > 0 ? 4 : 0, phase.progressPct)}%` }}
                  />
                </div>
                <div className="mt-2 flex items-center justify-between text-[11px] text-[#6E4327] tabular-nums">
                  <span>{phase.milestone}</span>
                  <span>
                    {formatDateKeyShort(phase.startDate)} – {formatDateKeyShort(phase.endDate)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {notice && (
        <div role="status" className="rounded-2xl bg-[#FFF2E2] px-4 py-3 text-sm text-[#6E3611]">
          {notice}
        </div>
      )}

      {/* Mastery-based topic progression */}
      <section className="rounded-3xl bg-[#FFF9F4] p-5 shadow-[0_10px_30px_-14px_rgba(122,62,24,0.16)] sm:p-6">
        <h2 className="text-base font-bold text-[#3B2112]">Mastery progression by topic</h2>
        <p className="mt-1 text-xs text-[#6E4327] sm:text-sm">
          A topic advances when every main pattern has 1 new solve with ≤1 hint and a follow-up new solve 7+ days later with ≤1 hint. Override anytime.
        </p>

        <div className="mt-4 divide-y divide-[#F1DEC9]">
          {topicMastery.map((topic) => (
            <div key={topic.topicSlug} className="py-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="flex items-center gap-2 text-sm font-semibold text-[#3B2112]">
                    {topic.isMastered && <CheckCircle2 className="h-4 w-4 shrink-0 text-[#1E6B42]" />}
                    <span className="truncate">{topic.name}</span>
                    {topic.isActive && (
                      <span className="text-xs font-medium text-[#BF490E]">· Active</span>
                    )}
                  </p>
                  <p className="mt-0.5 text-xs text-[#6E4327] tabular-nums">
                    {topic.masteredPatternCount}/{topic.totalPatterns} patterns mastered
                    {topic.overridden ? ' · overridden' : ''}
                  </p>
                </div>

                <button
                  type="button"
                  disabled={busyTopic === topic.topicSlug}
                  onClick={() => void toggleOverride(topic)}
                  className="inline-flex min-h-[34px] items-center gap-1 rounded-xl bg-[#F6DEC8] px-3 py-1.5 text-xs font-medium text-[#3B2112] hover:bg-[#F0CFB1] disabled:opacity-50"
                >
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  {topic.overridden ? 'Undo override' : topic.isActive ? 'Override & advance' : 'Mark mastered'}
                </button>
              </div>

              <div className="mt-2.5 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {topic.patterns.map((p) => (
                  <div
                    key={`${topic.topicSlug}-${p.pattern}`}
                    className="flex items-center justify-between gap-2 rounded-xl bg-white px-3 py-2 text-xs"
                  >
                    <span className="truncate text-[#3B2112]">{p.pattern}</span>
                    <span
                      className={`shrink-0 font-medium ${
                        p.mastered
                          ? 'text-[#1E6B42]'
                          : p.status === 'in_progress'
                            ? 'text-[#9A3808]'
                            : 'text-[#8C6447]'
                      }`}
                    >
                      {p.status === 'mastered'
                        ? 'Mastered'
                        : p.status === 'overridden'
                          ? 'Overridden'
                          : p.status === 'in_progress'
                            ? '1/2 (needs 7d follow-up)'
                            : '0/2'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
