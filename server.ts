import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { z } from 'zod';
import { containsLikelySecret } from './shared/algorythm.ts';
import {
  ensureTutorThreadForProblem,
  routeIncomingChatMessage,
  syncRevisionFoldingForThread,
} from './shared/agent-router.ts';
import { ensureProblemStatement } from './shared/leetcode-core.ts';
import { createProviderStream } from './shared/llm-provider.ts';
import { HINT_LADDER_STEPS, checkNeedsPatternLesson } from './shared/tutor-pedagogy.ts';
import {
  checkLoginLockout,
  clearFailedLogins,
  hashClientIdentifier,
  recordFailedLogin,
} from './shared/auth-lockout.ts';
import {
  buildOnboardingProfile,
  buildRoadmap,
  computeTopicMastery,
  generatePatternQuiz,
  getNextUnmasteredTopicSlug,
  gradePatternQuiz,
  isExamModeActive,
  normalizeExamModeRange,
} from './shared/learning-system.ts';
import {
  applyDailyTargetChange,
  computeProgress,
  computeSolvedOverview,
  ensureDailyPlan,
  ensureWeeklyPlan,
  getSkipDayStatus,
  listBacklogAssignments,
  markProblemHard,
  setWeekTopicAndReplan,
  skipTodayProblems,
  swapAssignedProblem,
} from './shared/planner.ts';
import { resolveTopicSlug } from './shared/seed.ts';
import {
  isAuthorizedPrivateChat,
  processTelegramUpdate,
  validateTelegramInitData,
  verifyWebhookSecret,
  type TelegramUpdate,
} from './shared/telegram.ts';
import { formatIstTimestamp, getIstDateKey, parseHHMM } from './shared/timezone.ts';
import {
  getActiveAiProvider,
  getConfiguredModel,
  isGeminiConfigured,
  stopActiveChatRequest,
  streamCoachReply,
  streamDirectCoachReply,
} from './server/agent.ts';
import {
  getAuthStatus,
  getEnvPassphrase,
  hashPassphrase,
  isSameOriginOrCustomHeader,
  issueSession,
  requireAuth,
  revokeSession,
  verifyPassphrase,
} from './server/auth.ts';
import {
  getEnvLeetCodeCreds,
  isFullImportConfigured,
  isLeetCodeConfigured,
  runFullImportBatch,
  runIncrementalSync,
} from './server/leetcode.ts';
import { createMcpHandler } from './server/mcp.ts';
import { getPublicVapidKey, isPushConfigured, sendPushToAll } from './server/push.ts';
import { startScheduler } from './server/scheduler.ts';
import { SqliteCoachStore } from './server/sqlite-store.ts';

async function bootstrap() {
  const store = new SqliteCoachStore();
  await store.ensureSeeded();
  const todayKey = getIstDateKey();
  await ensureWeeklyPlan(store, todayKey);
  await ensureDailyPlan(store, todayKey);

  startScheduler(store);

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  const runManualSync = () => runIncrementalSync(store, 'manual');

  // --- Remote MCP Streamable HTTP endpoints ---
  // Supports both secret URL path (`/mcp/<MCP_TOKEN>`) and bearer header (`/mcp`)
  const mcpHandler = createMcpHandler(store, runManualSync);
  app.all('/mcp', mcpHandler);
  app.all('/mcp/:secret', mcpHandler);

  // --- Private Telegram Bot webhook ---
  app.post('/api/telegram/webhook', async (req, res) => {
    const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
    if (!webhookSecret?.trim()) {
      res.status(503).json({ error: 'Telegram webhook is not configured.' });
      return;
    }
    if (!verifyWebhookSecret(req.header('x-telegram-bot-api-secret-token'), webhookSecret)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const update = req.body as TelegramUpdate;
    if (!isAuthorizedPrivateChat(update, process.env.TELEGRAM_CHAT_ID)) {
      res.json({ ok: true });
      return;
    }

    const claimed = await store.tryClaimTelegramUpdate(update.update_id);
    if (!claimed) {
      res.json({ ok: true, duplicate: true });
      return;
    }

    res.json({ ok: true });
    const provider = getActiveAiProvider();
    void processTelegramUpdate(update, {
      store,
      config: {
        botToken: process.env.TELEGRAM_BOT_TOKEN,
        webhookSecret,
        chatId: process.env.TELEGRAM_CHAT_ID,
      },
      runSync: runManualSync,
      leetcodeCreds: getEnvLeetCodeCreds(),
      createAiStream: provider.configured
        ? (params) => createProviderStream(provider, params)
        : null,
    }).catch(() => {});
  });

  // --- Auth endpoints (unauthenticated) ---
  app.get('/api/auth/status', async (req, res) => {
    const status = await getAuthStatus(store, req);
    res.json(status);
  });

  app.post('/api/auth/setup', async (req, res) => {
    if (!isSameOriginOrCustomHeader(req)) {
      res.status(403).json({ error: 'Cross-origin request rejected.' });
      return;
    }
    if (getEnvPassphrase()) {
      res.status(409).json({ error: 'Passphrase is managed by APP_PASSPHRASE secret.' });
      return;
    }
    const existing = await store.getAuthConfig();
    if (existing) {
      res.status(409).json({ error: 'Passphrase has already been configured.' });
      return;
    }
    const schema = z.object({ passphrase: z.string().min(6).max(128) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Choose a passphrase of at least 6 characters.' });
      return;
    }
    const { hash, salt } = hashPassphrase(parsed.data.passphrase);
    await store.setAuthConfig(hash, salt);
    await issueSession(store, res);
    res.status(201).json({ ok: true });
  });

  app.post('/api/auth/login', async (req, res) => {
    if (!isSameOriginOrCustomHeader(req)) {
      res.status(403).json({ error: 'Cross-origin request rejected.' });
      return;
    }
    const schema = z.object({ passphrase: z.string().min(1).max(128) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Passphrase is required.' });
      return;
    }
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const ipKey = await hashClientIdentifier(clientIp);
    const lock = await checkLoginLockout(store, ipKey);
    if (lock.locked) {
      res.setHeader('Retry-After', String(lock.retryAfterSeconds));
      res.status(429).json({ error: lock.message });
      return;
    }
    const valid = await verifyPassphrase(store, parsed.data.passphrase);
    if (!valid) {
      const nextLock = await recordFailedLogin(store, ipKey);
      if (nextLock.locked) {
        res.setHeader('Retry-After', String(nextLock.retryAfterSeconds));
        res.status(429).json({ error: nextLock.message });
        return;
      }
      res.status(401).json({ error: 'Incorrect passphrase.' });
      return;
    }
    await clearFailedLogins(store, ipKey);
    await issueSession(store, res);
    res.json({ ok: true });
  });

  app.post('/api/auth/telegram', async (req, res) => {
    if (!isSameOriginOrCustomHeader(req)) {
      res.status(403).json({ error: 'Cross-origin request rejected.' });
      return;
    }
    const schema = z.object({ initData: z.string().min(1).max(8192) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Missing Telegram launch data.' });
      return;
    }
    const check = await validateTelegramInitData(
      parsed.data.initData,
      process.env.TELEGRAM_BOT_TOKEN,
      process.env.TELEGRAM_CHAT_ID
    );
    if (!check.ok) {
      res.status(401).json({ error: check.reason });
      return;
    }
    const sessionToken = await issueSession(store, res);
    res.json({ ok: true, sessionToken });
  });

  app.post('/api/auth/logout', async (req, res) => {
    await revokeSession(store, req, res);
    res.json({ ok: true });
  });

  // --- Protected API routes ---
  const api = express.Router();
  api.use(requireAuth(store));

  api.get('/state/summary', async (_req, res) => {
    const key = getIstDateKey();
    const [today, progress, settings, syncLogs, topics, subs, skipDayStatus, problems, solvedList, tutorThreads, masteryRecords] = await Promise.all([
      ensureDailyPlan(store, key),
      computeProgress(store, key),
      store.getSettings(),
      store.listSyncLogs(10),
      store.listTopics(),
      store.listPushSubscriptions(),
      getSkipDayStatus(store, key),
      store.listProblems(),
      store.listSolvedRecords(),
      store.listTutorThreads(),
      store.listPatternMastery(),
    ]);
    const backlog = await listBacklogAssignments(store, key, { todayItems: today });
    const topicMastery = computeTopicMastery({
      topics,
      problems,
      solvedRecords: solvedList,
      tutorThreads,
      masteryRecords,
      overrides: settings.masteredTopicOverrides ?? [],
      activeTopicSlug: progress.weekPlan.topicSlug,
    });
    const roadmap = buildRoadmap({
      todayKey: key,
      settings,
      topics,
      problems,
      solvedRecords: solvedList,
      masteryStatuses: topicMastery,
    });

    res.json({
      dateKey: key,
      today,
      backlog,
      skipDayStatus,
      examModeActive: isExamModeActive(settings, key),
      topicMastery,
      roadmap,
      progress,
      settings,
      topics,
      lastSync: syncLogs[0] ?? null,
      syncLogs,
      capabilities: {
        geminiConfigured: isGeminiConfigured(),
        geminiModel: getConfiguredModel(),
        aiProvider: getActiveAiProvider().kind,
        leetcodeConfigured: isLeetCodeConfigured(settings.leetcodeUsername),
        fullImportConfigured: isFullImportConfigured(),
        pushConfigured: isPushConfigured(),
        vapidPublicKey: getPublicVapidKey(),
        mcpConfigured: Boolean(process.env.MCP_TOKEN?.trim()),
        telegramConfigured: Boolean(
          process.env.TELEGRAM_BOT_TOKEN?.trim() && process.env.TELEGRAM_CHAT_ID?.trim()
        ),
        pushDeviceCount: subs.length,
        lastSuccessfulSyncLabel: formatIstTimestamp(settings.lastSuccessfulSyncAt),
      },
    });
  });

  api.get('/today', async (_req, res) => {
    const key = getIstDateKey();
    const [today, weekPlan, settings, skipDayStatus] = await Promise.all([
      ensureDailyPlan(store, key),
      ensureWeeklyPlan(store, key),
      store.getSettings(),
      getSkipDayStatus(store, key),
    ]);
    const backlog = await listBacklogAssignments(store, key, { todayItems: today });
    res.json({
      dateKey: key,
      weekPlan,
      items: today,
      backlog,
      skipDayStatus,
      authWarning: settings.authWarning,
      publicSyncWarning: settings.publicSyncWarning,
    });
  });

  api.post('/today/:id/hard', async (req, res) => {
    try {
      const key = getIstDateKey();
      const result = await markProblemHard(store, String(req.params.id), key);
      const today = await ensureDailyPlan(store, key);
      res.json({
        ok: true,
        revision: result.revision,
        rampUpAssignment: result.rampUpAssignment,
        today,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  api.post('/today/:id/swap', async (req, res) => {
    try {
      const key = getIstDateKey();
      const result = await swapAssignedProblem(store, String(req.params.id), key);
      res.json({ ok: true, removed: result.removed, added: result.added, today: result.today });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  api.post('/today/:id/skip', async (req, res) => {
    try {
      const key = getIstDateKey();
      const result = await skipTodayProblems(store, key, String(req.params.id));
      res.json({ ok: true, skippedCount: result.skippedCount, today: result.today });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  api.post('/today/skip-all', async (req, res) => {
    const schema = z.object({
      recordSkipDay: z.boolean().optional(),
      force: z.boolean().optional(),
      reason: z.string().trim().max(240).optional(),
    });
    const parsed = schema.safeParse(req.body ?? {});
    const body = parsed.success ? parsed.data : {};
    const key = getIstDateKey();

    if (body.recordSkipDay) {
      const skipStatus = await getSkipDayStatus(store, key);
      if (skipStatus.usedThisWeek && !skipStatus.usedToday && !body.force) {
        res.status(409).json({
          needsConfirm: true,
          usedOn: skipStatus.usedOn,
          message: `You already used this week's free skip day on ${skipStatus.usedOn}. Skipping again will count as an idle day unless you cancel.`,
        });
        return;
      }
      const nowIso = new Date().toISOString();
      await store.upsertDailyCheckIn({
        dateKey: key,
        kind: 'skip',
        summary: body.reason || 'Skip day used from Today',
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }

    const result = await skipTodayProblems(store, key);
    const skipDayStatus = await getSkipDayStatus(store, key);
    res.json({ ok: true, skippedCount: result.skippedCount, today: result.today, skipDayStatus });
  });

  api.get('/progress', async (_req, res) => {
    const progress = await computeProgress(store, getIstDateKey());
    res.json(progress);
  });

  api.get('/solved', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q : undefined;
    const topic = typeof req.query.topic === 'string' ? req.query.topic : undefined;
    const difficulty = typeof req.query.difficulty === 'string' ? req.query.difficulty : undefined;
    const overview = await computeSolvedOverview(store, { q, topic, difficulty });
    res.json(overview);
  });

  api.post('/week/topic', async (req, res) => {
    const schema = z.object({ topic: z.string().min(1).max(80) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Topic is required.' });
      return;
    }
    const slug = resolveTopicSlug(parsed.data.topic);
    if (!slug) {
      res.status(400).json({ error: `Unknown topic "${parsed.data.topic}".` });
      return;
    }
    const result = await setWeekTopicAndReplan(store, slug, getIstDateKey());
    res.json({ ok: true, ...result });
  });

  api.get('/settings', async (_req, res) => {
    const [settings, topics, syncLogs, subs] = await Promise.all([
      store.getSettings(),
      store.listTopics(),
      store.listSyncLogs(15),
      store.listPushSubscriptions(),
    ]);
    res.json({
      settings,
      topics,
      syncLogs,
      capabilities: {
        geminiConfigured: isGeminiConfigured(),
        geminiModel: getConfiguredModel(),
        aiProvider: getActiveAiProvider().kind,
        leetcodeConfigured: isLeetCodeConfigured(settings.leetcodeUsername),
        fullImportConfigured: isFullImportConfigured(),
        pushConfigured: isPushConfigured(),
        vapidPublicKey: getPublicVapidKey(),
        mcpConfigured: Boolean(process.env.MCP_TOKEN?.trim()),
        telegramConfigured: Boolean(
          process.env.TELEGRAM_BOT_TOKEN?.trim() && process.env.TELEGRAM_CHAT_ID?.trim()
        ),
        pushDeviceCount: subs.length,
        lastSuccessfulSyncLabel: formatIstTimestamp(settings.lastSuccessfulSyncAt),
      },
    });
  });

  api.put('/settings', async (req, res) => {
    const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
    const schema = z.object({
      topicOrder: z.array(z.string()).min(1).max(20).optional(),
      dailyTarget: z.number().int().min(1).max(6).optional(),
      morningReminderTime: z.string().optional(),
      eveningPlanTime: z.string().optional(),
      eveningReminderTime: z.string().optional(),
      quietStartTime: z.string().optional(),
      quietEndTime: z.string().optional(),
      mondaySummaryTime: z.string().optional(),
      sundaySummaryTime: z.string().optional(),
      leetcodeUsername: z.string().trim().max(50).nullable().optional(),
      masteredTopicOverrides: z.array(z.string()).max(30).optional(),
      examMode: z
        .object({
          enabled: z.boolean(),
          startDate: isoDateSchema.nullable(),
          endDate: isoDateSchema.nullable(),
          label: z.string().trim().max(80).nullable().optional(),
        })
        .optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid settings payload.' });
      return;
    }
    const data = parsed.data;
    const timeFields: Array<[string | undefined, string]> = [
      [data.morningReminderTime, 'Morning reminder'],
      [data.eveningPlanTime, 'Evening plan time'],
      [data.eveningReminderTime, 'Evening check time'],
      [data.quietStartTime, 'Quiet hours start'],
      [data.quietEndTime, 'Quiet hours end'],
      [data.mondaySummaryTime ?? data.sundaySummaryTime, 'Monday summary time'],
    ];
    for (const [val, label] of timeFields) {
      if (val && parseHHMM(val) === null) {
        res.status(400).json({ error: `${label} must be HH:MM (24-hour IST).` });
        return;
      }
    }
    if (data.leetcodeUsername !== undefined && data.leetcodeUsername !== null && data.leetcodeUsername !== '') {
      if (!/^[A-Za-z0-9_-]+$/.test(data.leetcodeUsername)) {
        res.status(400).json({ error: 'LeetCode username can only contain letters, numbers, _ and -.' });
        return;
      }
    }
    const patch: Record<string, unknown> = {};
    const validSlugs =
      data.topicOrder || data.masteredTopicOverrides
        ? new Set((await store.listTopics()).map((t) => t.topicSlug))
        : null;
    if (data.topicOrder && validSlugs) {
      patch.topicOrder = data.topicOrder.filter((s) => validSlugs.has(s));
    }
    if (data.masteredTopicOverrides && validSlugs) {
      patch.masteredTopicOverrides = Array.from(
        new Set(data.masteredTopicOverrides.filter((s) => validSlugs.has(s)))
      );
    }
    if (data.morningReminderTime !== undefined) patch.morningReminderTime = data.morningReminderTime;
    if (data.eveningPlanTime !== undefined) patch.eveningPlanTime = data.eveningPlanTime;
    if (data.eveningReminderTime !== undefined) patch.eveningReminderTime = data.eveningReminderTime;
    if (data.quietStartTime !== undefined) patch.quietStartTime = data.quietStartTime;
    if (data.quietEndTime !== undefined) patch.quietEndTime = data.quietEndTime;
    const summaryTime = data.mondaySummaryTime ?? data.sundaySummaryTime;
    if (summaryTime !== undefined) patch.mondaySummaryTime = summaryTime;
    if (data.examMode !== undefined) {
      patch.examMode = normalizeExamModeRange({
        enabled: data.examMode.enabled,
        startDate: data.examMode.startDate,
        endDate: data.examMode.endDate,
        label: data.examMode.label ?? null,
      });
    }
    if (data.leetcodeUsername !== undefined) {
      const normalized = data.leetcodeUsername ? data.leetcodeUsername.trim() : null;
      patch.leetcodeUsername = normalized || null;
      patch.publicSyncWarning = null;
    }

    let updated = await store.updateSettings(patch);
    let today = undefined;
    let backlog = undefined;
    if (data.dailyTarget !== undefined) {
      const key = getIstDateKey();
      const targetResult = await applyDailyTargetChange(store, data.dailyTarget, key);
      updated = await store.getSettings();
      today = targetResult.today;
      backlog = await listBacklogAssignments(store, key, { todayItems: today });
    }
    res.json({ ok: true, settings: updated, ...(today ? { today, backlog } : {}) });
  });

  api.post('/onboarding/complete', async (req, res) => {
    const schema = z.object({
      javaConfidence: z.enum(['beginner', 'comfortable', 'strong']),
      topicConfidence: z.record(z.string(), z.enum(['new', 'rusty', 'comfortable'])).default({}),
      minutesPerEvening: z.number().int().min(20).max(240),
      placementStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      placementEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      quizAnswers: z.record(z.string(), z.string()).default({}),
      levelOverride: z.enum(['beginner', 'intermediate', 'advanced']).nullable().optional(),
      skip: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Please complete all setup fields with valid dates and minutes.' });
      return;
    }
    if (parsed.data.skip) {
      const settings = await store.updateSettings({ onboardingCompleted: true });
      res.json({ ok: true, settings });
      return;
    }
    const [topics, problems, solvedRecords] = await Promise.all([
      store.listTopics(),
      store.listProblems(),
      store.listSolvedRecords(),
    ]);
    const { profile, estimate } = buildOnboardingProfile({
      javaConfidence: parsed.data.javaConfidence,
      topicConfidence: parsed.data.topicConfidence,
      quizAnswers: parsed.data.quizAnswers,
      minutesPerEvening: parsed.data.minutesPerEvening,
      placementStart: parsed.data.placementStart,
      placementEnd: parsed.data.placementEnd,
      levelOverride: parsed.data.levelOverride ?? null,
      solvedRecords,
      problems,
      topics,
    });
    const settings = await store.updateSettings({
      onboardingCompleted: true,
      onboardingProfile: profile,
      dailyTarget: estimate.recommendedDailyTarget,
      topicOrder: estimate.suggestedTopicOrder,
    });
    res.json({ ok: true, settings, profile, estimate });
  });

  api.get('/roadmap', async (_req, res) => {
    const key = getIstDateKey();
    const [settings, topics, problems, solvedRecords, tutorThreads, masteryRecords, weekPlan] =
      await Promise.all([
        store.getSettings(),
        store.listTopics(),
        store.listProblems(),
        store.listSolvedRecords(),
        store.listTutorThreads(),
        store.listPatternMastery(),
        ensureWeeklyPlan(store, key),
      ]);
    const topicMastery = computeTopicMastery({
      topics,
      problems,
      solvedRecords,
      tutorThreads,
      masteryRecords,
      overrides: settings.masteredTopicOverrides ?? [],
      activeTopicSlug: weekPlan.topicSlug,
    });
    const roadmap = buildRoadmap({
      todayKey: key,
      settings,
      topics,
      problems,
      solvedRecords,
      masteryStatuses: topicMastery,
    });
    res.json({ roadmap, topicMastery, examModeActive: isExamModeActive(settings, key) });
  });

  api.post('/mastery/override', async (req, res) => {
    const schema = z.object({
      topicSlug: z.string().min(1).max(80),
      mastered: z.boolean(),
      advanceWeek: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid mastery override payload.' });
      return;
    }
    const key = getIstDateKey();
    const [settings, topics, problems, solvedRecords, tutorThreads, masteryRecords] =
      await Promise.all([
        store.getSettings(),
        store.listTopics(),
        store.listProblems(),
        store.listSolvedRecords(),
        store.listTutorThreads(),
        store.listPatternMastery(),
      ]);
    const resolved = resolveTopicSlug(parsed.data.topicSlug) ?? parsed.data.topicSlug;
    if (!topics.some((t) => t.topicSlug === resolved)) {
      res.status(400).json({ error: `Unknown topic "${parsed.data.topicSlug}".` });
      return;
    }
    const nextOverrides = new Set(settings.masteredTopicOverrides ?? []);
    if (parsed.data.mastered) nextOverrides.add(resolved);
    else nextOverrides.delete(resolved);
    const updatedSettings = await store.updateSettings({
      masteredTopicOverrides: Array.from(nextOverrides),
    });

    const weekPlan = await ensureWeeklyPlan(store, key, { settings: updatedSettings, topics });
    const topicMastery = computeTopicMastery({
      topics,
      problems,
      solvedRecords,
      tutorThreads,
      masteryRecords,
      overrides: updatedSettings.masteredTopicOverrides ?? [],
      activeTopicSlug: weekPlan.topicSlug,
    });

    let nextWeekPlan = weekPlan;
    let today = undefined;
    if (parsed.data.mastered && parsed.data.advanceWeek && weekPlan.topicSlug === resolved) {
      const nextSlug = getNextUnmasteredTopicSlug(
        updatedSettings.topicOrder,
        resolved,
        topicMastery
      );
      if (nextSlug && nextSlug !== resolved) {
        const replanned = await setWeekTopicAndReplan(store, nextSlug, key);
        nextWeekPlan = replanned.plan;
        today = replanned.today;
      }
    }

    res.json({
      ok: true,
      settings: updatedSettings,
      weekPlan: nextWeekPlan,
      topicMastery,
      ...(today ? { today } : {}),
    });
  });

  api.get('/quiz/generate', async (_req, res) => {
    const questions = generatePatternQuiz(`${Date.now()}-${Math.random()}`, 5);
    res.json({ questions });
  });

  api.post('/quiz/submit', async (req, res) => {
    const schema = z.object({
      questions: z
        .array(
          z.object({
            id: z.string().min(1),
            clue: z.string().min(1),
            options: z.array(z.string()).min(2).max(6),
            correctPattern: z.string().min(1),
            explanation: z.string().min(1),
          })
        )
        .min(1)
        .max(10),
      answers: z.record(z.string(), z.string()),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid quiz submission.' });
      return;
    }
    const graded = gradePatternQuiz(parsed.data.questions, parsed.data.answers);
    const session = {
      id: `quiz_${crypto.randomUUID()}`,
      score: graded.score,
      total: graded.total,
      results: graded.results,
      completedAt: new Date().toISOString(),
    };
    await store.insertQuizSession(session);
    const history = await store.listQuizSessions(10);
    res.json({ ok: true, session, history });
  });

  api.get('/quiz/history', async (_req, res) => {
    const history = await store.listQuizSessions(10);
    res.json({ history });
  });

  api.post('/sync', async (_req, res) => {
    const result = await runIncrementalSync(store, 'manual');
    res.json(result);
  });

  api.post('/sync/full-import', async (req, res) => {
    const reset = Boolean(req.body?.reset);
    const result = await runFullImportBatch(store, 50, reset);
    res.json(result);
  });

  api.post('/push/subscribe', async (req, res) => {
    const schema = z.object({
      endpoint: z.string().url(),
      keys: z.object({
        p256dh: z.string().min(1),
        auth: z.string().min(1),
      }),
      deviceLabel: z.string().max(80).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid push subscription payload.' });
      return;
    }
    const now = new Date().toISOString();
    await store.upsertPushSubscription({
      endpoint: parsed.data.endpoint,
      p256dh: parsed.data.keys.p256dh,
      auth: parsed.data.keys.auth,
      deviceLabel: parsed.data.deviceLabel ?? null,
      createdAt: now,
      lastUsedAt: now,
    });
    res.status(201).json({ ok: true });
  });

  api.post('/push/unsubscribe', async (req, res) => {
    const schema = z.object({ endpoint: z.string().url() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid endpoint.' });
      return;
    }
    await store.deletePushSubscription(parsed.data.endpoint);
    res.json({ ok: true });
  });

  api.post('/push/test', async (_req, res) => {
    const result = await sendPushToAll(store, {
      title: 'Algorythm test notification',
      body: 'Notifications are working. Tapping opens Today.',
      url: '/?screen=today',
      tag: 'test-push',
    });
    res.json(result);
  });

  api.get('/tutor/threads', async (_req, res) => {
    const todayKey = getIstDateKey();
    const [threads, revisions, todayItems] = await Promise.all([
      store.listTutorThreads(50),
      store.listRevisions(),
      store.listAssignmentsByDate(todayKey),
    ]);
    const synced = await Promise.all(
      threads.map((t) => syncRevisionFoldingForThread(store, t, todayKey, revisions, todayItems))
    );
    res.json({ threads: synced });
  });

  const buildTutorDetailPayload = async (slug: string, markOpen: boolean) => {
    const todayKey = getIstDateKey();
    const thread = await ensureTutorThreadForProblem(store, slug, todayKey);
    if (markOpen) {
      await store.upsertChatRoutingState({
        channel: 'web',
        activeAgent: 'tutor',
        activeProblemSlug: thread.problemSlug,
        lastProblemSlug: thread.problemSlug,
        updatedAt: new Date().toISOString(),
      });
    }
    const [messages, foldedMessages, problem, statementRes] = await Promise.all([
      store.listTutorMessages(thread.id, { cycle: thread.activeCycle, limit: 80 }),
      thread.revisionFolded
        ? Promise.resolve([])
        : store.listTutorMessages(thread.id, { excludeCycle: thread.activeCycle, limit: 80 }),
      store.getProblem(thread.problemSlug),
      ensureProblemStatement(store, thread.problemSlug, getEnvLeetCodeCreds()),
    ]);
    const patternLesson = await checkNeedsPatternLesson(store, problem, thread.problemSlug);
    return {
      thread,
      messages,
      foldedMessages,
      revisionFolded: thread.revisionFolded,
      activeCycle: thread.activeCycle,
      statement: statementRes.record,
      statementError: statementRes.error,
      patternLesson,
      hintLadderSteps: HINT_LADDER_STEPS,
    };
  };

  api.post('/tutor/threads/open', async (req, res) => {
    const schema = z.object({ slug: z.string().trim().min(1).max(160) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Problem slug is required.' });
      return;
    }
    res.json(await buildTutorDetailPayload(parsed.data.slug, true));
  });

  api.get('/tutor/threads/:slug', async (req, res) => {
    const slug = String(req.params.slug ?? '').trim();
    if (!slug) {
      res.status(400).json({ error: 'Problem slug is required.' });
      return;
    }
    res.json(await buildTutorDetailPayload(slug, false));
  });

  api.post('/tutor/threads/:slug/statement', async (req, res) => {
    const slug = String(req.params.slug ?? '').trim().toLowerCase();
    if (!slug) {
      res.status(400).json({ error: 'Problem slug is required.' });
      return;
    }
    const schema = z.object({
      statementText: z.string().trim().min(10).max(12_000),
      examplesText: z.string().trim().max(4_000).optional(),
      constraintsText: z.string().trim().max(2_000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please paste the problem statement (at least 10 characters).' });
      return;
    }
    if (
      containsLikelySecret(parsed.data.statementText) ||
      (parsed.data.examplesText && containsLikelySecret(parsed.data.examplesText)) ||
      (parsed.data.constraintsText && containsLikelySecret(parsed.data.constraintsText))
    ) {
      res.status(400).json({ error: 'Cannot save text that looks like a password, token, or API key.' });
      return;
    }
    const now = new Date().toISOString();
    const record = {
      slug,
      statementText: parsed.data.statementText,
      examplesText: parsed.data.examplesText ?? '',
      constraintsText: parsed.data.constraintsText ?? '',
      sampleTestCase: '',
      source: 'user_pasted' as const,
      fetchedAt: now,
      updatedAt: now,
    };
    await store.upsertProblemStatement(record);
    res.json({ ok: true, statement: record });
  });

  api.get('/chat', async (_req, res) => {
    const [messages, latestRequest, routing, tutorThreads] = await Promise.all([
      store.listChatMessages(80),
      store.getLatestChatRequest(),
      store.getChatRoutingState('web'),
      store.listTutorThreads(30),
    ]);
    const activeRequest = latestRequest?.status === 'running' ? latestRequest : null;
    res.json({
      messages,
      activeRequest,
      latestRequest,
      routing,
      tutorThreads,
      geminiConfigured: isGeminiConfigured(),
      geminiModel: getConfiguredModel(),
      aiProvider: getActiveAiProvider().kind,
    });
  });

  api.delete('/chat', async (_req, res) => {
    await store.clearChatMessages();
    res.json({ ok: true });
  });

  api.post('/chat/stop', async (req, res) => {
    const schema = z.object({ requestId: z.string().min(1).max(128) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'requestId is required.' });
      return;
    }
    const { requestId } = parsed.data;
    const abortedLocal = stopActiveChatRequest(requestId);
    const existing = await store.getChatRequest(requestId);
    if (existing && existing.status === 'running') {
      await store.upsertChatRequest({
        ...existing,
        status: 'cancelled',
        errorMessage: 'Stopped by user.',
        updatedAt: new Date().toISOString(),
      });
    }
    res.json({ ok: true, stopped: abortedLocal || Boolean(existing) });
  });

  api.post('/chat', async (req, res) => {
    const schema = z.object({
      message: z.string().min(1).max(4000),
      requestId: z.string().min(1).max(128).optional(),
      readOnlyRetry: z.boolean().optional(),
      alreadyChanged: z.array(z.string().max(240)).max(20).optional(),
      skipAppendUser: z.boolean().optional(),
      agentRole: z.enum(['main', 'tutor']).optional(),
      problemSlug: z.string().trim().max(160).nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Message cannot be empty.' });
      return;
    }
    const todayKey = getIstDateKey();
    const decision = await routeIncomingChatMessage(
      store,
      'web',
      parsed.data.message.trim(),
      todayKey,
      parsed.data.agentRole
        ? { agentRole: parsed.data.agentRole, problemSlug: parsed.data.problemSlug ?? null }
        : undefined
    );

    if (decision.kind === 'direct_reply') {
      streamDirectCoachReply(res, decision.text, {
        requestId: parsed.data.requestId,
        routing: decision.routing,
        thread: decision.thread,
      });
      return;
    }

    await streamCoachReply(store, runManualSync, decision.message, res, {
      requestId: parsed.data.requestId,
      readOnlyContinuation: Boolean(parsed.data.readOnlyRetry),
      alreadyChanged: parsed.data.alreadyChanged ?? [],
      skipAppendUserMessage: Boolean(parsed.data.skipAppendUser),
      role: decision.role,
      problemSlug: decision.problemSlug,
      thread: decision.thread,
      routing: decision.routing,
      leetcodeCreds: getEnvLeetCodeCreds(),
    });
  });

  api.get('/notes', async (_req, res) => {
    res.json({ notes: await store.listLearnerNotes(50) });
  });

  api.post('/notes', async (req, res) => {
    const schema = z.object({
      category: z.enum(['goal', 'weak_spot', 'stuck_reason', 'general']).default('general'),
      content: z.string().trim().min(1).max(500),
      topic: z.string().trim().max(80).nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid learner note payload.' });
      return;
    }
    const { category, content, topic } = parsed.data;
    if (containsLikelySecret(content) || (topic && containsLikelySecret(topic))) {
      res.status(400).json({
        error: "I can't save passwords, tokens, cookies, or API keys in learner notes.",
      });
      return;
    }
    const now = new Date().toISOString();
    const note = {
      id: `note_${crypto.randomUUID()}`,
      category,
      content,
      topic: topic || null,
      createdAt: now,
      updatedAt: now,
    };
    await store.upsertLearnerNote(note);
    res.status(201).json({ ok: true, note });
  });

  api.delete('/notes/:id', async (req, res) => {
    const deleted = await store.deleteLearnerNote(String(req.params.id));
    res.status(deleted ? 200 : 404).json({ ok: deleted, deleted });
  });

  app.use('/api', api);

  // --- Frontend serving (Vite middleware in dev, static dist in prod) ---
  const distDir = path.resolve(process.cwd(), 'dist');
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(distDir);

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT ?? 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`Algorythm listening on http://localhost:${port}`);
  });
}

bootstrap().catch((err) => {
  console.error('Failed to start Algorythm:', err);
  process.exit(1);
});
