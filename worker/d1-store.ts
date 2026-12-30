import type { CoachStore } from '../shared/db-interface.ts';
import { DEFAULT_TOPICS, SEED_PROBLEMS } from '../shared/seed.ts';
import type {
  AgentRole,
  ChatChannel,
  ChatMessage,
  ChatRequestRecord,
  ChatRoutingState,
  CoachSettings,
  CompactPracticeSummary,
  DailyAssignment,
  DailyCheckIn,
  Difficulty,
  LearnerNote,
  LoginAttemptRecord,
  PatternMasteryRecord,
  Problem,
  ProblemStatementRecord,
  PushSubscriptionRecord,
  QuizSessionRecord,
  RevisionItem,
  RevisionReason,
  RevisionStatus,
  SolvedRecord,
  SolvedStatus,
  SubmissionRecord,
  SyncLogEntry,
  TopicDefinition,
  TutorThread,
  WeeklyPlan,
} from '../shared/types.ts';

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch?(statements: D1PreparedStatement[]): Promise<unknown[]>;
}

const DEFAULT_SETTINGS: CoachSettings = {
  topicOrder: DEFAULT_TOPICS.map((t) => t.topicSlug),
  dailyTarget: 2,
  morningReminderTime: '08:00',
  eveningPlanTime: '18:30',
  eveningReminderTime: '21:00',
  quietStartTime: '22:00',
  quietEndTime: '07:30',
  mondaySummaryTime: '08:00',
  timezone: 'Asia/Kolkata',
  importCursorSkip: 0,
  importCompleted: false,
  authWarning: null,
  publicSyncWarning: null,
  lastCookieWarningNotifiedAt: null,
  lastSuccessfulSyncAt: null,
  leetcodeUsername: null,
  profileTotalSolved: null,
  onboardingCompleted: false,
  onboardingProfile: null,
  examMode: { enabled: false, startDate: null, endDate: null, label: null },
  masteredTopicOverrides: [],
};

function parseArr<T>(raw: unknown): T[] {
  if (typeof raw !== 'string') return [];
  try {
    const val = JSON.parse(raw);
    return Array.isArray(val) ? (val as T[]) : [];
  } catch {
    return [];
  }
}

const D1_MAX_IN_PARAMS = 90;
const D1_MAX_BATCH_STATEMENTS = 100;

function chunkArray<T>(items: T[], size = D1_MAX_IN_PARAMS): T[][] {
  if (items.length === 0) return [];
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function uniqueStrings(items: string[]): string[] {
  return Array.from(new Set(items.filter(Boolean)));
}

const seededDbs = new WeakSet<D1Database>();

export class D1CoachStore implements CoachStore {
  constructor(private readonly db: D1Database) {}

  private async execBatch(statements: D1PreparedStatement[]): Promise<void> {
    if (statements.length === 0) return;
    if (typeof this.db.batch === 'function') {
      for (let i = 0; i < statements.length; i += D1_MAX_BATCH_STATEMENTS) {
        await this.db.batch(statements.slice(i, i + D1_MAX_BATCH_STATEMENTS));
      }
      return;
    }
    for (const stmt of statements) {
      await stmt.run();
    }
  }

  private mapProblem(r: Record<string, unknown>): Problem {
    return {
      slug: String(r.slug),
      frontendId: r.frontend_id == null ? null : Number(r.frontend_id),
      title: String(r.title),
      difficulty: String(r.difficulty) as Difficulty,
      topicTags: parseArr<string>(r.topic_tags),
      paidOnly: Number(r.paid_only) === 1,
      curatedTopic: r.curated_topic ? String(r.curated_topic) : null,
      curatedPattern: r.curated_pattern ? String(r.curated_pattern) : null,
      curatedOrder: r.curated_order == null ? null : Number(r.curated_order),
      validatedAt: r.validated_at ? String(r.validated_at) : null,
    };
  }

  private mapSolved(r: Record<string, unknown>): SolvedRecord {
    return {
      slug: String(r.slug),
      status: String(r.status) as SolvedStatus,
      firstAcceptedAt: r.first_accepted_at ? String(r.first_accepted_at) : null,
      lastAcceptedAt: r.last_accepted_at ? String(r.last_accepted_at) : null,
      failedAttempts: Number(r.failed_attempts ?? 0),
      lastFailedAt: r.last_failed_at ? String(r.last_failed_at) : null,
      updatedAt: String(r.updated_at),
    };
  }

  private prepareUpsertProblem(p: Problem): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO problems (slug, frontend_id, title, difficulty, topic_tags, paid_only, curated_topic, curated_pattern, curated_order, validated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(slug) DO UPDATE SET
           frontend_id = COALESCE(excluded.frontend_id, problems.frontend_id),
           title = excluded.title,
           difficulty = excluded.difficulty,
           topic_tags = excluded.topic_tags,
           paid_only = excluded.paid_only,
           curated_topic = COALESCE(problems.curated_topic, excluded.curated_topic),
           curated_pattern = COALESCE(problems.curated_pattern, excluded.curated_pattern),
           curated_order = COALESCE(problems.curated_order, excluded.curated_order),
           validated_at = COALESCE(excluded.validated_at, problems.validated_at)`
      )
      .bind(
        p.slug, p.frontendId, p.title, p.difficulty, JSON.stringify(p.topicTags),
        p.paidOnly ? 1 : 0, p.curatedTopic, p.curatedPattern, p.curatedOrder, p.validatedAt
      );
  }

  private prepareUpsertSolved(r: SolvedRecord): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO solved_records (slug, status, first_accepted_at, last_accepted_at, failed_attempts, last_failed_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(slug) DO UPDATE SET
           status = CASE
             WHEN solved_records.status = 'solved' OR excluded.status = 'solved' THEN 'solved'
             ELSE excluded.status
           END,
           first_accepted_at = COALESCE(solved_records.first_accepted_at, excluded.first_accepted_at),
           last_accepted_at = CASE
             WHEN excluded.last_accepted_at IS NULL THEN solved_records.last_accepted_at
             WHEN solved_records.last_accepted_at IS NULL THEN excluded.last_accepted_at
             WHEN excluded.last_accepted_at > solved_records.last_accepted_at THEN excluded.last_accepted_at
             ELSE solved_records.last_accepted_at
           END,
           failed_attempts = MAX(solved_records.failed_attempts, excluded.failed_attempts),
           last_failed_at = CASE
             WHEN excluded.last_failed_at IS NULL THEN solved_records.last_failed_at
             WHEN solved_records.last_failed_at IS NULL THEN excluded.last_failed_at
             WHEN excluded.last_failed_at > solved_records.last_failed_at THEN excluded.last_failed_at
             ELSE solved_records.last_failed_at
           END,
           updated_at = excluded.updated_at`
      )
      .bind(r.slug, r.status, r.firstAcceptedAt, r.lastAcceptedAt, r.failedAttempts, r.lastFailedAt, r.updatedAt);
  }

  private prepareInsertSubmission(s: SubmissionRecord): D1PreparedStatement {
    return this.db
      .prepare('INSERT OR IGNORE INTO submissions (id, slug, status_display, submitted_at, lang, is_accepted) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(s.id, s.slug, s.statusDisplay, s.submittedAt, s.lang, s.isAccepted ? 1 : 0);
  }

  private prepareUpsertAssignment(a: DailyAssignment): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO daily_assignments (id, date_key, slug, source, status, carry_over_from, revision_id, revision_stage, scheduled_at, completed_at, position, notes, pick_reason, ramp_for_slug)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET date_key = excluded.date_key, slug = excluded.slug, source = excluded.source, status = excluded.status, carry_over_from = excluded.carry_over_from, revision_id = excluded.revision_id, revision_stage = excluded.revision_stage, scheduled_at = excluded.scheduled_at, completed_at = excluded.completed_at, position = excluded.position, notes = excluded.notes, pick_reason = excluded.pick_reason, ramp_for_slug = excluded.ramp_for_slug`
      )
      .bind(
        a.id,
        a.dateKey,
        a.slug,
        a.source,
        a.status,
        a.carryOverFrom,
        a.revisionId,
        a.revisionStage,
        a.scheduledAt,
        a.completedAt,
        a.position,
        a.notes,
        a.pickReason ?? null,
        a.rampForSlug ?? null
      );
  }

  private prepareUpsertRevision(item: RevisionItem): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO revision_queue (id, slug, stage, due_date, scheduled_at, reason, status, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET stage = excluded.stage, due_date = excluded.due_date, scheduled_at = excluded.scheduled_at, reason = excluded.reason, status = excluded.status, completed_at = excluded.completed_at`
      )
      .bind(item.id, item.slug, item.stage, item.dueDate, item.scheduledAt, item.reason, item.status, item.completedAt);
  }

  async ensureSeeded(): Promise<void> {
    if (seededDbs.has(this.db)) return;

    // Single D1 query check — avoids ~112 queries on every request (free plan allows 50).
    const counts = await this.db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM topic_lists) AS topics,
           (SELECT COUNT(*) FROM problems WHERE curated_topic IS NOT NULL) AS seeded,
           (SELECT COUNT(*) FROM settings) AS settings`
      )
      .first();

    const topicCount = Number(counts?.topics ?? 0);
    const problemCount = Number(counts?.seeded ?? 0);
    const settingsCount = Number(counts?.settings ?? 0);

    if (
      topicCount >= DEFAULT_TOPICS.length &&
      problemCount >= SEED_PROBLEMS.length &&
      settingsCount > 0
    ) {
      seededDbs.add(this.db);
      return;
    }

    const statements: D1PreparedStatement[] = [];

    if (topicCount < DEFAULT_TOPICS.length) {
      for (const t of DEFAULT_TOPICS) {
        statements.push(
          this.db
            .prepare(
              `INSERT INTO topic_lists (topic_slug, name, sort_order, patterns)
               VALUES (?, ?, ?, ?)
               ON CONFLICT(topic_slug) DO UPDATE SET name = excluded.name, sort_order = excluded.sort_order, patterns = excluded.patterns`
            )
            .bind(t.topicSlug, t.name, t.sortOrder, JSON.stringify(t.patterns))
        );
      }
    }

    if (problemCount < SEED_PROBLEMS.length) {
      const counters = new Map<string, number>();
      for (const p of SEED_PROBLEMS) {
        const ord = (counters.get(p.topicSlug) ?? 0) + 1;
        counters.set(p.topicSlug, ord);
        statements.push(
          this.db
            .prepare(
              `INSERT INTO problems (slug, frontend_id, title, difficulty, topic_tags, paid_only, curated_topic, curated_pattern, curated_order, validated_at)
               VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, NULL)
               ON CONFLICT(slug) DO UPDATE SET curated_topic = excluded.curated_topic, curated_pattern = excluded.curated_pattern, curated_order = excluded.curated_order`
            )
            .bind(p.slug, p.frontendId, p.title, p.difficulty, JSON.stringify(p.tags), p.topicSlug, p.pattern, ord)
        );
      }
    }

    if (settingsCount === 0) {
      const now = new Date().toISOString();
      for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
        statements.push(
          this.db
            .prepare('INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
            .bind(k, JSON.stringify(v), now)
        );
      }
    }

    if (statements.length > 0) {
      if (typeof this.db.batch === 'function') {
        // Chunk into batches of 40 statements for safe D1 execution
        for (let i = 0; i < statements.length; i += 40) {
          await this.db.batch(statements.slice(i, i + 40));
        }
      } else {
        for (const stmt of statements) {
          await stmt.run();
        }
      }
    }

    seededDbs.add(this.db);
  }

  async listTopics(): Promise<TopicDefinition[]> {
    const { results } = await this.db
      .prepare('SELECT topic_slug, name, sort_order, patterns FROM topic_lists ORDER BY sort_order ASC')
      .all();
    return results.map((r) => ({
      topicSlug: String(r.topic_slug),
      name: String(r.name),
      sortOrder: Number(r.sort_order),
      patterns: parseArr<string>(r.patterns),
    }));
  }

  async listProblems(): Promise<Problem[]> {
    const { results } = await this.db.prepare('SELECT * FROM problems').all();
    return results.map((r) => this.mapProblem(r));
  }

  async getProblem(slug: string): Promise<Problem | null> {
    const r = await this.db.prepare('SELECT * FROM problems WHERE slug = ?').bind(slug).first();
    return r ? this.mapProblem(r) : null;
  }

  async getProblemsBySlugs(slugs: string[]): Promise<Problem[]> {
    const unique = uniqueStrings(slugs);
    if (unique.length === 0) return [];
    const out: Problem[] = [];
    for (const chunk of chunkArray(unique)) {
      const placeholders = chunk.map(() => '?').join(', ');
      const { results } = await this.db
        .prepare(`SELECT * FROM problems WHERE slug IN (${placeholders})`)
        .bind(...chunk)
        .all();
      for (const r of results) out.push(this.mapProblem(r));
    }
    return out;
  }

  async listTrackedSlugsMissingMetadata(limit = 10): Promise<string[]> {
    const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
    const { results } = await this.db
      .prepare(
        `SELECT sr.slug
         FROM solved_records sr
         LEFT JOIN problems p ON p.slug = sr.slug
         WHERE p.slug IS NULL
            OR p.frontend_id IS NULL
            OR p.topic_tags = '[]'
            OR p.validated_at IS NULL
         ORDER BY
           CASE
             WHEN p.slug IS NULL OR p.frontend_id IS NULL OR p.topic_tags = '[]' THEN 0
             ELSE 1
           END,
           sr.updated_at DESC
         LIMIT ?`
      )
      .bind(safeLimit)
      .all();
    return results.map((r) => String(r.slug));
  }

  async upsertProblem(p: Problem): Promise<void> {
    await this.prepareUpsertProblem(p).run();
  }

  async upsertProblemsBulk(problems: Problem[]): Promise<void> {
    if (problems.length === 0) return;
    await this.execBatch(problems.map((p) => this.prepareUpsertProblem(p)));
  }

  async listSolvedRecords(): Promise<SolvedRecord[]> {
    const { results } = await this.db.prepare('SELECT * FROM solved_records').all();
    return results.map((r) => this.mapSolved(r));
  }

  async getSolvedRecord(slug: string): Promise<SolvedRecord | null> {
    const r = await this.db.prepare('SELECT * FROM solved_records WHERE slug = ?').bind(slug).first();
    return r ? this.mapSolved(r) : null;
  }

  async getSolvedRecordsBySlugs(slugs: string[]): Promise<SolvedRecord[]> {
    const unique = uniqueStrings(slugs);
    if (unique.length === 0) return [];
    const out: SolvedRecord[] = [];
    for (const chunk of chunkArray(unique)) {
      const placeholders = chunk.map(() => '?').join(', ');
      const { results } = await this.db
        .prepare(`SELECT * FROM solved_records WHERE slug IN (${placeholders})`)
        .bind(...chunk)
        .all();
      for (const r of results) out.push(this.mapSolved(r));
    }
    return out;
  }

  async upsertSolvedRecord(r: SolvedRecord): Promise<void> {
    await this.prepareUpsertSolved(r).run();
  }

  async upsertSolvedRecordsBulk(records: SolvedRecord[]): Promise<void> {
    if (records.length === 0) return;
    await this.execBatch(records.map((r) => this.prepareUpsertSolved(r)));
  }

  async getExistingSubmissionIds(ids: string[]): Promise<Set<string>> {
    const unique = uniqueStrings(ids);
    const found = new Set<string>();
    if (unique.length === 0) return found;
    for (const chunk of chunkArray(unique)) {
      const placeholders = chunk.map(() => '?').join(', ');
      const { results } = await this.db
        .prepare(`SELECT id FROM submissions WHERE id IN (${placeholders})`)
        .bind(...chunk)
        .all();
      for (const r of results) found.add(String(r.id));
    }
    return found;
  }

  async insertSubmission(s: SubmissionRecord): Promise<boolean> {
    const res = await this.prepareInsertSubmission(s).run();
    return Number(res.meta?.changes ?? 0) > 0;
  }

  async insertSubmissionsBulk(subs: SubmissionRecord[]): Promise<void> {
    if (subs.length === 0) return;
    await this.execBatch(subs.map((s) => this.prepareInsertSubmission(s)));
  }

  async listRecentSubmissions(slug?: string, limit = 50): Promise<SubmissionRecord[]> {
    const stmt = slug
      ? this.db.prepare('SELECT * FROM submissions WHERE slug = ? ORDER BY submitted_at DESC LIMIT ?').bind(slug, limit)
      : this.db.prepare('SELECT * FROM submissions ORDER BY submitted_at DESC LIMIT ?').bind(limit);
    const { results } = await stmt.all();
    return results.map((r) => ({
      id: String(r.id),
      slug: String(r.slug),
      statusDisplay: String(r.status_display),
      submittedAt: String(r.submitted_at),
      lang: r.lang ? String(r.lang) : null,
      isAccepted: Number(r.is_accepted) === 1,
    }));
  }

  async listAcceptedSubmissionTimestamps(sinceIso?: string): Promise<string[]> {
    const stmt = sinceIso
      ? this.db
          .prepare('SELECT submitted_at FROM submissions WHERE is_accepted = 1 AND submitted_at >= ? ORDER BY submitted_at DESC')
          .bind(sinceIso)
      : this.db.prepare('SELECT submitted_at FROM submissions WHERE is_accepted = 1 ORDER BY submitted_at DESC');
    const { results } = await stmt.all();
    return results.map((r) => String(r.submitted_at));
  }

  async getCompactPracticeSummary(): Promise<CompactPracticeSummary> {
    const [recordsRes, revisionsRes] = await Promise.all([
      this.db
        .prepare(
          `SELECT sr.slug AS slug, sr.status AS status, sr.failed_attempts AS failed_attempts,
                  sr.last_accepted_at AS last_accepted_at,
                  p.frontend_id AS frontend_id, p.title AS title, p.difficulty AS difficulty,
                  p.validated_at AS validated_at, p.topic_tags AS topic_tags,
                  p.curated_topic AS curated_topic, p.curated_pattern AS curated_pattern
           FROM solved_records sr
           LEFT JOIN problems p ON p.slug = sr.slug
           WHERE sr.status IN ('solved', 'attempted')
           ORDER BY CASE WHEN p.frontend_id IS NULL THEN 1 ELSE 0 END, p.frontend_id ASC, sr.slug ASC`
        )
        .all(),
      this.db
        .prepare(
          `SELECT r.slug AS slug, r.stage AS stage, r.due_date AS due_date, r.reason AS reason,
                  p.frontend_id AS frontend_id, p.title AS title, p.difficulty AS difficulty,
                  p.validated_at AS validated_at, p.topic_tags AS topic_tags,
                  p.curated_topic AS curated_topic, p.curated_pattern AS curated_pattern
           FROM revision_queue r
           LEFT JOIN problems p ON p.slug = r.slug
           WHERE r.status IN ('pending', 'assigned')
           ORDER BY r.due_date ASC
           LIMIT 50`
        )
        .all(),
    ]);

    const parseTags = (raw: unknown): string[] => {
      try {
        const parsed = JSON.parse(String(raw ?? '[]'));
        return Array.isArray(parsed) ? parsed.map((t) => String(t)).filter(Boolean) : [];
      } catch {
        return [];
      }
    };

    const getVerifiedDiff = (r: Record<string, unknown>, tags: string[]): Difficulty | null => {
      const diffRaw = r.difficulty ? String(r.difficulty) : null;
      if (diffRaw !== 'Easy' && diffRaw !== 'Medium' && diffRaw !== 'Hard') return null;
      const hasValidated = r.validated_at != null && String(r.validated_at).length > 0;
      const hasId = r.frontend_id != null;
      if (hasValidated) {
        if (!hasId && tags.length === 0) return null;
        return diffRaw;
      }
      if (r.curated_topic && hasId) return diffRaw;
      return null;
    };

    const pickPattern = (r: Record<string, unknown>, tags: string[]): string | null => {
      if (r.curated_pattern) return String(r.curated_pattern);
      if (tags.length > 0) return tags[0];
      return r.curated_topic ? String(r.curated_topic) : null;
    };

    let easySolved = 0;
    let mediumSolved = 0;
    let hardSolved = 0;
    let unknownDifficultySolved = 0;
    const solvedItems: CompactPracticeSummary['solvedItems'] = [];
    const attemptedItems: CompactPracticeSummary['attemptedItems'] = [];
    const struggledProblems: CompactPracticeSummary['struggledProblems'] = [];

    for (const r of recordsRes.results) {
      const status = String(r.status) as SolvedStatus;
      const tags = parseTags(r.topic_tags);
      const diff = getVerifiedDiff(r, tags);
      const pattern = pickPattern(r, tags);
      const frontendId = r.frontend_id == null ? null : Number(r.frontend_id);
      const title = r.title ? String(r.title) : null;
      const failedAttempts = Number(r.failed_attempts ?? 0);

      if (failedAttempts > 0) {
        struggledProblems.push({
          slug: String(r.slug),
          status,
          failedAttempts,
          pattern,
        });
      }

      if (status === 'solved') {
        if (diff === 'Easy') easySolved++;
        else if (diff === 'Medium') mediumSolved++;
        else if (diff === 'Hard') hardSolved++;
        else unknownDifficultySolved++;
        solvedItems.push({
          slug: String(r.slug),
          frontendId,
          title,
          difficulty: diff,
          topicTags: tags,
          curatedTopic: r.curated_topic ? String(r.curated_topic) : null,
          pattern,
          lastAcceptedAt: r.last_accepted_at ? String(r.last_accepted_at) : null,
        });
      } else if (status === 'attempted') {
        attemptedItems.push({
          slug: String(r.slug),
          frontendId,
          title,
          difficulty: diff,
          failedAttempts,
          pattern,
        });
      }
    }

    struggledProblems.sort((a, b) => b.failedAttempts - a.failedAttempts);
    attemptedItems.sort((a, b) => b.failedAttempts - a.failedAttempts);

    const activeRevisionItems: CompactPracticeSummary['activeRevisionItems'] = revisionsRes.results.map(
      (r) => {
        const tags = parseTags(r.topic_tags);
        return {
          slug: String(r.slug),
          frontendId: r.frontend_id == null ? null : Number(r.frontend_id),
          title: r.title ? String(r.title) : null,
          difficulty: getVerifiedDiff(r, tags),
          stage: Number(r.stage ?? 1),
          dueDate: String(r.due_date ?? ''),
          reason: String(r.reason ?? 'marked_hard') as RevisionReason,
          pattern: pickPattern(r, tags),
        };
      }
    );

    return {
      solvedTracked: solvedItems.length,
      easySolved,
      mediumSolved,
      hardSolved,
      unknownDifficultySolved,
      attemptedCount: attemptedItems.length,
      pendingRevisionsCount: activeRevisionItems.length,
      struggledProblems: struggledProblems.slice(0, 25),
      activeRevisionProblems: activeRevisionItems.slice(0, 25).map((r) => ({
        slug: r.slug,
        pattern: r.pattern,
      })),
      solvedItems,
      attemptedItems,
      activeRevisionItems,
    };
  }

  async getWeeklyPlan(weekStart: string): Promise<WeeklyPlan | null> {
    const r = await this.db.prepare('SELECT * FROM weekly_plans WHERE week_start = ?').bind(weekStart).first();
    if (!r) return null;
    return {
      weekStart: String(r.week_start),
      topicSlug: String(r.topic_slug),
      status: String(r.status) as WeeklyPlan['status'],
      summaryText: r.summary_text ? String(r.summary_text) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  async upsertWeeklyPlan(plan: WeeklyPlan): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO weekly_plans (week_start, topic_slug, status, summary_text, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(week_start) DO UPDATE SET topic_slug = excluded.topic_slug, status = excluded.status, summary_text = excluded.summary_text, updated_at = excluded.updated_at`
      )
      .bind(plan.weekStart, plan.topicSlug, plan.status, plan.summaryText, plan.createdAt, plan.updatedAt)
      .run();
  }

  async listWeeklyPlans(limit = 12): Promise<WeeklyPlan[]> {
    const { results } = await this.db.prepare('SELECT * FROM weekly_plans ORDER BY week_start DESC LIMIT ?').bind(limit).all();
    return results.map((r) => ({
      weekStart: String(r.week_start),
      topicSlug: String(r.topic_slug),
      status: String(r.status) as WeeklyPlan['status'],
      summaryText: r.summary_text ? String(r.summary_text) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  private mapAssignment(r: Record<string, unknown>): DailyAssignment {
    return {
      id: String(r.id),
      dateKey: String(r.date_key),
      slug: String(r.slug),
      source: String(r.source) as DailyAssignment['source'],
      status: String(r.status) as DailyAssignment['status'],
      carryOverFrom: r.carry_over_from ? String(r.carry_over_from) : null,
      revisionId: r.revision_id ? String(r.revision_id) : null,
      revisionStage: r.revision_stage == null ? null : Number(r.revision_stage),
      scheduledAt: String(r.scheduled_at),
      completedAt: r.completed_at ? String(r.completed_at) : null,
      position: Number(r.position ?? 0),
      notes: r.notes ? String(r.notes) : null,
      pickReason: r.pick_reason ? String(r.pick_reason) : null,
      rampForSlug: r.ramp_for_slug ? String(r.ramp_for_slug) : null,
    };
  }

  async listAssignmentsByDate(dateKey: string): Promise<DailyAssignment[]> {
    const { results } = await this.db.prepare('SELECT * FROM daily_assignments WHERE date_key = ? ORDER BY position ASC').bind(dateKey).all();
    return results.map((r) => this.mapAssignment(r));
  }

  async listAssignmentsInRange(startDate: string, endDate: string): Promise<DailyAssignment[]> {
    const { results } = await this.db.prepare('SELECT * FROM daily_assignments WHERE date_key >= ? AND date_key <= ? ORDER BY date_key ASC, position ASC').bind(startDate, endDate).all();
    return results.map((r) => this.mapAssignment(r));
  }

  async listPendingAssignmentsBefore(dateKey: string): Promise<DailyAssignment[]> {
    const { results } = await this.db.prepare("SELECT * FROM daily_assignments WHERE date_key < ? AND status = 'pending' ORDER BY date_key ASC, position ASC").bind(dateKey).all();
    return results.map((r) => this.mapAssignment(r));
  }

  async listAllCompletedAssignmentDates(): Promise<string[]> {
    const { results } = await this.db.prepare("SELECT DISTINCT date_key FROM daily_assignments WHERE status = 'solved'").all();
    return results.map((r) => String(r.date_key));
  }

  async getAssignment(id: string): Promise<DailyAssignment | null> {
    const r = await this.db.prepare('SELECT * FROM daily_assignments WHERE id = ?').bind(id).first();
    return r ? this.mapAssignment(r) : null;
  }

  async upsertAssignment(a: DailyAssignment): Promise<void> {
    await this.prepareUpsertAssignment(a).run();
  }

  async upsertAssignmentsBulk(items: DailyAssignment[]): Promise<void> {
    if (items.length === 0) return;
    await this.execBatch(items.map((a) => this.prepareUpsertAssignment(a)));
  }

  async deleteAssignment(id: string): Promise<void> {
    await this.db.prepare('DELETE FROM daily_assignments WHERE id = ?').bind(id).run();
  }

  private mapRevision(r: Record<string, unknown>): RevisionItem {
    return {
      id: String(r.id),
      slug: String(r.slug),
      stage: Number(r.stage ?? 1),
      dueDate: String(r.due_date),
      scheduledAt: String(r.scheduled_at),
      reason: String(r.reason) as RevisionReason,
      status: String(r.status) as RevisionStatus,
      completedAt: r.completed_at ? String(r.completed_at) : null,
    };
  }

  async listRevisions(): Promise<RevisionItem[]> {
    const { results } = await this.db.prepare('SELECT * FROM revision_queue ORDER BY due_date ASC').all();
    return results.map((r) => this.mapRevision(r));
  }

  async listDueRevisions(dateKey: string): Promise<RevisionItem[]> {
    const { results } = await this.db.prepare("SELECT * FROM revision_queue WHERE status = 'pending' AND due_date <= ? ORDER BY due_date ASC, stage ASC").bind(dateKey).all();
    return results.map((r) => this.mapRevision(r));
  }

  async getRevision(id: string): Promise<RevisionItem | null> {
    const r = await this.db.prepare('SELECT * FROM revision_queue WHERE id = ?').bind(id).first();
    return r ? this.mapRevision(r) : null;
  }

  async upsertRevision(item: RevisionItem): Promise<void> {
    await this.prepareUpsertRevision(item).run();
  }

  async upsertRevisionsBulk(items: RevisionItem[]): Promise<void> {
    if (items.length === 0) return;
    await this.execBatch(items.map((item) => this.prepareUpsertRevision(item)));
  }

  async listChatMessages(limit = 60): Promise<ChatMessage[]> {
    const { results } = await this.db.prepare('SELECT * FROM (SELECT * FROM chat_messages ORDER BY created_at DESC LIMIT ?) ORDER BY created_at ASC').bind(limit).all();
    return results.map((r) => ({
      id: String(r.id),
      role: String(r.role) as ChatMessage['role'],
      content: String(r.content),
      toolEvents: parseArr(r.tool_events),
      changedEntities: parseArr<string>(r.changed_entities),
      origin: (r.origin ? String(r.origin) : r.role === 'user' ? 'user' : 'assistant') as ChatMessage['origin'],
      mood: r.mood ? (String(r.mood) as ChatMessage['mood']) : null,
      createdAt: String(r.created_at),
    }));
  }

  async appendChatMessage(msg: ChatMessage): Promise<void> {
    await this.db
      .prepare('INSERT INTO chat_messages (id, role, content, tool_events, changed_entities, origin, mood, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(
        msg.id,
        msg.role,
        msg.content,
        JSON.stringify(msg.toolEvents),
        JSON.stringify(msg.changedEntities),
        msg.origin ?? (msg.role === 'user' ? 'user' : 'assistant'),
        msg.mood ?? null,
        msg.createdAt
      )
      .run();
  }

  async clearChatMessages(): Promise<void> {
    await this.db.prepare('DELETE FROM chat_messages').run();
  }

  async listPushSubscriptions(): Promise<PushSubscriptionRecord[]> {
    const { results } = await this.db.prepare('SELECT * FROM push_subscriptions').all();
    return results.map((r) => ({
      endpoint: String(r.endpoint),
      p256dh: String(r.p256dh),
      auth: String(r.auth),
      deviceLabel: r.device_label ? String(r.device_label) : null,
      createdAt: String(r.created_at),
      lastUsedAt: r.last_used_at ? String(r.last_used_at) : null,
    }));
  }

  async upsertPushSubscription(sub: PushSubscriptionRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO push_subscriptions (endpoint, p256dh, auth, device_label, created_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, last_used_at = excluded.last_used_at`
      )
      .bind(sub.endpoint, sub.p256dh, sub.auth, sub.deviceLabel, sub.createdAt, sub.lastUsedAt)
      .run();
  }

  async deletePushSubscription(endpoint: string): Promise<void> {
    await this.db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(endpoint).run();
  }

  async getSettings(): Promise<CoachSettings> {
    const { results } = await this.db.prepare('SELECT key, value FROM settings').all();
    const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS };
    for (const r of results) {
      try {
        merged[String(r.key)] = JSON.parse(String(r.value));
      } catch {
        // keep default
      }
    }
    const rawTarget = Number(merged.dailyTarget);
    merged.dailyTarget = Number.isFinite(rawTarget)
      ? Math.max(1, Math.min(6, Math.round(rawTarget)))
      : DEFAULT_SETTINGS.dailyTarget;
    if (typeof merged.mondaySummaryTime !== 'string' || !/^\d{2}:\d{2}$/.test(merged.mondaySummaryTime)) {
      merged.mondaySummaryTime = DEFAULT_SETTINGS.mondaySummaryTime;
    }
    return merged as unknown as CoachSettings;
  }

  async updateSettings(patch: Partial<CoachSettings>): Promise<CoachSettings> {
    const now = new Date().toISOString();
    const statements: D1PreparedStatement[] = [];
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      statements.push(
        this.db
          .prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
          .bind(k, JSON.stringify(v), now)
      );
    }
    await this.execBatch(statements);
    return this.getSettings();
  }

  async insertSyncLog(e: SyncLogEntry): Promise<void> {
    await this.db
      .prepare('INSERT INTO sync_log (id, mode, status, started_at, finished_at, fetched_count, solved_count, cursor_skip, error_message) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(e.id, e.mode, e.status, e.startedAt, e.finishedAt, e.fetchedCount, e.solvedCount, e.cursorSkip, e.errorMessage)
      .run();
  }

  async updateSyncLog(e: SyncLogEntry): Promise<void> {
    await this.db
      .prepare('UPDATE sync_log SET status = ?, finished_at = ?, fetched_count = ?, solved_count = ?, cursor_skip = ?, error_message = ? WHERE id = ?')
      .bind(e.status, e.finishedAt, e.fetchedCount, e.solvedCount, e.cursorSkip, e.errorMessage, e.id)
      .run();
  }

  async listSyncLogs(limit = 15): Promise<SyncLogEntry[]> {
    const { results } = await this.db.prepare('SELECT * FROM sync_log ORDER BY started_at DESC LIMIT ?').bind(limit).all();
    return results.map((r) => ({
      id: String(r.id),
      mode: String(r.mode) as SyncLogEntry['mode'],
      status: String(r.status) as SyncLogEntry['status'],
      startedAt: String(r.started_at),
      finishedAt: r.finished_at ? String(r.finished_at) : null,
      fetchedCount: Number(r.fetched_count ?? 0),
      solvedCount: Number(r.solved_count ?? 0),
      cursorSkip: Number(r.cursor_skip ?? 0),
      errorMessage: r.error_message ? String(r.error_message) : null,
    }));
  }

  async hasNotificationBeenSent(key: string): Promise<boolean> {
    const r = await this.db.prepare('SELECT dedupe_key FROM notification_log WHERE dedupe_key = ?').bind(key).first();
    return Boolean(r);
  }

  async getRecentNotificationKeys(sinceIso: string): Promise<string[]> {
    const { results } = await this.db
      .prepare('SELECT dedupe_key FROM notification_log WHERE sent_at >= ?')
      .bind(sinceIso)
      .all();
    return results.map((r) => String(r.dedupe_key));
  }

  async recordNotificationSent(key: string, kind: string, count: number): Promise<void> {
    await this.db
      .prepare('INSERT OR REPLACE INTO notification_log (dedupe_key, kind, sent_at, recipient_count) VALUES (?, ?, ?, ?)')
      .bind(key, kind, new Date().toISOString(), count)
      .run();
  }

  async getAuthConfig(): Promise<{ passphraseHash: string; salt: string; updatedAt: string } | null> {
    const r = await this.db.prepare('SELECT passphrase_hash, salt, updated_at FROM auth_config WHERE id = 1').first();
    if (!r) return null;
    return { passphraseHash: String(r.passphrase_hash), salt: String(r.salt), updatedAt: String(r.updated_at) };
  }

  async setAuthConfig(hash: string, salt: string): Promise<void> {
    await this.db
      .prepare('INSERT INTO auth_config (id, passphrase_hash, salt, updated_at) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET passphrase_hash = excluded.passphrase_hash, salt = excluded.salt, updated_at = excluded.updated_at')
      .bind(hash, salt, new Date().toISOString())
      .run();
  }

  async createSession(tokenHash: string, expiresAt: string): Promise<void> {
    await this.db.prepare('INSERT INTO sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)').bind(tokenHash, new Date().toISOString(), expiresAt).run();
  }

  async hasValidSession(tokenHash: string, nowIso: string): Promise<boolean> {
    const r = await this.db.prepare('SELECT token_hash FROM sessions WHERE token_hash = ? AND expires_at > ?').bind(tokenHash, nowIso).first();
    return Boolean(r);
  }

  async deleteSession(tokenHash: string): Promise<void> {
    await this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
  }

  async listLearnerNotes(limit = 50): Promise<LearnerNote[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM learner_notes ORDER BY updated_at DESC LIMIT ?')
      .bind(limit)
      .all();
    return results.map((r) => ({
      id: String(r.id),
      category: String(r.category) as LearnerNote['category'],
      content: String(r.content),
      topic: r.topic ? String(r.topic) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  async upsertLearnerNote(note: LearnerNote): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO learner_notes (id, category, content, topic, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET category = excluded.category, content = excluded.content, topic = excluded.topic, updated_at = excluded.updated_at`
      )
      .bind(note.id, note.category, note.content, note.topic, note.createdAt, note.updatedAt)
      .run();
  }

  async deleteLearnerNote(id: string): Promise<boolean> {
    const res = await this.db.prepare('DELETE FROM learner_notes WHERE id = ?').bind(id).run();
    return Number(res.meta?.changes ?? 0) > 0;
  }

  async getDailyCheckIn(dateKey: string): Promise<DailyCheckIn | null> {
    const r = await this.db
      .prepare('SELECT * FROM daily_check_ins WHERE date_key = ?')
      .bind(dateKey)
      .first();
    if (!r) return null;
    return {
      dateKey: String(r.date_key),
      kind: String(r.kind) as DailyCheckIn['kind'],
      summary: String(r.summary ?? ''),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  async listDailyCheckIns(startDate: string, endDate: string): Promise<DailyCheckIn[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM daily_check_ins WHERE date_key >= ? AND date_key <= ? ORDER BY date_key DESC')
      .bind(startDate, endDate)
      .all();
    return results.map((r) => ({
      dateKey: String(r.date_key),
      kind: String(r.kind) as DailyCheckIn['kind'],
      summary: String(r.summary ?? ''),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  async upsertDailyCheckIn(entry: DailyCheckIn): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO daily_check_ins (date_key, kind, summary, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(date_key) DO UPDATE SET kind = excluded.kind, summary = excluded.summary, updated_at = excluded.updated_at`
      )
      .bind(entry.dateKey, entry.kind, entry.summary, entry.createdAt, entry.updatedAt)
      .run();
  }

  async tryClaimTelegramUpdate(updateId: number, nowIso: string = new Date().toISOString()): Promise<boolean> {
    const res = await this.db
      .prepare('INSERT OR IGNORE INTO telegram_processed_updates (update_id, processed_at) VALUES (?, ?)')
      .bind(updateId, nowIso)
      .run();
    return Number(res.meta?.changes ?? 0) > 0;
  }

  async getLoginAttempt(key: string): Promise<LoginAttemptRecord | null> {
    const r = await this.db.prepare('SELECT * FROM login_attempts WHERE key = ?').bind(key).first();
    if (!r) return null;
    return {
      key: String(r.key),
      failedCount: Number(r.failed_count ?? 0),
      firstFailedAt: r.first_failed_at ? String(r.first_failed_at) : null,
      lockedUntil: r.locked_until ? String(r.locked_until) : null,
      updatedAt: String(r.updated_at),
    };
  }

  async upsertLoginAttempt(record: LoginAttemptRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO login_attempts (key, failed_count, first_failed_at, locked_until, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           failed_count = excluded.failed_count,
           first_failed_at = excluded.first_failed_at,
           locked_until = excluded.locked_until,
           updated_at = excluded.updated_at`
      )
      .bind(
        record.key,
        record.failedCount,
        record.firstFailedAt,
        record.lockedUntil,
        record.updatedAt
      )
      .run();
  }

  async deleteLoginAttempt(key: string): Promise<void> {
    await this.db.prepare('DELETE FROM login_attempts WHERE key = ?').bind(key).run();
  }

  private mapChatRequest(r: Record<string, unknown>): ChatRequestRecord {
    return {
      requestId: String(r.request_id),
      status: String(r.status) as ChatRequestRecord['status'],
      userMessage: String(r.user_message ?? ''),
      userMessageId: r.user_message_id ? String(r.user_message_id) : null,
      changedEntities: parseArr<string>(r.changed_entities),
      errorMessage: r.error_message ? String(r.error_message) : null,
      agentRole: (r.agent_role === 'tutor' ? 'tutor' : 'main') as AgentRole,
      problemSlug: r.problem_slug ? String(r.problem_slug) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  async getChatRequest(requestId: string): Promise<ChatRequestRecord | null> {
    const r = await this.db
      .prepare('SELECT * FROM chat_requests WHERE request_id = ?')
      .bind(requestId)
      .first();
    return r ? this.mapChatRequest(r) : null;
  }

  async getLatestChatRequest(): Promise<ChatRequestRecord | null> {
    const r = await this.db
      .prepare('SELECT * FROM chat_requests ORDER BY created_at DESC LIMIT 1')
      .first();
    return r ? this.mapChatRequest(r) : null;
  }

  async upsertChatRequest(record: ChatRequestRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO chat_requests (
           request_id, status, user_message, user_message_id, changed_entities,
           error_message, agent_role, problem_slug, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(request_id) DO UPDATE SET
           status = excluded.status,
           user_message_id = COALESCE(excluded.user_message_id, chat_requests.user_message_id),
           changed_entities = excluded.changed_entities,
           error_message = excluded.error_message,
           agent_role = excluded.agent_role,
           problem_slug = excluded.problem_slug,
           updated_at = excluded.updated_at`
      )
      .bind(
        record.requestId,
        record.status,
        record.userMessage,
        record.userMessageId,
        JSON.stringify(record.changedEntities),
        record.errorMessage,
        record.agentRole ?? 'main',
        record.problemSlug ?? null,
        record.createdAt,
        record.updatedAt
      )
      .run();
  }

  private mapTutorThread(r: Record<string, unknown>): TutorThread {
    return {
      id: String(r.id),
      problemSlug: String(r.problem_slug),
      problemTitle: String(r.problem_title),
      hintsUsed: Number(r.hints_used ?? 0),
      hintStep: Number(r.hint_step ?? 0),
      triedAsked: Number(r.tried_asked ?? 0) === 1,
      lessonOffered: Number(r.lesson_offered ?? 0) === 1,
      stuckSummary: r.stuck_summary ? String(r.stuck_summary) : null,
      activeCycle: Number(r.active_cycle ?? 1),
      revisionFolded: Number(r.revision_folded ?? 0) === 1,
      lastRevisionId: r.last_revision_id ? String(r.last_revision_id) : null,
      lastMessageAt: String(r.last_message_at),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      frontendId: r.frontend_id == null ? undefined : Number(r.frontend_id),
      difficulty: r.difficulty ? (String(r.difficulty) as Difficulty) : undefined,
      messageCount: r.message_count == null ? undefined : Number(r.message_count),
      hasFoldedHistory: Number(r.older_count ?? 0) > 0,
    };
  }

  async getTutorThread(problemSlug: string): Promise<TutorThread | null> {
    const r = await this.db
      .prepare(
        `SELECT t.*,
                p.frontend_id AS frontend_id,
                p.difficulty AS difficulty,
                (SELECT COUNT(*) FROM tutor_messages m WHERE m.thread_id = t.id AND m.cycle = t.active_cycle) AS message_count,
                (SELECT COUNT(*) FROM tutor_messages m WHERE m.thread_id = t.id AND m.cycle < t.active_cycle) AS older_count
         FROM tutor_threads t
         LEFT JOIN problems p ON p.slug = t.problem_slug
         WHERE t.problem_slug = ?`
      )
      .bind(problemSlug)
      .first();
    return r ? this.mapTutorThread(r) : null;
  }

  async listTutorThreads(limit = 50): Promise<TutorThread[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const { results } = await this.db
      .prepare(
        `SELECT t.*,
                p.frontend_id AS frontend_id,
                p.difficulty AS difficulty,
                (SELECT COUNT(*) FROM tutor_messages m WHERE m.thread_id = t.id AND m.cycle = t.active_cycle) AS message_count,
                (SELECT COUNT(*) FROM tutor_messages m WHERE m.thread_id = t.id AND m.cycle < t.active_cycle) AS older_count
         FROM tutor_threads t
         LEFT JOIN problems p ON p.slug = t.problem_slug
         ORDER BY t.last_message_at DESC
         LIMIT ?`
      )
      .bind(safeLimit)
      .all();
    return results.map((r) => this.mapTutorThread(r));
  }

  async upsertTutorThread(thread: TutorThread): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO tutor_threads (
           id, problem_slug, problem_title, hints_used, hint_step, tried_asked, lesson_offered,
           stuck_summary, active_cycle, revision_folded, last_revision_id,
           last_message_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(problem_slug) DO UPDATE SET
           problem_title = excluded.problem_title,
           hints_used = excluded.hints_used,
           hint_step = excluded.hint_step,
           tried_asked = excluded.tried_asked,
           lesson_offered = excluded.lesson_offered,
           stuck_summary = excluded.stuck_summary,
           active_cycle = excluded.active_cycle,
           revision_folded = excluded.revision_folded,
           last_revision_id = excluded.last_revision_id,
           last_message_at = excluded.last_message_at,
           updated_at = excluded.updated_at`
      )
      .bind(
        thread.id,
        thread.problemSlug,
        thread.problemTitle,
        thread.hintsUsed,
        thread.hintStep ?? 0,
        thread.triedAsked ? 1 : 0,
        thread.lessonOffered ? 1 : 0,
        thread.stuckSummary,
        thread.activeCycle,
        thread.revisionFolded ? 1 : 0,
        thread.lastRevisionId,
        thread.lastMessageAt,
        thread.createdAt,
        thread.updatedAt
      )
      .run();
  }

  async listTutorMessages(
    threadId: string,
    opts?: { cycle?: number; excludeCycle?: number; limit?: number }
  ): Promise<ChatMessage[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(opts?.limit ?? 80)));
    let stmt: D1PreparedStatement;
    if (opts?.cycle != null) {
      stmt = this.db
        .prepare(
          `SELECT * FROM (
             SELECT * FROM tutor_messages WHERE thread_id = ? AND cycle = ?
             ORDER BY created_at DESC LIMIT ?
           ) ORDER BY created_at ASC`
        )
        .bind(threadId, opts.cycle, safeLimit);
    } else if (opts?.excludeCycle != null) {
      stmt = this.db
        .prepare(
          `SELECT * FROM (
             SELECT * FROM tutor_messages WHERE thread_id = ? AND cycle != ?
             ORDER BY created_at DESC LIMIT ?
           ) ORDER BY created_at ASC`
        )
        .bind(threadId, opts.excludeCycle, safeLimit);
    } else {
      stmt = this.db
        .prepare(
          `SELECT * FROM (
             SELECT * FROM tutor_messages WHERE thread_id = ?
             ORDER BY created_at DESC LIMIT ?
           ) ORDER BY created_at ASC`
        )
        .bind(threadId, safeLimit);
    }
    const { results } = await stmt.all();
    return results.map((r) => ({
      id: String(r.id),
      role: String(r.role) as ChatMessage['role'],
      content: String(r.content),
      toolEvents: parseArr(r.tool_events_json),
      changedEntities: parseArr<string>(r.changed_entities_json),
      origin: (r.role === 'user' ? 'user' : 'assistant') as ChatMessage['origin'],
      mood: r.mood ? (String(r.mood) as ChatMessage['mood']) : null,
      agentRole: 'tutor' as AgentRole,
      problemSlug: String(r.problem_slug),
      cycle: Number(r.cycle ?? 1),
      createdAt: String(r.created_at),
    }));
  }

  async appendTutorMessage(
    threadId: string,
    msg: ChatMessage & { problemSlug: string; cycle: number }
  ): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO tutor_messages (
           id, thread_id, problem_slug, cycle, role, content,
           tool_events_json, changed_entities_json, mood, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        msg.id,
        threadId,
        msg.problemSlug,
        msg.cycle,
        msg.role,
        msg.content,
        JSON.stringify(msg.toolEvents),
        JSON.stringify(msg.changedEntities),
        msg.mood ?? null,
        msg.createdAt
      )
      .run();
  }

  async clearTutorMessages(threadId: string, cycle?: number): Promise<void> {
    if (cycle != null) {
      await this.db
        .prepare('DELETE FROM tutor_messages WHERE thread_id = ? AND cycle = ?')
        .bind(threadId, cycle)
        .run();
    } else {
      await this.db.prepare('DELETE FROM tutor_messages WHERE thread_id = ?').bind(threadId).run();
    }
  }

  async getChatRoutingState(channel: ChatChannel): Promise<ChatRoutingState | null> {
    const r = await this.db
      .prepare('SELECT * FROM chat_routing_state WHERE channel = ?')
      .bind(channel)
      .first();
    if (!r) return null;
    return {
      channel: String(r.channel) as ChatChannel,
      activeAgent: (r.active_agent === 'tutor' ? 'tutor' : 'main') as AgentRole,
      activeProblemSlug: r.active_problem_slug ? String(r.active_problem_slug) : null,
      lastProblemSlug: r.last_problem_slug ? String(r.last_problem_slug) : null,
      updatedAt: String(r.updated_at),
    };
  }

  async upsertChatRoutingState(state: ChatRoutingState): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO chat_routing_state (
           channel, active_agent, active_problem_slug, last_problem_slug, updated_at
         ) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(channel) DO UPDATE SET
           active_agent = excluded.active_agent,
           active_problem_slug = excluded.active_problem_slug,
           last_problem_slug = excluded.last_problem_slug,
           updated_at = excluded.updated_at`
      )
      .bind(
        state.channel,
        state.activeAgent,
        state.activeProblemSlug,
        state.lastProblemSlug,
        state.updatedAt
      )
      .run();
  }

  async getProblemStatement(slug: string): Promise<ProblemStatementRecord | null> {
    const r = await this.db
      .prepare('SELECT * FROM problem_statements WHERE slug = ?')
      .bind(slug)
      .first();
    if (!r) return null;
    return {
      slug: String(r.slug),
      statementText: String(r.statement_text ?? ''),
      examplesText: String(r.examples_text ?? ''),
      constraintsText: String(r.constraints_text ?? ''),
      sampleTestCase: String(r.sample_test_case ?? ''),
      source: r.source === 'user_pasted' ? 'user_pasted' : 'leetcode',
      fetchedAt: String(r.fetched_at),
      updatedAt: String(r.updated_at),
    };
  }

  async upsertProblemStatement(record: ProblemStatementRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO problem_statements (
           slug, statement_text, examples_text, constraints_text,
           sample_test_case, source, fetched_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(slug) DO UPDATE SET
           statement_text = excluded.statement_text,
           examples_text = excluded.examples_text,
           constraints_text = excluded.constraints_text,
           sample_test_case = excluded.sample_test_case,
           source = excluded.source,
           fetched_at = excluded.fetched_at,
           updated_at = excluded.updated_at`
      )
      .bind(
        record.slug,
        record.statementText,
        record.examplesText,
        record.constraintsText,
        record.sampleTestCase,
        record.source,
        record.fetchedAt,
        record.updatedAt
      )
      .run();
  }

  async listPatternMastery(): Promise<PatternMasteryRecord[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM pattern_mastery ORDER BY topic_slug ASC, pattern ASC')
      .all();
    return results.map((r) => ({
      topicSlug: String(r.topic_slug),
      pattern: String(r.pattern),
      firstCleanSlug: r.first_clean_slug ? String(r.first_clean_slug) : null,
      firstCleanSolvedAt: r.first_clean_solved_at ? String(r.first_clean_solved_at) : null,
      followupCleanSlug: r.followup_clean_slug ? String(r.followup_clean_slug) : null,
      followupCleanSolvedAt: r.followup_clean_solved_at ? String(r.followup_clean_solved_at) : null,
      masteredOverride: Number(r.mastered_override ?? 0) === 1,
      updatedAt: String(r.updated_at),
    }));
  }

  async upsertPatternMastery(record: PatternMasteryRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO pattern_mastery (
           topic_slug, pattern, first_clean_slug, first_clean_solved_at,
           followup_clean_slug, followup_clean_solved_at, mastered_override, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(topic_slug, pattern) DO UPDATE SET
           first_clean_slug = excluded.first_clean_slug,
           first_clean_solved_at = excluded.first_clean_solved_at,
           followup_clean_slug = excluded.followup_clean_slug,
           followup_clean_solved_at = excluded.followup_clean_solved_at,
           mastered_override = excluded.mastered_override,
           updated_at = excluded.updated_at`
      )
      .bind(
        record.topicSlug,
        record.pattern,
        record.firstCleanSlug,
        record.firstCleanSolvedAt,
        record.followupCleanSlug,
        record.followupCleanSolvedAt,
        record.masteredOverride ? 1 : 0,
        record.updatedAt
      )
      .run();
  }

  async listQuizSessions(limit = 20): Promise<QuizSessionRecord[]> {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const { results } = await this.db
      .prepare('SELECT * FROM quiz_sessions ORDER BY completed_at DESC LIMIT ?')
      .bind(safeLimit)
      .all();
    return results.map((r) => ({
      id: String(r.id),
      score: Number(r.score ?? 0),
      total: Number(r.total ?? 5),
      results: parseArr<QuizSessionRecord['results'][number]>(r.questions_json),
      completedAt: String(r.completed_at),
    }));
  }

  async insertQuizSession(session: QuizSessionRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO quiz_sessions (id, score, total, questions_json, completed_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .bind(
        session.id,
        session.score,
        session.total,
        JSON.stringify(session.results),
        session.completedAt
      )
      .run();
  }
}
