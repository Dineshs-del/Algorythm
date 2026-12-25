export type Difficulty = 'Easy' | 'Medium' | 'Hard';

export type AssignmentSource = 'new' | 'revision' | 'carry_over';
export type AssignmentStatus = 'pending' | 'solved' | 'skipped';
export type SolvedStatus = 'unsolved' | 'attempted' | 'solved';
export type RevisionReason = 'marked_hard' | 'failed_before_solve';
export type RevisionStatus = 'pending' | 'assigned' | 'completed' | 'cancelled';

export interface Problem {
  slug: string;
  frontendId: number | null;
  title: string;
  difficulty: Difficulty;
  topicTags: string[];
  paidOnly: boolean;
  curatedTopic: string | null;
  curatedPattern: string | null;
  curatedOrder: number | null;
  validatedAt: string | null;
}

export interface SolvedRecord {
  slug: string;
  status: SolvedStatus;
  firstAcceptedAt: string | null;
  lastAcceptedAt: string | null;
  failedAttempts: number;
  lastFailedAt: string | null;
  updatedAt: string;
}

export interface SubmissionRecord {
  id: string;
  slug: string;
  statusDisplay: string;
  submittedAt: string;
  lang: string | null;
  isAccepted: boolean;
}

export interface TopicDefinition {
  topicSlug: string;
  name: string;
  sortOrder: number;
  patterns: string[];
}

export interface WeeklyPlan {
  weekStart: string;
  topicSlug: string;
  topicName?: string;
  status: 'active' | 'completed';
  summaryText: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DailyAssignment {
  id: string;
  dateKey: string;
  slug: string;
  source: AssignmentSource;
  status: AssignmentStatus;
  carryOverFrom: string | null;
  revisionId: string | null;
  revisionStage: number | null;
  scheduledAt: string;
  completedAt: string | null;
  position: number;
  notes: string | null;
  problem?: Problem;
  solvedRecord?: SolvedRecord | null;
}

export interface RevisionItem {
  id: string;
  slug: string;
  stage: number; // 1 => 3d, 2 => 7d, 3 => 21d
  dueDate: string;
  scheduledAt: string;
  reason: RevisionReason;
  status: RevisionStatus;
  completedAt: string | null;
  problem?: Problem;
}

export interface ToolEvent {
  name: ToolName;
  args: Record<string, unknown>;
  ok: boolean;
  summary: string;
}

export type ChatOrigin = 'user' | 'assistant' | 'proactive';
export type AvatarMood = 'waiting' | 'thinking' | 'solved' | 'nudge';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  toolEvents: ToolEvent[];
  changedEntities: string[];
  origin?: ChatOrigin;
  mood?: AvatarMood | null;
  createdAt: string;
}

export interface PushSubscriptionRecord {
  endpoint: string;
  p256dh: string;
  auth: string;
  deviceLabel: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface SyncLogEntry {
  id: string;
  mode: 'full_import' | 'incremental' | 'manual';
  status: 'running' | 'ok' | 'auth_error' | 'error';
  startedAt: string;
  finishedAt: string | null;
  fetchedCount: number;
  solvedCount: number;
  cursorSkip: number;
  errorMessage: string | null;
}

export interface CoachSettings {
  topicOrder: string[];
  dailyTarget: 2 | 3;
  morningReminderTime: string; // HH:MM IST
  eveningReminderTime: string; // HH:MM IST
  sundaySummaryTime: string; // HH:MM IST
  timezone: 'Asia/Kolkata';
  importCursorSkip: number;
  importCompleted: boolean;
  authWarning: string | null;
  lastCookieWarningNotifiedAt: string | null;
  lastSuccessfulSyncAt: string | null;
  leetcodeUsername: string | null;
  profileTotalSolved: number | null;
}

export interface TopicProgressRow {
  topicSlug: string;
  name: string;
  solvedCount: number;
  totalCurated: number;
  attemptedCount: number;
  pendingRevisionCount: number;
  patterns: Array<{ name: string; solved: number; total: number }>;
}

export interface ProgressSummary {
  weekPlan: WeeklyPlan;
  weekAssignments: DailyAssignment[];
  weekStats: {
    assigned: number;
    solved: number;
    skipped: number;
    pending: number;
  };
  totals: {
    solved: number;
    attempted: number;
    easySolved: number;
    mediumSolved: number;
    hardSolved: number;
    easyTotal: number;
    mediumTotal: number;
    hardTotal: number;
    profileTotalSolved: number | null;
  };
  streakDays: number;
  longestStreakDays: number;
  topics: TopicProgressRow[];
  weakAreas: Array<{ topicName: string; reason: string; count: number }>;
  revisionsDue: RevisionItem[];
}

export type LearnerNoteCategory = 'goal' | 'weak_spot' | 'stuck_reason' | 'general';

export interface LearnerNote {
  id: string;
  category: LearnerNoteCategory;
  content: string;
  topic: string | null;
  createdAt: string;
  updatedAt: string;
}

export type CheckInKind = 'work' | 'skip';

export interface DailyCheckIn {
  dateKey: string;
  kind: CheckInKind;
  summary: string;
  createdAt: string;
  updatedAt: string;
}

export type IdleTier = 'normal' | 'gentle' | 'firm' | 'blunt';

export interface IdleStatus {
  idleDays: number;
  tier: IdleTier;
  syncStale: boolean;
  syncWarningReason: string | null;
  uncountedDays: number;
  lastActiveDate: string | null;
  skipDayUsedThisWeek: boolean;
  skipDaysExcused: string[];
  targetProblemTitle: string | null;
  targetProblemSlug: string | null;
  weekTopicName: string | null;
  pendingCount: number;
}

export interface WeeklyReview {
  weekStart: string;
  improved: string[];
  avoided: string[];
  nextFocus: string;
  summaryText: string;
}

export interface TopicCoverageRow {
  topicSlug: string;
  name: string;
  solvedCount: number;
  totalCurated: number;
  coveragePct: number | null;
  attemptedCount: number;
  easySolved: number;
  mediumSolved: number;
  hardSolved: number;
  unknownDifficultySolved: number;
}

export interface TopicCoverageResult {
  totals: {
    solvedTracked: number;
    profileTotalSolved: number | null;
    easySolved: number;
    mediumSolved: number;
    hardSolved: number;
    unknownDifficultySolved: number;
  };
  topics: TopicCoverageRow[];
  weakestTopics: TopicCoverageRow[];
  strongestTopics: TopicCoverageRow[];
  note: string;
}

export interface SolvedOverviewItem {
  slug: string;
  frontendId: number | null;
  title: string;
  difficulty: Difficulty | null;
  topicTags: string[];
  coreTopics: string[];
  lastAcceptedAt: string | null;
  url: string;
}

export interface SolvedOverviewResponse {
  totals: {
    solvedTracked: number;
    profileTotalSolved: number | null;
    easy: number;
    medium: number;
    hard: number;
    unknown: number;
  };
  coreTopics: TopicCoverageRow[];
  items: SolvedOverviewItem[];
  filteredCount: number;
  importCompleted: boolean;
  importCursorSkip: number;
  lastSuccessfulSyncAt: string | null;
  note: string;
}

export interface CompactPracticeSummary {
  solvedTracked: number;
  easySolved: number;
  mediumSolved: number;
  hardSolved: number;
  unknownDifficultySolved: number;
  attemptedCount: number;
  pendingRevisionsCount: number;
  struggledProblems: Array<{
    slug: string;
    status: SolvedStatus;
    failedAttempts: number;
    pattern: string | null;
  }>;
  activeRevisionProblems: Array<{
    slug: string;
    pattern: string | null;
  }>;
  solvedItems: Array<{
    slug: string;
    frontendId: number | null;
    title: string | null;
    difficulty: Difficulty | null;
    topicTags: string[];
    curatedTopic: string | null;
    pattern: string | null;
    lastAcceptedAt: string | null;
  }>;
  attemptedItems: Array<{
    slug: string;
    frontendId: number | null;
    title: string | null;
    difficulty: Difficulty | null;
    failedAttempts: number;
    pattern: string | null;
  }>;
  activeRevisionItems: Array<{
    slug: string;
    frontendId: number | null;
    title: string | null;
    difficulty: Difficulty | null;
    stage: number;
    dueDate: string;
    reason: RevisionReason;
    pattern: string | null;
  }>;
}

export type ToolName =
  | 'get_today'
  | 'get_week_plan'
  | 'set_week_topic'
  | 'swap_problem'
  | 'skip_today'
  | 'mark_hard'
  | 'get_progress'
  | 'sync_now'
  | 'save_learner_note'
  | 'list_learner_notes'
  | 'delete_learner_note'
  | 'log_check_in'
  | 'use_skip_day'
  | 'search_solved_problems'
  | 'get_topic_coverage'
  | 'get_unsolved_suggestions';

export interface SyncResult {
  ok: boolean;
  status: 'ok' | 'auth_error' | 'not_configured' | 'error';
  mode: 'full_import' | 'incremental' | 'manual';
  fetchedCount: number;
  solvedCount: number;
  newlyMarkedSolved: string[];
  failedAttemptSlugs: string[];
  hasMore: boolean;
  cursorSkip: number;
  message: string;
  username?: string | null;
  totalSolved?: number | null;
  importCompleted?: boolean;
  replacedCount?: number;
  metadataBackfilledCount?: number;
}
