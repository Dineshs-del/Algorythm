import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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

function parseJsonArray<T>(raw: unknown, fallback: T[] = []): T[] {
  if (typeof raw !== 'string') return fallback;
  try {
    const val = JSON.parse(raw);
    return Array.isArray(val) ? (val as T[]) : fallback;
  } catch {
    return fallback;
  }
}

function rowToProblem(row: Record<string, unknown>): Problem {
  return {
    slug: String(row.slug),
    frontendId: row.frontend_id === null || row.frontend_id === undefined ? null : Number(row.frontend_id),
    title: String(row.title),
    difficulty: String(row.difficulty) as Difficulty,
    topicTags: parseJsonArray<string>(row.topic_tags),
    paidOnly: Number(row.paid_only) === 1,
    curatedTopic: row.curated_topic ? String(row.curated_topic) : null,
    curatedPattern: row.curated_pattern ? String(row.curated_pattern) : null,
    curatedOrder: row.curated_order === null || row.curated_order === undefined ? null : Number(row.curated_order),
    validatedAt: row.validated_at ? String(row.validated_at) : null,
  };
}

function rowToSolved(row: Record<string, unknown>): SolvedRecord {
  return {
    slug: String(row.slug),
    status: String(row.status) as SolvedStatus,
    firstAcceptedAt: row.first_accepted_at ? String(row.first_accepted_at) : null,
    lastAcceptedAt: row.last_accepted_at ? String(row.last_accepted_at) : null,
    failedAttempts: Number(row.failed_attempts ?? 0),
    lastFailedAt: row.last_failed_at ? String(row.last_failed_at) : null,
    updatedAt: String(row.updated_at),
  };
}

function rowToAssignment(row: Record<string, unknown>): DailyAssignment {
  return {
    id: String(row.id),
    dateKey: String(row.date_key),
    slug: String(row.slug),
    source: String(row.source) as DailyAssignment['source'],
    status: String(row.status) as DailyAssignment['status'],
    carryOverFrom: row.carry_over_from ? String(row.carry_over_from) : null,
    revisionId: row.revision_id ? String(row.revision_id) : null,
    revisionStage: row.revision_stage === null || row.revision_stage === undefined ? null : Number(row.revision_stage),
    scheduledAt: String(row.scheduled_at),
    completedAt: row.completed_at ? String(row.completed_at) : null,
    position: Number(row.position ?? 0),
    notes: row.notes ? String(row.notes) : null,
    pickReason: row.pick_reason ? String(row.pick_reason) : null,
    rampForSlug: row.ramp_for_slug ? String(row.ramp_for_slug) : null,
  };
}

function rowToRevision(row: Record<string, unknown>): RevisionItem {
  return {
    id: String(row.id),
    slug: String(row.slug),
    stage: Number(row.stage ?? 1),
    dueDate: String(row.due_date),
    scheduledAt: String(row.scheduled_at),
    reason: String(row.reason) as RevisionReason,
    status: String(row.status) as RevisionStatus,
    completedAt: row.completed_at ? String(row.completed_at) : null,
  };
}

const SQLITE_MAX_IN_PARAMS = 90;

function chunkArray<T>(items: T[], size = SQLITE_MAX_IN_PARAMS): T[][] {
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

export class SqliteCoachStore implements CoachStore {
  private db: DatabaseSync;

  constructor(dbPath?: string) {
    const resolved = dbPath ?? path.resolve(process.cwd(), 'data', 'coach.db');
    if (resolved !== ':memory:') {
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
    }
    this.db = new DatabaseSync(resolved);
    const migrationPath = path.resolve(process.cwd(), 'migrations', '0001_init.sql');
    const sql = fs.readFileSync(migrationPath, 'utf-8');
    this.db.exec(sql);
    const cols = this.db.prepare('PRAGMA table_info(chat_messages)').all() as Array<{ name: string }>;
    const colNames = new Set(cols.map((c) => c.name));
    if (!colNames.has('origin')) {
      this.db.exec("ALTER TABLE chat_messages ADD COLUMN origin TEXT NOT NULL DEFAULT 'assistant'");
    }
    if (!colNames.has('mood')) {
      this.db.exec('ALTER TABLE chat_messages ADD COLUMN mood TEXT');
    }
    const migration3Path = path.resolve(process.cwd(), 'migrations', '0003_tutor_notes_checkins.sql');
    if (fs.existsSync(migration3Path)) {
      this.db.exec(fs.readFileSync(migration3Path, 'utf-8'));
    }
    const migration4Path = path.resolve(process.cwd(), 'migrations', '0004_telegram_updates.sql');
    if (fs.existsSync(migration4Path)) {
      this.db.exec(fs.readFileSync(migration4Path, 'utf-8'));
    }
    const migration5Path = path.resolve(process.cwd(), 'migrations', '0005_backlog_lockout_chat.sql');
    if (fs.existsSync(migration5Path)) {
      this.db.exec(fs.readFileSync(migration5Path, 'utf-8'));
    }
    const migration6Path = path.resolve(process.cwd(), 'migrations', '0006_tutor_threads.sql');
    if (fs.existsSync(migration6Path)) {
      const m6Sql = fs.readFileSync(migration6Path, 'utf-8');
      const createOnly = m6Sql
        .split('\n')
        .filter((line) => !/^ALTER TABLE/i.test(line.trim()))
        .join('\n');
      this.db.exec(createOnly);
    }
    const reqCols = this.db.prepare('PRAGMA table_info(chat_requests)').all() as Array<{ name: string }>;
    const reqColNames = new Set(reqCols.map((c) => c.name));
    if (!reqColNames.has('agent_role')) {
      this.db.exec("ALTER TABLE chat_requests ADD COLUMN agent_role TEXT NOT NULL DEFAULT 'main'");
    }
    if (!reqColNames.has('problem_slug')) {
      this.db.exec('ALTER TABLE chat_requests ADD COLUMN problem_slug TEXT');
    }
    const migration7Path = path.resolve(
      process.cwd(),
      'migrations',
      '0007_problem_statements_hint_ladder.sql'
    );
    if (fs.existsSync(migration7Path)) {
      const m7Sql = fs.readFileSync(migration7Path, 'utf-8');
      const createOnly = m7Sql
        .split('\n')
        .filter((line) => !/^ALTER TABLE/i.test(line.trim()))
        .join('\n');
      this.db.exec(createOnly);
    }
    const threadCols = this.db.prepare('PRAGMA table_info(tutor_threads)').all() as Array<{ name: string }>;
    const threadColNames = new Set(threadCols.map((c) => c.name));
    if (!threadColNames.has('hint_step')) {
      this.db.exec('ALTER TABLE tutor_threads ADD COLUMN hint_step INTEGER NOT NULL DEFAULT 0');
    }
    if (!threadColNames.has('tried_asked')) {
      this.db.exec('ALTER TABLE tutor_threads ADD COLUMN tried_asked INTEGER NOT NULL DEFAULT 0');
    }
    if (!threadColNames.has('lesson_offered')) {
      this.db.exec('ALTER TABLE tutor_threads ADD COLUMN lesson_offered INTEGER NOT NULL DEFAULT 0');
    }
    const migration8Path = path.resolve(
      process.cwd(),
      'migrations',
      '0008_mastery_ramp_quiz.sql'
    );
    if (fs.existsSync(migration8Path)) {
      const m8Sql = fs.readFileSync(migration8Path, 'utf-8');
      const createOnly = m8Sql
        .split('\n')
        .filter((line) => !/^ALTER TABLE/i.test(line.trim()))
        .join('\n');
      this.db.exec(createOnly);
    }
    const asgnCols = this.db.prepare('PRAGMA table_info(daily_assignments)').all() as Array<{ name: string }>;
    const asgnColNames = new Set(asgnCols.map((c) => c.name));
    if (!asgnColNames.has('pick_reason')) {
      this.db.exec('ALTER TABLE daily_assignments ADD COLUMN pick_reason TEXT');
    }
    if (!asgnColNames.has('ramp_for_slug')) {
      this.db.exec('ALTER TABLE daily_assignments ADD COLUMN ramp_for_slug TEXT');
    }
  }

  private runInTransaction(fn: () => void): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      fn();
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  close(): void {
    this.db.close();
  }

  async ensureSeeded(): Promise<void> {
    const upsertTopic = this.db.prepare(
      `INSERT INTO topic_lists (topic_slug, name, sort_order, patterns)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(topic_slug) DO UPDATE SET
         name = excluded.name,
         sort_order = excluded.sort_order,
         patterns = excluded.patterns`
    );
    for (const topic of DEFAULT_TOPICS) {
      upsertTopic.run(topic.topicSlug, topic.name, topic.sortOrder, JSON.stringify(topic.patterns));
    }

    const upsertProblem = this.db.prepare(
      `INSERT INTO problems (
         slug, frontend_id, title, difficulty, topic_tags, paid_only,
         curated_topic, curated_pattern, curated_order, validated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(slug) DO UPDATE SET
         curated_topic = excluded.curated_topic,
         curated_pattern = excluded.curated_pattern,
         curated_order = excluded.curated_order`
    );
    const orderCounters = new Map<string, number>();
    for (const p of SEED_PROBLEMS) {
      const idx = (orderCounters.get(p.topicSlug) ?? 0) + 1;
      orderCounters.set(p.topicSlug, idx);
      upsertProblem.run(
        p.slug,
        p.frontendId,
        p.title,
        p.difficulty,
        JSON.stringify(p.tags),
        0,
        p.topicSlug,
        p.pattern,
        idx,
        null
      );
    }

    const existingSettings = this.db.prepare('SELECT key FROM settings LIMIT 1').get();
    if (!existingSettings) {
      const now = new Date().toISOString();
      const stmt = this.db.prepare(
        'INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)'
      );
      for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
        stmt.run(k, JSON.stringify(v), now);
      }
    }
  }

  async listTopics(): Promise<TopicDefinition[]> {
    const rows = this.db
      .prepare('SELECT topic_slug, name, sort_order, patterns FROM topic_lists ORDER BY sort_order ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      topicSlug: String(r.topic_slug),
      name: String(r.name),
      sortOrder: Number(r.sort_order),
      patterns: parseJsonArray<string>(r.patterns),
    }));
  }

  async listProblems(): Promise<Problem[]> {
    const rows = this.db.prepare('SELECT * FROM problems').all() as Array<Record<string, unknown>>;
    return rows.map(rowToProblem);
  }

  async getProblem(slug: string): Promise<Problem | null> {
    const row = this.db.prepare('SELECT * FROM problems WHERE slug = ?').get(slug) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToProblem(row) : null;
  }

  async getProblemsBySlugs(slugs: string[]): Promise<Problem[]> {
    const unique = uniqueStrings(slugs);
    if (unique.length === 0) return [];
    const out: Problem[] = [];
    for (const chunk of chunkArray(unique)) {
      const placeholders = chunk.map(() => '?').join(', ');
      const rows = this.db
        .prepare(`SELECT * FROM problems WHERE slug IN (${placeholders})`)
        .all(...chunk) as Array<Record<string, unknown>>;
      for (const row of rows) out.push(rowToProblem(row));
    }
    return out;
  }

  async listTrackedSlugsMissingMetadata(limit = 10): Promise<string[]> {
    const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
    const rows = this.db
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
      .all(safeLimit) as Array<{ slug: unknown }>;
    return rows.map((r) => String(r.slug));
  }

  private getUpsertProblemStmt() {
    return this.db.prepare(
      `INSERT INTO problems (
         slug, frontend_id, title, difficulty, topic_tags, paid_only,
         curated_topic, curated_pattern, curated_order, validated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
    );
  }

  async upsertProblem(p: Problem): Promise<void> {
    this.getUpsertProblemStmt().run(
      p.slug,
      p.frontendId,
      p.title,
      p.difficulty,
      JSON.stringify(p.topicTags),
      p.paidOnly ? 1 : 0,
      p.curatedTopic,
      p.curatedPattern,
      p.curatedOrder,
      p.validatedAt
    );
  }

  async upsertProblemsBulk(problems: Problem[]): Promise<void> {
    if (problems.length === 0) return;
    const stmt = this.getUpsertProblemStmt();
    this.runInTransaction(() => {
      for (const p of problems) {
        stmt.run(
          p.slug,
          p.frontendId,
          p.title,
          p.difficulty,
          JSON.stringify(p.topicTags),
          p.paidOnly ? 1 : 0,
          p.curatedTopic,
          p.curatedPattern,
          p.curatedOrder,
          p.validatedAt
        );
      }
    });
  }

  async listSolvedRecords(): Promise<SolvedRecord[]> {
    const rows = this.db.prepare('SELECT * FROM solved_records').all() as Array<
      Record<string, unknown>
    >;
    return rows.map(rowToSolved);
  }

  async getSolvedRecord(slug: string): Promise<SolvedRecord | null> {
    const row = this.db.prepare('SELECT * FROM solved_records WHERE slug = ?').get(slug) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToSolved(row) : null;
  }

  async getSolvedRecordsBySlugs(slugs: string[]): Promise<SolvedRecord[]> {
    const unique = uniqueStrings(slugs);
    if (unique.length === 0) return [];
    const out: SolvedRecord[] = [];
    for (const chunk of chunkArray(unique)) {
      const placeholders = chunk.map(() => '?').join(', ');
      const rows = this.db
        .prepare(`SELECT * FROM solved_records WHERE slug IN (${placeholders})`)
        .all(...chunk) as Array<Record<string, unknown>>;
      for (const row of rows) out.push(rowToSolved(row));
    }
    return out;
  }

  private getUpsertSolvedStmt() {
    return this.db.prepare(
      `INSERT INTO solved_records (
         slug, status, first_accepted_at, last_accepted_at,
         failed_attempts, last_failed_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?)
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
    );
  }

  async upsertSolvedRecord(r: SolvedRecord): Promise<void> {
    this.getUpsertSolvedStmt().run(
      r.slug,
      r.status,
      r.firstAcceptedAt,
      r.lastAcceptedAt,
      r.failedAttempts,
      r.lastFailedAt,
      r.updatedAt
    );
  }

  async upsertSolvedRecordsBulk(records: SolvedRecord[]): Promise<void> {
    if (records.length === 0) return;
    const stmt = this.getUpsertSolvedStmt();
    this.runInTransaction(() => {
      for (const r of records) {
        stmt.run(
          r.slug,
          r.status,
          r.firstAcceptedAt,
          r.lastAcceptedAt,
          r.failedAttempts,
          r.lastFailedAt,
          r.updatedAt
        );
      }
    });
  }

  async getExistingSubmissionIds(ids: string[]): Promise<Set<string>> {
    const unique = uniqueStrings(ids);
    const found = new Set<string>();
    if (unique.length === 0) return found;
    for (const chunk of chunkArray(unique)) {
      const placeholders = chunk.map(() => '?').join(', ');
      const rows = this.db
        .prepare(`SELECT id FROM submissions WHERE id IN (${placeholders})`)
        .all(...chunk) as Array<Record<string, unknown>>;
      for (const r of rows) found.add(String(r.id));
    }
    return found;
  }

  async insertSubmission(sub: SubmissionRecord): Promise<boolean> {
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO submissions (id, slug, status_display, submitted_at, lang, is_accepted)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(sub.id, sub.slug, sub.statusDisplay, sub.submittedAt, sub.lang, sub.isAccepted ? 1 : 0);
    return Number(res.changes) > 0;
  }

  async insertSubmissionsBulk(subs: SubmissionRecord[]): Promise<void> {
    if (subs.length === 0) return;
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO submissions (id, slug, status_display, submitted_at, lang, is_accepted)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    this.runInTransaction(() => {
      for (const sub of subs) {
        stmt.run(sub.id, sub.slug, sub.statusDisplay, sub.submittedAt, sub.lang, sub.isAccepted ? 1 : 0);
      }
    });
  }

  async listRecentSubmissions(slug?: string, limit = 50): Promise<SubmissionRecord[]> {
    const rows = (
      slug
        ? this.db
            .prepare(
              'SELECT * FROM submissions WHERE slug = ? ORDER BY submitted_at DESC LIMIT ?'
            )
            .all(slug, limit)
        : this.db
            .prepare('SELECT * FROM submissions ORDER BY submitted_at DESC LIMIT ?')
            .all(limit)
    ) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      slug: String(r.slug),
      statusDisplay: String(r.status_display),
      submittedAt: String(r.submitted_at),
      lang: r.lang ? String(r.lang) : null,
      isAccepted: Number(r.is_accepted) === 1,
    }));
  }

  async listAcceptedSubmissionTimestamps(sinceIso?: string): Promise<string[]> {
    const rows = (
      sinceIso
        ? this.db
            .prepare('SELECT submitted_at FROM submissions WHERE is_accepted = 1 AND submitted_at >= ? ORDER BY submitted_at DESC')
            .all(sinceIso)
        : this.db
            .prepare('SELECT submitted_at FROM submissions WHERE is_accepted = 1 ORDER BY submitted_at DESC')
            .all()
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => String(r.submitted_at));
  }

  async getCompactPracticeSummary(): Promise<CompactPracticeSummary> {
    const recordRows = this.db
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
      .all() as Array<Record<string, unknown>>;

    const revisionRows = this.db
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
      .all() as Array<Record<string, unknown>>;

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

    for (const r of recordRows) {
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

    const activeRevisionItems: CompactPracticeSummary['activeRevisionItems'] = revisionRows.map(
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
    const row = this.db
      .prepare('SELECT * FROM weekly_plans WHERE week_start = ?')
      .get(weekStart) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      weekStart: String(row.week_start),
      topicSlug: String(row.topic_slug),
      status: String(row.status) as WeeklyPlan['status'],
      summaryText: row.summary_text ? String(row.summary_text) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  async upsertWeeklyPlan(plan: WeeklyPlan): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO weekly_plans (week_start, topic_slug, status, summary_text, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(week_start) DO UPDATE SET
           topic_slug = excluded.topic_slug,
           status = excluded.status,
           summary_text = excluded.summary_text,
           updated_at = excluded.updated_at`
      )
      .run(
        plan.weekStart,
        plan.topicSlug,
        plan.status,
        plan.summaryText,
        plan.createdAt,
        plan.updatedAt
      );
  }

  async listWeeklyPlans(limit = 12): Promise<WeeklyPlan[]> {
    const rows = this.db
      .prepare('SELECT * FROM weekly_plans ORDER BY week_start DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      weekStart: String(row.week_start),
      topicSlug: String(row.topic_slug),
      status: String(row.status) as WeeklyPlan['status'],
      summaryText: row.summary_text ? String(row.summary_text) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    }));
  }

  async listAssignmentsByDate(dateKey: string): Promise<DailyAssignment[]> {
    const rows = this.db
      .prepare('SELECT * FROM daily_assignments WHERE date_key = ? ORDER BY position ASC')
      .all(dateKey) as Array<Record<string, unknown>>;
    return rows.map(rowToAssignment);
  }

  async listAssignmentsInRange(startDate: string, endDate: string): Promise<DailyAssignment[]> {
    const rows = this.db
      .prepare(
        'SELECT * FROM daily_assignments WHERE date_key >= ? AND date_key <= ? ORDER BY date_key ASC, position ASC'
      )
      .all(startDate, endDate) as Array<Record<string, unknown>>;
    return rows.map(rowToAssignment);
  }

  async listPendingAssignmentsBefore(dateKey: string): Promise<DailyAssignment[]> {
    const rows = this.db
      .prepare(
        "SELECT * FROM daily_assignments WHERE date_key < ? AND status = 'pending' ORDER BY date_key ASC, position ASC"
      )
      .all(dateKey) as Array<Record<string, unknown>>;
    return rows.map(rowToAssignment);
  }

  async listAllCompletedAssignmentDates(): Promise<string[]> {
    const rows = this.db
      .prepare("SELECT DISTINCT date_key FROM daily_assignments WHERE status = 'solved'")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => String(r.date_key));
  }

  async getAssignment(id: string): Promise<DailyAssignment | null> {
    const row = this.db
      .prepare('SELECT * FROM daily_assignments WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? rowToAssignment(row) : null;
  }

  private getUpsertAssignmentStmt() {
    return this.db.prepare(
      `INSERT INTO daily_assignments (
         id, date_key, slug, source, status, carry_over_from,
         revision_id, revision_stage, scheduled_at, completed_at, position, notes,
         pick_reason, ramp_for_slug
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         date_key = excluded.date_key,
         slug = excluded.slug,
         source = excluded.source,
         status = excluded.status,
         carry_over_from = excluded.carry_over_from,
         revision_id = excluded.revision_id,
         revision_stage = excluded.revision_stage,
         scheduled_at = excluded.scheduled_at,
         completed_at = excluded.completed_at,
         position = excluded.position,
         notes = excluded.notes,
         pick_reason = excluded.pick_reason,
         ramp_for_slug = excluded.ramp_for_slug`
    );
  }

  async upsertAssignment(a: DailyAssignment): Promise<void> {
    this.getUpsertAssignmentStmt().run(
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

  async upsertAssignmentsBulk(items: DailyAssignment[]): Promise<void> {
    if (items.length === 0) return;
    const stmt = this.getUpsertAssignmentStmt();
    this.runInTransaction(() => {
      for (const a of items) {
        stmt.run(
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
    });
  }

  async deleteAssignment(id: string): Promise<void> {
    this.db.prepare('DELETE FROM daily_assignments WHERE id = ?').run(id);
  }

  async listRevisions(): Promise<RevisionItem[]> {
    const rows = this.db
      .prepare('SELECT * FROM revision_queue ORDER BY due_date ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map(rowToRevision);
  }

  async listDueRevisions(dateKey: string): Promise<RevisionItem[]> {
    const rows = this.db
      .prepare(
        "SELECT * FROM revision_queue WHERE status = 'pending' AND due_date <= ? ORDER BY due_date ASC, stage ASC"
      )
      .all(dateKey) as Array<Record<string, unknown>>;
    return rows.map(rowToRevision);
  }

  async getRevision(id: string): Promise<RevisionItem | null> {
    const row = this.db.prepare('SELECT * FROM revision_queue WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToRevision(row) : null;
  }

  private getUpsertRevisionStmt() {
    return this.db.prepare(
      `INSERT INTO revision_queue (
         id, slug, stage, due_date, scheduled_at, reason, status, completed_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         stage = excluded.stage,
         due_date = excluded.due_date,
         scheduled_at = excluded.scheduled_at,
         reason = excluded.reason,
         status = excluded.status,
         completed_at = excluded.completed_at`
    );
  }

  async upsertRevision(item: RevisionItem): Promise<void> {
    this.getUpsertRevisionStmt().run(
      item.id,
      item.slug,
      item.stage,
      item.dueDate,
      item.scheduledAt,
      item.reason,
      item.status,
      item.completedAt
    );
  }

  async upsertRevisionsBulk(items: RevisionItem[]): Promise<void> {
    if (items.length === 0) return;
    const stmt = this.getUpsertRevisionStmt();
    this.runInTransaction(() => {
      for (const item of items) {
        stmt.run(
          item.id,
          item.slug,
          item.stage,
          item.dueDate,
          item.scheduledAt,
          item.reason,
          item.status,
          item.completedAt
        );
      }
    });
  }

  async listChatMessages(limit = 60): Promise<ChatMessage[]> {
    const rows = this.db
      .prepare(
        'SELECT * FROM (SELECT * FROM chat_messages ORDER BY created_at DESC LIMIT ?) ORDER BY created_at ASC'
      )
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      role: String(r.role) as ChatMessage['role'],
      content: String(r.content),
      toolEvents: parseJsonArray(r.tool_events),
      changedEntities: parseJsonArray<string>(r.changed_entities),
      origin: (r.origin ? String(r.origin) : r.role === 'user' ? 'user' : 'assistant') as ChatMessage['origin'],
      mood: r.mood ? (String(r.mood) as ChatMessage['mood']) : null,
      createdAt: String(r.created_at),
    }));
  }

  async appendChatMessage(msg: ChatMessage): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO chat_messages (id, role, content, tool_events, changed_entities, origin, mood, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        msg.id,
        msg.role,
        msg.content,
        JSON.stringify(msg.toolEvents),
        JSON.stringify(msg.changedEntities),
        msg.origin ?? (msg.role === 'user' ? 'user' : 'assistant'),
        msg.mood ?? null,
        msg.createdAt
      );
  }

  async clearChatMessages(): Promise<void> {
    this.db.prepare('DELETE FROM chat_messages').run();
  }

  async listPushSubscriptions(): Promise<PushSubscriptionRecord[]> {
    const rows = this.db.prepare('SELECT * FROM push_subscriptions').all() as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => ({
      endpoint: String(r.endpoint),
      p256dh: String(r.p256dh),
      auth: String(r.auth),
      deviceLabel: r.device_label ? String(r.device_label) : null,
      createdAt: String(r.created_at),
      lastUsedAt: r.last_used_at ? String(r.last_used_at) : null,
    }));
  }

  async upsertPushSubscription(sub: PushSubscriptionRecord): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO push_subscriptions (endpoint, p256dh, auth, device_label, created_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET
           p256dh = excluded.p256dh,
           auth = excluded.auth,
           device_label = COALESCE(excluded.device_label, push_subscriptions.device_label),
           last_used_at = excluded.last_used_at`
      )
      .run(sub.endpoint, sub.p256dh, sub.auth, sub.deviceLabel, sub.createdAt, sub.lastUsedAt);
  }

  async deletePushSubscription(endpoint: string): Promise<void> {
    this.db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
  }

  async getSettings(): Promise<CoachSettings> {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as Array<
      Record<string, unknown>
    >;
    const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS };
    for (const r of rows) {
      try {
        merged[String(r.key)] = JSON.parse(String(r.value));
      } catch {
        // Keep default if corrupt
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
    const stmt = this.db.prepare(
      `INSERT INTO settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    );
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      stmt.run(k, JSON.stringify(v), now);
    }
    return this.getSettings();
  }

  async insertSyncLog(entry: SyncLogEntry): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO sync_log (
           id, mode, status, started_at, finished_at, fetched_count,
           solved_count, cursor_skip, error_message
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.id,
        entry.mode,
        entry.status,
        entry.startedAt,
        entry.finishedAt,
        entry.fetchedCount,
        entry.solvedCount,
        entry.cursorSkip,
        entry.errorMessage
      );
  }

  async updateSyncLog(entry: SyncLogEntry): Promise<void> {
    this.db
      .prepare(
        `UPDATE sync_log SET
           status = ?, finished_at = ?, fetched_count = ?, solved_count = ?,
           cursor_skip = ?, error_message = ?
         WHERE id = ?`
      )
      .run(
        entry.status,
        entry.finishedAt,
        entry.fetchedCount,
        entry.solvedCount,
        entry.cursorSkip,
        entry.errorMessage,
        entry.id
      );
  }

  async listSyncLogs(limit = 15): Promise<SyncLogEntry[]> {
    const rows = this.db
      .prepare('SELECT * FROM sync_log ORDER BY started_at DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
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

  async hasNotificationBeenSent(dedupeKey: string): Promise<boolean> {
    const row = this.db
      .prepare('SELECT dedupe_key FROM notification_log WHERE dedupe_key = ?')
      .get(dedupeKey);
    return Boolean(row);
  }

  async getRecentNotificationKeys(sinceIso: string): Promise<string[]> {
    const rows = this.db
      .prepare('SELECT dedupe_key FROM notification_log WHERE sent_at >= ?')
      .all(sinceIso) as Array<Record<string, unknown>>;
    return rows.map((r) => String(r.dedupe_key));
  }

  async recordNotificationSent(
    dedupeKey: string,
    kind: string,
    recipientCount: number
  ): Promise<void> {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO notification_log (dedupe_key, kind, sent_at, recipient_count)
         VALUES (?, ?, ?, ?)`
      )
      .run(dedupeKey, kind, new Date().toISOString(), recipientCount);
  }

  async getAuthConfig(): Promise<{ passphraseHash: string; salt: string; updatedAt: string } | null> {
    const row = this.db
      .prepare('SELECT passphrase_hash, salt, updated_at FROM auth_config WHERE id = 1')
      .get() as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      passphraseHash: String(row.passphrase_hash),
      salt: String(row.salt),
      updatedAt: String(row.updated_at),
    };
  }

  async setAuthConfig(passphraseHash: string, salt: string): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO auth_config (id, passphrase_hash, salt, updated_at)
         VALUES (1, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           passphrase_hash = excluded.passphrase_hash,
           salt = excluded.salt,
           updated_at = excluded.updated_at`
      )
      .run(passphraseHash, salt, new Date().toISOString());
  }

  async createSession(tokenHash: string, expiresAt: string): Promise<void> {
    this.db
      .prepare('INSERT INTO sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)')
      .run(tokenHash, new Date().toISOString(), expiresAt);
  }

  async hasValidSession(tokenHash: string, nowIso: string): Promise<boolean> {
    const row = this.db
      .prepare('SELECT token_hash FROM sessions WHERE token_hash = ? AND expires_at > ?')
      .get(tokenHash, nowIso);
    return Boolean(row);
  }

  async deleteSession(tokenHash: string): Promise<void> {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  }

  async listLearnerNotes(limit = 50): Promise<LearnerNote[]> {
    const rows = this.db
      .prepare('SELECT * FROM learner_notes ORDER BY updated_at DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      category: String(r.category) as LearnerNote['category'],
      content: String(r.content),
      topic: r.topic ? String(r.topic) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  async upsertLearnerNote(note: LearnerNote): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO learner_notes (id, category, content, topic, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           category = excluded.category,
           content = excluded.content,
           topic = excluded.topic,
           updated_at = excluded.updated_at`
      )
      .run(note.id, note.category, note.content, note.topic, note.createdAt, note.updatedAt);
  }

  async deleteLearnerNote(id: string): Promise<boolean> {
    const res = this.db.prepare('DELETE FROM learner_notes WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  async getDailyCheckIn(dateKey: string): Promise<DailyCheckIn | null> {
    const r = this.db
      .prepare('SELECT * FROM daily_check_ins WHERE date_key = ?')
      .get(dateKey) as Record<string, unknown> | undefined;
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
    const rows = this.db
      .prepare(
        'SELECT * FROM daily_check_ins WHERE date_key >= ? AND date_key <= ? ORDER BY date_key DESC'
      )
      .all(startDate, endDate) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      dateKey: String(r.date_key),
      kind: String(r.kind) as DailyCheckIn['kind'],
      summary: String(r.summary ?? ''),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  async upsertDailyCheckIn(entry: DailyCheckIn): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO daily_check_ins (date_key, kind, summary, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(date_key) DO UPDATE SET
           kind = excluded.kind,
           summary = excluded.summary,
           updated_at = excluded.updated_at`
      )
      .run(entry.dateKey, entry.kind, entry.summary, entry.createdAt, entry.updatedAt);
  }

  async tryClaimTelegramUpdate(updateId: number, nowIso: string = new Date().toISOString()): Promise<boolean> {
    const res = this.db
      .prepare('INSERT OR IGNORE INTO telegram_processed_updates (update_id, processed_at) VALUES (?, ?)')
      .run(updateId, nowIso);
    return Number(res.changes) > 0;
  }

  async getLoginAttempt(key: string): Promise<LoginAttemptRecord | null> {
    const r = this.db
      .prepare('SELECT * FROM login_attempts WHERE key = ?')
      .get(key) as Record<string, unknown> | undefined;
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
    this.db
      .prepare(
        `INSERT INTO login_attempts (key, failed_count, first_failed_at, locked_until, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           failed_count = excluded.failed_count,
           first_failed_at = excluded.first_failed_at,
           locked_until = excluded.locked_until,
           updated_at = excluded.updated_at`
      )
      .run(
        record.key,
        record.failedCount,
        record.firstFailedAt,
        record.lockedUntil,
        record.updatedAt
      );
  }

  async deleteLoginAttempt(key: string): Promise<void> {
    this.db.prepare('DELETE FROM login_attempts WHERE key = ?').run(key);
  }

  private mapChatRequest(r: Record<string, unknown>): ChatRequestRecord {
    return {
      requestId: String(r.request_id),
      status: String(r.status) as ChatRequestRecord['status'],
      userMessage: String(r.user_message ?? ''),
      userMessageId: r.user_message_id ? String(r.user_message_id) : null,
      changedEntities: parseJsonArray<string>(r.changed_entities),
      errorMessage: r.error_message ? String(r.error_message) : null,
      agentRole: (r.agent_role === 'tutor' ? 'tutor' : 'main') as AgentRole,
      problemSlug: r.problem_slug ? String(r.problem_slug) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  async getChatRequest(requestId: string): Promise<ChatRequestRecord | null> {
    const r = this.db
      .prepare('SELECT * FROM chat_requests WHERE request_id = ?')
      .get(requestId) as Record<string, unknown> | undefined;
    return r ? this.mapChatRequest(r) : null;
  }

  async getLatestChatRequest(): Promise<ChatRequestRecord | null> {
    const r = this.db
      .prepare('SELECT * FROM chat_requests ORDER BY created_at DESC LIMIT 1')
      .get() as Record<string, unknown> | undefined;
    return r ? this.mapChatRequest(r) : null;
  }

  async upsertChatRequest(record: ChatRequestRecord): Promise<void> {
    this.db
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
      .run(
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
      );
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
    const r = this.db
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
      .get(problemSlug) as Record<string, unknown> | undefined;
    return r ? this.mapTutorThread(r) : null;
  }

  async listTutorThreads(limit = 50): Promise<TutorThread[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = this.db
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
      .all(safeLimit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapTutorThread(r));
  }

  async upsertTutorThread(thread: TutorThread): Promise<void> {
    this.db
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
      .run(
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
      );
  }

  async listTutorMessages(
    threadId: string,
    opts?: { cycle?: number; excludeCycle?: number; limit?: number }
  ): Promise<ChatMessage[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(opts?.limit ?? 80)));
    let rows: Array<Record<string, unknown>>;
    if (opts?.cycle != null) {
      rows = this.db
        .prepare(
          `SELECT * FROM (
             SELECT * FROM tutor_messages WHERE thread_id = ? AND cycle = ?
             ORDER BY created_at DESC LIMIT ?
           ) ORDER BY created_at ASC`
        )
        .all(threadId, opts.cycle, safeLimit) as Array<Record<string, unknown>>;
    } else if (opts?.excludeCycle != null) {
      rows = this.db
        .prepare(
          `SELECT * FROM (
             SELECT * FROM tutor_messages WHERE thread_id = ? AND cycle != ?
             ORDER BY created_at DESC LIMIT ?
           ) ORDER BY created_at ASC`
        )
        .all(threadId, opts.excludeCycle, safeLimit) as Array<Record<string, unknown>>;
    } else {
      rows = this.db
        .prepare(
          `SELECT * FROM (
             SELECT * FROM tutor_messages WHERE thread_id = ?
             ORDER BY created_at DESC LIMIT ?
           ) ORDER BY created_at ASC`
        )
        .all(threadId, safeLimit) as Array<Record<string, unknown>>;
    }

    return rows.map((r) => ({
      id: String(r.id),
      role: String(r.role) as ChatMessage['role'],
      content: String(r.content),
      toolEvents: parseJsonArray(r.tool_events_json),
      changedEntities: parseJsonArray<string>(r.changed_entities_json),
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
    this.db
      .prepare(
        `INSERT INTO tutor_messages (
           id, thread_id, problem_slug, cycle, role, content,
           tool_events_json, changed_entities_json, mood, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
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
      );
  }

  async clearTutorMessages(threadId: string, cycle?: number): Promise<void> {
    if (cycle != null) {
      this.db
        .prepare('DELETE FROM tutor_messages WHERE thread_id = ? AND cycle = ?')
        .run(threadId, cycle);
    } else {
      this.db.prepare('DELETE FROM tutor_messages WHERE thread_id = ?').run(threadId);
    }
  }

  async getChatRoutingState(channel: ChatChannel): Promise<ChatRoutingState | null> {
    const r = this.db
      .prepare('SELECT * FROM chat_routing_state WHERE channel = ?')
      .get(channel) as Record<string, unknown> | undefined;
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
    this.db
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
      .run(
        state.channel,
        state.activeAgent,
        state.activeProblemSlug,
        state.lastProblemSlug,
        state.updatedAt
      );
  }

  async getProblemStatement(slug: string): Promise<ProblemStatementRecord | null> {
    const r = this.db
      .prepare('SELECT * FROM problem_statements WHERE slug = ?')
      .get(slug) as Record<string, unknown> | undefined;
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
    this.db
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
      .run(
        record.slug,
        record.statementText,
        record.examplesText,
        record.constraintsText,
        record.sampleTestCase,
        record.source,
        record.fetchedAt,
        record.updatedAt
      );
  }

  async listPatternMastery(): Promise<PatternMasteryRecord[]> {
    const rows = this.db
      .prepare('SELECT * FROM pattern_mastery ORDER BY topic_slug ASC, pattern ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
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
    this.db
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
      .run(
        record.topicSlug,
        record.pattern,
        record.firstCleanSlug,
        record.firstCleanSolvedAt,
        record.followupCleanSlug,
        record.followupCleanSolvedAt,
        record.masteredOverride ? 1 : 0,
        record.updatedAt
      );
  }

  async listQuizSessions(limit = 20): Promise<QuizSessionRecord[]> {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const rows = this.db
      .prepare('SELECT * FROM quiz_sessions ORDER BY completed_at DESC LIMIT ?')
      .all(safeLimit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      score: Number(r.score ?? 0),
      total: Number(r.total ?? 5),
      results: parseJsonArray<QuizSessionRecord['results'][number]>(r.questions_json),
      completedAt: String(r.completed_at),
    }));
  }

  async insertQuizSession(session: QuizSessionRecord): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO quiz_sessions (id, score, total, questions_json, completed_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(
        session.id,
        session.score,
        session.total,
        JSON.stringify(session.results),
        session.completedAt
      );
  }
}
