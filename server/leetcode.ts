import crypto from 'node:crypto';
import type { CoachStore } from '../shared/db-interface.ts';
import { reconcileSolvedAssignments, scheduleRevision } from '../shared/planner.ts';
import { getIstDateKey } from '../shared/timezone.ts';
import type { Difficulty, SyncLogEntry, SyncResult } from '../shared/types.ts';
import { sendPushToAll } from './push.ts';

const LEETCODE_GRAPHQL = 'https://leetcode.com/graphql';
const IMPORT_BATCH_SIZE = 50;

function getSessionCredentials(): { session: string; csrf: string } | null {
  const session = process.env.LEETCODE_SESSION?.trim();
  if (!session) return null;
  const csrf = process.env.LEETCODE_CSRF_TOKEN?.trim() ?? '';
  return { session, csrf };
}

export function isLeetCodeConfigured(): boolean {
  return Boolean(process.env.LEETCODE_SESSION?.trim());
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
    throw new LeetCodeAuthError(
      `LeetCode rejected the request (HTTP ${res.status}). Your LEETCODE_SESSION cookie may be expired or blocked.`
    );
  }
  if (!res.ok) {
    throw new Error(`LeetCode GraphQL HTTP ${res.status}`);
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

class LeetCodeAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LeetCodeAuthError';
  }
}

async function handleAuthFailure(store: CoachStore, message: string): Promise<void> {
  const settings = await store.getSettings();
  const warning = message.slice(0, 300);
  await store.updateSettings({ authWarning: warning });

  // Send ONE notification per 24h window for cookie expiry so the user isn't spammed
  const lastNotified = settings.lastCookieWarningNotifiedAt
    ? new Date(settings.lastCookieWarningNotifiedAt).getTime()
    : 0;
  if (Date.now() - lastNotified > 12 * 60 * 60 * 1000) {
    await sendPushToAll(store, {
      title: 'LeetCode cookie needs refresh',
      body: 'Sync paused because LEETCODE_SESSION expired or was blocked. Existing solved data is preserved.',
      url: '/?screen=settings',
      tag: 'leetcode-auth-warning',
    });
    await store.updateSettings({ lastCookieWarningNotifiedAt: new Date().toISOString() });
  }
}

interface UserStatusResponse {
  userStatus: {
    isSignedIn: boolean;
    username: string;
  } | null;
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

interface RecentSubmissionsResponse {
  recentSubmissionList: Array<{
    id: string;
    title: string;
    titleSlug: string;
    timestamp: string;
    statusDisplay: string;
    lang: string;
  }>;
}

interface SubmissionListResponse {
  submissionList: {
    hasNext: boolean;
    submissions: Array<{
      id: string;
      title: string;
      titleSlug: string;
      timestamp: string;
      statusDisplay: string;
      lang: string;
    }>;
  } | null;
}

async function fetchAuthUser(creds: { session: string; csrf: string }): Promise<string> {
  const data = await graphqlRequest<UserStatusResponse>(
    `query globalData { userStatus { isSignedIn username } }`,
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

/**
 * Resumable batch full import of ALL solved problems (not just recent 20).
 * Never treats missing data as "not solved".
 */
export async function runFullImportBatch(
  store: CoachStore,
  batchSize = IMPORT_BATCH_SIZE,
  resetCursor = false
): Promise<SyncResult> {
  const creds = getSessionCredentials();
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

  const settings = await store.getSettings();
  const skip = resetCursor ? 0 : settings.importCursorSkip;
  const logEntry: SyncLogEntry = {
    id: `sync_${crypto.randomUUID()}`,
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

    const data = await graphqlRequest<QuestionListResponse>(
      `query problemsetQuestionList($categorySlug: String, $limit: Int, $skip: Int, $filters: QuestionListFilterInput) {
         problemsetQuestionList: questionList(
           categorySlug: $categorySlug
           limit: $limit
           skip: $skip
           filters: $filters
         ) {
           total: totalNum
           questions {
             frontendQuestionId: questionFrontendId
             title
             titleSlug
             difficulty
             paidOnly: isPaidOnly
             status
             topicTags { slug name }
           }
         }
       }`,
      {
        categorySlug: '',
        limit: batchSize,
        skip,
        filters: { status: 'AC' },
      },
      creds
    );

    const list = data.problemsetQuestionList;
    const nowIso = new Date().toISOString();
    let solvedInBatch = 0;

    for (const q of list.questions) {
      const existingProb = await store.getProblem(q.titleSlug);
      await store.upsertProblem({
        slug: q.titleSlug,
        frontendId: Number(q.frontendQuestionId) || existingProb?.frontendId || null,
        title: q.title,
        difficulty: q.difficulty,
        topicTags: q.topicTags.map((t) => t.slug),
        paidOnly: Boolean(q.paidOnly),
        curatedTopic: existingProb?.curatedTopic ?? null,
        curatedPattern: existingProb?.curatedPattern ?? null,
        curatedOrder: existingProb?.curatedOrder ?? null,
        validatedAt: nowIso,
      });

      if (q.status === 'ac' || q.status === 'AC') {
        const prev = await store.getSolvedRecord(q.titleSlug);
        await store.upsertSolvedRecord({
          slug: q.titleSlug,
          status: 'solved',
          firstAcceptedAt: prev?.firstAcceptedAt ?? null,
          lastAcceptedAt: prev?.lastAcceptedAt ?? null,
          failedAttempts: prev?.failedAttempts ?? 0,
          lastFailedAt: prev?.lastFailedAt ?? null,
          updatedAt: nowIso,
        });
        solvedInBatch++;
      }
    }

    const nextSkip = skip + list.questions.length;
    const hasMore = nextSkip < list.total && list.questions.length > 0;
    const newlyMarked = await reconcileSolvedAssignments(store, nowIso);

    await store.updateSettings({
      leetcodeUsername: username,
      profileTotalSolved: profileTotal ?? list.total,
      importCursorSkip: hasMore ? nextSkip : 0,
      importCompleted: !hasMore,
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
      newlyMarkedSolved: newlyMarked,
      failedAttemptSlugs: [],
      hasMore,
      cursorSkip: hasMore ? nextSkip : 0,
      username,
      message: hasMore
        ? `Imported ${nextSkip}/${list.total} solved problems from LeetCode.`
        : `Full import complete (${list.total} solved problems on profile).`,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const isAuth = err instanceof LeetCodeAuthError;
    if (isAuth) {
      await handleAuthFailure(store, message);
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

/**
 * Incremental sync: fetches recent submissions, marks assigned problems solved,
 * records failed attempts, and schedules spaced revision for problems failed before solve.
 * Never marks missing problems as unsolved.
 */
export async function runIncrementalSync(
  store: CoachStore,
  mode: 'incremental' | 'manual' = 'incremental'
): Promise<SyncResult> {
  const creds = getSessionCredentials();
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
    id: `sync_${crypto.randomUUID()}`,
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

    // Fetch authenticated submission list (falls back to recentSubmissionList if needed)
    let submissions: Array<{
      id: string;
      title: string;
      titleSlug: string;
      timestamp: string;
      statusDisplay: string;
      lang: string;
    }> = [];

    try {
      const subData = await graphqlRequest<SubmissionListResponse>(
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
      const recentData = await graphqlRequest<RecentSubmissionsResponse>(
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

    // Process oldest -> newest so failure-before-solve detection is accurate
    const ordered = [...submissions].sort((a, b) => Number(a.timestamp) - Number(b.timestamp));

    for (const sub of ordered) {
      const submittedAt = new Date(Number(sub.timestamp) * 1000).toISOString();
      const isAccepted = sub.statusDisplay === 'Accepted';
      const isNew = await store.insertSubmission({
        id: String(sub.id),
        slug: sub.titleSlug,
        statusDisplay: sub.statusDisplay,
        submittedAt,
        lang: sub.lang ?? null,
        isAccepted,
      });

      const existingProb = await store.getProblem(sub.titleSlug);
      if (!existingProb) {
        await store.upsertProblem({
          slug: sub.titleSlug,
          frontendId: null,
          title: sub.title,
          difficulty: 'Medium',
          topicTags: [],
          paidOnly: false,
          curatedTopic: null,
          curatedPattern: null,
          curatedOrder: null,
          validatedAt: nowIso,
        });
      }

      const prev = await store.getSolvedRecord(sub.titleSlug);
      if (isAccepted) {
        acceptedSeen++;
        const hadPriorFailure = (prev?.failedAttempts ?? 0) > 0 && prev?.status !== 'solved';
        await store.upsertSolvedRecord({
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
        });
        if (isNew && hadPriorFailure) {
          await scheduleRevision(store, sub.titleSlug, 'failed_before_solve', todayKey, 1, submittedAt);
        }
      } else {
        failedSlugs.add(sub.titleSlug);
        await store.upsertSolvedRecord({
          slug: sub.titleSlug,
          status: prev?.status === 'solved' ? 'solved' : 'attempted',
          firstAcceptedAt: prev?.firstAcceptedAt ?? null,
          lastAcceptedAt: prev?.lastAcceptedAt ?? null,
          failedAttempts: (prev?.failedAttempts ?? 0) + (isNew ? 1 : 0),
          lastFailedAt:
            !prev?.lastFailedAt || submittedAt > prev.lastFailedAt ? submittedAt : prev.lastFailedAt,
          updatedAt: nowIso,
        });
      }
    }

    const newlyMarked = await reconcileSolvedAssignments(store, nowIso);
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
      message:
        newlyMarked.length > 0
          ? `Synced ${submissions.length} submissions and marked ${newlyMarked.length} assigned problem(s) solved.`
          : `Synced ${submissions.length} recent submissions from LeetCode.`,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const isAuth = err instanceof LeetCodeAuthError;
    if (isAuth) {
      await handleAuthFailure(store, message);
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
