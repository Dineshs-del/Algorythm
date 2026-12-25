import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { z } from 'zod';
import { containsLikelySecret } from './shared/algorythm.ts';
import { createProviderStream } from './shared/llm-provider.ts';
import {
  computeProgress,
  computeSolvedOverview,
  ensureDailyPlan,
  ensureWeeklyPlan,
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
import { getActiveAiProvider, getConfiguredModel, isGeminiConfigured, streamCoachReply } from './server/agent.ts';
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
    const valid = await verifyPassphrase(store, parsed.data.passphrase);
    if (!valid) {
      res.status(401).json({ error: 'Incorrect passphrase.' });
      return;
    }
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
    const [today, progress, settings, syncLogs, topics, subs] = await Promise.all([
      ensureDailyPlan(store, key),
      computeProgress(store, key),
      store.getSettings(),
      store.listSyncLogs(10),
      store.listTopics(),
      store.listPushSubscriptions(),
    ]);

    res.json({
      dateKey: key,
      today,
      progress,
      settings,
      topics,
      lastSync: syncLogs[0] ?? null,
      syncLogs,
      capabilities: {
        geminiConfigured: isGeminiConfigured(),
        geminiModel: getConfiguredModel(),
        aiProvider: getActiveAiProvider().kind,
        leetcodeConfigured: isLeetCodeConfigured(),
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
    const [today, weekPlan, settings] = await Promise.all([
      ensureDailyPlan(store, key),
      ensureWeeklyPlan(store, key),
      store.getSettings(),
    ]);
    res.json({ dateKey: key, weekPlan, items: today, authWarning: settings.authWarning });
  });

  api.post('/today/:id/hard', async (req, res) => {
    try {
      const key = getIstDateKey();
      const result = await markProblemHard(store, String(req.params.id), key);
      const today = await ensureDailyPlan(store, key);
      res.json({ ok: true, revision: result.revision, today });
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

  api.post('/today/skip-all', async (_req, res) => {
    const key = getIstDateKey();
    const result = await skipTodayProblems(store, key);
    res.json({ ok: true, skippedCount: result.skippedCount, today: result.today });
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
        leetcodeConfigured: isLeetCodeConfigured(),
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
    const schema = z.object({
      topicOrder: z.array(z.string()).min(1).max(20).optional(),
      dailyTarget: z.union([z.literal(2), z.literal(3)]).optional(),
      morningReminderTime: z.string().optional(),
      eveningReminderTime: z.string().optional(),
      sundaySummaryTime: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid settings payload.' });
      return;
    }
    const data = parsed.data;
    if (data.morningReminderTime && parseHHMM(data.morningReminderTime) === null) {
      res.status(400).json({ error: 'Morning reminder must be HH:MM (24-hour IST).' });
      return;
    }
    if (data.eveningReminderTime && parseHHMM(data.eveningReminderTime) === null) {
      res.status(400).json({ error: 'Evening reminder must be HH:MM (24-hour IST).' });
      return;
    }
    if (data.sundaySummaryTime && parseHHMM(data.sundaySummaryTime) === null) {
      res.status(400).json({ error: 'Sunday summary time must be HH:MM (24-hour IST).' });
      return;
    }
    if (data.topicOrder) {
      const validSlugs = new Set((await store.listTopics()).map((t) => t.topicSlug));
      data.topicOrder = data.topicOrder.filter((s) => validSlugs.has(s));
    }
    const updated = await store.updateSettings(data);
    res.json({ ok: true, settings: updated });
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

  api.get('/chat', async (_req, res) => {
    const messages = await store.listChatMessages(80);
    res.json({
      messages,
      geminiConfigured: isGeminiConfigured(),
      geminiModel: getConfiguredModel(),
      aiProvider: getActiveAiProvider().kind,
    });
  });

  api.delete('/chat', async (_req, res) => {
    await store.clearChatMessages();
    res.json({ ok: true });
  });

  api.post('/chat', async (req, res) => {
    const schema = z.object({
      message: z.string().min(1).max(4000),
      readOnlyRetry: z.boolean().optional(),
      alreadyChanged: z.array(z.string().max(240)).max(20).optional(),
      skipAppendUser: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Message cannot be empty.' });
      return;
    }
    await streamCoachReply(store, runManualSync, parsed.data.message.trim(), res, {
      readOnlyContinuation: Boolean(parsed.data.readOnlyRetry),
      alreadyChanged: parsed.data.alreadyChanged ?? [],
      skipAppendUserMessage: Boolean(parsed.data.skipAppendUser),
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
