import type { CoachStore } from './db-interface.ts';
import {
  buildScheduledRevision,
  reconcileSolvedAssignments,
  replacePreSolvedTodayAssignments,
} from './planner.ts';
import { getIstDateKey } from './timezone.ts';
import type {
  CoachSettings,
  Difficulty,
  Problem,
  RevisionItem,
  SolvedRecord,
  SubmissionRecord,
  SyncLogEntry,
  SyncResult,
} from './types.ts';

const LEETCODE_GRAPHQL = 'https://leetcode.com/graphql';
export const DEFAULT_IMPORT_BATCH_SIZE = 50;

export interface LeetCodeCreds {
  session?: string | null;
  csrf?: string | null;
}

export interface LeetCodeSyncCallbacks {
  onAuthFailure?: (message: string) => Promise<void>;
}

function makeSyncId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `sync_${globalThis.crypto.randomUUID()}`;
  }
  const bytes = new Uint8Array(10);
  globalThis.crypto.getRandomValues(bytes);
  return `sync_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

function normalizeCreds(creds: LeetCodeCreds): { session: string; csrf: string } | null {
  const session = creds.session?.trim();
  if (!session) return null;
  return { session, csrf: creds.csrf?.trim() ?? '' };
}

export class LeetCodeAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LeetCodeAuthError';
  }
}

async function graphqlRequest<T>(
  query: string,
  variables: Record<string, unknown>,
  creds: { session: string; csrf: string }
): Promise<T> {
  const cookieParts = [`LEETCODE_SESSION=${creds.session}`];
  if (creds.csrf) cookieParts.push(`csrftoken=${creds.csrf}`);

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Referer: 'https://leetcode.com',
    Origin: 'https://leetcode.com',
    Cookie: cookieParts.join('; '),
    'User-Agent': 'LeetCodeCoach/1.0 (read-only personal sync)',
  };
  if (creds.csrf) {
    headers['x-csrftoken'] = creds.csrf;
  }

  const res = await fetch(LEETCODE_GRAPHQL, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query, variables }),
  });

  if (res.status === 401 || res.status === 403) {
    const raw = (await res.text().catch(() => '')).trim().slice(0, 240);
    const detail = raw ? ` (${raw})` : '';
    throw new LeetCodeAuthError(
      `LeetCode rejected the request (HTTP ${res.status}). Your LEETCODE_SESSION cookie may be expired or blocked.${detail}`
    );
  }
  if (!res.ok) {
    const raw = (await res.text().catch(() => '')).trim();
    let detail = raw.slice(0, 400);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as {
          errors?: Array<{ message?: string }>;
          error?: string;
        };
        if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
          detail = parsed.errors
            .map((e) => e.message ?? String(e))
            .join('; ')
            .slice(0, 400);
        } else if (parsed.error) {
          detail = String(parsed.error).slice(0, 400);
        }
      } catch {
        // keep plain text snippet
      }
    }
    throw new Error(
      detail ? `LeetCode GraphQL HTTP ${res.status}: ${detail}` : `LeetCode GraphQL HTTP ${res.status}`
    );
  }

  const contentType = res.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    throw new LeetCodeAuthError(
      'LeetCode returned a non-JSON challenge page. Cookie may be expired or blocked by Cloudflare.'
    );
  }

  const body = (await res.json()) as { data?: T; errors?: Array<{ message: string }> };
  if (body.errors && body.errors.length > 0) {
    const msg = body.errors.map((e) => e.message).join('; ');
    if (/not authenticated|login|csrf|permission/i.test(msg)) {
      throw new LeetCodeAuthError(msg);
    }
    throw new Error(`LeetCode GraphQL error: ${msg}`);
  }
  if (!body.data) {
    throw new Error('LeetCode returned an empty data response.');
  }
  return body.data;
}

interface UserStatusResponse {
  userStatus: { isSignedIn: boolean; username: string } | null;
}

interface QuestionListResponse {
  problemsetQuestionList: {
    total: number;
    questions: Array<{
      frontendQuestionId: string;
      title: string;
      titleSlug: string;
      difficulty: Difficulty;
      paidOnly: boolean;
      status: string | null;
      topicTags: Array<{ slug: string; name: string }>;
    }>;
  };
}

interface UserSolvedCountResponse {
  matchedUser: {
    submitStatsGlobal: {
      acSubmissionNum: Array<{ difficulty: string; count: number }>;
    };
  } | null;
}

interface SubmissionItem {
  id: string;
  title: string;
  titleSlug: string;
  timestamp: string;
  statusDisplay: string;
  lang: string;
}

async function fetchAuthUser(creds: { session: string; csrf: string }): Promise<string> {
  const data = await graphqlRequest<UserStatusResponse>(
    'query globalData { userStatus { isSignedIn username } }',
    {},
    creds
  );
  if (!data.userStatus?.isSignedIn || !data.userStatus.username) {
    throw new LeetCodeAuthError(
      'LEETCODE_SESSION is expired or invalid (not signed in on LeetCode).'
    );
  }
  return data.userStatus.username;
}

async function fetchProfileSolvedTotal(
  username: string,
  creds: { session: string; csrf: string }
): Promise<number | null> {
  try {
    const data = await graphqlRequest<UserSolvedCountResponse>(
      `query userProblemsSolved($username: String!) {
         matchedUser(username: $username) {
           submitStatsGlobal {
             acSubmissionNum { difficulty count }
           }
         }
       }`,
      { username },
      creds
    );
    const all = data.matchedUser?.submitStatsGlobal.acSubmissionNum.find(
      (x) => x.difficulty === 'All'
    );
    return all ? all.count : null;
  } catch {
    return null;
  }
}

const QUESTION_LIST_IMPORT_QUERY = `query problemsetQuestionList($categorySlug: String, $limit: Int, $skip: Int, $filters: QuestionListFilterInput) {
  problemsetQuestionList: questionList(
    categorySlug: $categorySlug
    limit: $limit
    skip: $skip
    filters: $filters
  ) {
    total: totalNum
    questions: data {
      frontendQuestionId: questionFrontendId
      title
      titleSlug
      difficulty
      paidOnly: isPaidOnly
      status
      topicTags { slug name }
    }
  }
}`;

interface QuestionDetailNode {
  frontendQuestionId: string | null;
  title: string;
  titleSlug: string;
  difficulty: string;
  paidOnly: boolean;
  topicTags?: Array<{ slug: string; name: string }>;
}

const VALID_DIFFICULTIES = new Set<Difficulty>(['Easy', 'Medium', 'Hard']);
export const METADATA_BACKFILL_BATCH_SIZE = 10;

async function fetchQuestionListPage(
  creds: { session: string; csrf: string },
  options: { limit: number; skip: number }
): Promise<QuestionListResponse['problemsetQuestionList']> {
  const data = await graphqlRequest<QuestionListResponse>(
    QUESTION_LIST_IMPORT_QUERY,
    { categorySlug: '', limit: options.limit, skip: options.skip, filters: { status: 'AC' } },
    creds
  );
  if (!data.problemsetQuestionList || !Array.isArray(data.problemsetQuestionList.questions)) {
    throw new Error('LeetCode questionList returned an unexpected payload shape.');
  }
  return data.problemsetQuestionList;
}

/**
 * Fetches metadata (frontendId, title, difficulty, paidOnly, topicTags) for up to 10
 * problem slugs in a single GraphQL request using aliases and variables.
 */
export async function fetchQuestionMetadataBatch(
  slugs: string[],
  creds: { session: string; csrf: string }
): Promise<Map<string, QuestionDetailNode>> {
  const unique = Array.from(new Set(slugs.map((s) => s.trim()).filter(Boolean))).slice(
    0,
    METADATA_BACKFILL_BATCH_SIZE
  );
  const out = new Map<string, QuestionDetailNode>();
  if (unique.length === 0) return out;

  const varDefs = unique.map((_, i) => `$s${i}: String!`).join(', ');
  const selections = unique
    .map(
      (_, i) => `q${i}: question(titleSlug: $s${i}) {
    frontendQuestionId: questionFrontendId
    title
    titleSlug
    difficulty
    paidOnly: isPaidOnly
    topicTags { slug name }
  }`
    )
    .join('\n  ');
  const variables: Record<string, unknown> = {};
  unique.forEach((slug, i) => {
    variables[`s${i}`] = slug;
  });

  const data = await graphqlRequest<Record<string, QuestionDetailNode | null>>(
    `query questionMetadataBatch(${varDefs}) {\n  ${selections}\n}`,
    variables,
    creds
  );

  for (let i = 0; i < unique.length; i++) {
    const node = data[`q${i}`];
    if (!node || !node.titleSlug || !VALID_DIFFICULTIES.has(node.difficulty as Difficulty)) {
      continue;
    }
    out.set(node.titleSlug, node);
  }
  return out;
}

export async function probeLeetCodeCore(rawCreds: LeetCodeCreds) {
  const creds = normalizeCreds(rawCreds);
  if (!creds) {
    return { ok: false, reason: 'LEETCODE_SESSION secret is missing' };
  }
  try {
    const username = await fetchAuthUser(creds);
    const profileTotal = await fetchProfileSolvedTotal(username, creds);
    try {
      const list = await fetchQuestionListPage(creds, { limit: 5, skip: 0 });
      const first = list.questions[0];
      return {
        ok: true,
        username,
        profileTotal,
        importOk: true,
        importTotalSolved: list.total,
        importSampleCount: list.questions.length,
        sampleFieldsOk:
          list.questions.length === 0 ||
          Boolean(first?.titleSlug && first?.title && VALID_DIFFICULTIES.has(first?.difficulty)),
      };
    } catch (importErr) {
      const importError = importErr instanceof Error ? importErr.message : String(importErr);
      return {
        ok: false,
        username,
        profileTotal,
        importOk: false,
        importTotalSolved: null,
        importSampleCount: 0,
        blocked: importErr instanceof LeetCodeAuthError,
        importError,
        error: importError,
      };
    }
  } catch (err) {
    return {
      ok: false,
      blocked: err instanceof LeetCodeAuthError,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function sameStringArray(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export async function runFullImportBatchCore(
  store: CoachStore,
  rawCreds: LeetCodeCreds,
  options?: {
    batchSize?: number;
    resetCursor?: boolean;
    settings?: CoachSettings;
    callbacks?: LeetCodeSyncCallbacks;
  }
): Promise<SyncResult> {
  const creds = normalizeCreds(rawCreds);
  if (!creds) {
    return {
      ok: false,
      status: 'not_configured',
      mode: 'full_import',
      fetchedCount: 0,
      solvedCount: 0,
      newlyMarkedSolved: [],
      failedAttemptSlugs: [],
      hasMore: false,
      cursorSkip: 0,
      message: 'LEETCODE_SESSION is not configured in server secrets.',
    };
  }

  const batchSize = options?.batchSize ?? DEFAULT_IMPORT_BATCH_SIZE;
  const settings = options?.settings ?? (await store.getSettings());
  const skip = options?.resetCursor ? 0 : settings.importCursorSkip;
  const logEntry: SyncLogEntry = {
    id: makeSyncId(),
    mode: 'full_import',
    status: 'running',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    fetchedCount: 0,
    solvedCount: 0,
    cursorSkip: skip,
    errorMessage: null,
  };
  await store.insertSyncLog(logEntry);

  try {
    const username = await fetchAuthUser(creds);
    const profileTotal = await fetchProfileSolvedTotal(username, creds);

    const list = await fetchQuestionListPage(creds, { limit: batchSize, skip });
    const nowIso = new Date().toISOString();
    const slugs = list.questions.map((q) => q.titleSlug);

    // Bulk load once before loop (no per-item store queries).
    const [existingProblems, existingSolved] = await Promise.all([
      store.getProblemsBySlugs(slugs),
      store.getSolvedRecordsBySlugs(slugs),
    ]);
    const problemMap = new Map(existingProblems.map((p) => [p.slug, p]));
    const solvedMap = new Map(existingSolved.map((s) => [s.slug, s]));
    const problemsToWriteMap = new Map<string, Problem>();
    const solvedToWriteMap = new Map<string, SolvedRecord>();
    let solvedInBatch = 0;

    for (const q of list.questions) {
      const existingProb = problemMap.get(q.titleSlug);
      const nextTags = q.topicTags.map((t) => t.slug);
      const nextFrontendId = Number(q.frontendQuestionId) || existingProb?.frontendId || null;
      const nextPaidOnly = Boolean(q.paidOnly);
      const nextProblem: Problem = {
        slug: q.titleSlug,
        frontendId: nextFrontendId,
        title: q.title,
        difficulty: q.difficulty,
        topicTags: nextTags,
        paidOnly: nextPaidOnly,
        curatedTopic: existingProb?.curatedTopic ?? null,
        curatedPattern: existingProb?.curatedPattern ?? null,
        curatedOrder: existingProb?.curatedOrder ?? null,
        validatedAt: nowIso,
      };
      const probChanged =
        !existingProb ||
        !existingProb.validatedAt ||
        existingProb.frontendId !== nextProblem.frontendId ||
        existingProb.title !== nextProblem.title ||
        existingProb.difficulty !== nextProblem.difficulty ||
        existingProb.paidOnly !== nextProblem.paidOnly ||
        !sameStringArray(existingProb.topicTags, nextProblem.topicTags);
      problemMap.set(q.titleSlug, nextProblem);
      if (probChanged) {
        problemsToWriteMap.set(q.titleSlug, nextProblem);
      }

      if (q.status === 'ac' || q.status === 'AC') {
        const prev = solvedMap.get(q.titleSlug);
        const nextRec: SolvedRecord = {
          slug: q.titleSlug,
          status: 'solved',
          firstAcceptedAt: prev?.firstAcceptedAt ?? null,
          lastAcceptedAt: prev?.lastAcceptedAt ?? null,
          failedAttempts: prev?.failedAttempts ?? 0,
          lastFailedAt: prev?.lastFailedAt ?? null,
          updatedAt: nowIso,
        };
        if (!prev || prev.status !== 'solved') {
          solvedMap.set(q.titleSlug, nextRec);
          solvedToWriteMap.set(q.titleSlug, nextRec);
        }
        solvedInBatch++;
      }
    }

    if (problemsToWriteMap.size > 0) {
      await store.upsertProblemsBulk(Array.from(problemsToWriteMap.values()));
    }
    if (solvedToWriteMap.size > 0) {
      await store.upsertSolvedRecordsBulk(Array.from(solvedToWriteMap.values()));
    }

    const nextSkip = skip + list.questions.length;
    const hasMore = nextSkip < list.total && list.questions.length > 0;
    const importCompleted = !hasMore;
    const todayKey = getIstDateKey(new Date(nowIso));

    let replacedSlugs: string[] = [];
    if (importCompleted) {
      const replacement = await replacePreSolvedTodayAssignments(store, todayKey, nowIso, {
        solvedMap,
        settings,
      });
      replacedSlugs = replacement.replacedSlugs;
    }

    await store.updateSettings({
      leetcodeUsername: username,
      profileTotalSolved: profileTotal ?? list.total,
      importCursorSkip: hasMore ? nextSkip : 0,
      importCompleted,
      authWarning: null,
      lastSuccessfulSyncAt: nowIso,
    });

    await store.updateSyncLog({
      ...logEntry,
      status: 'ok',
      finishedAt: nowIso,
      fetchedCount: list.questions.length,
      solvedCount: solvedInBatch,
      cursorSkip: hasMore ? nextSkip : 0,
    });

    return {
      ok: true,
      status: 'ok',
      mode: 'full_import',
      fetchedCount: list.questions.length,
      solvedCount: solvedInBatch,
      newlyMarkedSolved: [],
      failedAttemptSlugs: [],
      hasMore,
      cursorSkip: hasMore ? nextSkip : 0,
      username,
      totalSolved: list.total,
      importCompleted,
      replacedCount: replacedSlugs.length,
      message: hasMore
        ? `Imported ${nextSkip}/${list.total} solved problems from LeetCode.`
        : replacedSlugs.length > 0
          ? `Full import complete (${list.total} solved problems). Replaced ${replacedSlugs.length} already-solved item(s) on Today.`
          : `Full import complete (${list.total} solved problems on profile).`,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const isAuth = err instanceof LeetCodeAuthError;
    if (isAuth && options?.callbacks?.onAuthFailure) {
      await options.callbacks.onAuthFailure(message);
    }
    await store.updateSyncLog({
      ...logEntry,
      status: isAuth ? 'auth_error' : 'error',
      finishedAt: new Date().toISOString(),
      errorMessage: message.slice(0, 400),
    });
    return {
      ok: false,
      status: isAuth ? 'auth_error' : 'error',
      mode: 'full_import',
      fetchedCount: 0,
      solvedCount: 0,
      newlyMarkedSolved: [],
      failedAttemptSlugs: [],
      hasMore: false,
      cursorSkip: skip,
      message,
    };
  }
}

export async function runIncrementalSyncCore(
  store: CoachStore,
  rawCreds: LeetCodeCreds,
  mode: 'incremental' | 'manual' = 'incremental',
  callbacks?: LeetCodeSyncCallbacks
): Promise<SyncResult> {
  const creds = normalizeCreds(rawCreds);
  if (!creds) {
    return {
      ok: false,
      status: 'not_configured',
      mode,
      fetchedCount: 0,
      solvedCount: 0,
      newlyMarkedSolved: [],
      failedAttemptSlugs: [],
      hasMore: false,
      cursorSkip: 0,
      message: 'LEETCODE_SESSION is not configured in server secrets. Configure it to enable automatic sync.',
    };
  }

  const logEntry: SyncLogEntry = {
    id: makeSyncId(),
    mode,
    status: 'running',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    fetchedCount: 0,
    solvedCount: 0,
    cursorSkip: 0,
    errorMessage: null,
  };
  await store.insertSyncLog(logEntry);

  try {
    const username = await fetchAuthUser(creds);
    const profileTotal = await fetchProfileSolvedTotal(username, creds);

    let submissions: SubmissionItem[] = [];
    try {
      const subData = await graphqlRequest<{
        submissionList: { hasNext: boolean; submissions: SubmissionItem[] } | null;
      }>(
        `query submissionList($offset: Int!, $limit: Int!) {
           submissionList(offset: $offset, limit: $limit) {
             hasNext
             submissions { id title titleSlug timestamp statusDisplay lang }
           }
         }`,
        { offset: 0, limit: 40 },
        creds
      );
      submissions = subData.submissionList?.submissions ?? [];
    } catch {
      const recentData = await graphqlRequest<{ recentSubmissionList: SubmissionItem[] }>(
        `query recentSubmissions($username: String!, $limit: Int!) {
           recentSubmissionList(username: $username, limit: $limit) {
             id title titleSlug timestamp statusDisplay lang
           }
         }`,
        { username, limit: 40 },
        creds
      );
      submissions = recentData.recentSubmissionList ?? [];
    }

    const nowIso = new Date().toISOString();
    const todayKey = getIstDateKey();
    const failedSlugs = new Set<string>();
    let acceptedSeen = 0;

    const ordered = [...submissions].sort((a, b) => Number(a.timestamp) - Number(b.timestamp));
    const subIds = ordered.map((s) => String(s.id));
    const slugs = ordered.map((s) => s.titleSlug);

    // Bulk load once before loop (no per-item store queries).
    const [existingSubIds, existingProblems, existingSolved] = await Promise.all([
      store.getExistingSubmissionIds(subIds),
      store.getProblemsBySlugs(slugs),
      store.getSolvedRecordsBySlugs(slugs),
    ]);

    const seenSubIds = new Set(existingSubIds);
    const problemMap = new Map(existingProblems.map((p) => [p.slug, p]));
    const solvedMap = new Map(existingSolved.map((s) => [s.slug, s]));
    const newSubs: SubmissionRecord[] = [];
    const problemsToWriteMap = new Map<string, Problem>();
    const dirtySolvedSlugs = new Set<string>();
    const pendingRevisionTriggers: Array<{ slug: string; scheduledAt: string }> = [];

    for (const sub of ordered) {
      const subId = String(sub.id);
      const submittedAt = new Date(Number(sub.timestamp) * 1000).toISOString();
      const isAccepted = sub.statusDisplay === 'Accepted';
      const isNew = !seenSubIds.has(subId);

      if (isNew) {
        seenSubIds.add(subId);
        newSubs.push({
          id: subId,
          slug: sub.titleSlug,
          statusDisplay: sub.statusDisplay,
          submittedAt,
          lang: sub.lang ?? null,
          isAccepted,
        });
      }

      if (!problemMap.has(sub.titleSlug)) {
        const created: Problem = {
          slug: sub.titleSlug,
          frontendId: null,
          title: sub.title,
          difficulty: 'Medium', // placeholder only; validatedAt=null prevents displaying guessed difficulty
          topicTags: [],
          paidOnly: false,
          curatedTopic: null,
          curatedPattern: null,
          curatedOrder: null,
          validatedAt: null,
        };
        problemMap.set(sub.titleSlug, created);
        problemsToWriteMap.set(sub.titleSlug, created);
      }

      const prev = solvedMap.get(sub.titleSlug);
      if (isAccepted) {
        acceptedSeen++;
        const hadPriorFailure = (prev?.failedAttempts ?? 0) > 0 && prev?.status !== 'solved';
        const nextRec: SolvedRecord = {
          slug: sub.titleSlug,
          status: 'solved',
          firstAcceptedAt: prev?.firstAcceptedAt ?? submittedAt,
          lastAcceptedAt:
            !prev?.lastAcceptedAt || submittedAt > prev.lastAcceptedAt
              ? submittedAt
              : prev.lastAcceptedAt,
          failedAttempts: prev?.failedAttempts ?? 0,
          lastFailedAt: prev?.lastFailedAt ?? null,
          updatedAt: nowIso,
        };
        const changed =
          !prev ||
          prev.status !== nextRec.status ||
          prev.firstAcceptedAt !== nextRec.firstAcceptedAt ||
          prev.lastAcceptedAt !== nextRec.lastAcceptedAt ||
          prev.failedAttempts !== nextRec.failedAttempts ||
          prev.lastFailedAt !== nextRec.lastFailedAt;
        if (changed) {
          solvedMap.set(sub.titleSlug, nextRec);
          dirtySolvedSlugs.add(sub.titleSlug);
        }
        if (isNew && hadPriorFailure) {
          pendingRevisionTriggers.push({ slug: sub.titleSlug, scheduledAt: submittedAt });
        }
      } else {
        failedSlugs.add(sub.titleSlug);
        const nextRec: SolvedRecord = {
          slug: sub.titleSlug,
          status: prev?.status === 'solved' ? 'solved' : 'attempted',
          firstAcceptedAt: prev?.firstAcceptedAt ?? null,
          lastAcceptedAt: prev?.lastAcceptedAt ?? null,
          failedAttempts: (prev?.failedAttempts ?? 0) + (isNew ? 1 : 0),
          lastFailedAt:
            !prev?.lastFailedAt || submittedAt > prev.lastFailedAt
              ? submittedAt
              : prev.lastFailedAt,
          updatedAt: nowIso,
        };
        const changed =
          !prev ||
          prev.status !== nextRec.status ||
          prev.firstAcceptedAt !== nextRec.firstAcceptedAt ||
          prev.lastAcceptedAt !== nextRec.lastAcceptedAt ||
          prev.failedAttempts !== nextRec.failedAttempts ||
          prev.lastFailedAt !== nextRec.lastFailedAt;
        if (changed) {
          solvedMap.set(sub.titleSlug, nextRec);
          dirtySolvedSlugs.add(sub.titleSlug);
        }
      }
    }

    // Schedule any needed revisions from a single bulk read.
    let loadedRevisions: RevisionItem[] | undefined;
    const revisionsToWrite: RevisionItem[] = [];
    if (pendingRevisionTriggers.length > 0) {
      loadedRevisions = await store.listRevisions();
      for (const trigger of pendingRevisionTriggers) {
        const created = buildScheduledRevision(
          loadedRevisions,
          trigger.slug,
          'failed_before_solve',
          todayKey,
          1,
          trigger.scheduledAt
        );
        if (created) {
          loadedRevisions.push(created);
          revisionsToWrite.push(created);
        }
      }
    }

    if (newSubs.length > 0) {
      await store.insertSubmissionsBulk(newSubs);
    }
    if (problemsToWriteMap.size > 0) {
      await store.upsertProblemsBulk(Array.from(problemsToWriteMap.values()));
    }
    if (dirtySolvedSlugs.size > 0) {
      const recordsToWrite = Array.from(dirtySolvedSlugs, (s) => solvedMap.get(s)!);
      await store.upsertSolvedRecordsBulk(recordsToWrite);
    }
    if (revisionsToWrite.length > 0) {
      await store.upsertRevisionsBulk(revisionsToWrite);
    }

    // Backfill real metadata (number, title, difficulty, paidOnly, topicTags) for up to 10
    // tracked problems lacking them (including old broken rows) in one aliased GraphQL request.
    // A failure here must never fail the sync itself.
    let metadataBackfilledCount = 0;
    try {
      const newUnknownSlugs = Array.from(problemsToWriteMap.keys());
      const missingFromDb = await store.listTrackedSlugsMissingMetadata(METADATA_BACKFILL_BATCH_SIZE);
      const slugsToFetch = Array.from(new Set([...newUnknownSlugs, ...missingFromDb])).slice(
        0,
        METADATA_BACKFILL_BATCH_SIZE
      );
      if (slugsToFetch.length > 0) {
        const fetchedMeta = await fetchQuestionMetadataBatch(slugsToFetch, creds);
        if (fetchedMeta.size > 0) {
          const needLookup = slugsToFetch.filter((s) => !problemMap.has(s) && fetchedMeta.has(s));
          if (needLookup.length > 0) {
            const loaded = await store.getProblemsBySlugs(needLookup);
            for (const p of loaded) problemMap.set(p.slug, p);
          }
          const enriched: Problem[] = [];
          for (const [slug, node] of fetchedMeta.entries()) {
            const prevProb = problemMap.get(slug);
            const nextProb: Problem = {
              slug,
              frontendId: Number(node.frontendQuestionId) || prevProb?.frontendId || null,
              title: node.title || prevProb?.title || slug,
              difficulty: node.difficulty as Difficulty,
              topicTags: Array.isArray(node.topicTags) ? node.topicTags.map((t) => t.slug) : [],
              paidOnly: Boolean(node.paidOnly),
              curatedTopic: prevProb?.curatedTopic ?? null,
              curatedPattern: prevProb?.curatedPattern ?? null,
              curatedOrder: prevProb?.curatedOrder ?? null,
              validatedAt: nowIso,
            };
            problemMap.set(slug, nextProb);
            enriched.push(nextProb);
          }
          if (enriched.length > 0) {
            await store.upsertProblemsBulk(enriched);
            metadataBackfilledCount = enriched.length;
          }
        }
      }
    } catch {
      // Metadata backfill is best-effort and must never fail incremental sync.
    }

    const newlyMarked = await reconcileSolvedAssignments(store, nowIso, {
      solvedMap,
      revisions: loadedRevisions,
    });
    await store.updateSettings({
      leetcodeUsername: username,
      profileTotalSolved: profileTotal,
      authWarning: null,
      lastSuccessfulSyncAt: nowIso,
    });

    await store.updateSyncLog({
      ...logEntry,
      status: 'ok',
      finishedAt: nowIso,
      fetchedCount: submissions.length,
      solvedCount: acceptedSeen,
    });

    return {
      ok: true,
      status: 'ok',
      mode,
      fetchedCount: submissions.length,
      solvedCount: acceptedSeen,
      newlyMarkedSolved: newlyMarked,
      failedAttemptSlugs: Array.from(failedSlugs),
      hasMore: false,
      cursorSkip: 0,
      username,
      metadataBackfilledCount,
      message:
        newlyMarked.length > 0
          ? `Synced ${submissions.length} submissions and marked ${newlyMarked.length} assigned problem(s) solved.`
          : `Synced ${submissions.length} recent submissions from LeetCode.`,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const isAuth = err instanceof LeetCodeAuthError;
    if (isAuth && callbacks?.onAuthFailure) {
      await callbacks.onAuthFailure(message);
    }
    await store.updateSyncLog({
      ...logEntry,
      status: isAuth ? 'auth_error' : 'error',
      finishedAt: new Date().toISOString(),
      errorMessage: message.slice(0, 400),
    });
    return {
      ok: false,
      status: isAuth ? 'auth_error' : 'error',
      mode,
      fetchedCount: 0,
      solvedCount: 0,
      newlyMarkedSolved: [],
      failedAttemptSlugs: [],
      hasMore: false,
      cursorSkip: 0,
      message,
    };
  }
}
