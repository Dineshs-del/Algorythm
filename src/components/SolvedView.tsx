import { useCallback, useEffect, useMemo, useState } from 'react';
import { ExternalLink, HelpCircle, RefreshCw, Search, X } from 'lucide-react';
import { formatDateKeyShort, getIstDateKey } from '../../shared/timezone.ts';
import type { SolvedOverviewItem, SolvedOverviewResponse, TopicDefinition } from '../../shared/types.ts';
import { api } from '../lib/api.ts';

interface SolvedViewProps {
  topics: TopicDefinition[];
  leetcodeConfigured: boolean;
  importState: {
    running: boolean;
    imported: number;
    total: number | null;
    error: string | null;
    statusMessage: string | null;
    interrupted: boolean;
  };
  onReimportAll: () => void;
  onOpenProblemHelp: (slug: string) => void;
  refreshKey: number;
}

function formatTagLabel(tag: string): string {
  return tag
    .split('-')
    .filter(Boolean)
    .map((part) => (part.length <= 2 ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1)))
    .join(' ');
}

function formatSolvedDate(iso: string | null): string {
  if (!iso) return 'Imported';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return 'Imported';
  return formatDateKeyShort(getIstDateKey(parsed));
}

function difficultyTextClass(diff: SolvedOverviewItem['difficulty']): string {
  if (diff === 'Easy') return 'text-[#1E6B42]';
  if (diff === 'Medium') return 'text-[#B85410]';
  if (diff === 'Hard') return 'text-[#A62F28]';
  return 'text-[#8B6A54]';
}

export function SolvedView({
  topics,
  leetcodeConfigured,
  importState,
  onReimportAll,
  onOpenProblemHelp,
  refreshKey,
}: SolvedViewProps) {
  const [data, setData] = useState<SolvedOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [selectedTopic, setSelectedTopic] = useState('');
  const [selectedDiff, setSelectedDiff] = useState('');

  const loadSolved = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.solved();
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load solved problems.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSolved();
  }, [loadSolved, refreshKey]);

  const topicNameBySlug = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of topics) map.set(t.topicSlug, t.name);
    return map;
  }, [topics]);

  const filteredItems = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    const diff = selectedDiff;
    const topic = selectedTopic;
    return data.items.filter((item) => {
      if (diff) {
        if (diff === 'Unknown') {
          if (item.difficulty !== null) return false;
        } else if (item.difficulty !== diff) {
          return false;
        }
      }
      if (topic) {
        const hitCore = item.coreTopics.includes(topic);
        const hitTag = item.topicTags.some((t) => t.toLowerCase() === topic.toLowerCase());
        if (!hitCore && !hitTag) return false;
      }
      if (q) {
        const idStr = item.frontendId != null ? String(item.frontendId) : '';
        const haystack = `${idStr} ${item.title} ${item.slug} ${item.topicTags.join(' ')}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [data, query, selectedDiff, selectedTopic]);

  const maxTopicSolved = useMemo(() => {
    if (!data) return 1;
    return Math.max(1, ...data.coreTopics.map((t) => t.solvedCount));
  }, [data]);

  const hasFilters = Boolean(query.trim() || selectedTopic || selectedDiff);
  const profileTotal = data?.totals.profileTotalSolved ?? null;
  const solvedTracked = data?.totals.solvedTracked ?? 0;
  const countMismatch =
    profileTotal !== null && profileTotal > 0 && solvedTracked !== profileTotal;

  const importPct =
    importState.total && importState.total > 0
      ? Math.min(100, Math.round((importState.imported / importState.total) * 100))
      : null;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight text-[#3B2112] sm:text-3xl">
            Solved
          </h1>
          <p className="mt-0.5 text-sm text-[#6E4327]">
            {data
              ? profileTotal !== null
                ? `${solvedTracked} imported of ${profileTotal} on LeetCode`
                : `${solvedTracked} solved problems tracked`
              : 'Your LeetCode solved history'}
          </p>
        </div>

        <button
          type="button"
          disabled={!leetcodeConfigured || importState.running}
          onClick={onReimportAll}
          className="inline-flex min-h-[40px] shrink-0 items-center gap-2 rounded-2xl bg-[#BF490E] px-4 py-2 text-sm font-semibold text-white shadow-[0_8px_20px_-10px_rgba(191,73,14,0.65)] hover:bg-[#A63D0A] disabled:opacity-45 whitespace-nowrap"
        >
          <RefreshCw className={`h-4 w-4 ${importState.running ? 'animate-spin' : ''}`} aria-hidden="true" />
          {importState.running ? 'Importing…' : 'Re-import all'}
        </button>
      </div>

      {/* Live import progress banner */}
      {(importState.running || importState.error) && (
        <section className="rounded-3xl bg-[#FFF9F4] p-4 shadow-[0_10px_30px_-14px_rgba(122,62,24,0.16)]">
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="font-semibold text-[#3B2112]">
              {importState.error ? 'Import paused' : 'Importing LeetCode history'}
            </span>
            {importState.total !== null && (
              <span className="font-mono text-xs tabular-nums text-[#6E4327]">
                {importState.imported} / {importState.total}
                {importPct !== null ? ` (${importPct}%)` : ''}
              </span>
            )}
          </div>
          {importPct !== null && (
            <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#F5DEC9]">
              <div
                className="h-full rounded-full bg-[#BF490E] transition-[width] duration-300"
                style={{ width: `${importPct}%` }}
              />
            </div>
          )}
          {importState.statusMessage && !importState.error && (
            <p className="mt-1.5 text-xs text-[#6E4327]">{importState.statusMessage}</p>
          )}
          {importState.error && (
            <p className="mt-1.5 text-xs text-[#991B1B]">{importState.error}</p>
          )}
        </section>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-2xl bg-[#FCECEB] px-4 py-3 text-sm text-[#991B1B]"
        >
          {error}
        </div>
      )}

      {loading && !data ? (
        <div className="space-y-4">
          <div className="h-28 rounded-3xl bg-[#F5DECB]" />
          <div className="h-44 rounded-3xl bg-[#F5DECB]" />
          <div className="h-40 rounded-3xl bg-[#F5DECB]" />
        </div>
      ) : data ? (
        <>
          {/* Summary counts */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4">
            <div className="rounded-3xl bg-[#FFF9F4] p-4 shadow-[0_10px_30px_-14px_rgba(122,62,24,0.16)] sm:p-5">
              <p className="text-xs text-[#6E4327]">Imported / Profile</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#3B2112]">
                {solvedTracked}
                {profileTotal !== null && (
                  <span className="text-base font-normal text-[#8B6A54]"> / {profileTotal}</span>
                )}
              </p>
              {countMismatch && (
                <p className="mt-1 text-[11px] leading-snug text-[#9A3808]">
                  Tap Re-import all to catch up.
                </p>
              )}
              {!countMismatch && profileTotal !== null && profileTotal > 0 && (
                <p className="mt-1 text-[11px] text-[#1E6B42]">Matches your profile</p>
              )}
            </div>

            <div className="rounded-3xl bg-[#FFF9F4] p-4 shadow-[0_10px_30px_-14px_rgba(122,62,24,0.16)] sm:p-5">
              <p className="text-xs text-[#6E4327]">Easy</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#1E6B42]">
                {data.totals.easy}
              </p>
              <p className="mt-1 text-[11px] text-[#6E4327]">Verified from LeetCode</p>
            </div>

            <div className="rounded-3xl bg-[#FFF9F4] p-4 shadow-[0_10px_30px_-14px_rgba(122,62,24,0.16)] sm:p-5">
              <p className="text-xs text-[#6E4327]">Medium</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#B85410]">
                {data.totals.medium}
              </p>
              <p className="mt-1 text-[11px] text-[#6E4327]">Verified from LeetCode</p>
            </div>

            <div className="rounded-3xl bg-[#FFF9F4] p-4 shadow-[0_10px_30px_-14px_rgba(122,62,24,0.16)] sm:p-5">
              <p className="text-xs text-[#6E4327]">Hard</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#A62F28]">
                {data.totals.hard}
              </p>
              {data.totals.unknown > 0 ? (
                <p className="mt-1 text-[11px] text-[#9A3808] tabular-nums">
                  +{data.totals.unknown} pending details
                </p>
              ) : (
                <p className="mt-1 text-[11px] text-[#6E4327]">Verified from LeetCode</p>
              )}
            </div>
          </div>

          {/* Core topics weakest -> strongest */}
          <section className="rounded-3xl bg-[#FFF9F4] p-4 shadow-[0_10px_30px_-14px_rgba(122,62,24,0.16)] sm:p-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-base font-semibold text-[#3B2112]">
                Core topics (weakest to strongest)
              </h2>
              <span className="text-xs text-[#6E4327]">Counts are coverage, not mastery</span>
            </div>

            <div className="mt-3.5 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {data.coreTopics.map((row) => {
                const active = selectedTopic === row.topicSlug;
                const pct = Math.round((row.solvedCount / maxTopicSolved) * 100);
                return (
                  <button
                    key={row.topicSlug}
                    type="button"
                    onClick={() =>
                      setSelectedTopic((prev) => (prev === row.topicSlug ? '' : row.topicSlug))
                    }
                    className={`rounded-2xl border px-3 py-2.5 text-left transition-colors ${
                      active
                        ? 'border-[#BF490E] bg-[#FCEBD9]'
                        : 'border-[#F0DCC9] bg-white/70 hover:bg-[#FAF0E6]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="truncate font-medium text-[#3B2112]">{row.name}</span>
                      <span className="shrink-0 font-mono tabular-nums text-[#6E4327]">
                        {row.solvedCount}
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#F5DEC9]">
                      <div
                        className={`h-full rounded-full ${
                          row.solvedCount === 0
                            ? 'bg-transparent'
                            : active
                              ? 'bg-[#BF490E]'
                              : 'bg-[#D97222]'
                        }`}
                        style={{ width: `${row.solvedCount === 0 ? 0 : Math.max(6, pct)}%` }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Filters + Question list */}
          <section className="rounded-3xl bg-[#FFF9F4] p-4 shadow-[0_10px_30px_-14px_rgba(122,62,24,0.16)] sm:p-6">
            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8B6A54]"
                  aria-hidden="true"
                />
                <label htmlFor="solved-search" className="sr-only">
                  Search solved problems
                </label>
                <input
                  id="solved-search"
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search number, title, or tag…"
                  className="min-h-[40px] w-full rounded-2xl border border-[#E6C7AC] bg-white pl-9 pr-3 py-2 text-sm text-[#3B2112] placeholder:text-[#9C7D67] focus:border-[#BF490E] focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2 sm:flex sm:shrink-0">
                <label htmlFor="solved-topic-filter" className="sr-only">
                  Filter by topic
                </label>
                <select
                  id="solved-topic-filter"
                  value={selectedTopic}
                  onChange={(e) => setSelectedTopic(e.target.value)}
                  className="min-h-[40px] rounded-2xl border border-[#E6C7AC] bg-white px-3 py-2 text-sm text-[#3B2112] focus:border-[#BF490E] focus:outline-none"
                >
                  <option value="">All topics</option>
                  {data.coreTopics.map((t) => (
                    <option key={t.topicSlug} value={t.topicSlug}>
                      {t.name} ({t.solvedCount})
                    </option>
                  ))}
                </select>

                <label htmlFor="solved-diff-filter" className="sr-only">
                  Filter by difficulty
                </label>
                <select
                  id="solved-diff-filter"
                  value={selectedDiff}
                  onChange={(e) => setSelectedDiff(e.target.value)}
                  className="min-h-[40px] rounded-2xl border border-[#E6C7AC] bg-white px-3 py-2 text-sm text-[#3B2112] focus:border-[#BF490E] focus:outline-none"
                >
                  <option value="">All levels</option>
                  <option value="Easy">Easy</option>
                  <option value="Medium">Medium</option>
                  <option value="Hard">Hard</option>
                  {data.totals.unknown > 0 && <option value="Unknown">Pending</option>}
                </select>
              </div>
            </div>

            <div className="mt-3 flex items-center justify-between gap-2 text-xs text-[#6E4327]">
              <span className="tabular-nums">
                Showing {filteredItems.length} of {data.totals.solvedTracked}
              </span>
              {hasFilters && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    setSelectedTopic('');
                    setSelectedDiff('');
                  }}
                  className="inline-flex items-center gap-1 font-medium text-[#BF490E] hover:underline"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                  Clear filters
                </button>
              )}
            </div>

            {filteredItems.length === 0 ? (
              <p className="mt-6 pb-2 text-center text-sm text-[#6E4327]">
                {data.totals.solvedTracked === 0
                  ? 'No solved problems imported yet. Run Re-import all once LeetCode is connected.'
                  : 'No solved problems match those filters.'}
              </p>
            ) : (
              <ul className="mt-3 divide-y divide-[#F1DEC9] border-t border-[#F1DEC9]">
                {filteredItems.map((item) => {
                  const displayTags =
                    item.topicTags.length > 0
                      ? item.topicTags.slice(0, 3).map(formatTagLabel)
                      : item.coreTopics.slice(0, 3).map((slug) => topicNameBySlug.get(slug) ?? slug);
                  const extraCount =
                    item.topicTags.length > 3 ? item.topicTags.length - 3 : 0;

                  return (
                    <li key={item.slug} className="py-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <a
                            href={item.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="group inline-flex max-w-full items-baseline gap-1.5 text-sm font-semibold text-[#3B2112] hover:text-[#BF490E]"
                          >
                            <span className="shrink-0 font-mono text-xs font-medium tabular-nums text-[#8B6A54]">
                              {item.frontendId != null ? `#${item.frontendId}` : '—'}
                            </span>
                            <span className="truncate group-hover:underline">{item.title}</span>
                            <ExternalLink
                              className="h-3 w-3 shrink-0 self-center text-[#9C7D67] group-hover:text-[#BF490E]"
                              aria-hidden="true"
                            />
                          </a>

                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#6E4327]">
                            <span className={`font-semibold ${difficultyTextClass(item.difficulty)}`}>
                              {item.difficulty ?? '—'}
                            </span>
                            <span className="text-[#D8B496]" aria-hidden="true">·</span>
                            <span>{formatSolvedDate(item.lastAcceptedAt)}</span>
                            {displayTags.length > 0 && (
                              <>
                                <span className="text-[#D8B496]" aria-hidden="true">·</span>
                                <span className="truncate">
                                  {displayTags.join(', ')}
                                  {extraCount > 0 ? ` +${extraCount}` : ''}
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onOpenProblemHelp(item.slug)}
                          className="inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-xl bg-[#FCEEE1] px-2.5 py-1 text-xs font-semibold text-[#9A3808] hover:bg-[#F5D8BD]"
                        >
                          <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                          Help
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}
