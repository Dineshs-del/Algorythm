import { buildWeeklyReview } from './algorythm.ts';
import type { CoachStore } from './db-interface.ts';
import {
  buildPickReason,
  computeTopicMastery,
  findEasierRampUpProblem,
  getNextUnmasteredTopicSlug,
  isExamModeActive,
} from './learning-system.ts';
import { DEFAULT_TOPICS, TOPIC_TAG_ALIASES, resolveTopicSlug } from './seed.ts';
import { addDays, diffDays, getIstDateKey, getIstDayOfWeek, getWeekStartIst } from './timezone.ts';
import type {
  CoachSettings,
  DailyAssignment,
  DailyCheckIn,
  Difficulty,
  IdleStatus,
  Problem,
  ProgressSummary,
  RevisionItem,
  RevisionReason,
  SkipDayStatus,
  SolvedOverviewItem,
  SolvedOverviewResponse,
  SolvedRecord,
  TopicCoverageResult,
  TopicCoverageRow,
  TopicDefinition,
  TopicProgressRow,
  WeeklyPlan,
  WeeklyReview,
} from './types.ts';

export const MIN_DAILY_TARGET = 1;
export const MAX_DAILY_TARGET = 6;
export const DEFAULT_DAILY_TARGET = 2;

export function clampDailyTarget(value?: number | null): number {
  const n = Math.round(Number(value ?? DEFAULT_DAILY_TARGET));
  if (!Number.isFinite(n)) return DEFAULT_DAILY_TARGET;
  return Math.min(MAX_DAILY_TARGET, Math.max(MIN_DAILY_TARGET, n));
}

export function hasVerifiedDifficulty(p: Problem | undefined | null): boolean {
  if (!p) return false;
  if (p.validatedAt) {
    // Old broken rows written by pre-fix incremental sync stamped validatedAt while leaving
    // frontendId null and topicTags empty; never trust their placeholder 'Medium'.
    if (p.frontendId == null && p.topicTags.length === 0) return false;
    return true;
  }
  return Boolean(p.curatedTopic && p.frontendId != null);
}

export function getVerifiedDifficulty(p: Problem | undefined | null): Difficulty | null {
  return hasVerifiedDifficulty(p) && p ? p.difficulty : null;
}

function getCoreTopicSlugsForProblem(p: Problem | undefined, topics: TopicDefinition[]): string[] {
  if (!p) return [];
  const matched = new Set<string>();
  if (p.curatedTopic) {
    matched.add(p.curatedTopic);
  }
  if (p.topicTags.length > 0) {
    const lowerTags = new Set(p.topicTags.map((t) => t.toLowerCase()));
    for (const t of topics) {
      const aliases = TOPIC_TAG_ALIASES[t.topicSlug] ?? [t.topicSlug];
      if (aliases.some((a) => lowerTags.has(a.toLowerCase()))) {
        matched.add(t.topicSlug);
      }
    }
  }
  return Array.from(matched);
}

export const REVISION_INTERVALS_DAYS = [3, 7, 21] as const;

function makeId(prefix: string): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }
  const bytes = new Uint8Array(10);
  globalThis.crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${hex}`;
}

export function getRevisionIntervalDays(stage: number): number {
  const idx = Math.max(0, Math.min(REVISION_INTERVALS_DAYS.length - 1, stage - 1));
  return REVISION_INTERVALS_DAYS[idx];
}

function difficultyRank(diff: string): number {
  if (diff === 'Easy') return 0;
  if (diff === 'Medium') return 1;
  return 2;
}

/**
 * Computes candidate unsolved, free problems for a given topic.
 * Prefers the curated ordered list first, then fills with any other unsolved
 * free problems carrying a matching tag from synced LeetCode metadata.
 */
export function selectCandidatesForTopic(
  topicSlug: string,
  problems: Problem[],
  solvedMap: Map<string, SolvedRecord>,
  excludeSlugs: Set<string>
): Problem[] {
  const isEligible = (p: Problem) => {
    if (p.paidOnly) return false;
    if (excludeSlugs.has(p.slug)) return false;
    const rec = solvedMap.get(p.slug);
    return !rec || rec.status !== 'solved';
  };

  const curated = problems
    .filter((p) => p.curatedTopic === topicSlug && isEligible(p))
    .sort((a, b) => (a.curatedOrder ?? 9999) - (b.curatedOrder ?? 9999));

  const curatedSlugs = new Set(curated.map((p) => p.slug));
  const aliases = new Set(TOPIC_TAG_ALIASES[topicSlug] ?? [topicSlug]);

  const fallback = problems
    .filter((p) => {
      if (curatedSlugs.has(p.slug) || !isEligible(p)) return false;
      return p.topicTags.some((tag) => aliases.has(tag.toLowerCase()));
    })
    .sort((a, b) => {
      const dr = difficultyRank(a.difficulty) - difficultyRank(b.difficulty);
      if (dr !== 0) return dr;
      return (a.frontendId ?? 99999) - (b.frontendId ?? 99999);
    });

  return [...curated, ...fallback];
}

/**
 * Ensures there is an active weekly plan for the week containing `dateKey`.
 * Picks the first topic in settings.topicOrder when creating a fresh plan,
 * or advances past the previous week's topic.
 */
export async function ensureWeeklyPlan(
  store: CoachStore,
  dateKey: string,
  preloaded?: { topics?: TopicDefinition[]; settings?: CoachSettings }
): Promise<WeeklyPlan> {
  const weekStart = getWeekStartIst(dateKey);
  const existing = await store.getWeeklyPlan(weekStart);
  const topics = preloaded?.topics ?? (await store.listTopics());
  const topicMap = new Map(topics.map((t) => [t.topicSlug, t.name]));

  if (existing) {
    return {
      ...existing,
      topicName: topicMap.get(existing.topicSlug) ?? existing.topicSlug,
    };
  }

  const settings = preloaded?.settings ?? (await store.getSettings());
  const order = settings.topicOrder.length > 0
    ? settings.topicOrder
    : DEFAULT_TOPICS.map((t) => t.topicSlug);

  const prevWeekStart = addDays(weekStart, -7);
  const prevPlan = await store.getWeeklyPlan(prevWeekStart);
  let nextTopicSlug = order[0];
  if (prevPlan) {
    const [problems, solvedList, tutorThreads, masteryRecords] = await Promise.all([
      store.listProblems(),
      store.listSolvedRecords(),
      store.listTutorThreads(),
      store.listPatternMastery(),
    ]);
    const masteryStatuses = computeTopicMastery({
      topics,
      problems,
      solvedRecords: solvedList,
      tutorThreads,
      masteryRecords,
      overrides: settings.masteredTopicOverrides ?? [],
      activeTopicSlug: prevPlan.topicSlug,
    });
    nextTopicSlug = getNextUnmasteredTopicSlug(order, prevPlan.topicSlug, masteryStatuses);
  }

  const now = new Date().toISOString();
  const plan: WeeklyPlan = {
    weekStart,
    topicSlug: nextTopicSlug,
    topicName: topicMap.get(nextTopicSlug) ?? nextTopicSlug,
    status: 'active',
    summaryText: null,
    createdAt: now,
    updatedAt: now,
  };
  await store.upsertWeeklyPlan(plan);
  return plan;
}

/**
 * Hydrates DailyAssignments with Problem metadata and SolvedRecord status.
 */
export async function hydrateAssignments(
  store: CoachStore,
  assignments: DailyAssignment[],
  preloaded?: {
    problemMap?: Map<string, Problem>;
    solvedMap?: Map<string, SolvedRecord>;
    weekTopicName?: string | null;
  }
): Promise<DailyAssignment[]> {
  if (assignments.length === 0) return [];
  const allSlugs = Array.from(
    new Set([
      ...assignments.map((a) => a.slug),
      ...assignments.map((a) => a.rampForSlug).filter((s): s is string => Boolean(s)),
    ])
  );
  const problemMap =
    preloaded?.problemMap ??
    new Map((await store.getProblemsBySlugs(allSlugs)).map((p) => [p.slug, p]));
  const solvedMap =
    preloaded?.solvedMap ??
    new Map((await store.getSolvedRecordsBySlugs(assignments.map((a) => a.slug))).map((s) => [s.slug, s]));
  return assignments
    .sort((a, b) => a.position - b.position)
    .map((a) => {
      const prob = problemMap.get(a.slug);
      const hardTitle = a.rampForSlug ? problemMap.get(a.rampForSlug)?.title ?? a.rampForSlug : null;
      return {
        ...a,
        problem: prob,
        solvedRecord: solvedMap.get(a.slug) ?? null,
        pickReason: buildPickReason(a, prob, {
          weekTopicName: preloaded?.weekTopicName ?? null,
          hardTitle,
        }),
      };
    });
}

/**
 * Pure in-memory revision builder: returns a new RevisionItem if `slug` has no
 * active (`pending` or `assigned`) revision in `existingRevisions`, else null.
 */
export function buildScheduledRevision(
  existingRevisions: RevisionItem[],
  slug: string,
  reason: RevisionReason,
  dateKey: string = getIstDateKey(),
  stage = 1,
  nowIso: string = new Date().toISOString()
): RevisionItem | null {
  const active = existingRevisions.find(
    (r) => r.slug === slug && (r.status === 'pending' || r.status === 'assigned')
  );
  if (active) return null;
  const intervalDays = getRevisionIntervalDays(stage);
  return {
    id: makeId('rev'),
    slug,
    stage,
    dueDate: addDays(dateKey, intervalDays),
    scheduledAt: nowIso,
    reason,
    status: 'pending',
    completedAt: null,
  };
}

/**
 * Reconciles pending daily assignments and active revisions against solved records.
 * Uses bulk reads and batched writes — no store calls inside per-item loops.
 * - For `new` and `carry_over` assignments: marks solved if record is solved.
 * - For `revision` assignments: ONLY marks solved if `lastAcceptedAt > scheduledAt`
 *   so a previously solved problem requires a genuinely NEW accepted submission.
 */
export async function reconcileSolvedAssignments(
  store: CoachStore,
  nowIso: string = new Date().toISOString(),
  preloaded?: {
    solvedMap?: Map<string, SolvedRecord>;
    revisions?: RevisionItem[];
    recentAssignments?: DailyAssignment[];
  }
): Promise<string[]> {
  const todayKey = getIstDateKey(new Date(nowIso));
  const recentAssignments =
    preloaded?.recentAssignments ??
    (await store.listAssignmentsInRange(addDays(todayKey, -30), todayKey));
  const pendingAssignments = recentAssignments.filter((item) => item.status === 'pending');
  if (pendingAssignments.length === 0) return [];

  const solvedMap = new Map<string, SolvedRecord>(preloaded?.solvedMap ?? []);
  const missingSlugs = pendingAssignments
    .map((a) => a.slug)
    .filter((slug) => !solvedMap.has(slug));
  if (missingSlugs.length > 0) {
    const fetched = await store.getSolvedRecordsBySlugs(missingSlugs);
    for (const rec of fetched) solvedMap.set(rec.slug, rec);
  }

  const hasPendingRevision = pendingAssignments.some(
    (a) => a.source === 'revision' && Boolean(a.revisionId)
  );
  const revisions = hasPendingRevision
    ? (preloaded?.revisions ?? (await store.listRevisions()))
    : [];
  const revisionMap = new Map(revisions.map((r) => [r.id, r]));

  const assignmentsToWrite: DailyAssignment[] = [];
  const revisionsToWrite: RevisionItem[] = [];
  const newlyMarked: string[] = [];

  for (const item of pendingAssignments) {
    const rec = solvedMap.get(item.slug);
    if (!rec || rec.status !== 'solved') continue;

    if (item.source === 'revision') {
      const acceptedAt = rec.lastAcceptedAt;
      if (acceptedAt && new Date(acceptedAt).getTime() > new Date(item.scheduledAt).getTime()) {
        assignmentsToWrite.push({
          ...item,
          status: 'solved',
          completedAt: acceptedAt,
        });
        newlyMarked.push(item.slug);
        if (item.revisionId) {
          const rev = revisionMap.get(item.revisionId);
          if (rev && rev.status !== 'completed') {
            const completedRev: RevisionItem = {
              ...rev,
              status: 'completed',
              completedAt: acceptedAt,
            };
            revisionMap.set(rev.id, completedRev);
            revisionsToWrite.push(completedRev);
            // Advance to next spaced revision stage (3 -> 7 -> 21) if not yet at stage 3
            if (rev.stage < 3) {
              const nextStage = rev.stage + 1;
              const due = addDays(
                getIstDateKey(new Date(acceptedAt)),
                getRevisionIntervalDays(nextStage)
              );
              const nextRev: RevisionItem = {
                id: makeId('rev'),
                slug: rev.slug,
                stage: nextStage,
                dueDate: due,
                scheduledAt: acceptedAt,
                reason: rev.reason,
                status: 'pending',
                completedAt: null,
              };
              revisionMap.set(nextRev.id, nextRev);
              revisionsToWrite.push(nextRev);
            }
          }
        }
      }
    } else {
      assignmentsToWrite.push({
        ...item,
        status: 'solved',
        completedAt: rec.lastAcceptedAt ?? nowIso,
      });
      newlyMarked.push(item.slug);
    }
  }

  if (assignmentsToWrite.length > 0) {
    await store.upsertAssignmentsBulk(assignmentsToWrite);
  }
  if (revisionsToWrite.length > 0) {
    await store.upsertRevisionsBulk(revisionsToWrite);
  }

  return newlyMarked;
}

/**
 * Schedules a spaced revision (3d, 7d, 21d) if one isn't already pending/assigned.
 */
export async function scheduleRevision(
  store: CoachStore,
  slug: string,
  reason: RevisionReason,
  dateKey: string = getIstDateKey(),
  stage = 1,
  nowIso: string = new Date().toISOString(),
  preloadedRevisions?: RevisionItem[]
): Promise<RevisionItem> {
  const existing = preloadedRevisions ?? (await store.listRevisions());
  const active = existing.find(
    (r) => r.slug === slug && (r.status === 'pending' || r.status === 'assigned')
  );
  if (active) {
    return active;
  }
  const item = buildScheduledRevision(existing, slug, reason, dateKey, stage, nowIso)!;
  await store.upsertRevision(item);
  if (preloadedRevisions) preloadedRevisions.push(item);
  return item;
}

/**
 * Returns whether the weekly excused skip day (1 per IST Mon–Sun week) has been used.
 */
export async function getSkipDayStatus(
  store: CoachStore,
  dateKey: string = getIstDateKey()
): Promise<SkipDayStatus> {
  const weekStart = getWeekStartIst(dateKey);
  const weekEnd = addDays(weekStart, 6);
  const checkIns = await store.listDailyCheckIns(weekStart, weekEnd);
  const skip = checkIns
    .filter((c) => c.kind === 'skip')
    .sort((a, b) => a.dateKey.localeCompare(b.dateKey))[0];
  return {
    usedThisWeek: Boolean(skip),
    usedOn: skip ? skip.dateKey : null,
    usedToday: Boolean(checkIns.some((c) => c.kind === 'skip' && c.dateKey === dateKey)),
  };
}

/**
 * Returns older unfinished assignments waiting in the backlog queue (pending before `dateKey`),
 * excluding any slug already active on `dateKey`, sorted oldest-first and deduplicated by slug.
 */
export async function listBacklogAssignments(
  store: CoachStore,
  dateKey: string = getIstDateKey(),
  preloaded?: {
    todayItems?: DailyAssignment[];
    problemMap?: Map<string, Problem>;
    solvedMap?: Map<string, SolvedRecord>;
  }
): Promise<DailyAssignment[]> {
  const [rawPending, todayItems] = await Promise.all([
    store.listPendingAssignmentsBefore(dateKey),
    preloaded?.todayItems ? Promise.resolve(preloaded.todayItems) : store.listAssignmentsByDate(dateKey),
  ]);
  if (rawPending.length === 0) return [];
  const todaySlugs = new Set(todayItems.map((a) => a.slug));
  const seen = new Set<string>();
  const uniquePending: DailyAssignment[] = [];
  const ordered = [...rawPending].sort(
    (a, b) => a.dateKey.localeCompare(b.dateKey) || a.position - b.position
  );
  for (const item of ordered) {
    if (todaySlugs.has(item.slug) || seen.has(item.slug)) continue;
    seen.add(item.slug);
    uniquePending.push(item);
  }
  if (uniquePending.length === 0) return [];
  return hydrateAssignments(store, uniquePending, {
    problemMap: preloaded?.problemMap,
    solvedMap: preloaded?.solvedMap,
  });
}

/**
 * Generates or returns today's daily plan (1–6 problems, default 2).
 * Backlog rules:
 * - Carried-over problems never fill every daily slot when new candidates exist:
 *   at least 1 slot per day is reserved for a `new` problem (for dailyTarget >= 2).
 * - When dailyTarget === 1, alternates `new` and older unfinished (`carry_over` / `revision`).
 * - Older unfinished items that do not fit today stay `pending` in the backlog queue.
 */
export async function ensureDailyPlan(
  store: CoachStore,
  dateKey: string = getIstDateKey(),
  nowIso: string = new Date().toISOString(),
  options?: {
    skipReconcile?: boolean;
    settings?: CoachSettings;
    weekPlan?: WeeklyPlan;
  }
): Promise<DailyAssignment[]> {
  if (!options?.skipReconcile) {
    await reconcileSolvedAssignments(store, nowIso);
  }
  const settings = options?.settings ?? (await store.getSettings());
  const targetCount = clampDailyTarget(settings.dailyTarget);
  const weekPlan = options?.weekPlan ?? (await ensureWeeklyPlan(store, dateKey, { settings }));

  const existing = await store.listAssignmentsByDate(dateKey);
  if (existing.length > 0) {
    return hydrateAssignments(store, existing, { weekTopicName: weekPlan.topicName });
  }

  // Pause new daily assignments during Exam Mode.
  if (isExamModeActive(settings, dateKey)) {
    return [];
  }

  // Never generate a new daily plan before the first full LeetCode import finishes.
  if (!settings.importCompleted) {
    return [];
  }

  const [problems, solvedList, carryCandidates, dueRevisions, recentBefore] = await Promise.all([
    store.listProblems(),
    store.listSolvedRecords(),
    store.listPendingAssignmentsBefore(dateKey),
    store.listDueRevisions(dateKey),
    targetCount === 1
      ? store.listAssignmentsInRange(addDays(dateKey, -14), addDays(dateKey, -1))
      : Promise.resolve([] as DailyAssignment[]),
  ]);
  const problemMap = new Map(problems.map((p) => [p.slug, p]));
  const solvedMap = new Map(solvedList.map((s) => [s.slug, s]));
  const picked: DailyAssignment[] = [];
  const chosenSlugs = new Set<string>();
  const assignmentsToWrite: DailyAssignment[] = [];
  const revisionsToWrite: RevisionItem[] = [];

  // Deduplicate and clean already-solved carry-over items; leave unpicked older pending items intact in backlog!
  const seenCarrySlugs = new Set<string>();
  const orderedCarry = [...carryCandidates].sort(
    (a, b) => a.dateKey.localeCompare(b.dateKey) || a.position - b.position
  );
  const eligibleCarry: DailyAssignment[] = [];
  for (const prev of orderedCarry) {
    if (seenCarrySlugs.has(prev.slug)) {
      assignmentsToWrite.push({ ...prev, status: 'skipped' });
      continue;
    }
    const rec = solvedMap.get(prev.slug);
    if (prev.source !== 'revision' && rec?.status === 'solved') {
      assignmentsToWrite.push({
        ...prev,
        status: 'solved',
        completedAt: rec.lastAcceptedAt ?? nowIso,
      });
      continue;
    }
    seenCarrySlugs.add(prev.slug);
    eligibleCarry.push(prev);
  }

  const backlogSlugs = new Set(eligibleCarry.map((a) => a.slug));
  const excludeForNew = new Set<string>([...chosenSlugs, ...backlogSlugs]);
  const newCandidatesAll = selectCandidatesForTopic(
    weekPlan.topicSlug,
    problems,
    solvedMap,
    excludeForNew
  );
  const eligibleRevs = dueRevisions.filter((r) => !chosenSlugs.has(r.slug));
  const hasNewCandidates = newCandidatesAll.length > 0;
  const hasOldWork = eligibleCarry.length > 0 || eligibleRevs.length > 0;

  const pushCarry = (prev: DailyAssignment) => {
    chosenSlugs.add(prev.slug);
    const prob = problemMap.get(prev.slug);
    const source: DailyAssignment['source'] = prev.source === 'revision' ? 'revision' : 'carry_over';
    const carried: DailyAssignment = {
      id: makeId('asgn'),
      dateKey,
      slug: prev.slug,
      source,
      status: 'pending',
      carryOverFrom: prev.dateKey,
      revisionId: prev.revisionId,
      revisionStage: prev.revisionStage,
      scheduledAt: prev.source === 'revision' ? prev.scheduledAt : nowIso,
      completedAt: null,
      position: picked.length,
      notes: prev.notes,
      pickReason: buildPickReason(
        { source, carryOverFrom: prev.dateKey, revisionStage: prev.revisionStage, rampForSlug: prev.rampForSlug, pickReason: null },
        prob,
        { weekTopicName: weekPlan.topicName }
      ),
      rampForSlug: prev.rampForSlug ?? null,
    };
    assignmentsToWrite.push(carried, { ...prev, status: 'skipped' });
    picked.push(carried);
  };

  const pushRevision = (rev: RevisionItem) => {
    chosenSlugs.add(rev.slug);
    const prob = problemMap.get(rev.slug);
    const revAsgn: DailyAssignment = {
      id: makeId('asgn'),
      dateKey,
      slug: rev.slug,
      source: 'revision',
      status: 'pending',
      carryOverFrom: null,
      revisionId: rev.id,
      revisionStage: rev.stage,
      scheduledAt: nowIso,
      completedAt: null,
      position: picked.length,
      notes: `Revision stage ${rev.stage} (${getRevisionIntervalDays(rev.stage)}d)`,
      pickReason: buildPickReason(
        { source: 'revision', carryOverFrom: null, revisionStage: rev.stage, rampForSlug: null, pickReason: null },
        prob,
        { weekTopicName: weekPlan.topicName }
      ),
      rampForSlug: null,
    };
    assignmentsToWrite.push(revAsgn);
    revisionsToWrite.push({ ...rev, status: 'assigned' });
    picked.push(revAsgn);
  };

  const pushNew = (prob: Problem) => {
    chosenSlugs.add(prob.slug);
    const asgn: DailyAssignment = {
      id: makeId('asgn'),
      dateKey,
      slug: prob.slug,
      source: 'new',
      status: 'pending',
      carryOverFrom: null,
      revisionId: null,
      revisionStage: null,
      scheduledAt: nowIso,
      completedAt: null,
      position: picked.length,
      notes: null,
      pickReason: buildPickReason(
        { source: 'new', carryOverFrom: null, revisionStage: null, rampForSlug: null, pickReason: null },
        prob,
        { weekTopicName: weekPlan.topicName }
      ),
      rampForSlug: null,
    };
    assignmentsToWrite.push(asgn);
    picked.push(asgn);
  };

  if (targetCount === 1) {
    // Alternate new and old unfinished work when daily target is 1.
    const prevActive = recentBefore
      .filter((a) => a.status !== 'skipped')
      .sort((a, b) => b.dateKey.localeCompare(a.dateKey) || b.position - a.position);
    const lastSource = prevActive[0]?.source ?? null;
    const preferOld = lastSource === 'new' && hasOldWork;

    if (preferOld) {
      if (eligibleCarry.length > 0) pushCarry(eligibleCarry[0]);
      else if (eligibleRevs.length > 0) pushRevision(eligibleRevs[0]);
    } else if (hasNewCandidates) {
      pushNew(newCandidatesAll[0]);
    } else if (eligibleCarry.length > 0) {
      pushCarry(eligibleCarry[0]);
    } else if (eligibleRevs.length > 0) {
      pushRevision(eligibleRevs[0]);
    }
  } else {
    // Reserve at least 1 slot for a NEW problem whenever new candidates exist.
    const reservedNewSlots = hasNewCandidates ? 1 : 0;
    const maxOldSlots = Math.max(0, targetCount - reservedNewSlots);

    // Pick at most 1 due revision if room exists inside maxOldSlots, and fill rest of old budget with carry-overs.
    let oldUsed = 0;
    let carryLimit = maxOldSlots;
    const canReserveRev = eligibleRevs.length > 0 && maxOldSlots > 0;
    // Only reserve 1 slot of old budget for due revision if there are enough carry-overs to crowd it out.
    if (canReserveRev && eligibleCarry.length >= maxOldSlots) {
      carryLimit = Math.max(0, maxOldSlots - 1);
    }

    for (const prev of eligibleCarry) {
      if (oldUsed >= carryLimit) break;
      pushCarry(prev);
      oldUsed++;
    }

    if (oldUsed < maxOldSlots) {
      for (const rev of dueRevisions) {
        if (oldUsed >= maxOldSlots) break;
        if (chosenSlugs.has(rev.slug)) continue;
        pushRevision(rev);
        oldUsed++;
        break; // at most 1 revision per day so practice stays balanced
      }
    }

    // Fill remaining slots (at least 1 reserved!) with new unsolved free problems for this week's topic,
    // excluding items already waiting in the backlog so nothing is duplicated as "new".
    const newCandidates = selectCandidatesForTopic(
      weekPlan.topicSlug,
      problems,
      solvedMap,
      new Set<string>([...chosenSlugs, ...backlogSlugs])
    );
    for (const prob of newCandidates) {
      if (picked.length >= targetCount) break;
      pushNew(prob);
    }

    // If the week topic ran out of new problems and slots remain, pull from backlog carry-overs.
    if (picked.length < targetCount) {
      for (const prev of eligibleCarry) {
        if (picked.length >= targetCount) break;
        if (chosenSlugs.has(prev.slug)) continue;
        pushCarry(prev);
      }
    }
  }

  // Re-index positions sequentially after selection
  picked.forEach((item, idx) => {
    item.position = idx;
  });

  if (assignmentsToWrite.length > 0) {
    await store.upsertAssignmentsBulk(assignmentsToWrite);
  }
  if (revisionsToWrite.length > 0) {
    await store.upsertRevisionsBulk(revisionsToWrite);
  }

  return hydrateAssignments(store, picked, {
    problemMap,
    solvedMap,
    weekTopicName: weekPlan.topicName,
  });
}

/**
 * Updates `dailyTarget` (1..6) and adjusts today's unsolved pending slots immediately.
 * Never deletes or skips solved problems.
 */
export async function applyDailyTargetChange(
  store: CoachStore,
  requestedTarget: number,
  dateKey: string = getIstDateKey(),
  nowIso: string = new Date().toISOString()
): Promise<{
  dailyTarget: number;
  addedCount: number;
  removedCount: number;
  today: DailyAssignment[];
}> {
  const dailyTarget = clampDailyTarget(requestedTarget);
  const settings = await store.updateSettings({ dailyTarget });

  if (!settings.importCompleted) {
    const existingHydrated = await hydrateAssignments(
      store,
      await store.listAssignmentsByDate(dateKey)
    );
    return { dailyTarget, addedCount: 0, removedCount: 0, today: existingHydrated };
  }

  const todayExisting = await store.listAssignmentsByDate(dateKey);
  if (todayExisting.length === 0) {
    const planned = await ensureDailyPlan(store, dateKey, nowIso, { settings });
    return { dailyTarget, addedCount: planned.length, removedCount: 0, today: planned };
  }

  const active = todayExisting
    .filter((a) => a.status !== 'skipped')
    .sort((a, b) => a.position - b.position);
  let addedCount = 0;
  let removedCount = 0;

  if (active.length < dailyTarget) {
    const need = dailyTarget - active.length;
    const [weekPlan, problems, solvedList, backlog] = await Promise.all([
      ensureWeeklyPlan(store, dateKey, { settings }),
      store.listProblems(),
      store.listSolvedRecords(),
      store.listPendingAssignmentsBefore(dateKey),
    ]);
    const solvedMap = new Map(solvedList.map((s) => [s.slug, s]));
    const usedSlugs = new Set(todayExisting.map((a) => a.slug));
    const maxPos = todayExisting.reduce((m, a) => Math.max(m, a.position), -1);
    const toWrite: DailyAssignment[] = [];

    const candidates = selectCandidatesForTopic(weekPlan.topicSlug, problems, solvedMap, usedSlugs);
    for (let i = 0; i < Math.min(need, candidates.length); i++) {
      const prob = candidates[i];
      usedSlugs.add(prob.slug);
      toWrite.push({
        id: makeId('asgn'),
        dateKey,
        slug: prob.slug,
        source: 'new',
        status: 'pending',
        carryOverFrom: null,
        revisionId: null,
        revisionStage: null,
        scheduledAt: nowIso,
        completedAt: null,
        position: maxPos + 1 + addedCount,
        notes: null,
        pickReason: buildPickReason(
          { source: 'new', carryOverFrom: null, revisionStage: null, rampForSlug: null, pickReason: null },
          prob,
          { weekTopicName: weekPlan.topicName }
        ),
        rampForSlug: null,
      });
      addedCount++;
    }

    if (addedCount < need) {
      const orderedBacklog = [...backlog].sort(
        (a, b) => a.dateKey.localeCompare(b.dateKey) || a.position - b.position
      );
      for (const prev of orderedBacklog) {
        if (addedCount >= need) break;
        if (usedSlugs.has(prev.slug)) continue;
        usedSlugs.add(prev.slug);
        toWrite.push({
          id: makeId('asgn'),
          dateKey,
          slug: prev.slug,
          source: prev.source === 'revision' ? 'revision' : 'carry_over',
          status: 'pending',
          carryOverFrom: prev.dateKey,
          revisionId: prev.revisionId,
          revisionStage: prev.revisionStage,
          scheduledAt: prev.source === 'revision' ? prev.scheduledAt : nowIso,
          completedAt: null,
          position: maxPos + 1 + addedCount,
          notes: prev.notes,
        });
        toWrite.push({ ...prev, status: 'skipped' });
        addedCount++;
      }
    }

    if (toWrite.length > 0) {
      await store.upsertAssignmentsBulk(toWrite);
    }
  } else if (active.length > dailyTarget) {
    const excess = active.length - dailyTarget;
    // Trim only pending items, preferring new -> carry_over -> revision (never touch solved!)
    const priority = (src: DailyAssignment['source']) =>
      src === 'new' ? 0 : src === 'carry_over' ? 1 : 2;
    const removable = active
      .filter((a) => a.status === 'pending')
      .sort((a, b) => priority(a.source) - priority(b.source) || b.position - a.position)
      .slice(0, excess);

    for (const item of removable) {
      await store.deleteAssignment(item.id);
      if (item.source === 'carry_over' && item.carryOverFrom) {
        // Restore carried-over item back to backlog by re-adding as pending on its original date?
        // Simpler & safer: leave a pending record on its original date so it never vanishes.
        const origDay = await store.listAssignmentsByDate(item.carryOverFrom);
        const origMatch = origDay.find((o) => o.slug === item.slug && o.status === 'skipped');
        if (origMatch) {
          await store.upsertAssignment({ ...origMatch, status: 'pending' });
        }
      } else {
        await releaseRevisionIfAssigned(store, item);
      }
      removedCount++;
    }
  }

  const hydrated = await hydrateAssignments(store, await store.listAssignmentsByDate(dateKey));
  return { dailyTarget, addedCount, removedCount, today: hydrated };
}

async function releaseRevisionIfAssigned(
  store: CoachStore,
  item: DailyAssignment
): Promise<void> {
  if (item.source === 'revision' && item.revisionId) {
    const rev = await store.getRevision(item.revisionId);
    if (rev && rev.status === 'assigned') {
      await store.upsertRevision({
        ...rev,
        status: 'pending',
        completedAt: null,
      });
    }
  }
}

/**
 * Replaces the current week's topic and replans pending `new` slots for today
 * (preserving already-solved items, active revisions, and carried-over problems).
 */
export async function setWeekTopicAndReplan(
  store: CoachStore,
  topicSlug: string,
  dateKey: string = getIstDateKey(),
  nowIso: string = new Date().toISOString()
): Promise<{ plan: WeeklyPlan; today: DailyAssignment[]; replacedCount: number }> {
  const topics = await store.listTopics();
  const topic = topics.find((t) => t.topicSlug === topicSlug);
  if (!topic) {
    throw new Error(`Unknown topic "${topicSlug}".`);
  }

  const weekStart = getWeekStartIst(dateKey);
  const existing = await store.getWeeklyPlan(weekStart);
  const plan: WeeklyPlan = {
    weekStart,
    topicSlug: topic.topicSlug,
    topicName: topic.name,
    status: 'active',
    summaryText: existing?.summaryText ?? null,
    createdAt: existing?.createdAt ?? nowIso,
    updatedAt: nowIso,
  };
  await store.upsertWeeklyPlan(plan);

  const settings = await store.getSettings();
  if (!settings.importCompleted) {
    const existingHydrated = await hydrateAssignments(
      store,
      await store.listAssignmentsByDate(dateKey)
    );
    return { plan, today: existingHydrated, replacedCount: 0 };
  }

  const todayExisting = await store.listAssignmentsByDate(dateKey);
  const problems = await store.listProblems();
  const solvedList = await store.listSolvedRecords();
  const solvedMap = new Map(solvedList.map((s) => [s.slug, s]));
  const targetCount = clampDailyTarget(settings.dailyTarget);

  const kept: DailyAssignment[] = [];
  const usedSlugs = new Set<string>();
  let replacedCount = 0;

  for (const item of todayExisting) {
    // Keep solved items, revisions, carried-over problems, and already-skipped history.
    // Only replace pending `new` slots belonging to the previous topic.
    if (item.status === 'pending' && item.source === 'new') {
      await store.deleteAssignment(item.id);
      replacedCount++;
    } else {
      kept.push(item);
      usedSlugs.add(item.slug);
    }
  }

  const activeCount = kept.filter((k) => k.status !== 'skipped').length;
  const needed = Math.max(0, targetCount - activeCount);
  const candidates = selectCandidatesForTopic(topic.topicSlug, problems, solvedMap, usedSlugs);

  for (let i = 0; i < Math.min(needed, candidates.length); i++) {
    const asgn: DailyAssignment = {
      id: makeId('asgn'),
      dateKey,
      slug: candidates[i].slug,
      source: 'new',
      status: 'pending',
      carryOverFrom: null,
      revisionId: null,
      revisionStage: null,
      scheduledAt: nowIso,
      completedAt: null,
      position: kept.length + i,
      notes: null,
      pickReason: buildPickReason(
        { source: 'new', carryOverFrom: null, revisionStage: null, rampForSlug: null, pickReason: null },
        candidates[i],
        { weekTopicName: plan.topicName }
      ),
      rampForSlug: null,
    };
    await store.upsertAssignment(asgn);
    kept.push(asgn);
  }

  const hydrated = await hydrateAssignments(store, await store.listAssignmentsByDate(dateKey));
  return { plan, today: hydrated, replacedCount };
}

/**
 * Replaces today's `new` or `carry_over` assignments that were already solved before today.
 * Strictly preserves:
 * - all `revision` assignments (pending or solved)
 * - any problem solved today (lastAcceptedAt on `dateKey` IST)
 * - skipped assignment history
 */
export async function replacePreSolvedTodayAssignments(
  store: CoachStore,
  dateKey: string = getIstDateKey(),
  nowIso: string = new Date().toISOString(),
  preloaded?: {
    solvedMap?: Map<string, SolvedRecord>;
    settings?: CoachSettings;
    weekPlan?: WeeklyPlan;
  }
): Promise<{ replacedSlugs: string[]; addedSlugs: string[]; today: DailyAssignment[] }> {
  const todayExisting = await store.listAssignmentsByDate(dateKey);
  if (todayExisting.length === 0) {
    return { replacedSlugs: [], addedSlugs: [], today: [] };
  }

  const settings = preloaded?.settings ?? (await store.getSettings());
  const solvedMap = new Map<string, SolvedRecord>(preloaded?.solvedMap ?? []);
  const allSolved = await store.listSolvedRecords();
  for (const rec of allSolved) {
    if (!solvedMap.has(rec.slug)) solvedMap.set(rec.slug, rec);
  }

  const isSolvedEarlier = (item: DailyAssignment): boolean => {
    if (item.source === 'revision' || item.status === 'skipped') return false;
    const rec = solvedMap.get(item.slug);
    if (!rec || rec.status !== 'solved') return false;
    // Keep problems with an accepted submission recorded on today's IST date.
    if (rec.lastAcceptedAt && getIstDateKey(new Date(rec.lastAcceptedAt)) === dateKey) {
      return false;
    }
    return true;
  };

  const toReplace = todayExisting.filter(isSolvedEarlier);
  if (toReplace.length === 0) {
    const hydrated = await hydrateAssignments(store, todayExisting, { solvedMap });
    return { replacedSlugs: [], addedSlugs: [], today: hydrated };
  }

  const replaceIds = new Set(toReplace.map((a) => a.id));
  const kept = todayExisting.filter((a) => !replaceIds.has(a.id));
  const usedSlugs = new Set<string>(kept.map((a) => a.slug));
  const replacedSlugs = toReplace.map((a) => a.slug);

  const [weekPlan, problems] = await Promise.all([
    preloaded?.weekPlan
      ? Promise.resolve(preloaded.weekPlan)
      : ensureWeeklyPlan(store, dateKey, { settings }),
    store.listProblems(),
  ]);

  for (const item of toReplace) {
    await store.deleteAssignment(item.id);
  }

  const targetCount = clampDailyTarget(settings.dailyTarget);
  const keptActiveCount = kept.filter((k) => k.status !== 'skipped').length;
  const needed = Math.max(0, targetCount - keptActiveCount);
  const candidates = selectCandidatesForTopic(weekPlan.topicSlug, problems, solvedMap, usedSlugs);

  const replacements: DailyAssignment[] = [];
  const usedPositions = new Set(kept.filter((k) => k.status !== 'skipped').map((k) => k.position));
  const freePositions = toReplace
    .map((r) => r.position)
    .sort((a, b) => a - b)
    .filter((p) => !usedPositions.has(p));

  for (let i = 0; i < Math.min(needed, candidates.length); i++) {
    const pos = freePositions[i] ?? keptActiveCount + i;
    replacements.push({
      id: makeId('asgn'),
      dateKey,
      slug: candidates[i].slug,
      source: 'new',
      status: 'pending',
      carryOverFrom: null,
      revisionId: null,
      revisionStage: null,
      scheduledAt: nowIso,
      completedAt: null,
      position: pos,
      notes: null,
      pickReason: buildPickReason(
        { source: 'new', carryOverFrom: null, revisionStage: null, rampForSlug: null, pickReason: null },
        candidates[i],
        { weekTopicName: weekPlan.topicName }
      ),
      rampForSlug: null,
    });
  }

  if (replacements.length > 0) {
    await store.upsertAssignmentsBulk(replacements);
  }

  const problemMap = new Map(problems.map((p) => [p.slug, p]));
  const finalList = await hydrateAssignments(store, [...kept, ...replacements], {
    problemMap,
    solvedMap,
  });

  return {
    replacedSlugs,
    addedSlugs: replacements.map((r) => r.slug),
    today: finalList,
  };
}

export interface SearchSolvedProblemsOptions {
  query?: string;
  topic?: string;
  difficulty?: 'Easy' | 'Medium' | 'Hard';
  limit?: number;
}

export interface SolvedProblemSearchResult {
  totalMatches: number;
  returned: number;
  limit: number;
  truncated: boolean;
  problems: Array<{
    slug: string;
    frontendId: number | null;
    title: string;
    difficulty: Difficulty | null;
    topics: string[];
    pattern: string | null;
    lastAcceptedAt: string | null;
    url: string;
  }>;
}

export interface UnsolvedSuggestionsOptions {
  topic?: string;
  difficulty?: 'Easy' | 'Medium' | 'Hard';
  limit?: number;
}

export interface UnsolvedSuggestionsResult {
  topicSlug: string;
  topicName: string;
  totalAvailable: number;
  returned: number;
  problems: Array<{
    slug: string;
    frontendId: number | null;
    title: string;
    difficulty: Difficulty | null;
    pattern: string | null;
    topics: string[];
    alreadyAttempted: boolean;
    url: string;
  }>;
}

/**
 * Pure read-only lookup returning guaranteed UNSOLVED, free problems from the catalog.
 * Defaults to this week's active topic when `topic` is omitted.
 */
export async function suggestUnsolvedProblems(
  store: CoachStore,
  options: UnsolvedSuggestionsOptions = {},
  dateKey: string = getIstDateKey()
): Promise<UnsolvedSuggestionsResult> {
  const safeLimit = Math.max(1, Math.min(10, Math.floor(options.limit ?? 5)));
  const [topics, problems, solvedList, weekPlan, todayItems] = await Promise.all([
    store.listTopics(),
    store.listProblems(),
    store.listSolvedRecords(),
    store.getWeeklyPlan(getWeekStartIst(dateKey)),
    store.listAssignmentsByDate(dateKey),
  ]);
  const topicMap = new Map(topics.map((t) => [t.topicSlug, t.name]));
  const requestedSlug = options.topic ? resolveTopicSlug(options.topic) : null;
  const topicSlug = requestedSlug || weekPlan?.topicSlug || topics[0]?.topicSlug || 'arrays-and-hashing';
  const topicName = topicMap.get(topicSlug) ?? topicSlug;

  const solvedMap = new Map(solvedList.map((s) => [s.slug, s]));
  const excludeTodayPending = new Set(
    todayItems.filter((a) => a.status === 'pending' && a.source !== 'revision').map((a) => a.slug)
  );

  let candidates = selectCandidatesForTopic(topicSlug, problems, solvedMap, excludeTodayPending);
  if (options.difficulty) {
    candidates = candidates.filter((p) => getVerifiedDifficulty(p) === options.difficulty);
  }

  return {
    topicSlug,
    topicName,
    totalAvailable: candidates.length,
    returned: Math.min(safeLimit, candidates.length),
    problems: candidates.slice(0, safeLimit).map((p) => ({
      slug: p.slug,
      frontendId: p.frontendId,
      title: p.title,
      difficulty: getVerifiedDifficulty(p),
      pattern: p.curatedPattern,
      topics: p.topicTags,
      alreadyAttempted: solvedMap.get(p.slug)?.status === 'attempted',
      url: `https://leetcode.com/problems/${p.slug}/`,
    })),
  };
}

/**
 * Pure read-only search over the user's solved problems by name/slug, topic, and difficulty.
 * Uses only bulk reads (listSolvedRecords + listProblems) to stay well within D1 limits.
 */
export async function searchSolvedProblems(
  store: CoachStore,
  options: SearchSolvedProblemsOptions = {}
): Promise<SolvedProblemSearchResult> {
  const safeLimit = Math.max(1, Math.min(25, Math.floor(options.limit ?? 10)));
  const q = options.query?.trim().toLowerCase() ?? '';
  const rawTopic = options.topic?.trim().toLowerCase() ?? '';
  const resolvedTopicSlug = rawTopic ? resolveTopicSlug(rawTopic) : null;
  const topicAliases = new Set<string>();
  if (rawTopic) {
    topicAliases.add(rawTopic);
    topicAliases.add(rawTopic.replace(/\s+/g, '-'));
  }
  if (resolvedTopicSlug) {
    topicAliases.add(resolvedTopicSlug);
    for (const alias of TOPIC_TAG_ALIASES[resolvedTopicSlug] ?? []) {
      topicAliases.add(alias.toLowerCase());
    }
  }

  const [solvedList, problems] = await Promise.all([
    store.listSolvedRecords(),
    store.listProblems(),
  ]);
  const problemMap = new Map(problems.map((p) => [p.slug, p]));

  const matches: Array<{
    slug: string;
    frontendId: number | null;
    title: string;
    difficulty: Difficulty | null;
    topics: string[];
    pattern: string | null;
    lastAcceptedAt: string | null;
    url: string;
  }> = [];

  for (const rec of solvedList) {
    if (rec.status !== 'solved') continue;
    const prob = problemMap.get(rec.slug);
    const title = prob?.title ?? rec.slug;
    const difficulty = getVerifiedDifficulty(prob);
    const frontendId = prob?.frontendId ?? null;
    const tags = prob?.topicTags ?? [];
    const curatedTopic = prob?.curatedTopic ?? null;
    const pattern = prob?.curatedPattern ?? null;

    if (options.difficulty && difficulty !== options.difficulty) {
      continue;
    }

    if (q) {
      const idStr = frontendId != null ? String(frontendId) : '';
      const haystack = `${title} ${rec.slug} ${idStr}`.toLowerCase();
      if (!haystack.includes(q)) continue;
    }

    if (rawTopic) {
      const tagMatch = tags.some((t) => {
        const lower = t.toLowerCase();
        return topicAliases.has(lower) || lower.includes(rawTopic);
      });
      const curatedMatch =
        (curatedTopic &&
          (curatedTopic === resolvedTopicSlug || curatedTopic.toLowerCase().includes(rawTopic))) ||
        (pattern && pattern.toLowerCase().includes(rawTopic));
      if (!tagMatch && !curatedMatch) continue;
    }

    const displayTopics = Array.from(
      new Set([
        ...(curatedTopic ? [curatedTopic] : []),
        ...tags,
      ])
    );

    matches.push({
      slug: rec.slug,
      frontendId,
      title,
      difficulty,
      topics: displayTopics,
      pattern,
      lastAcceptedAt: rec.lastAcceptedAt,
      url: `https://leetcode.com/problems/${encodeURIComponent(rec.slug)}/`,
    });
  }

  matches.sort((a, b) => {
    const aTime = a.lastAcceptedAt ? Date.parse(a.lastAcceptedAt) : 0;
    const bTime = b.lastAcceptedAt ? Date.parse(b.lastAcceptedAt) : 0;
    if (bTime !== aTime) return bTime - aTime;
    const aId = a.frontendId ?? 99999;
    const bId = b.frontendId ?? 99999;
    if (aId !== bId) return aId - bId;
    return a.title.localeCompare(b.title);
  });

  const sliced = matches.slice(0, safeLimit);
  return {
    totalMatches: matches.length,
    returned: sliced.length,
    limit: safeLimit,
    truncated: matches.length > sliced.length,
    problems: sliced,
  };
}

function buildTopicCoverageRows(
  topics: TopicDefinition[],
  problems: Problem[],
  solvedList: SolvedRecord[]
): {
  rowsWeakestFirst: TopicCoverageRow[];
  byDifficulty: { easy: number; medium: number; hard: number; unknown: number };
  solvedTracked: number;
  problemMap: Map<string, Problem>;
  coreTopicsBySlug: Map<string, string[]>;
} {
  const problemMap = new Map(problems.map((p) => [p.slug, p]));
  const coreTopicsBySlug = new Map<string, string[]>();
  const curatedCounts = new Map<string, number>();

  for (const p of problems) {
    if (p.curatedTopic) {
      curatedCounts.set(p.curatedTopic, (curatedCounts.get(p.curatedTopic) ?? 0) + 1);
    }
    coreTopicsBySlug.set(p.slug, getCoreTopicSlugsForProblem(p, topics));
  }

  const accMap = new Map<string, TopicCoverageRow>();
  const curatedSolvedMap = new Map<string, number>();
  for (const t of topics) {
    accMap.set(t.topicSlug, {
      topicSlug: t.topicSlug,
      name: t.name,
      solvedCount: 0,
      totalCurated: curatedCounts.get(t.topicSlug) ?? 0,
      coveragePct: null,
      attemptedCount: 0,
      easySolved: 0,
      mediumSolved: 0,
      hardSolved: 0,
      unknownDifficultySolved: 0,
    });
    curatedSolvedMap.set(t.topicSlug, 0);
  }

  let easy = 0;
  let medium = 0;
  let hard = 0;
  let unknown = 0;
  let solvedTracked = 0;

  for (const rec of solvedList) {
    const prob = problemMap.get(rec.slug);
    const coreSlugs = coreTopicsBySlug.get(rec.slug) ?? [];
    if (rec.status === 'solved') {
      solvedTracked++;
      const diff = getVerifiedDifficulty(prob);
      if (diff === 'Easy') easy++;
      else if (diff === 'Medium') medium++;
      else if (diff === 'Hard') hard++;
      else unknown++;

      for (const slug of coreSlugs) {
        const row = accMap.get(slug);
        if (!row) continue;
        row.solvedCount++;
        if (diff === 'Easy') row.easySolved++;
        else if (diff === 'Medium') row.mediumSolved++;
        else if (diff === 'Hard') row.hardSolved++;
        else row.unknownDifficultySolved++;
        if (prob?.curatedTopic === slug) {
          curatedSolvedMap.set(slug, (curatedSolvedMap.get(slug) ?? 0) + 1);
        }
      }
    } else if (rec.status === 'attempted') {
      for (const slug of coreSlugs) {
        const row = accMap.get(slug);
        if (row) row.attemptedCount++;
      }
    }
  }

  const orderMap = new Map(topics.map((t) => [t.topicSlug, t.sortOrder]));
  const rowsWeakestFirst = Array.from(accMap.values()).map((row) => ({
    ...row,
    coveragePct:
      row.totalCurated > 0
        ? Math.round(((curatedSolvedMap.get(row.topicSlug) ?? 0) / row.totalCurated) * 100)
        : null,
  }));

  rowsWeakestFirst.sort((a, b) => {
    if (a.solvedCount !== b.solvedCount) return a.solvedCount - b.solvedCount;
    const aPct = a.coveragePct ?? 101;
    const bPct = b.coveragePct ?? 101;
    if (aPct !== bPct) return aPct - bPct;
    if (b.attemptedCount !== a.attemptedCount) return b.attemptedCount - a.attemptedCount;
    return (orderMap.get(a.topicSlug) ?? 99) - (orderMap.get(b.topicSlug) ?? 99);
  });

  return {
    rowsWeakestFirst,
    byDifficulty: { easy, medium, hard, unknown },
    solvedTracked,
    problemMap,
    coreTopicsBySlug,
  };
}

/**
 * Pure read-only topic coverage across all tracked solved problems (uses 4 bulk reads).
 * Counts reflect solved exposure/coverage, not proof of mastery.
 */
export async function computeTopicCoverage(store: CoachStore): Promise<TopicCoverageResult> {
  const [topics, problems, solvedList, settings] = await Promise.all([
    store.listTopics(),
    store.listProblems(),
    store.listSolvedRecords(),
    store.getSettings(),
  ]);
  const { rowsWeakestFirst, byDifficulty, solvedTracked } = buildTopicCoverageRows(
    topics,
    problems,
    solvedList
  );
  const strongestTopics = [...rowsWeakestFirst].reverse().slice(0, 3);
  return {
    totals: {
      solvedTracked,
      profileTotalSolved: settings.profileTotalSolved,
      easySolved: byDifficulty.easy,
      mediumSolved: byDifficulty.medium,
      hardSolved: byDifficulty.hard,
      unknownDifficultySolved: byDifficulty.unknown,
    },
    topics: rowsWeakestFirst,
    weakestTopics: rowsWeakestFirst.slice(0, 3),
    strongestTopics,
    note: 'Solved counts reflect topic coverage, not proof of mastery.',
  };
}

/**
 * Computes full solved overview for GET /api/solved and the Solved tab.
 * Never returns a guessed difficulty. Uses only 4 bulk reads (D1 free-plan friendly).
 */
export async function computeSolvedOverview(
  store: CoachStore,
  filters?: { q?: string; topic?: string; difficulty?: string }
): Promise<SolvedOverviewResponse> {
  const [topics, problems, solvedList, settings] = await Promise.all([
    store.listTopics(),
    store.listProblems(),
    store.listSolvedRecords(),
    store.getSettings(),
  ]);
  const { rowsWeakestFirst, byDifficulty, solvedTracked, problemMap, coreTopicsBySlug } =
    buildTopicCoverageRows(topics, problems, solvedList);

  const q = filters?.q?.trim().toLowerCase() ?? '';
  const rawTopic = filters?.topic?.trim().toLowerCase() ?? '';
  const resolvedTopic = rawTopic ? resolveTopicSlug(rawTopic) : null;
  const rawDiff = filters?.difficulty?.trim() ?? '';

  const allItems: SolvedOverviewItem[] = [];
  for (const rec of solvedList) {
    if (rec.status !== 'solved') continue;
    const prob = problemMap.get(rec.slug);
    const coreTopics = coreTopicsBySlug.get(rec.slug) ?? [];
    allItems.push({
      slug: rec.slug,
      frontendId: prob?.frontendId ?? null,
      title: prob?.title ?? rec.slug,
      difficulty: getVerifiedDifficulty(prob),
      topicTags: prob?.topicTags ?? [],
      coreTopics,
      lastAcceptedAt: rec.lastAcceptedAt,
      url: `https://leetcode.com/problems/${encodeURIComponent(rec.slug)}/`,
    });
  }

  allItems.sort((a, b) => {
    const aTime = a.lastAcceptedAt ? Date.parse(a.lastAcceptedAt) : 0;
    const bTime = b.lastAcceptedAt ? Date.parse(b.lastAcceptedAt) : 0;
    if (bTime !== aTime) return bTime - aTime;
    const aId = a.frontendId ?? 999999;
    const bId = b.frontendId ?? 999999;
    if (aId !== bId) return aId - bId;
    return a.title.localeCompare(b.title);
  });

  const filtered = allItems.filter((item) => {
    if (rawDiff) {
      if (rawDiff === 'Unknown') {
        if (item.difficulty !== null) return false;
      } else if (item.difficulty !== rawDiff) {
        return false;
      }
    }
    if (rawTopic) {
      const coreHit = item.coreTopics.some(
        (c) => c === rawTopic || (resolvedTopic !== null && c === resolvedTopic)
      );
      const tagHit = item.topicTags.some((t) => t.toLowerCase().includes(rawTopic));
      if (!coreHit && !tagHit) return false;
    }
    if (q) {
      const idStr = item.frontendId != null ? String(item.frontendId) : '';
      const haystack = `${idStr} ${item.title} ${item.slug} ${item.topicTags.join(' ')}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  return {
    totals: {
      solvedTracked,
      profileTotalSolved: settings.profileTotalSolved,
      easy: byDifficulty.easy,
      medium: byDifficulty.medium,
      hard: byDifficulty.hard,
      unknown: byDifficulty.unknown,
    },
    coreTopics: rowsWeakestFirst,
    items: filtered,
    filteredCount: filtered.length,
    importCompleted: settings.importCompleted,
    importCursorSkip: settings.importCursorSkip,
    lastSuccessfulSyncAt: settings.lastSuccessfulSyncAt,
    note: 'Solved counts reflect topic coverage, not proof of mastery.',
  };
}

/**
 * Swaps one assigned problem on `dateKey` for the next unsolved free problem in this week's topic.
 * If the swapped item was a revision, resets it back to `pending` so it returns tomorrow.
 */
export async function swapAssignedProblem(
  store: CoachStore,
  slugOrId: string,
  dateKey: string = getIstDateKey(),
  nowIso: string = new Date().toISOString()
): Promise<{ removed: DailyAssignment; added: DailyAssignment | null; today: DailyAssignment[] }> {
  const todayList = await store.listAssignmentsByDate(dateKey);
  const target = todayList.find(
    (a) => (a.id === slugOrId || a.slug === slugOrId) && a.status === 'pending'
  );
  if (!target) {
    throw new Error(`No pending assignment matching "${slugOrId}" found for today.`);
  }

  const weekPlan = await ensureWeeklyPlan(store, dateKey);
  const problems = await store.listProblems();
  const solvedList = await store.listSolvedRecords();
  const solvedMap = new Map(solvedList.map((s) => [s.slug, s]));
  const exclude = new Set(todayList.map((a) => a.slug));
  exclude.add(target.slug);

  const candidates = selectCandidatesForTopic(weekPlan.topicSlug, problems, solvedMap, exclude);
  const replacement = candidates[0] ?? null;

  await store.upsertAssignment({ ...target, status: 'skipped' });
  await releaseRevisionIfAssigned(store, target);

  let added: DailyAssignment | null = null;
  if (replacement) {
    added = {
      id: makeId('asgn'),
      dateKey,
      slug: replacement.slug,
      source: 'new',
      status: 'pending',
      carryOverFrom: null,
      revisionId: null,
      revisionStage: null,
      scheduledAt: nowIso,
      completedAt: null,
      position: target.position,
      notes: null,
      pickReason: buildPickReason(
        { source: 'new', carryOverFrom: null, revisionStage: null, rampForSlug: null, pickReason: null },
        replacement,
        { weekTopicName: weekPlan.topicName }
      ),
      rampForSlug: null,
    };
    await store.upsertAssignment(added);
  }

  const hydrated = await hydrateAssignments(store, await store.listAssignmentsByDate(dateKey));
  return {
    removed: target,
    added: added ? hydrated.find((a) => a.id === added!.id) ?? added : null,
    today: hydrated,
  };
}

/**
 * Skips all pending problems for today (or one specific slug).
 * Any skipped revision is released back to `pending` so it returns on the next day.
 */
export async function skipTodayProblems(
  store: CoachStore,
  dateKey: string = getIstDateKey(),
  slug?: string
): Promise<{ skippedCount: number; today: DailyAssignment[] }> {
  const list = await store.listAssignmentsByDate(dateKey);
  let skippedCount = 0;
  for (const item of list) {
    if (item.status !== 'pending') continue;
    if (slug && item.slug !== slug && item.id !== slug) continue;
    await store.upsertAssignment({ ...item, status: 'skipped' });
    await releaseRevisionIfAssigned(store, item);
    skippedCount++;
  }
  const hydrated = await hydrateAssignments(store, await store.listAssignmentsByDate(dateKey));
  return { skippedCount, today: hydrated };
}

/**
 * Marks a problem as too hard, schedules a spaced revision starting in 3 days,
 * and assigns an easier unsolved free problem of the same pattern as a ramp-up.
 */
export async function markProblemHard(
  store: CoachStore,
  slugOrId: string,
  dateKey: string = getIstDateKey(),
  nowIso: string = new Date().toISOString()
): Promise<{ revision: RevisionItem; slug: string; rampUpAssignment: DailyAssignment | null }> {
  const todayList = await store.listAssignmentsByDate(dateKey);
  const matched = todayList.find((a) => a.id === slugOrId || a.slug === slugOrId);
  const slug = matched?.slug ?? slugOrId;
  const problem = await store.getProblem(slug);
  if (!problem) {
    throw new Error(`Problem "${slug}" not found.`);
  }
  const revision = await scheduleRevision(store, slug, 'marked_hard', dateKey, 1, nowIso);
  if (matched && !matched.notes) {
    await store.upsertAssignment({
      ...matched,
      notes: `Marked hard — revision due ${revision.dueDate}`,
    });
  }

  // Assign an easier unsolved free problem of the same pattern first (warm-up before retrying).
  let rampUpAssignment: DailyAssignment | null = null;
  const existingRamp = todayList.find((a) => a.rampForSlug === slug && a.status === 'pending');
  if (existingRamp) {
    const [hydratedExisting] = await hydrateAssignments(store, [existingRamp]);
    rampUpAssignment = hydratedExisting ?? existingRamp;
  } else {
    const [problems, solvedList] = await Promise.all([
      store.listProblems(),
      store.listSolvedRecords(),
    ]);
    const solvedMap = new Map(solvedList.map((s) => [s.slug, s]));
    const excludeSlugs = new Set(todayList.map((a) => a.slug));
    const easier = findEasierRampUpProblem(problem, problems, solvedMap, excludeSlugs);
    if (easier) {
      const maxPos = todayList.reduce((m, a) => Math.max(m, a.position), -1);
      const pat = easier.curatedPattern || problem.curatedPattern || easier.topicTags[0] || 'same pattern';
      const draft: DailyAssignment = {
        id: makeId('asgn'),
        dateKey,
        slug: easier.slug,
        source: 'new',
        status: 'pending',
        carryOverFrom: null,
        revisionId: null,
        revisionStage: null,
        scheduledAt: nowIso,
        completedAt: null,
        position: maxPos + 1,
        notes: `Warm-up before retrying ${problem.title}`,
        pickReason: `Easier ${pat} warm-up before retrying ${problem.title}`,
        rampForSlug: slug,
      };
      await store.upsertAssignment(draft);
      const [hydratedRamp] = await hydrateAssignments(store, [draft], {
        problemMap: new Map([[easier.slug, easier], [problem.slug, problem]]),
        solvedMap,
      });
      rampUpAssignment = hydratedRamp ?? draft;
    }
  }

  return { revision, slug, rampUpAssignment };
}

/**
 * Computes comprehensive progress statistics, weak areas, and current streak.
 */
export async function computeProgress(
  store: CoachStore,
  dateKey: string = getIstDateKey()
): Promise<ProgressSummary> {
  const weekPlan = await ensureWeeklyPlan(store, dateKey);
  const weekStart = weekPlan.weekStart;
  const weekEnd = addDays(weekStart, 6);
  const weekAssignments = await hydrateAssignments(
    store,
    await store.listAssignmentsInRange(weekStart, weekEnd)
  );

  const problems = await store.listProblems();
  const solvedList = await store.listSolvedRecords();
  const solvedMap = new Map(solvedList.map((s) => [s.slug, s]));
  const topics = await store.listTopics();
  const revisions = await store.listRevisions();
  const settings = await store.getSettings();
  const problemMap = new Map(problems.map((p) => [p.slug, p]));

  let easySolved = 0;
  let mediumSolved = 0;
  let hardSolved = 0;
  let easyTotal = 0;
  let mediumTotal = 0;
  let hardTotal = 0;
  let attempted = 0;

  for (const p of problems) {
    if (p.difficulty === 'Easy') easyTotal++;
    else if (p.difficulty === 'Medium') mediumTotal++;
    else hardTotal++;

    const rec = solvedMap.get(p.slug);
    if (rec?.status === 'solved') {
      if (p.difficulty === 'Easy') easySolved++;
      else if (p.difficulty === 'Medium') mediumSolved++;
      else hardSolved++;
    } else if (rec?.status === 'attempted') {
      attempted++;
    }
  }

  // Also count solved records outside catalog just in case
  const solvedCount = easySolved + mediumSolved + hardSolved;

  const topicRows: TopicProgressRow[] = topics.map((t) => {
    const topicProblems = problems.filter((p) => p.curatedTopic === t.topicSlug);
    const solvedInTopic = topicProblems.filter((p) => solvedMap.get(p.slug)?.status === 'solved').length;
    const attemptedInTopic = topicProblems.filter((p) => solvedMap.get(p.slug)?.status === 'attempted').length;
    const pendingRev = revisions.filter(
      (r) =>
        (r.status === 'pending' || r.status === 'assigned') &&
        problemMap.get(r.slug)?.curatedTopic === t.topicSlug
    ).length;

    const patternRows = t.patterns.map((pat) => {
      const inPat = topicProblems.filter((p) => p.curatedPattern === pat);
      const solvedPat = inPat.filter((p) => solvedMap.get(p.slug)?.status === 'solved').length;
      return { name: pat, solved: solvedPat, total: inPat.length };
    });

    return {
      topicSlug: t.topicSlug,
      name: t.name,
      solvedCount: solvedInTopic,
      totalCurated: topicProblems.length,
      attemptedCount: attemptedInTopic,
      pendingRevisionCount: pendingRev,
      patterns: patternRows,
    };
  });

  // Compute weak areas based on failed attempts and pending revisions
  const weakAreas: Array<{ topicName: string; reason: string; count: number }> = [];
  for (const row of topicRows) {
    if (row.pendingRevisionCount > 0) {
      weakAreas.push({
        topicName: row.name,
        reason: 'Pending revisions',
        count: row.pendingRevisionCount,
      });
    } else if (row.attemptedCount > 0) {
      weakAreas.push({
        topicName: row.name,
        reason: 'Attempted without solve',
        count: row.attemptedCount,
      });
    }
  }
  weakAreas.sort((a, b) => b.count - a.count);

  // Compute daily streak from completed assignment dates and solved dates
  const completedDateSet = new Set(await store.listAllCompletedAssignmentDates());
  for (const rec of solvedList) {
    if (rec.status === 'solved' && rec.lastAcceptedAt) {
      completedDateSet.add(getIstDateKey(new Date(rec.lastAcceptedAt)));
    }
  }

  let streakDays = 0;
  let cursor = completedDateSet.has(dateKey) ? dateKey : addDays(dateKey, -1);
  let examSkips = 0;
  while (examSkips < 120) {
    if (completedDateSet.has(cursor)) {
      streakDays++;
      cursor = addDays(cursor, -1);
    } else if (isExamModeActive(settings, cursor)) {
      // Exam mode pauses streak loss across the configured date range
      examSkips++;
      cursor = addDays(cursor, -1);
    } else {
      break;
    }
  }

  const sortedDates = Array.from(completedDateSet).sort();
  let longestStreakDays = 0;
  let running = 0;
  let prev: string | null = null;
  for (const d of sortedDates) {
    if (prev && diffDays(d, prev) === 1) {
      running++;
    } else {
      running = 1;
    }
    if (running > longestStreakDays) longestStreakDays = running;
    prev = d;
  }

  const revisionsDue = revisions
    .filter((r) => r.status === 'pending' || r.status === 'assigned')
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    .map((r) => ({ ...r, problem: problemMap.get(r.slug) }));

  return {
    weekPlan,
    weekAssignments,
    weekStats: {
      assigned: weekAssignments.filter((a) => a.status !== 'skipped').length,
      solved: weekAssignments.filter((a) => a.status === 'solved').length,
      skipped: weekAssignments.filter((a) => a.status === 'skipped').length,
      pending: weekAssignments.filter((a) => a.status === 'pending').length,
    },
    totals: {
      solved: solvedCount,
      attempted,
      easySolved,
      mediumSolved,
      hardSolved,
      easyTotal,
      mediumTotal,
      hardTotal,
      profileTotalSolved: settings.profileTotalSolved,
    },
    streakDays,
    longestStreakDays,
    topics: topicRows,
    weakAreas: weakAreas.slice(0, 5),
    revisionsDue,
  };
}

/**
 * Generates the Monday morning summary for the just-completed previous week
 * (or the containing week when invoked explicitly on Sunday) and ensures
 * the upcoming week's plan exists.
 */
export async function finalizeWeekAndPlanNext(
  store: CoachStore,
  dateKey: string = getIstDateKey(),
  preloaded?: {
    settings?: CoachSettings;
    topics?: TopicDefinition[];
    weekPlan?: WeeklyPlan;
    checkIns?: DailyCheckIn[];
    idleStatus?: IdleStatus;
  }
): Promise<{ summary: string; review: WeeklyReview; nextPlan: WeeklyPlan }> {
  const settings = preloaded?.settings ?? (await store.getSettings());
  const topics = preloaded?.topics ?? (await store.listTopics());
  const [y, m, d] = dateKey.split('-').map(Number);
  const refDate = new Date(Date.UTC(y, m - 1, d, 6, 0, 0));
  const isMondayMorning = getIstDayOfWeek(refDate) === 1;
  const reviewAnchorDate = isMondayMorning ? addDays(dateKey, -1) : dateKey;

  const currentPlan =
    preloaded?.weekPlan ?? (await ensureWeeklyPlan(store, reviewAnchorDate, { settings, topics }));
  const weekEnd = addDays(currentPlan.weekStart, 6);
  const prevWeekStart = addDays(currentPlan.weekStart, -7);
  const prevWeekEnd = addDays(prevWeekStart, 6);

  const [weekAssignments, prevWeekAssignments, revisions, checkIns] = await Promise.all([
    store.listAssignmentsInRange(currentPlan.weekStart, weekEnd),
    store.listAssignmentsInRange(prevWeekStart, prevWeekEnd),
    store.listRevisions(),
    preloaded?.checkIns
      ? Promise.resolve(preloaded.checkIns)
      : store.listDailyCheckIns(currentPlan.weekStart, weekEnd),
  ]);

  const relevantSlugs = Array.from(
    new Set([
      ...weekAssignments.map((a) => a.slug),
      ...revisions.map((r) => r.slug),
    ])
  );
  const problemsBySlug = new Map(
    (relevantSlugs.length > 0 ? await store.getProblemsBySlugs(relevantSlugs) : []).map((p) => [
      p.slug,
      p,
    ])
  );

  const order = settings.topicOrder.length > 0
    ? settings.topicOrder
    : DEFAULT_TOPICS.map((t) => t.topicSlug);
  const topicMap = new Map(topics.map((t) => [t.topicSlug, t.name]));

  const [allProblems, allSolved, tutorThreads, masteryRecords] = await Promise.all([
    store.listProblems(),
    store.listSolvedRecords(),
    store.listTutorThreads(),
    store.listPatternMastery(),
  ]);
  const masteryStatuses = computeTopicMastery({
    topics,
    problems: allProblems,
    solvedRecords: allSolved,
    tutorThreads,
    masteryRecords,
    overrides: settings.masteredTopicOverrides ?? [],
    activeTopicSlug: currentPlan.topicSlug,
  });
  const nextSlug = getNextUnmasteredTopicSlug(order, currentPlan.topicSlug, masteryStatuses);
  const nextName = topicMap.get(nextSlug) ?? nextSlug;

  const review = buildWeeklyReview({
    weekStart: currentPlan.weekStart,
    topicName: currentPlan.topicName ?? currentPlan.topicSlug,
    nextTopicName: nextName,
    weekAssignments,
    prevWeekAssignments,
    revisions,
    checkIns,
    problemsBySlug,
    idleStatus: preloaded?.idleStatus,
  });

  const summary = review.summaryText;
  const now = new Date().toISOString();

  await store.upsertWeeklyPlan({
    ...currentPlan,
    status: 'completed',
    summaryText: summary,
    updatedAt: now,
  });

  const nextWeekStart = addDays(currentPlan.weekStart, 7);
  const existingNext = await store.getWeeklyPlan(nextWeekStart);
  const nextPlan: WeeklyPlan = existingNext ?? {
    weekStart: nextWeekStart,
    topicSlug: nextSlug,
    topicName: nextName,
    status: 'active',
    summaryText: null,
    createdAt: now,
    updatedAt: now,
  };
  await store.upsertWeeklyPlan(nextPlan);

  return { summary, review, nextPlan };
}
