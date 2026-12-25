import type {
  ChatMessage,
  CoachSettings,
  CompactPracticeSummary,
  DailyAssignment,
  DailyCheckIn,
  LearnerNote,
  Problem,
  PushSubscriptionRecord,
  RevisionItem,
  SolvedRecord,
  SubmissionRecord,
  SyncLogEntry,
  TopicDefinition,
  WeeklyPlan,
} from './types.ts';

export interface CoachStore {
  // Seed & metadata
  ensureSeeded(): Promise<void>;

  // Topics & Problems
  listTopics(): Promise<TopicDefinition[]>;
  listProblems(): Promise<Problem[]>;
  getProblem(slug: string): Promise<Problem | null>;
  getProblemsBySlugs(slugs: string[]): Promise<Problem[]>;
  listTrackedSlugsMissingMetadata(limit?: number): Promise<string[]>;
  upsertProblem(problem: Problem): Promise<void>;
  upsertProblemsBulk(problems: Problem[]): Promise<void>;

  // Solved & submissions
  listSolvedRecords(): Promise<SolvedRecord[]>;
  getSolvedRecord(slug: string): Promise<SolvedRecord | null>;
  getSolvedRecordsBySlugs(slugs: string[]): Promise<SolvedRecord[]>;
  upsertSolvedRecord(record: SolvedRecord): Promise<void>;
  upsertSolvedRecordsBulk(records: SolvedRecord[]): Promise<void>;
  getExistingSubmissionIds(ids: string[]): Promise<Set<string>>;
  insertSubmission(sub: SubmissionRecord): Promise<boolean>; // returns true if newly inserted
  insertSubmissionsBulk(subs: SubmissionRecord[]): Promise<void>;
  listRecentSubmissions(slug?: string, limit?: number): Promise<SubmissionRecord[]>;
  listAcceptedSubmissionTimestamps(sinceIso?: string): Promise<string[]>;
  getCompactPracticeSummary(): Promise<CompactPracticeSummary>;

  // Weekly Plans
  getWeeklyPlan(weekStart: string): Promise<WeeklyPlan | null>;
  upsertWeeklyPlan(plan: WeeklyPlan): Promise<void>;
  listWeeklyPlans(limit?: number): Promise<WeeklyPlan[]>;

  // Daily Assignments
  listAssignmentsByDate(dateKey: string): Promise<DailyAssignment[]>;
  listAssignmentsInRange(startDate: string, endDate: string): Promise<DailyAssignment[]>;
  listPendingAssignmentsBefore(dateKey: string): Promise<DailyAssignment[]>;
  listAllCompletedAssignmentDates(): Promise<string[]>;
  getAssignment(id: string): Promise<DailyAssignment | null>;
  upsertAssignment(item: DailyAssignment): Promise<void>;
  upsertAssignmentsBulk(items: DailyAssignment[]): Promise<void>;
  deleteAssignment(id: string): Promise<void>;

  // Revisions
  listRevisions(): Promise<RevisionItem[]>;
  listDueRevisions(dateKey: string): Promise<RevisionItem[]>;
  getRevision(id: string): Promise<RevisionItem | null>;
  upsertRevision(item: RevisionItem): Promise<void>;
  upsertRevisionsBulk(items: RevisionItem[]): Promise<void>;

  // Chat
  listChatMessages(limit?: number): Promise<ChatMessage[]>;
  appendChatMessage(msg: ChatMessage): Promise<void>;
  clearChatMessages(): Promise<void>;

  // Push subscriptions
  listPushSubscriptions(): Promise<PushSubscriptionRecord[]>;
  upsertPushSubscription(sub: PushSubscriptionRecord): Promise<void>;
  deletePushSubscription(endpoint: string): Promise<void>;

  // Settings
  getSettings(): Promise<CoachSettings>;
  updateSettings(patch: Partial<CoachSettings>): Promise<CoachSettings>;

  // Sync log
  insertSyncLog(entry: SyncLogEntry): Promise<void>;
  updateSyncLog(entry: SyncLogEntry): Promise<void>;
  listSyncLogs(limit?: number): Promise<SyncLogEntry[]>;

  // Notification deduplication & daily proactive cap
  hasNotificationBeenSent(dedupeKey: string): Promise<boolean>;
  getRecentNotificationKeys(sinceIso: string): Promise<string[]>;
  recordNotificationSent(dedupeKey: string, kind: string, recipientCount: number): Promise<void>;

  // Auth & sessions
  getAuthConfig(): Promise<{ passphraseHash: string; salt: string; updatedAt: string } | null>;
  setAuthConfig(passphraseHash: string, salt: string): Promise<void>;
  createSession(tokenHash: string, expiresAt: string): Promise<void>;
  hasValidSession(tokenHash: string, nowIso: string): Promise<boolean>;
  deleteSession(tokenHash: string): Promise<void>;

  // Learner notes & daily check-ins
  listLearnerNotes(limit?: number): Promise<LearnerNote[]>;
  upsertLearnerNote(note: LearnerNote): Promise<void>;
  deleteLearnerNote(id: string): Promise<boolean>;
  getDailyCheckIn(dateKey: string): Promise<DailyCheckIn | null>;
  listDailyCheckIns(startDate: string, endDate: string): Promise<DailyCheckIn[]>;
  upsertDailyCheckIn(entry: DailyCheckIn): Promise<void>;

  // Telegram webhook deduplication (atomic claim; returns false if already processed)
  tryClaimTelegramUpdate(updateId: number, nowIso?: string): Promise<boolean>;
}
