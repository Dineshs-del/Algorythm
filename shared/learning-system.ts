import { addDays, diffDays, getIstDateKey } from './timezone.ts';
import type {
  CoachSettings,
  ConfidenceLevel,
  DailyAssignment,
  ExamModeSettings,
  JavaConfidence,
  LearnerLevel,
  OnboardingProfile,
  PatternMasteryRecord,
  PatternMasteryStatus,
  Problem,
  QuizAnswerResult,
  QuizQuestion,
  RoadmapPhase,
  RoadmapSummary,
  SolvedRecord,
  TopicDefinition,
  TopicMasteryStatus,
  TutorThread,
} from './types.ts';

// ---------------------------------------------------------------------------
// Exam Mode
// ---------------------------------------------------------------------------

export function isExamModeActive(
  settings: Pick<CoachSettings, 'examMode'>,
  dateKey: string = getIstDateKey()
): boolean {
  const exam = settings.examMode;
  if (!exam?.enabled) return false;
  if (!exam.startDate || !exam.endDate) return false;
  const start = exam.startDate <= exam.endDate ? exam.startDate : exam.endDate;
  const end = exam.startDate <= exam.endDate ? exam.endDate : exam.startDate;
  return dateKey >= start && dateKey <= end;
}

export function normalizeExamModeRange(exam?: ExamModeSettings | null): {
  enabled: boolean;
  startDate: string | null;
  endDate: string | null;
  label: string | null;
} {
  if (!exam?.enabled || !exam.startDate || !exam.endDate) {
    return { enabled: false, startDate: exam?.startDate ?? null, endDate: exam?.endDate ?? null, label: exam?.label ?? null };
  }
  const start = exam.startDate <= exam.endDate ? exam.startDate : exam.endDate;
  const end = exam.startDate <= exam.endDate ? exam.endDate : exam.startDate;
  return { enabled: true, startDate: start, endDate: end, label: exam.label ?? null };
}

export function countExamDaysInRange(
  settings: Pick<CoachSettings, 'examMode'>,
  rangeStart: string,
  rangeEnd: string
): number {
  const exam = normalizeExamModeRange(settings.examMode);
  if (!exam.enabled || !exam.startDate || !exam.endDate) return 0;
  if (rangeEnd < rangeStart) return 0;
  const overlapStart = exam.startDate > rangeStart ? exam.startDate : rangeStart;
  const overlapEnd = exam.endDate < rangeEnd ? exam.endDate : rangeEnd;
  if (overlapEnd < overlapStart) return 0;
  return diffDays(overlapEnd, overlapStart) + 1;
}

// ---------------------------------------------------------------------------
// First-Run Onboarding Diagnostic & Level Estimator
// ---------------------------------------------------------------------------

export interface OnboardingDiagnosticQuestion {
  id: string;
  prompt: string;
  options: Array<{ id: string; label: string; score: number }>;
  correctOptionId: string;
  explanation: string;
}

export const ONBOARDING_QUESTIONS: OnboardingDiagnosticQuestion[] = [
  {
    id: 'q1_hash',
    prompt: 'You need to check in O(n) time if any two numbers in an unsorted Java int[] add up to target. Which structure fits best?',
    options: [
      { id: 'a', label: 'Nested for loops checking every pair', score: 0 },
      { id: 'b', label: 'HashMap<Integer, Integer> storing seen values', score: 1 },
      { id: 'c', label: 'Stack<Integer> popping on each index', score: 0 },
      { id: 'd', label: 'PriorityQueue<Integer> min-heap', score: 0 },
    ],
    correctOptionId: 'b',
    explanation: 'A HashMap lets you look up (target - num) in O(1) average time per element.',
  },
  {
    id: 'q2_window',
    prompt: 'When finding the longest substring without repeating characters, what makes sliding window work in O(n)?',
    options: [
      { id: 'a', label: 'Sorting the string alphabetically first', score: 0 },
      { id: 'b', label: 'Only moving the left pointer forward when a duplicate enters', score: 1 },
      { id: 'c', label: 'Rebuilding the HashSet from index 0 after every duplicate', score: 0 },
      { id: 'd', label: 'Splitting the string in half recursively', score: 0 },
    ],
    correctOptionId: 'b',
    explanation: 'Both pointers only advance forward, so each character is added and removed at most once.',
  },
  {
    id: 'q3_complexity',
    prompt: 'What is the worst-case time complexity of binary search on a sorted array of n items?',
    options: [
      { id: 'a', label: 'O(1)', score: 0 },
      { id: 'b', label: 'O(log n)', score: 1 },
      { id: 'c', label: 'O(n)', score: 0 },
      { id: 'd', label: 'O(n log n)', score: 0 },
    ],
    correctOptionId: 'b',
    explanation: 'Halving the search range each step takes at most ceil(log2(n)) comparisons.',
  },
];

const CONFIDENCE_POINTS: Record<ConfidenceLevel, number> = {
  new: 0,
  rusty: 1,
  comfortable: 2,
};

const JAVA_CONFIDENCE_POINTS: Record<JavaConfidence, number> = {
  beginner: 0,
  comfortable: 1.5,
  strong: 3,
};

export interface EstimateLearnerLevelInput {
  javaConfidence: JavaConfidence;
  topicConfidence: Record<string, ConfidenceLevel>;
  quizAnswers: Record<string, string>;
  minutesPerEvening: number;
  solvedRecords: SolvedRecord[];
  problems: Problem[];
  topics: TopicDefinition[];
}

export interface EstimateLearnerLevelResult {
  estimatedLevel: LearnerLevel;
  quizScore: number;
  recommendedDailyTarget: number;
  suggestedTopicOrder: string[];
  rationale: string;
}

export function estimateLearnerLevel(
  input: EstimateLearnerLevelInput
): EstimateLearnerLevelResult {
  const solvedCount = input.solvedRecords.filter((r) => r.status === 'solved').length;
  const problemMap = new Map(input.problems.map((p) => [p.slug, p]));
  let mediumOrHardSolved = 0;
  for (const rec of input.solvedRecords) {
    if (rec.status !== 'solved') continue;
    const p = problemMap.get(rec.slug);
    if (p && (p.difficulty === 'Medium' || p.difficulty === 'Hard')) {
      mediumOrHardSolved++;
    }
  }

  let quizScore = 0;
  for (const q of ONBOARDING_QUESTIONS) {
    if (input.quizAnswers[q.id] === q.correctOptionId) quizScore++;
  }

  const topicVals = Object.values(input.topicConfidence);
  const avgTopicConfidence =
    topicVals.length > 0
      ? topicVals.reduce((acc, c) => acc + (CONFIDENCE_POINTS[c] ?? 0), 0) / topicVals.length
      : 0;

  let points = JAVA_CONFIDENCE_POINTS[input.javaConfidence] ?? 1;
  points += quizScore * 1.25;
  points += avgTopicConfidence * 2;
  if (solvedCount >= 120 || mediumOrHardSolved >= 50) points += 3;
  else if (solvedCount >= 40 || mediumOrHardSolved >= 15) points += 2;
  else if (solvedCount >= 10) points += 1;

  let estimatedLevel: LearnerLevel = 'beginner';
  if (points >= 7.5) estimatedLevel = 'advanced';
  else if (points >= 3.5) estimatedLevel = 'intermediate';

  const mins = Math.max(20, Math.min(240, Math.round(input.minutesPerEvening || 60)));
  const recommendedDailyTarget =
    mins >= 120 ? (estimatedLevel === 'beginner' ? 3 : 3) : mins >= 75 ? 2 : 1;

  // Order topics: keep fundamentals early, nudge 'new'/'rusty' topics earlier inside their tier
  // while keeping 'comfortable' ones slightly later only if already strong.
  const baseTopics = [...input.topics].sort((a, b) => a.sortOrder - b.sortOrder);
  const suggestedTopicOrder = baseTopics
    .map((t, idx) => {
      const conf = input.topicConfidence[t.topicSlug] ?? 'rusty';
      const confBias = conf === 'new' ? -0.4 : conf === 'rusty' ? 0 : 0.6;
      return { slug: t.topicSlug, key: idx + confBias };
    })
    .sort((a, b) => a.key - b.key)
    .map((x) => x.slug);

  const levelLabel =
    estimatedLevel === 'advanced'
      ? 'Advanced'
      : estimatedLevel === 'intermediate'
        ? 'Intermediate'
        : 'Beginner';
  const rationale = `${levelLabel} estimated from ${solvedCount} solved (${mediumOrHardSolved} Med/Hard), ${quizScore}/3 diagnostic check, and your Java/topic comfort.`;

  return {
    estimatedLevel,
    quizScore,
    recommendedDailyTarget,
    suggestedTopicOrder,
    rationale,
  };
}

export function buildOnboardingProfile(
  input: EstimateLearnerLevelInput & {
    placementStart: string;
    placementEnd: string;
    levelOverride?: LearnerLevel | null;
    nowIso?: string;
  }
): { profile: OnboardingProfile; estimate: EstimateLearnerLevelResult } {
  const estimate = estimateLearnerLevel(input);
  const start = input.placementStart <= input.placementEnd ? input.placementStart : input.placementEnd;
  const end = input.placementStart <= input.placementEnd ? input.placementEnd : input.placementStart;
  const profile: OnboardingProfile = {
    javaConfidence: input.javaConfidence,
    topicConfidence: input.topicConfidence,
    minutesPerEvening: Math.max(20, Math.min(240, Math.round(input.minutesPerEvening || 60))),
    placementStart: start,
    placementEnd: end,
    estimatedLevel: estimate.estimatedLevel,
    selectedLevel: input.levelOverride ?? estimate.estimatedLevel,
    quizScore: estimate.quizScore,
    completedAt: input.nowIso ?? new Date().toISOString(),
  };
  return { profile, estimate };
}

// ---------------------------------------------------------------------------
// One-line Pick Reason
// ---------------------------------------------------------------------------

export function buildPickReason(
  assignment: Pick<DailyAssignment, 'source' | 'carryOverFrom' | 'revisionStage' | 'rampForSlug' | 'pickReason'>,
  problem: Problem | undefined,
  opts?: { weekTopicName?: string | null; hardTitle?: string | null }
): string {
  if (assignment.pickReason && assignment.pickReason.trim().length > 0) {
    return assignment.pickReason.trim();
  }
  const pattern = problem?.curatedPattern || problem?.topicTags[0] || opts?.weekTopicName || 'core';
  if (assignment.rampForSlug) {
    const hardBit = opts?.hardTitle ? ` before retrying ${opts.hardTitle}` : ' to build momentum';
    return `Easier ${pattern} warm-up${hardBit}`;
  }
  if (assignment.source === 'revision') {
    const stage = assignment.revisionStage ?? 1;
    const days = stage === 1 ? '3-day' : stage === 2 ? '7-day' : '21-day';
    return `Due ${days} spaced review on ${pattern}`;
  }
  if (assignment.source === 'carry_over') {
    return assignment.carryOverFrom
      ? `Unfinished from ${assignment.carryOverFrom} · ${pattern}`
      : `Carried over to finish ${pattern}`;
  }
  const topicBit = opts?.weekTopicName ? `${opts.weekTopicName}` : 'your active topic';
  const diffBit = problem?.difficulty ? `${problem.difficulty} ` : '';
  return `Next ${diffBit}${pattern} rep for ${topicBit}`;
}

// ---------------------------------------------------------------------------
// Mastery-Based Topic Progression
// ---------------------------------------------------------------------------

const CLEAN_HINT_MAX = 1;
const FOLLOWUP_MIN_DAYS = 7;

function extractCleanSolveDates(
  problems: Problem[],
  solvedRecords: SolvedRecord[],
  tutorThreads: TutorThread[]
): Map<string, Array<{ slug: string; solvedAt: string; dateKey: string; hintsUsed: number }>> {
  const problemMap = new Map(problems.map((p) => [p.slug, p]));
  const threadBySlug = new Map(tutorThreads.map((t) => [t.problemSlug, t]));
  const byKey = new Map<string, Array<{ slug: string; solvedAt: string; dateKey: string; hintsUsed: number }>>();

  for (const rec of solvedRecords) {
    if (rec.status !== 'solved' || !rec.lastAcceptedAt) continue;
    const p = problemMap.get(rec.slug);
    if (!p?.curatedTopic || !p.curatedPattern) continue;

    const thread = threadBySlug.get(rec.slug);
    const hintsUsed = Math.max(thread?.hintStep ?? 0, thread?.hintsUsed ?? 0);
    if (hintsUsed > CLEAN_HINT_MAX) continue;

    const dateKey = getIstDateKey(new Date(rec.lastAcceptedAt));
    const key = `${p.curatedTopic}::${p.curatedPattern}`;
    const arr = byKey.get(key) ?? [];
    arr.push({ slug: rec.slug, solvedAt: rec.lastAcceptedAt, dateKey, hintsUsed });
    byKey.set(key, arr);
  }

  for (const arr of byKey.values()) {
    arr.sort((a, b) => a.solvedAt.localeCompare(b.solvedAt));
  }
  return byKey;
}

export function computeTopicMastery(input: {
  topics: TopicDefinition[];
  problems: Problem[];
  solvedRecords: SolvedRecord[];
  tutorThreads?: TutorThread[];
  masteryRecords?: PatternMasteryRecord[];
  overrides?: string[];
  activeTopicSlug?: string | null;
}): TopicMasteryStatus[] {
  const cleanByPattern = extractCleanSolveDates(
    input.problems,
    input.solvedRecords,
    input.tutorThreads ?? []
  );
  const recordMap = new Map<string, PatternMasteryRecord>();
  for (const rec of input.masteryRecords ?? []) {
    recordMap.set(`${rec.topicSlug}::${rec.pattern}`, rec);
  }
  const overrideSet = new Set(input.overrides ?? []);

  return [...input.topics]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((topic) => {
      const patterns: PatternMasteryStatus[] = topic.patterns.map((pattern) => {
        const key = `${topic.topicSlug}::${pattern}`;
        const persisted = recordMap.get(key);
        const candidates = cleanByPattern.get(key) ?? [];

        let firstSlug: string | null = persisted?.firstCleanSlug ?? null;
        let firstAt: string | null = persisted?.firstCleanSolvedAt ?? null;
        let followupSlug: string | null = persisted?.followupCleanSlug ?? null;
        let followupAt: string | null = persisted?.followupCleanSolvedAt ?? null;

        if (!firstSlug && candidates.length > 0) {
          firstSlug = candidates[0].slug;
          firstAt = candidates[0].solvedAt;
        }
        if (firstAt && !followupSlug) {
          const firstDateKey = getIstDateKey(new Date(firstAt));
          const later = candidates.find(
            (c) => c.slug !== firstSlug && diffDays(c.dateKey, firstDateKey) >= FOLLOWUP_MIN_DAYS
          );
          if (later) {
            followupSlug = later.slug;
            followupAt = later.solvedAt;
          }
        }

        const overridden = Boolean(persisted?.masteredOverride || overrideSet.has(topic.topicSlug));
        const mastered = overridden || Boolean(firstSlug && followupSlug);
        const status: PatternMasteryStatus['status'] = mastered
          ? overridden && !(firstSlug && followupSlug)
            ? 'overridden'
            : 'mastered'
          : firstSlug
            ? 'in_progress'
            : 'not_started';

        return {
          topicSlug: topic.topicSlug,
          pattern,
          firstCleanSlug: firstSlug,
          firstCleanSolvedAt: firstAt,
          followupCleanSlug: followupSlug,
          followupCleanSolvedAt: followupAt,
          mastered,
          overridden,
          status,
        };
      });

      const masteredPatternCount = patterns.filter((p) => p.mastered).length;
      const totalPatterns = patterns.length;
      const topicOverridden = overrideSet.has(topic.topicSlug);
      const isMastered =
        topicOverridden || (totalPatterns > 0 && masteredPatternCount >= totalPatterns);

      return {
        topicSlug: topic.topicSlug,
        name: topic.name,
        masteredPatternCount,
        totalPatterns,
        isMastered,
        overridden: topicOverridden,
        isActive: input.activeTopicSlug === topic.topicSlug,
        patterns,
      };
    });
}

export function getNextUnmasteredTopicSlug(
  topicOrder: string[],
  currentTopicSlug: string | null,
  masteryStatuses: TopicMasteryStatus[]
): string {
  const order = topicOrder.length > 0 ? topicOrder : masteryStatuses.map((t) => t.topicSlug);
  if (order.length === 0) return 'arrays-and-hashing';

  const statusMap = new Map(masteryStatuses.map((t) => [t.topicSlug, t]));

  // Mastery-first rule: keep the current topic if it is not yet mastered/overridden.
  if (currentTopicSlug) {
    const cur = statusMap.get(currentTopicSlug);
    if (cur && !cur.isMastered) {
      return currentTopicSlug;
    }
    const idx = order.indexOf(currentTopicSlug);
    if (idx >= 0) {
      for (let step = 1; step <= order.length; step++) {
        const candidate = order[(idx + step) % order.length];
        if (!statusMap.get(candidate)?.isMastered) {
          return candidate;
        }
      }
      return order[(idx + 1) % order.length];
    }
  }

  for (const slug of order) {
    if (!statusMap.get(slug)?.isMastered) return slug;
  }
  return order[0];
}

export function findEasierRampUpProblem(
  hardProblem: Problem,
  problems: Problem[],
  solvedMap: Map<string, SolvedRecord>,
  excludeSlugs: Set<string>
): Problem | null {
  const rank = (d: Problem['difficulty']) => (d === 'Easy' ? 0 : d === 'Medium' ? 1 : 2);
  const hardRank = rank(hardProblem.difficulty);

  const isEligible = (p: Problem) => {
    if (p.paidOnly || p.slug === hardProblem.slug) return false;
    if (excludeSlugs.has(p.slug)) return false;
    if (solvedMap.get(p.slug)?.status === 'solved') return false;
    return true;
  };

  // 1. Strictly easier unsolved free problem of the exact same curated pattern
  if (hardProblem.curatedPattern) {
    const samePatternEasier = problems
      .filter((p) => p.curatedPattern === hardProblem.curatedPattern && isEligible(p) && rank(p.difficulty) < hardRank)
      .sort((a, b) => rank(a.difficulty) - rank(b.difficulty) || (a.curatedOrder ?? 999) - (b.curatedOrder ?? 999));
    if (samePatternEasier.length > 0) return samePatternEasier[0];
  }

  // 2. Strictly easier unsolved free problem of the same curated topic
  if (hardProblem.curatedTopic) {
    const sameTopicEasier = problems
      .filter((p) => p.curatedTopic === hardProblem.curatedTopic && isEligible(p) && rank(p.difficulty) < hardRank)
      .sort((a, b) => rank(a.difficulty) - rank(b.difficulty) || (a.curatedOrder ?? 999) - (b.curatedOrder ?? 999));
    if (sameTopicEasier.length > 0) return sameTopicEasier[0];
  }

  // 3. Fallback: another Easy problem in the same pattern or topic (if the hard problem was already Easy)
  if (hardProblem.curatedPattern) {
    const samePatternOther = problems
      .filter((p) => p.curatedPattern === hardProblem.curatedPattern && isEligible(p) && rank(p.difficulty) <= hardRank)
      .sort((a, b) => (a.curatedOrder ?? 999) - (b.curatedOrder ?? 999));
    if (samePatternOther.length > 0) return samePatternOther[0];
  }

  return null;
}

// ---------------------------------------------------------------------------
// Placement Roadmap (Foundation -> Core Patterns -> Mixed Practice -> Mock Interviews)
// ---------------------------------------------------------------------------

export function buildRoadmap(input: {
  todayKey: string;
  settings: CoachSettings;
  topics: TopicDefinition[];
  problems: Problem[];
  solvedRecords: SolvedRecord[];
  masteryStatuses: TopicMasteryStatus[];
}): RoadmapSummary {
  const defaultStart = addDays(input.todayKey, 240);
  const defaultEnd = addDays(input.todayKey, 420);
  const placementStart = input.settings.onboardingProfile?.placementStart || defaultStart;
  const placementEnd = input.settings.onboardingProfile?.placementEnd || defaultEnd;

  const targetDate = placementStart > input.todayKey ? placementStart : addDays(input.todayKey, 90);
  const totalCalendarDays = Math.max(28, diffDays(targetDate, input.todayKey));
  const examDaysPaused = countExamDaysInRange(input.settings, input.todayKey, targetDate);
  const availableDays = Math.max(21, totalCalendarDays - examDaysPaused);

  // Target milestone: master all core topics (usually 12 topics × ~2 clean reps per pattern)
  const masteredTopics = input.masteryStatuses.filter((t) => t.isMastered).length;
  const totalTopics = Math.max(1, input.masteryStatuses.length || input.topics.length);
  const remainingTopics = Math.max(0, totalTopics - masteredTopics);

  const solvedCount = input.solvedRecords.filter((r) => r.status === 'solved').length;
  const foundationGoal = 25;
  const mixedGoal = 120;
  const mockGoal = 170;

  // Estimate remaining problems needed across the 4 phases
  const totalPatternsRemaining = input.masteryStatuses.reduce(
    (sum, t) => sum + t.patterns.filter((p) => !p.mastered).length,
    0
  );
  const patternsDonePct = (() => {
    const totalP = input.masteryStatuses.reduce((s, t) => s + t.totalPatterns, 0);
    const doneP = input.masteryStatuses.reduce((s, t) => s + t.masteredPatternCount, 0);
    return totalP > 0 ? Math.round((doneP / totalP) * 100) : 0;
  })();

  const foundationPct = Math.min(100, Math.round((solvedCount / foundationGoal) * 100));
  const mixedPct =
    solvedCount <= 40
      ? 0
      : Math.min(100, Math.round(((solvedCount - 40) / Math.max(1, mixedGoal - 40)) * 100));
  const mockPct =
    solvedCount <= mixedGoal
      ? 0
      : Math.min(100, Math.round(((solvedCount - mixedGoal) / Math.max(1, mockGoal - mixedGoal)) * 100));

  let currentPhaseId: RoadmapPhase['id'] = 'foundation';
  if (foundationPct >= 100 && patternsDonePct < 100) currentPhaseId = 'patterns';
  else if (patternsDonePct >= 100 && mixedPct < 100) currentPhaseId = 'mixed';
  else if (patternsDonePct >= 100 && mixedPct >= 100) currentPhaseId = 'mock_interviews';

  // Phase weights (sum = 1.0)
  const weights: Array<[RoadmapPhase['id'], string, string, number, number]> = [
    ['foundation', 'Foundation', 'Java collections, loops, complexity & Easy fluency', 0.16, foundationPct],
    ['patterns', 'Core Patterns', 'Master each pattern: 1 clean solve + 1 follow-up 7 days later', 0.44, patternsDonePct],
    ['mixed', 'Mixed Practice', 'Timed random Mediums without knowing the topic tag first', 0.25, mixedPct],
    ['mock_interviews', 'Mock Interviews', 'Full 45-min Java dry-runs, edge cases & complexity defense', 0.15, mockPct],
  ];

  const remainingProblemsToTarget = Math.max(
    0,
    totalPatternsRemaining * 2 + Math.max(0, mockGoal - Math.max(solvedCount, totalPatternsRemaining))
  );
  const currentDailyTarget = Math.max(1, input.settings.dailyTarget || 2);
  const daysNeededAtCurrentPace = Math.ceil(remainingProblemsToTarget / currentDailyTarget);
  const recalculated = daysNeededAtCurrentPace > availableDays;

  let paceStatus: RoadmapSummary['paceStatus'] = 'on_track';
  let recommendedDailyTarget = currentDailyTarget;
  if (recalculated) {
    paceStatus = 'behind';
    recommendedDailyTarget = Math.min(6, Math.max(currentDailyTarget, Math.ceil(remainingProblemsToTarget / availableDays)));
  } else if (daysNeededAtCurrentPace < availableDays * 0.75) {
    paceStatus = 'ahead';
  }

  // Allocate calendar dates cleanly across the 4 phases (recalculates smoothly if behind)
  let cursor = input.todayKey;
  const phaseEndTarget = recalculated ? addDays(input.todayKey, availableDays) : targetDate;
  const totalSpan = Math.max(28, diffDays(phaseEndTarget, input.todayKey));
  const phases: RoadmapPhase[] = [];

  weights.forEach(([id, title, description, weight, progressPct], idx) => {
    const share = idx === weights.length - 1
      ? Math.max(7, diffDays(phaseEndTarget, cursor))
      : Math.max(7, Math.round(totalSpan * weight));
    const endDate = idx === weights.length - 1 ? phaseEndTarget : addDays(cursor, share);
    const status: RoadmapPhase['status'] =
      progressPct >= 100
        ? 'done'
        : id === currentPhaseId
          ? 'current'
          : 'upcoming';

    let milestone = '';
    if (id === 'foundation') milestone = `${Math.min(solvedCount, foundationGoal)}/${foundationGoal} foundational solves`;
    else if (id === 'patterns') milestone = `${masteredTopics}/${totalTopics} topics mastered`;
    else if (id === 'mixed') milestone = `${Math.min(solvedCount, mixedGoal)}/${mixedGoal} mixed solves`;
    else milestone = `${Math.min(solvedCount, mockGoal)}/${mockGoal} mock-ready reps`;

    phases.push({
      id,
      title,
      description,
      startDate: cursor,
      endDate,
      status,
      progressPct,
      milestone,
    });
    cursor = addDays(endDate, 1);
  });

  const daysRemaining = Math.max(0, diffDays(targetDate, input.todayKey));
  const summaryNote =
    paceStatus === 'behind'
      ? `Behind pace by ~${daysNeededAtCurrentPace - availableDays} days (${remainingTopics} topic(s) left). Bump daily target to ${recommendedDailyTarget}/day or trim optional reviews to stay on track.`
      : paceStatus === 'ahead'
        ? `Ahead of pace for ${placementStart} – ${placementEnd}. Keep focusing on clean solves with at most 1 hint.`
        : `On track for your ${placementStart} – ${placementEnd} placement window (${examDaysPaused > 0 ? `${examDaysPaused} exam day(s) paused` : 'no exam pause days'}).`;

  return {
    placementStart,
    placementEnd,
    daysRemaining,
    availableDays,
    examDaysPaused,
    paceStatus,
    currentPhaseId,
    recalculated,
    recommendedDailyTarget,
    summaryNote,
    phases,
  };
}

// ---------------------------------------------------------------------------
// Pattern Quiz ("Quiz me" — 5 questions, zero AI model)
// ---------------------------------------------------------------------------

interface QuizBankEntry {
  id: string;
  clue: string;
  correctPattern: string;
  distractors: string[];
  explanation: string;
}

export const QUIZ_BANK: QuizBankEntry[] = [
  {
    id: 'qz_01',
    clue: 'Given an array of integers and a target sum, return the indices of two entries that add up to the target in one pass.',
    correctPattern: 'Hash Map',
    distractors: ['Two Pointers', 'Binary Search', 'Backtracking'],
    explanation: 'Store each value and its index in a HashMap so you can check if (target - num) was already seen in O(1).',
  },
  {
    id: 'qz_02',
    clue: 'Given a sorted array of distinct numbers, find the length of the longest run of elements matching a condition without allocating extra space.',
    correctPattern: 'Two Pointers',
    distractors: ['Heap / Priority Queue', 'Dynamic Programming', 'Stack'],
    explanation: 'Because the array is already sorted, two moving indices can compare and scan in O(1) extra space.',
  },
  {
    id: 'qz_03',
    clue: 'Find the shortest contiguous subarray whose sum is at least K, where all elements in the array are positive.',
    correctPattern: 'Sliding Window',
    distractors: ['Trie / Prefix', 'Backtracking', 'Topological Sort'],
    explanation: 'Positive values make the sum monotonic: expand the right end to grow the sum, shrink the left end while >= K.',
  },
  {
    id: 'qz_04',
    clue: 'Check whether a string containing brackets opened and closed in nested order is properly balanced.',
    correctPattern: 'Stack',
    distractors: ['Sliding Window', 'Binary Search', 'Union Find'],
    explanation: 'The most recently opened bracket must close first (LIFO), which is exactly what a Stack enforces.',
  },
  {
    id: 'qz_05',
    clue: 'You are given a monotonic feasibility check: if speed X finishes the job in time, any speed > X also finishes. Find the minimum valid speed.',
    correctPattern: 'Binary Search on Answer',
    distractors: ['Greedy Intervals', 'Hash Map', 'BFS'],
    explanation: 'Search directly over the answer range [1..maxSpeed] and halve the interval whenever the feasibility check passes.',
  },
  {
    id: 'qz_06',
    clue: 'Detect whether a chain of node references loops back on itself using only constant extra memory.',
    correctPattern: 'Fast & Slow Pointers',
    distractors: ['Hash Set', 'Monotonic Stack', '1D Dynamic Programming'],
    explanation: 'A fast runner advancing 2 steps and a slow runner advancing 1 step must eventually meet inside any cycle.',
  },
  {
    id: 'qz_07',
    clue: 'Return the K largest elements from a continuous stream of incoming scores without fully sorting every time a new score arrives.',
    correctPattern: 'Heap / Priority Queue',
    distractors: ['Two Pointers', 'DFS Recursion', 'Sliding Window'],
    explanation: 'Maintain a min-heap of size K so the smallest of the top K sits at the root for O(log K) updates.',
  },
  {
    id: 'qz_08',
    clue: 'Generate all valid permutations of a small set of distinct digits while undoing each choice before trying the next branch.',
    correctPattern: 'Backtracking',
    distractors: ['Binary Search', 'Sliding Window', 'Prefix Sum'],
    explanation: 'Explore choices recursively, track used elements, and undo the last choice on return to enumerate all paths.',
  },
  {
    id: 'qz_09',
    clue: 'Find the minimum number of steps to reach the target state in an unweighted grid where each move costs exactly 1.',
    correctPattern: 'BFS (Breadth-First Search)',
    distractors: ['DFS (Depth-First Search)', 'Two Pointers', 'Monotonic Stack'],
    explanation: 'Level-by-level expansion via a queue guarantees the very first time you reach the target is the shortest path.',
  },
  {
    id: 'qz_10',
    clue: 'Given course prerequisite pairs, produce a valid study order or detect that a circular dependency makes it impossible.',
    correctPattern: 'Topological Sort',
    distractors: ['Sliding Window', 'Fast & Slow Pointers', 'Binary Search'],
    explanation: 'Track in-degrees in a directed graph (Kahn’s algorithm) and peel off nodes with zero remaining prerequisites.',
  },
  {
    id: 'qz_11',
    clue: 'You can climb 1 or 2 steps at a time. Count how many distinct ways exist to reach step N without recomputing overlapping subproblems.',
    correctPattern: 'Dynamic Programming',
    distractors: ['Heap / Priority Queue', 'Two Pointers', 'Union Find'],
    explanation: 'ways(n) = ways(n-1) + ways(n-2) has optimal substructure and overlapping subproblems suited for DP.',
  },
  {
    id: 'qz_12',
    clue: 'For each day’s temperature reading, report how many days until a strictly warmer temperature appears.',
    correctPattern: 'Monotonic Stack',
    distractors: ['Binary Search', 'Fast & Slow Pointers', 'BFS (Breadth-First Search)'],
    explanation: 'Keep indices with decreasing temperatures on a stack and pop whenever a warmer day resolves them in O(n) total.',
  },
  {
    id: 'qz_13',
    clue: 'Group strings that share the exact same character counts into separate buckets.',
    correctPattern: 'Hash Map',
    distractors: ['Linked List', 'Topological Sort', 'Backtracking'],
    explanation: 'Use a canonical signature (sorted chars or 26-count key) as the HashMap key to cluster matching words.',
  },
  {
    id: 'qz_14',
    clue: 'Print a binary tree’s node values row by row from top to bottom, left to right.',
    correctPattern: 'BFS (Breadth-First Search)',
    distractors: ['Monotonic Stack', 'Binary Search on Answer', 'Dynamic Programming'],
    explanation: 'A queue processes each tree level completely before moving to the children on the next depth.',
  },
  {
    id: 'qz_15',
    clue: 'Answer thousands of repeated range-sum queries [L..R] on an unchanging array in O(1) per query.',
    correctPattern: 'Prefix Sum',
    distractors: ['Backtracking', 'Heap / Priority Queue', 'Fast & Slow Pointers'],
    explanation: 'Precompute running totals once so every range sum is simply prefix[R+1] - prefix[L].',
  },
];

function seededShuffle<T>(items: T[], seedStr: string): T[] {
  const arr = [...items];
  let seed = 0;
  for (let i = 0; i < seedStr.length; i++) {
    seed = (seed * 31 + seedStr.charCodeAt(i)) >>> 0;
  }
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(nextRand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function generatePatternQuiz(
  seed: string = String(Date.now()),
  count = 5
): QuizQuestion[] {
  const safeCount = Math.max(1, Math.min(QUIZ_BANK.length, Math.floor(count)));
  const selected = seededShuffle(QUIZ_BANK, `pick:${seed}`).slice(0, safeCount);
  return selected.map((entry) => {
    const options = seededShuffle(
      [entry.correctPattern, ...entry.distractors.slice(0, 3)],
      `opts:${seed}:${entry.id}`
    );
    return {
      id: entry.id,
      clue: entry.clue,
      options,
      correctPattern: entry.correctPattern,
      explanation: entry.explanation,
    };
  });
}

export function gradePatternQuiz(
  questions: QuizQuestion[],
  answers: Record<string, string>
): { score: number; total: number; results: QuizAnswerResult[] } {
  const results: QuizAnswerResult[] = questions.map((q) => {
    const selected = answers[q.id] ?? '';
    const isCorrect = selected === q.correctPattern;
    return {
      questionId: q.id,
      clue: q.clue,
      options: q.options,
      selectedPattern: selected,
      correctPattern: q.correctPattern,
      isCorrect,
      explanation: q.explanation,
    };
  });
  const score = results.filter((r) => r.isCorrect).length;
  return { score, total: questions.length, results };
}
