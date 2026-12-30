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
  pickReason?: string | null;
  rampForSlug?: string | null;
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

export type AgentRole = 'main' | 'tutor';
export type ChatChannel = 'web' | 'telegram';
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
  agentRole?: AgentRole;
  problemSlug?: string | null;
  cycle?: number;
  createdAt: string;
}

export interface ProblemStatementRecord {
  slug: string;
  statementText: string;
  examplesText: string;
  constraintsText: string;
  sampleTestCase: string;
  source: 'leetcode' | 'user_pasted';
  fetchedAt: string;
  updatedAt: string;
}

export interface PatternLessonInfo {
  needed: boolean;
  patternName: string | null;
  priorSolvedCount: number;
}

export interface TutorThread {
  id: string;
  problemSlug: string;
  problemTitle: string;
  hintsUsed: number;
  hintStep: number; // 0..5 on the hint ladder
  triedAsked: boolean; // whether tutor asked "what have you tried?" before hint 1
  lessonOffered: boolean; // whether the <2-min pattern lesson was offered/shown
  stuckSummary: string | null;
  activeCycle: number;
  revisionFolded: boolean;
  lastRevisionId: string | null;
  lastMessageAt: string;
  createdAt: string;
  updatedAt: string;
  frontendId?: number | null;
  difficulty?: Difficulty | null;
  messageCount?: number;
  hasFoldedHistory?: boolean;
}

export interface TutorThreadDetailResponse {
  thread: TutorThread;
  messages: ChatMessage[];
  foldedMessages: ChatMessage[];
  revisionFolded: boolean;
  activeCycle: number;
  statement?: ProblemStatementRecord | null;
  statementError?: string | null;
  patternLesson?: PatternLessonInfo | null;
  hintLadderSteps?: readonly string[];
}

export interface ChatRoutingState {
  channel: ChatChannel;
  activeAgent: AgentRole;
  activeProblemSlug: string | null;
  lastProblemSlug: string | null;
  updatedAt: string;
}

export interface ChatRoutingInfo {
  activeAgent: AgentRole;
  activeProblemSlug: string | null;
  activeProblemTitle: string | null;
  lastProblemSlug: string | null;
  switched?: boolean;
  handoffNote?: string | null;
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

export type ConfidenceLevel = 'new' | 'rusty' | 'comfortable';
export type JavaConfidence = 'beginner' | 'comfortable' | 'strong';
export type LearnerLevel = 'beginner' | 'intermediate' | 'advanced';

export interface OnboardingProfile {
  javaConfidence: JavaConfidence;
  topicConfidence: Record<string, ConfidenceLevel>;
  minutesPerEvening: number; // 20..240
  placementStart: string; // YYYY-MM-DD
  placementEnd: string; // YYYY-MM-DD
  estimatedLevel: LearnerLevel;
  selectedLevel: LearnerLevel;
  quizScore: number;
  completedAt: string;
}

export interface ExamModeSettings {
  enabled: boolean;
  startDate: string | null; // YYYY-MM-DD IST
  endDate: string | null; // YYYY-MM-DD IST
  label: string | null;
}

export interface PatternMasteryRecord {
  topicSlug: string;
  pattern: string;
  firstCleanSlug: string | null;
  firstCleanSolvedAt: string | null;
  followupCleanSlug: string | null;
  followupCleanSolvedAt: string | null;
  masteredOverride: boolean;
  updatedAt: string;
}

export interface PatternMasteryStatus {
  topicSlug: string;
  pattern: string;
  firstCleanSlug: string | null;
  firstCleanSolvedAt: string | null;
  followupCleanSlug: string | null;
  followupCleanSolvedAt: string | null;
  mastered: boolean;
  overridden: boolean;
  status: 'not_started' | 'in_progress' | 'mastered' | 'overridden';
}

export interface TopicMasteryStatus {
  topicSlug: string;
  name: string;
  masteredPatternCount: number;
  totalPatterns: number;
  isMastered: boolean;
  overridden: boolean;
  isActive: boolean;
  patterns: PatternMasteryStatus[];
}

export type RoadmapPhaseId = 'foundation' | 'patterns' | 'mixed' | 'mock_interviews';

export interface RoadmapPhase {
  id: RoadmapPhaseId;
  title: string;
  description: string;
  startDate: string;
  endDate: string;
  status: 'done' | 'current' | 'upcoming';
  progressPct: number;
  milestone: string;
}

export interface RoadmapSummary {
  placementStart: string;
  placementEnd: string;
  daysRemaining: number;
  availableDays: number;
  examDaysPaused: number;
  paceStatus: 'ahead' | 'on_track' | 'behind';
  currentPhaseId: RoadmapPhaseId;
  recalculated: boolean;
  recommendedDailyTarget: number;
  summaryNote: string;
  phases: RoadmapPhase[];
}

export interface QuizQuestion {
  id: string;
  clue: string;
  options: string[];
  correctPattern: string;
  explanation: string;
}

export interface QuizAnswerResult {
  questionId: string;
  clue: string;
  options: string[];
  selectedPattern: string;
  correctPattern: string;
  isCorrect: boolean;
  explanation: string;
}

export interface QuizSessionRecord {
  id: string;
  score: number;
  total: number;
  results: QuizAnswerResult[];
  completedAt: string;
}

export interface CoachSettings {
  topicOrder: string[];
  dailyTarget: number; // 1 to 6, default 2
  morningReminderTime: string; // HH:MM IST (legacy / optional)
  eveningPlanTime: string; // HH:MM IST (default 18:30)
  eveningReminderTime: string; // HH:MM IST (default 21:00)
  quietStartTime: string; // HH:MM IST (default 22:00)
  quietEndTime: string; // HH:MM IST (default 07:30)
  mondaySummaryTime: string; // HH:MM IST
  sundaySummaryTime?: string; // legacy key preserved for older DB rows
  timezone: 'Asia/Kolkata';
  importCursorSkip: number;
  importCompleted: boolean;
  authWarning: string | null;
  publicSyncWarning?: string | null;
  lastCookieWarningNotifiedAt: string | null;
  lastSuccessfulSyncAt: string | null;
  leetcodeUsername: string | null;
  profileTotalSolved: number | null;
  onboardingCompleted?: boolean;
  onboardingProfile?: OnboardingProfile | null;
  examMode?: ExamModeSettings;
  masteredTopicOverrides?: string[];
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
  examModePaused?: boolean;
}

export interface WeeklyReview {
  weekStart: string;
  improved: string[];
  avoided: string[];
  nextFocus: string;
  summaryText: string;
  solvedCount?: number;
  assignedCount?: number;
  carriedOverCount?: number;
  previousWeekSolved?: number;
  previousWeekAssigned?: number;
  topicsCovered?: string[];
}

export interface SkipDayStatus {
  usedThisWeek: boolean;
  usedOn: string | null;
  usedToday: boolean;
}

export interface LoginAttemptRecord {
  key: string;
  failedCount: number;
  firstFailedAt: string | null;
  lockedUntil: string | null;
  updatedAt: string;
}

export type ChatRequestStatus = 'running' | 'done' | 'error' | 'cancelled';

export interface ChatRequestRecord {
  requestId: string;
  status: ChatRequestStatus;
  userMessage: string;
  userMessageId: string | null;
  changedEntities: string[];
  errorMessage: string | null;
  agentRole?: AgentRole;
  problemSlug?: string | null;
  createdAt: string;
  updatedAt: string;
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
  | 'get_unsolved_suggestions'
  | 'set_daily_target'
  | 'get_problem_context';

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
  missedWarning?: string | null;
  usedPublicFallback?: boolean;
  syncMode?: 'cookie' | 'public';
}
