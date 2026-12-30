import { isExamModeActive } from './learning-system.ts';
import { addDays, diffDays, getIstDateKey, getIstMinutesOfDay, getWeekStartIst, parseHHMM } from './timezone.ts';
import type {
  AvatarMood,
  ChatMessage,
  CoachSettings,
  DailyAssignment,
  DailyCheckIn,
  IdleStatus,
  IdleTier,
  LearnerNote,
  Problem,
  RevisionItem,
  SolvedRecord,
  SyncLogEntry,
  WeeklyReview,
} from './types.ts';

export const ALGORYTHM_NAME = 'Algorythm';
export const ALGORYTHM_PROACTIVE_DAILY_CAP = 4;
export const SYNC_STALE_HOURS = 24;

// Quiet hours: 22:00 IST to 07:30 IST (proactive nudges stay silent)
const QUIET_START_MINUTES = 22 * 60;
const QUIET_END_MINUTES = 7 * 60 + 30;
const IST_OFFSET_MS = 330 * 60 * 1000;

export function getIstDayStartIso(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) - IST_OFFSET_MS).toISOString();
}

export function isQuietHoursIst(
  now: Date = new Date(),
  quiet?: { quietStartTime?: string | null; quietEndTime?: string | null }
): boolean {
  const mins = getIstMinutesOfDay(now);
  const start = (quiet?.quietStartTime ? parseHHMM(quiet.quietStartTime) : null) ?? QUIET_START_MINUTES;
  const end = (quiet?.quietEndTime ? parseHHMM(quiet.quietEndTime) : null) ?? QUIET_END_MINUTES;
  if (start === end) return false;
  if (start > end) {
    // Overnight window, e.g. 22:00 -> 07:30
    return mins >= start || mins < end;
  }
  return mins >= start && mins < end;
}

export function isProactiveNotificationKey(key: string): boolean {
  return (
    key.startsWith('morning:') ||
    key.startsWith('evening_plan:') ||
    key.startsWith('evening:') ||
    key.startsWith('monday_summary:') ||
    key.startsWith('sunday_summary:') ||
    key.startsWith('solved:') ||
    key.startsWith('stuck_hint:')
  );
}

export function countProactiveKeysForDay(keys: string[], dateKey: string): number {
  let count = 0;
  for (const key of keys) {
    if (isProactiveNotificationKey(key) && key.includes(dateKey)) {
      count++;
    }
  }
  return count;
}

export function canSendProactiveUpdate(
  recentKeys: string[],
  dedupeKey: string,
  dateKey: string,
  cap: number = ALGORYTHM_PROACTIVE_DAILY_CAP
): boolean {
  if (recentKeys.includes(dedupeKey)) return false;
  return countProactiveKeysForDay(recentKeys, dateKey) < cap;
}

/**
 * Blocks storing obvious secrets (API keys, cookies, tokens, passwords, private keys)
 * inside learner notes or daily check-in logs.
 */
export function containsLikelySecret(text: string): boolean {
  const s = text.trim();
  if (!s) return false;
  const patterns: RegExp[] = [
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i,
    /\bsk-[A-Za-z0-9_-]{16,}\b/,
    /\bAIza[0-9A-Za-z_-]{20,}\b/,
    /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
    /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/,
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\b/,
    /\b(?:LEETCODE_SESSION|GEMINI_API_KEY|AI_API_KEY|VAPID_PRIVATE_KEY|MCP_TOKEN|csrftoken)\s*[:=]\s*\S{6,}/i,
    /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/i,
    /\b(?:password|passphrase|api[_-]?key|access[_-]?token|auth[_-]?token|secret|cookie)\s*[:=]\s*['"]?[^\s'"]{6,}/i,
  ];
  return patterns.some((re) => re.test(s));
}

export function evaluateSyncHealth(input: {
  settings: Pick<CoachSettings, 'authWarning' | 'lastSuccessfulSyncAt'> & {
    leetcodeUsername?: string | null;
  };
  latestSync?: SyncLogEntry | null;
  now?: Date;
  leetcodeConfigured?: boolean;
  staleHours?: number;
}): { stale: boolean; reason: string | null } {
  const now = input.now ?? new Date();
  const staleMs = (input.staleHours ?? SYNC_STALE_HOURS) * 60 * 60 * 1000;
  const hasUsername = Boolean(input.settings.leetcodeUsername?.trim());

  if (input.leetcodeConfigured === false && !hasUsername) {
    return { stale: true, reason: 'LeetCode sync is not configured.' };
  }
  // An expired cookie only blocks full import — when a public username is saved and
  // regular sync has succeeded recently, do NOT pause idle tracking or mark sync stale.
  if (input.settings.authWarning && !hasUsername) {
    return { stale: true, reason: input.settings.authWarning };
  }
  if (
    input.latestSync &&
    (input.latestSync.status === 'auth_error' || input.latestSync.status === 'error')
  ) {
    return {
      stale: true,
      reason: input.latestSync.errorMessage || 'Latest LeetCode sync failed.',
    };
  }
  if (!input.settings.lastSuccessfulSyncAt) {
    return { stale: true, reason: 'No successful LeetCode sync recorded yet.' };
  }
  const lastMs = Date.parse(input.settings.lastSuccessfulSyncAt);
  if (!Number.isFinite(lastMs) || now.getTime() - lastMs > staleMs) {
    return { stale: true, reason: 'LeetCode sync has not succeeded recently.' };
  }
  return { stale: false, reason: null };
}

function pickTargetProblem(pendingAssignments: DailyAssignment[]): {
  title: string | null;
  slug: string | null;
} {
  const pending = pendingAssignments.filter((a) => a.status === 'pending');
  if (pending.length === 0) return { title: null, slug: null };
  const easy = pending.find((a) => a.problem?.difficulty === 'Easy');
  const pick = easy ?? pending[0];
  return {
    title: pick.problem?.title ?? pick.slug,
    slug: pick.slug,
  };
}

export interface ComputeIdleInput {
  todayKey: string;
  now?: Date;
  acceptedTimestamps: string[];
  checkIns: DailyCheckIn[];
  settings: Pick<CoachSettings, 'authWarning' | 'lastSuccessfulSyncAt'> & {
    leetcodeUsername?: string | null;
    examMode?: CoachSettings['examMode'];
  };
  latestSync?: SyncLogEntry | null;
  leetcodeConfigured?: boolean;
  pendingAssignments?: DailyAssignment[];
  weekTopicName?: string | null;
  earliestHistoryDate?: string | null;
  maxLookbackDays?: number;
}

/**
 * Counts consecutive IST days with no accepted solve and no work check-in.
 * - One "Skip day" per IST week (Monday–Sunday) does not count as idle.
 * - When LeetCode sync is failing or stale, days after the last successful sync
 *   are not counted and tier is capped at 'normal' so the user is never accused.
 */
export function computeIdleStatus(input: ComputeIdleInput): IdleStatus {
  const now = input.now ?? new Date();
  const maxLookback = input.maxLookbackDays ?? 60;
  const syncHealth = evaluateSyncHealth({
    settings: input.settings,
    latestSync: input.latestSync,
    now,
    leetcodeConfigured: input.leetcodeConfigured,
  });

  const activeDates = new Set<string>();
  for (const ts of input.acceptedTimestamps) {
    const ms = Date.parse(ts);
    if (Number.isFinite(ms)) {
      activeDates.add(getIstDateKey(new Date(ms)));
    }
  }

  const skipDates = new Set<string>();
  for (const ci of input.checkIns) {
    if (ci.kind === 'work') activeDates.add(ci.dateKey);
    else if (ci.kind === 'skip') skipDates.add(ci.dateKey);
  }

  const currentWeek = getWeekStartIst(input.todayKey);
  const skipDayUsedThisWeek = Array.from(skipDates).some(
    (d) => getWeekStartIst(d) === currentWeek
  );

  const pending = (input.pendingAssignments ?? []).filter((a) => a.status === 'pending');
  const target = pickTargetProblem(pending);
  const examModePaused = isExamModeActive({ examMode: input.settings.examMode }, input.todayKey);

  if (examModePaused) {
    const sortedActive = Array.from(activeDates).sort().reverse();
    return {
      idleDays: 0,
      tier: 'normal',
      syncStale: syncHealth.stale,
      syncWarningReason: syncHealth.reason,
      uncountedDays: 0,
      lastActiveDate: sortedActive[0] ?? null,
      skipDayUsedThisWeek,
      skipDaysExcused: [],
      examModePaused: true,
      targetProblemTitle: target.title,
      targetProblemSlug: target.slug,
      weekTopicName: input.weekTopicName ?? null,
      pendingCount: pending.length,
    };
  }

  let endDate = input.todayKey;
  let uncountedDays = 0;

  if (syncHealth.stale) {
    if (!input.settings.lastSuccessfulSyncAt) {
      const sortedActive = Array.from(activeDates).sort().reverse();
      return {
        idleDays: 0,
        tier: 'normal',
        syncStale: true,
        syncWarningReason: syncHealth.reason,
        uncountedDays: 0,
        lastActiveDate: sortedActive[0] ?? null,
        skipDayUsedThisWeek,
        skipDaysExcused: [],
        targetProblemTitle: target.title,
        targetProblemSlug: target.slug,
        weekTopicName: input.weekTopicName ?? null,
        pendingCount: pending.length,
      };
    }
    const lastSyncDate = getIstDateKey(new Date(input.settings.lastSuccessfulSyncAt));
    if (lastSyncDate < input.todayKey) {
      endDate = lastSyncDate;
      uncountedDays = Math.max(0, diffDays(input.todayKey, lastSyncDate));
    }
  }

  const anchorCandidates: string[] = [
    ...Array.from(activeDates),
    ...Array.from(skipDates),
  ];
  if (input.earliestHistoryDate) anchorCandidates.push(input.earliestHistoryDate);

  if (anchorCandidates.length === 0) {
    return {
      idleDays: 0,
      tier: 'normal',
      syncStale: syncHealth.stale,
      syncWarningReason: syncHealth.reason,
      uncountedDays,
      lastActiveDate: null,
      skipDayUsedThisWeek,
      skipDaysExcused: [],
      targetProblemTitle: target.title,
      targetProblemSlug: target.slug,
      weekTopicName: input.weekTopicName ?? null,
      pendingCount: pending.length,
    };
  }

  anchorCandidates.sort();
  const minLookback = addDays(endDate, -(maxLookback - 1));
  const anchorDate = anchorCandidates[0] > minLookback ? anchorCandidates[0] : minLookback;

  let idleDays = 0;
  let lastActiveDate: string | null = null;
  const usedSkipWeeks = new Set<string>();
  const skipDaysExcused: string[] = [];

  let cursor = endDate;
  for (let steps = 0; steps < maxLookback && cursor >= anchorDate; steps++) {
    if (activeDates.has(cursor)) {
      lastActiveDate = cursor;
      break;
    }
    if (skipDates.has(cursor)) {
      const week = getWeekStartIst(cursor);
      if (!usedSkipWeeks.has(week)) {
        usedSkipWeeks.add(week);
        skipDaysExcused.push(cursor);
        cursor = addDays(cursor, -1);
        continue;
      }
    }
    if (isExamModeActive({ examMode: input.settings.examMode }, cursor)) {
      cursor = addDays(cursor, -1);
      continue;
    }
    idleDays++;
    cursor = addDays(cursor, -1);
  }

  if (!lastActiveDate && activeDates.size > 0) {
    const earlier = Array.from(activeDates)
      .filter((d) => d <= endDate)
      .sort()
      .reverse();
    lastActiveDate = earlier[0] ?? null;
  }

  let tier: IdleTier = 'normal';
  if (!syncHealth.stale) {
    if (idleDays >= 7) tier = 'blunt';
    else if (idleDays >= 4) tier = 'firm';
    else if (idleDays >= 2) tier = 'gentle';
  }

  return {
    idleDays,
    tier,
    syncStale: syncHealth.stale,
    syncWarningReason: syncHealth.reason,
    uncountedDays,
    lastActiveDate,
    skipDayUsedThisWeek,
    skipDaysExcused,
    targetProblemTitle: target.title,
    targetProblemSlug: target.slug,
    weekTopicName: input.weekTopicName ?? null,
    pendingCount: pending.length,
  };
}

function capitalizeNumber(n: number): string {
  const words: Record<number, string> = {
    1: 'One',
    2: 'Two',
    3: 'Three',
    4: 'Four',
    5: 'Five',
    6: 'Six',
    7: 'Seven',
  };
  return words[n] ?? String(n);
}

/**
 * Decides whether to ask for approach + time complexity after a solve.
 * Happens at most once per IST day; prefers Medium/Hard or retried problems,
 * and roughly half of clean Easy solves.
 */
export function shouldAskSolveExplanation(
  recentKeys: string[],
  todayKey: string,
  slug: string,
  opts?: { difficulty?: string; failedAttempts?: number }
): boolean {
  const alreadyAskedToday = recentKeys.some(
    (k) => k.startsWith(`solved:${todayKey}:`) && k.endsWith(':explain')
  );
  if (alreadyAskedToday) return false;
  if (opts?.difficulty === 'Medium' || opts?.difficulty === 'Hard') return true;
  if ((opts?.failedAttempts ?? 0) >= 1) return true;
  let hash = 0;
  const seed = `${todayKey}:${slug}`;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return hash % 2 === 0;
}

export interface PatternStruggleEntry {
  pattern: string;
  score: number;
  failedAttempts: number;
  pendingRevisions: number;
  sampleSlugs: string[];
}

export interface PatternStruggleSummary {
  topPatterns: PatternStruggleEntry[];
  summaryText: string;
}

/**
 * Computes which DSA patterns the user currently struggles with, derived purely
 * from failed submissions and active spaced-repetition items.
 */
export function buildPatternStruggleSummary(
  problems: Problem[],
  solvedRecords: SolvedRecord[],
  revisions: RevisionItem[]
): PatternStruggleSummary {
  const problemBySlug = new Map(problems.map((p) => [p.slug, p]));
  const buckets = new Map<string, PatternStruggleEntry>();

  const getLabel = (slug: string): string => {
    const p = problemBySlug.get(slug);
    if (!p) return 'General';
    return p.curatedPattern || p.topicTags[0] || p.curatedTopic || 'General';
  };

  const ensureBucket = (pattern: string): PatternStruggleEntry => {
    let entry = buckets.get(pattern);
    if (!entry) {
      entry = { pattern, score: 0, failedAttempts: 0, pendingRevisions: 0, sampleSlugs: [] };
      buckets.set(pattern, entry);
    }
    return entry;
  };

  for (const rec of solvedRecords) {
    if (rec.failedAttempts <= 0) continue;
    const label = getLabel(rec.slug);
    const entry = ensureBucket(label);
    entry.failedAttempts += rec.failedAttempts;
    entry.score += rec.status === 'solved' ? rec.failedAttempts : rec.failedAttempts * 2;
    if (entry.sampleSlugs.length < 3 && !entry.sampleSlugs.includes(rec.slug)) {
      entry.sampleSlugs.push(rec.slug);
    }
  }

  for (const rev of revisions) {
    if (rev.status !== 'pending' && rev.status !== 'assigned') continue;
    const label = getLabel(rev.slug);
    const entry = ensureBucket(label);
    entry.pendingRevisions += 1;
    entry.score += 2;
    if (entry.sampleSlugs.length < 3 && !entry.sampleSlugs.includes(rev.slug)) {
      entry.sampleSlugs.push(rev.slug);
    }
  }

  const topPatterns = Array.from(buckets.values())
    .sort((a, b) => b.score - a.score || b.failedAttempts - a.failedAttempts)
    .slice(0, 5);

  if (topPatterns.length === 0) {
    return { topPatterns: [], summaryText: '' };
  }

  const lines = topPatterns.map((entry) => {
    const parts: string[] = [];
    if (entry.failedAttempts > 0) parts.push(`${entry.failedAttempts} failed tries`);
    if (entry.pendingRevisions > 0) parts.push(`${entry.pendingRevisions} active revision(s)`);
    return `- ${entry.pattern}: ${parts.join(', ')}`;
  });

  return {
    topPatterns,
    summaryText: `Patterns worth extra patience (based on recent retries and revisions):\n${lines.join('\n')}`,
  };
}

export function formatLearnerNotesForPrompt(notes: LearnerNote[]): string {
  if (notes.length === 0) return '';
  const labels: Record<LearnerNote['category'], string> = {
    goal: 'Goal',
    weak_spot: 'Weak spot',
    stuck_reason: 'Stuck reason',
    general: 'Note',
  };
  const lines = notes.slice(0, 15).map((n) => {
    const topicBit = n.topic ? ` [${n.topic}]` : '';
    return `- ${labels[n.category]}${topicBit}: ${n.content}`;
  });
  return `Saved learner notes (use these naturally when tutoring):\n${lines.join('\n')}`;
}

export function formatIdleStatusForPrompt(idle: IdleStatus): string {
  if (idle.examModePaused) {
    return 'Exam mode is active right now: daily plans, idle warnings, and streak loss are paused. Be supportive and do not pressure them to solve problems.';
  }
  if (idle.syncStale) {
    return `Idle tracking paused: LeetCode sync is stale or failing (${idle.syncWarningReason ?? 'unknown reason'}). Do NOT accuse the user of skipping days or being lazy; stay neutral and mention sync needs a check if relevant.`;
  }
  const target = idle.targetProblemTitle || "today's first pending problem";
  const topic = idle.weekTopicName || 'this week';
  if (idle.tier === 'blunt') {
    return `Idle status: ${idle.idleDays} consecutive IST days with no accepted solve or work check-in (tier: BLUNT). Say plainly that they are being lazy and what it is costing their ${topic} plan (${idle.pendingCount} pending problem(s)). No insults or personal shaming. Point directly to ${target}.`;
  }
  if (idle.tier === 'firm') {
    return `Idle status: ${idle.idleDays} consecutive IST days with no accepted solve or work check-in (tier: FIRM). Be firm and direct: name ${idle.idleDays} days and point to ${target} to do now.`;
  }
  if (idle.tier === 'gentle') {
    return `Idle status: ${idle.idleDays} consecutive IST days quiet (tier: GENTLE). Keep it gentle—something like "${capitalizeNumber(idle.idleDays)} quiet days. One easy problem today?"`;
  }
  const skipNote = idle.skipDayUsedThisWeek ? ' (weekly skip day already used)' : ' (1 skip day still available this week)';
  return `Idle status: ${idle.idleDays} quiet day(s) (tier: NORMAL)${skipNote}. Stay cheerful and encouraging.`;
}

export interface WeeklyReviewInput {
  weekStart: string;
  topicName: string;
  nextTopicName: string;
  weekAssignments: DailyAssignment[];
  prevWeekAssignments?: DailyAssignment[];
  revisions?: RevisionItem[];
  checkIns?: DailyCheckIn[];
  problemsBySlug?: Map<string, Problem>;
  idleStatus?: IdleStatus;
}

/**
 * Deterministic weekly review grounded strictly in real database records:
 * - What improved
 * - What was avoided
 * - One focus for next week
 */
export function buildWeeklyReview(input: WeeklyReviewInput): WeeklyReview {
  const weekEnd = addDays(input.weekStart, 6);
  const solved = input.weekAssignments.filter((a) => a.status === 'solved');
  const skipped = input.weekAssignments.filter((a) => a.status === 'skipped');
  const pending = input.weekAssignments.filter((a) => a.status === 'pending');
  const activeCount = input.weekAssignments.filter((a) => a.status !== 'skipped').length;
  const prevSolved = (input.prevWeekAssignments ?? []).filter((a) => a.status === 'solved');

  const workCheckIns = (input.checkIns ?? []).filter(
    (c) => c.kind === 'work' && c.dateKey >= input.weekStart && c.dateKey <= weekEnd
  );
  const skipCheckIns = (input.checkIns ?? []).filter(
    (c) => c.kind === 'skip' && c.dateKey >= input.weekStart && c.dateKey <= weekEnd
  );

  const revisionsCompleted = (input.revisions ?? []).filter((r) => {
    if (r.status !== 'completed' || !r.completedAt) return false;
    const d = getIstDateKey(new Date(r.completedAt));
    return d >= input.weekStart && d <= weekEnd;
  });
  const overdueRevisions = (input.revisions ?? []).filter(
    (r) => (r.status === 'pending' || r.status === 'assigned') && r.dueDate <= weekEnd
  );

  const nameOf = (slug: string) => input.problemsBySlug?.get(slug)?.title ?? slug;
  const carriedOver = input.weekAssignments.filter(
    (a) => a.source === 'carry_over' || a.status === 'pending'
  );
  const uniqueCarriedNames = Array.from(
    new Map(carriedOver.map((a) => [a.slug, nameOf(a.slug)])).values()
  );

  const topicsSet = new Set<string>();
  for (const a of solved) {
    const prob = input.problemsBySlug?.get(a.slug);
    if (prob?.curatedTopic) {
      topicsSet.add(prob.curatedTopic);
    } else if (prob?.topicTags && prob.topicTags.length > 0) {
      topicsSet.add(prob.topicTags[0]);
    }
  }
  if (topicsSet.size === 0 && input.topicName) {
    topicsSet.add(input.topicName);
  }
  const topicsCovered = Array.from(topicsSet).slice(0, 5);
  const prevActiveCount = (input.prevWeekAssignments ?? []).filter((a) => a.status !== 'skipped').length;

  const deltaLabel =
    input.prevWeekAssignments !== undefined
      ? solved.length > prevSolved.length
        ? `up from ${prevSolved.length}`
        : solved.length < prevSolved.length
          ? `down from ${prevSolved.length}`
          : `same as ${prevSolved.length}`
      : 'first tracked week';

  // --- What improved ---
  const improved: string[] = [];
  if (solved.length > 0) {
    improved.push(`Solved ${solved.length}/${activeCount} assigned problems in ${input.topicName} (${deltaLabel} the week before).`);
  }
  if (revisionsCompleted.length > 0) {
    improved.push(`Cleared ${revisionsCompleted.length} revision(s).`);
  }
  if (workCheckIns.length > 0) {
    improved.push(`Logged ${workCheckIns.length} study check-in day(s).`);
  }
  if (improved.length === 0) {
    improved.push('No solved problems or work check-ins logged this week yet.');
  }

  // --- What was avoided / carried over ---
  const avoided: string[] = [];
  const avoidedProblems = Array.from(
    new Map(
      [...pending, ...skipped]
        .filter((a) => a.status !== 'solved')
        .map((a) => [a.slug, nameOf(a.slug)])
    ).values()
  );
  if (pending.length > 0) {
    const sample = avoidedProblems.slice(0, 2).join(', ');
    avoided.push(`${pending.length} assigned problem(s) left unfinished${sample ? ` (${sample})` : ''}.`);
  }
  if (skipped.length > 0) {
    avoided.push(`Skipped ${skipped.length} assignment slot(s).`);
  }
  if (overdueRevisions.length > 0) {
    const sample = overdueRevisions.slice(0, 2).map((r) => nameOf(r.slug)).join(', ');
    avoided.push(`${overdueRevisions.length} due revision(s) still open (${sample}).`);
  }
  if (input.idleStatus && !input.idleStatus.syncStale && input.idleStatus.idleDays >= 2) {
    avoided.push(`Ended the week with ${input.idleStatus.idleDays} quiet day(s).`);
  }
  if (skipCheckIns.length > 0) {
    avoided.push(`Used ${skipCheckIns.length} skip day(s).`);
  }
  if (avoided.length === 0) {
    avoided.push('Nothing avoided on the plan this week.');
  }

  // --- One focus for this week ---
  let nextFocus: string;
  if (overdueRevisions.length > 0) {
    nextFocus = `Clear your overdue revision on ${nameOf(overdueRevisions[0].slug)} first before adding ${input.nextTopicName} volume.`;
  } else if (pending.length > 0) {
    nextFocus = `Finish ${nameOf(pending[0].slug)} before chasing volume in ${input.nextTopicName}.`;
  } else if (solved.length === 0 && workCheckIns.length === 0) {
    nextFocus = `Get on the board early in ${input.nextTopicName}: solve one problem tonight after 6:30 PM IST.`;
  } else {
    nextFocus = `Start ${input.nextTopicName} with one solid rep and explain its time complexity.`;
  }

  const carriedLine =
    uniqueCarriedNames.length > 0
      ? `${uniqueCarriedNames.length} (${uniqueCarriedNames.slice(0, 3).join(', ')})`
      : 'None';
  const compareBit =
    input.prevWeekAssignments !== undefined
      ? ` vs ${prevSolved.length}/${prevActiveCount} the week before (${deltaLabel})`
      : '';

  // Strictly under 8 lines (5 lines total)
  const summaryText = [
    `Monday recap (${input.weekStart}): ${solved.length}/${activeCount} solved${compareBit}.`,
    `Topics: ${topicsCovered.join(', ')}.`,
    `Carried over: ${carriedLine}.`,
    `Focus: ${nextFocus}`,
  ].join('\n');

  return {
    weekStart: input.weekStart,
    improved,
    avoided,
    nextFocus,
    summaryText,
    solvedCount: solved.length,
    assignedCount: activeCount,
    carriedOverCount: uniqueCarriedNames.length,
    previousWeekSolved: prevSolved.length,
    previousWeekAssigned: prevActiveCount,
    topicsCovered,
  };
}

export type ProactiveEvent =
  | {
      kind: 'morning';
      topicName?: string | null;
      pendingTitles: string[];
      idleStatus?: IdleStatus;
    }
  | {
      kind: 'evening_plan';
      topicName?: string | null;
      pendingTitles: string[];
      idleStatus?: IdleStatus;
    }
  | {
      kind: 'evening';
      pendingTitles: string[];
      hasCheckInToday?: boolean;
      idleStatus?: IdleStatus;
    }
  | {
      kind: 'solved';
      solvedTitles: string[];
      askExplain?: boolean;
    }
  | {
      kind: 'stuck_hint';
      title: string;
      slug: string;
      pattern?: string | null;
      failedAttempts: number;
    }
  | {
      kind: 'weekly_summary';
      summary: string;
      nextTopicName?: string | null;
    };

export interface ProactiveMessage {
  title: string;
  body: string;
  chatText: string;
  mood: AvatarMood;
  url: string;
}

function buildIdleLead(idle: IdleStatus, fallbackProblem: string | null): ProactiveMessage | null {
  if (idle.syncStale || idle.tier === 'normal') return null;
  const target = idle.targetProblemTitle || fallbackProblem || 'one pending problem';
  const topic = idle.weekTopicName || 'this week';

  if (idle.tier === 'gentle') {
    const label = `${capitalizeNumber(idle.idleDays)} quiet days.`;
    return {
      title: `${label} One easy problem today?`,
      body: `Start with ${target} to break the quiet stretch.`,
      chatText: `${label} One easy problem today? **${target}** is ready whenever you are.`,
      mood: 'nudge',
      url: '/?screen=today',
    };
  }

  if (idle.tier === 'firm') {
    return {
      title: `${idle.idleDays} days idle — do ${target}`,
      body: `You've gone ${idle.idleDays} days without a solve or check-in. Open ${target} today and finish the first pass.`,
      chatText: `${idle.idleDays} days with no accepted solve or check-in. Stop waiting for a perfect window—open **${target}** today and get real work in.`,
      mood: 'nudge',
      url: '/?screen=today',
    };
  }

  const pendingBit =
    idle.pendingCount > 0
      ? `${idle.pendingCount} problem(s) are piling up`
      : 'your plan is stalled';
  return {
    title: `${idle.idleDays} days idle — plan is slipping`,
    body: `You're being lazy right now. ${idle.idleDays} idle days stalled ${topic} (${pendingBit}). Start ${target} now.`,
    chatText: `Plainly: ${idle.idleDays} days with zero solves and no check-in means you're being lazy, and it's costing your **${topic}** plan—${pendingBit} and revisions drift back. No excuses today: open **${target}** now and do the first step.`,
    mood: 'nudge',
    url: '/?screen=today',
  };
}

/**
 * Deterministic proactive messages in Algorythm's tutor voice.
 * Works completely without an AI model configured, and enforces idle accountability tiers.
 */
export function composeProactiveMessage(event: ProactiveEvent): ProactiveMessage {
  switch (event.kind) {
    case 'morning': {
      const idleMsg = event.idleStatus
        ? buildIdleLead(event.idleStatus, event.pendingTitles[0] ?? null)
        : null;
      if (idleMsg) return idleMsg;

      const count = event.pendingTitles.length;
      if (count === 0) {
        return {
          title: 'Good morning from Algorythm',
          body: "Today's plan is ready. Take a quick peek when you're up!",
          chatText: "Good morning! Today's plan is all set whenever you're ready.",
          mood: 'waiting',
          url: '/?screen=today',
        };
      }
      const list = event.pendingTitles.join(', ');
      const topicBit = event.topicName ? ` (${event.topicName})` : '';
      const staleNote = event.idleStatus?.syncStale
        ? ' Sync looks paused or stale, so check LeetCode if anything solved earlier is missing.'
        : '';
      return {
        title: `Morning plan${topicBit}`,
        body: `${count} lined up today: ${list}.`,
        chatText: `Good morning! Today's ${count}${topicBit}: ${list}.${staleNote}`,
        mood: 'waiting',
        url: '/?screen=today',
      };
    }

    case 'evening_plan': {
      const idleMsg = event.idleStatus
        ? buildIdleLead(event.idleStatus, event.pendingTitles[0] ?? null)
        : null;
      if (idleMsg) return idleMsg;

      const count = event.pendingTitles.length;
      const topicBit = event.topicName ? ` (${event.topicName})` : '';
      if (count === 0) {
        return {
          title: 'Evening plan ready',
          body: "Tonight's list is clear. Open Algorythm for a quick pattern quiz or extra rep.",
          chatText: "Evening plan: today's list is clear! Want a quick 5-question pattern quiz or an extra rep?",
          mood: 'waiting',
          url: '/?screen=today',
        };
      }
      const list = event.pendingTitles.join(', ');
      return {
        title: `Tonight's plan${topicBit}`,
        body: `${count} lined up: ${list}.`,
        chatText: `Evening plan${topicBit} — ${count} lined up for tonight: ${list}. Start whenever you're settled in!`,
        mood: 'waiting',
        url: '/?screen=today',
      };
    }

    case 'evening': {
      const checkInQuestion =
        'Quick check-in: what did you learn or build today (DSA, college, or project work)?';
      const idleMsg = event.idleStatus
        ? buildIdleLead(event.idleStatus, event.pendingTitles[0] ?? null)
        : null;
      if (idleMsg) {
        if (event.hasCheckInToday) return idleMsg;
        return {
          title: idleMsg.title,
          body: `${idleMsg.body} ${checkInQuestion}`,
          chatText: `${idleMsg.chatText}\n\n${checkInQuestion}`,
          mood: 'nudge',
          url: '/?screen=chat',
        };
      }

      if (event.pendingTitles.length === 0) {
        return {
          title: 'Evening check-in',
          body: checkInQuestion,
          chatText: `Nice work clearing today's list. ${checkInQuestion}`,
          mood: 'waiting',
          url: '/?screen=chat',
        };
      }

      const list = event.pendingTitles.join(', ');
      return {
        title: 'Evening check-in',
        body: event.hasCheckInToday
          ? `Still open today: ${list}.`
          : checkInQuestion,
        chatText: event.hasCheckInToday
          ? `Still open today: ${list}. No worries if you're wrapping up—pick one step tomorrow or ask for a hint now.`
          : `Still open today: ${list}. ${checkInQuestion}`,
        mood: 'nudge',
        url: '/?screen=chat',
      };
    }

    case 'solved': {
      const count = event.solvedTitles.length;
      const first = event.solvedTitles[0] ?? 'a problem';
      const explainTail = event.askExplain
        ? ` Before moving on: in 2-3 sentences, how did your approach work and what's the time complexity?`
        : '';
      if (count === 1) {
        return {
          title: `Nice solve: ${first}`,
          body: event.askExplain
            ? `Accepted! Tell me your approach and time complexity.`
            : 'Saw your accepted submission come through. Good stuff!',
          chatText: `Nice solve on **${first}**! Saw the accepted run come in.${explainTail}`,
          mood: 'solved',
          url: '/?screen=chat',
        };
      }
      const summary = event.solvedTitles.slice(0, 3).join(', ');
      const extra = count > 3 ? ` +${count - 3} more` : '';
      return {
        title: `${count} new solves logged!`,
        body: event.askExplain
          ? `${summary}${extra}. Walk me through ${first}'s approach and time complexity.`
          : `${summary}${extra}. Solid work.`,
        chatText: `${count} solves logged (**${summary}${extra}**)!${explainTail}`,
        mood: 'solved',
        url: '/?screen=chat',
      };
    }

    case 'stuck_hint': {
      const patternBit = event.pattern ? ` (${event.pattern})` : '';
      return {
        title: `Want a hint on ${event.title}?`,
        body: `Spotted ${event.failedAttempts} tries on ${event.title}. Tap for one small nudge.`,
        chatText: `Spotted ${event.failedAttempts} tries on **${event.title}**${patternBit}. Want one small first hint to unlock it?`,
        mood: 'nudge',
        url: '/?screen=chat',
      };
    }

    case 'weekly_summary': {
      const nextName = event.nextTopicName || 'next topic';
      const lines = event.summary.split('\n').filter(Boolean);
      const chatText =
        event.nextTopicName && !event.summary.includes(event.nextTopicName) && lines.length < 7
          ? `${lines.join('\n')}\nNext up: ${nextName}.`
          : lines.join('\n');
      return {
        title: `Monday review · Next: ${nextName}`,
        body: lines[0] || event.summary,
        chatText,
        mood: 'solved',
        url: '/?screen=progress',
      };
    }
  }
}

function makeProactiveId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `pro_${globalThis.crypto.randomUUID()}`;
  }
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return `pro_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export function makeProactiveChatMessage(
  content: string,
  mood: AvatarMood,
  createdAt: string = new Date().toISOString()
): ChatMessage {
  return {
    id: makeProactiveId(),
    role: 'assistant',
    content,
    toolEvents: [],
    changedEntities: [],
    origin: 'proactive',
    mood,
    createdAt,
  };
}
