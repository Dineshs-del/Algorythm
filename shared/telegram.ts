import { runCoachAgentTurn, formatAgentError, type StreamEventLike } from './agent-runner.ts';
import { formatTelegramTutorPrefix, routeIncomingChatMessage } from './agent-router.ts';
import type { GEMINI_FUNCTION_TOOLS } from './agent-tools.ts';
import type { CoachStore } from './db-interface.ts';
import { ensureProblemStatement, type LeetCodeCreds } from './leetcode-core.ts';
import type { ThinkingLevel } from './llm-provider.ts';
import { HINT_REQUEST_MARKER } from './tutor-pedagogy.ts';
import { parseChatMarkdown, type ChatInlineNode } from './markdown.ts';
import {
  computeProgress,
  ensureDailyPlan,
  ensureWeeklyPlan,
  getVerifiedDifficulty,
  listBacklogAssignments,
  markProblemHard,
  skipTodayProblems,
  swapAssignedProblem,
} from './planner.ts';
import { formatDateKeyShort, getIstDateKey } from './timezone.ts';
import type { DailyAssignment, ProgressSummary, SyncResult } from './types.ts';

export const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;
export const TELEGRAM_HTML_SAFE_SOURCE_CHUNK = 3400;
export const TELEGRAM_INIT_DATA_MAX_AGE_SECONDS = 60 * 60; // 1 hour
export const TELEGRAM_FUTURE_SKEW_SECONDS = 60;

const TELEGRAM_API_BASE = 'https://api.telegram.org';

export interface TelegramUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
}

export interface TelegramChat {
  id: number;
  type: string;
}

export interface TelegramMessage {
  message_id: number;
  chat: TelegramChat;
  from?: TelegramUser;
  text?: string;
}

export interface TelegramCallbackQuery {
  id: string;
  from?: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

export interface TelegramInlineKeyboardButton {
  text: string;
  url?: string;
  callback_data?: string;
}

export interface TelegramInlineKeyboardMarkup {
  inline_keyboard: TelegramInlineKeyboardButton[][];
}

export interface TelegramEnvConfig {
  botToken?: string;
  webhookSecret?: string;
  chatId?: string;
}

/**
 * Constant-time UTF-8 byte comparison for webhook secrets and HMAC hashes.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const bufA = enc.encode(a);
  const bufB = enc.encode(b);
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  let diff = 0;
  for (let i = 0; i < bufA.length; i++) {
    diff |= bufA[i] ^ bufB[i];
  }
  return diff === 0;
}

export function verifyWebhookSecret(
  headerValue: string | null | undefined,
  expectedSecret: string | null | undefined
): boolean {
  const expected = expectedSecret?.trim() ?? '';
  const presented = headerValue?.trim() ?? '';
  if (!expected || !presented) return false;
  return constantTimeEqual(presented, expected);
}

/**
 * Strictly allows ONLY the configured private chat ID (matching both chat.id and from.id).
 * Fails closed when TELEGRAM_CHAT_ID is unset or non-numeric.
 */
export function isAuthorizedPrivateChat(
  update: TelegramUpdate | null | undefined,
  allowedChatId: string | null | undefined
): boolean {
  const expected = allowedChatId?.trim() ?? '';
  if (!expected || !/^\d+$/.test(expected)) return false;
  if (!update || typeof update.update_id !== 'number' || !Number.isInteger(update.update_id)) {
    return false;
  }

  if (update.message) {
    const { chat, from } = update.message;
    if (!chat || chat.type !== 'private') return false;
    if (String(chat.id) !== expected) return false;
    if (!from || String(from.id) !== expected) return false;
    return true;
  }

  if (update.callback_query) {
    const { from, message } = update.callback_query;
    if (!from || String(from.id) !== expected) return false;
    if (!message?.chat || message.chat.type !== 'private') return false;
    if (String(message.chat.id) !== expected) return false;
    return true;
  }

  return false;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function hmacSha256(keyBytes: Uint8Array, data: string): Promise<Uint8Array> {
  const cleanKey = new Uint8Array(keyBytes);
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    cleanKey,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(data));
  return new Uint8Array(sig);
}

export type InitDataValidationResult =
  | {
      ok: true;
      userId: string;
      authDate: number;
      username?: string;
      firstName?: string;
    }
  | { ok: false; reason: string };

/**
 * Validates Telegram Mini App `initData` strictly per the official Bot API Web Apps spec:
 *   secret_key = HMAC-SHA256("WebAppData", bot_token)
 *   hash       = HMAC-SHA256(secret_key, sorted key=value lines joined by '\n')
 * Also checks auth_date freshness and verifies the user ID matches TELEGRAM_CHAT_ID.
 */
export async function validateTelegramInitData(
  initData: string,
  botToken: string | null | undefined,
  allowedUserId: string | null | undefined,
  opts?: { nowUnixSec?: number; maxAgeSec?: number }
): Promise<InitDataValidationResult> {
  const raw = typeof initData === 'string' ? initData.trim() : '';
  const token = botToken?.trim() ?? '';
  const expectedUserId = allowedUserId?.trim() ?? '';

  if (!raw) return { ok: false, reason: 'Missing Telegram initData.' };
  if (!token) return { ok: false, reason: 'Telegram bot token is not configured.' };
  if (!expectedUserId || !/^\d+$/.test(expectedUserId)) {
    return { ok: false, reason: 'TELEGRAM_CHAT_ID is not configured.' };
  }

  const params = new URLSearchParams(raw);
  const seenKeys = new Set<string>();
  const hash = params.get('hash')?.trim().toLowerCase() ?? '';
  if (!hash || !/^[0-9a-f]{64}$/.test(hash)) {
    return { ok: false, reason: 'Invalid or missing initData hash.' };
  }

  const entries: Array<[string, string]> = [];
  for (const [k, v] of params.entries()) {
    if (seenKeys.has(k)) {
      return { ok: false, reason: 'Duplicate initData parameter.' };
    }
    seenKeys.add(k);
    if (k !== 'hash') {
      entries.push([k, v]);
    }
  }

  // Standard lexicographical byte/code-unit sort by key
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join('\n');

  const secretKey = await hmacSha256(new TextEncoder().encode('WebAppData'), token);
  const computedHex = bytesToHex(await hmacSha256(secretKey, dataCheckString));

  if (!constantTimeEqual(computedHex, hash)) {
    return { ok: false, reason: 'Invalid Telegram signature.' };
  }

  const authDateRaw = params.get('auth_date');
  if (!authDateRaw || !/^\d+$/.test(authDateRaw)) {
    return { ok: false, reason: 'Missing or invalid auth_date.' };
  }
  const authDate = Number(authDateRaw);
  const nowSec = opts?.nowUnixSec ?? Math.floor(Date.now() / 1000);
  const maxAge = opts?.maxAgeSec ?? TELEGRAM_INIT_DATA_MAX_AGE_SECONDS;

  if (nowSec - authDate > maxAge) {
    return { ok: false, reason: 'Telegram launch data has expired. Reopen the Mini App.' };
  }
  if (authDate - nowSec > TELEGRAM_FUTURE_SKEW_SECONDS) {
    return { ok: false, reason: 'Invalid future auth_date.' };
  }

  // If chat_type is present, require private/sender chat context.
  const chatType = params.get('chat_type');
  if (chatType && chatType !== 'private' && chatType !== 'sender') {
    return { ok: false, reason: 'Mini App is only available in a private chat.' };
  }

  const userJson = params.get('user');
  if (!userJson) {
    return { ok: false, reason: 'Missing user info in initData.' };
  }

  let parsedUser: TelegramUser;
  try {
    parsedUser = JSON.parse(userJson) as TelegramUser;
  } catch {
    return { ok: false, reason: 'Malformed user payload.' };
  }

  if (!parsedUser || (typeof parsedUser.id !== 'number' && typeof parsedUser.id !== 'string')) {
    return { ok: false, reason: 'Missing Telegram user ID.' };
  }

  const userId = String(parsedUser.id);
  if (userId !== expectedUserId) {
    return { ok: false, reason: 'This Telegram account is not authorized.' };
  }

  return {
    ok: true,
    userId,
    authDate,
    username: parsedUser.username,
    firstName: parsedUser.first_name,
  };
}

export function escapeTelegramHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function renderInlineToTelegramHtml(nodes: ChatInlineNode[]): string {
  let out = '';
  for (const node of nodes) {
    if (node.type === 'text') {
      out += escapeTelegramHtml(node.text);
    } else if (node.type === 'code') {
      out += `<code>${escapeTelegramHtml(node.text)}</code>`;
    } else if (node.type === 'bold') {
      out += `<b>${renderInlineToTelegramHtml(node.children)}</b>`;
    }
  }
  return out;
}

/**
 * Safely renders Algorythm's markdown (bold, lists, inline code, fenced code blocks)
 * into Telegram HTML parse_mode. All untrusted characters are HTML-escaped.
 */
export function markdownToTelegramHtml(markdown: string): string {
  const blocks = parseChatMarkdown(markdown);
  if (blocks.length === 0) return escapeTelegramHtml(markdown);

  const rendered: string[] = [];
  for (const block of blocks) {
    if (block.type === 'paragraph') {
      rendered.push(renderInlineToTelegramHtml(block.children));
    } else if (block.type === 'unordered_list') {
      rendered.push(
        block.items.map((item) => `• ${renderInlineToTelegramHtml(item)}`).join('\n')
      );
    } else if (block.type === 'ordered_list') {
      rendered.push(
        block.items.map((item, idx) => `${idx + 1}. ${renderInlineToTelegramHtml(item)}`).join('\n')
      );
    } else if (block.type === 'code_block') {
      const langClass = block.language
        ? ` class="language-${escapeTelegramHtml(block.language)}"`
        : '';
      rendered.push(`<pre><code${langClass}>${escapeTelegramHtml(block.code)}</code></pre>`);
    }
  }
  return rendered.join('\n\n');
}

/**
 * Splits a message into chunks each <= maxLen characters, preferring paragraph,
 * line, then space boundaries so replies never get cut awkwardly mid-word.
 */
export function splitTelegramMessage(
  text: string,
  maxLen: number = TELEGRAM_MAX_MESSAGE_LENGTH
): string[] {
  const limit = Math.max(1, maxLen);
  const normalized = text.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return [];
  if (normalized.length <= limit) return [normalized];

  const chunks: string[] = [];
  let remaining = normalized;

  while (remaining.length > limit) {
    const windowStr = remaining.slice(0, limit);
    let splitIdx = -1;

    const paraIdx = windowStr.lastIndexOf('\n\n');
    if (paraIdx >= Math.floor(limit * 0.4)) {
      splitIdx = paraIdx;
    } else {
      const lineIdx = windowStr.lastIndexOf('\n');
      if (lineIdx >= Math.floor(limit * 0.35)) {
        splitIdx = lineIdx;
      } else {
        const spaceIdx = windowStr.lastIndexOf(' ');
        if (spaceIdx >= Math.floor(limit * 0.3)) {
          splitIdx = spaceIdx;
        }
      }
    }

    if (splitIdx <= 0) {
      splitIdx = limit;
    }

    const head = remaining.slice(0, splitIdx).trimEnd();
    if (head) chunks.push(head);
    remaining = remaining.slice(splitIdx).trimStart();
  }

  if (remaining) chunks.push(remaining);
  return chunks;
}

function sourceTag(item: DailyAssignment): string {
  if (item.source === 'revision') {
    return item.revisionStage ? `Revision s${item.revisionStage}` : 'Revision';
  }
  if (item.source === 'carry_over') return 'Carried over';
  return 'New';
}

/**
 * Deterministic /today formatting (works with NO AI model configured).
 * Attaches LeetCode URL button + Too hard / Swap / Skip callbacks under each pending problem.
 */
export function formatTodayTelegram(
  dateKey: string,
  topicName: string,
  items: DailyAssignment[],
  importState?: {
    importCompleted: boolean;
    importCursorSkip: number;
    profileTotalSolved: number | null;
    backlogCount?: number;
  }
): { text: string; replyMarkup?: TelegramInlineKeyboardMarkup } {
  const active = items.filter((a) => a.status !== 'skipped');
  const solvedCount = active.filter((a) => a.status === 'solved').length;

  const backlogBit =
    importState?.backlogCount && importState.backlogCount > 0
      ? ` · ${importState.backlogCount} waiting in backlog`
      : '';
  const lines: string[] = [
    `<b>Today's practice</b> · ${escapeTelegramHtml(formatDateKeyShort(dateKey))}`,
    `Focus: <b>${escapeTelegramHtml(topicName)}</b> · ${solvedCount}/${active.length} solved${escapeTelegramHtml(backlogBit)}`,
  ];

  const rows: TelegramInlineKeyboardButton[][] = [];

  if (active.length === 0 && importState && !importState.importCompleted) {
    const progressText =
      importState.profileTotalSolved != null && importState.profileTotalSolved > 0
        ? `Imported ${importState.importCursorSkip} of ${importState.profileTotalSolved} solved problems so far.`
        : 'Waiting for your initial LeetCode history import.';
    return {
      text: [
        `<b>Importing your LeetCode history</b> · ${escapeTelegramHtml(formatDateKeyShort(dateKey))}`,
        '',
        escapeTelegramHtml(progressText),
        "Today's plan will be built automatically once the import finishes so you don't get already-solved problems.",
      ].join('\n'),
    };
  }

  if (active.length === 0) {
    lines.push('', "Nothing left on today's list. Ask me for a hint or check-in anytime.");
    return { text: lines.join('\n') };
  }

  lines.push('');
  active.forEach((item, index) => {
    const num = index + 1;
    const prob = item.problem;
    const title = prob?.title ?? item.slug;
    const diff = getVerifiedDifficulty(prob);
    const diffSegment = diff ? `${diff} · ` : '';
    const url = `https://leetcode.com/problems/${encodeURIComponent(item.slug)}/`;
    const statusIcon = item.status === 'solved' ? '✅' : '▫️';
    const idPrefix = prob?.frontendId != null ? `#${prob.frontendId} ` : '';
    const reasonLine = item.pickReason ? `\n    <i>${escapeTelegramHtml(item.pickReason)}</i>` : '';
    lines.push(
      `${statusIcon} <b>${num}.</b> <a href="${url}">${escapeTelegramHtml(idPrefix + title)}</a>`,
      `    ${escapeTelegramHtml(diffSegment + sourceTag(item))}${reasonLine}`
    );

    if (item.status === 'pending') {
      // Keep callback_data <= 64 bytes per Telegram spec
      const hardData = `tg:hard:${item.id}`;
      const swapData = `tg:swap:${item.id}`;
      const skipData = `tg:skip:${item.id}`;
      rows.push([
        { text: `${num}. Open LeetCode`, url },
      ]);
      if (hardData.length <= 64 && swapData.length <= 64 && skipData.length <= 64) {
        rows.push([
          { text: 'Too hard', callback_data: hardData },
          { text: 'Swap', callback_data: swapData },
          { text: 'Skip', callback_data: skipData },
        ]);
      }
    } else {
      rows.push([{ text: `${num}. Open LeetCode`, url }]);
    }
  });

  return {
    text: lines.join('\n'),
    replyMarkup: rows.length > 0 ? { inline_keyboard: rows } : undefined,
  };
}

/**
 * Deterministic /progress formatting (works with NO AI model configured).
 */
export function formatProgressTelegram(progress: ProgressSummary, todayKey: string): string {
  const totalCatalog =
    progress.totals.easyTotal + progress.totals.mediumTotal + progress.totals.hardTotal;
  const displaySolved = progress.totals.profileTotalSolved ?? progress.totals.solved;

  return [
    `<b>Progress</b> · ${escapeTelegramHtml(formatDateKeyShort(todayKey))}`,
    `Week focus: <b>${escapeTelegramHtml(progress.weekPlan.topicName ?? 'Practice')}</b>`,
    '',
    `• Total solved: <b>${displaySolved}</b> (${progress.totals.solved}/${totalCatalog} curated)`,
    `• This week: <b>${progress.weekStats.solved}/${progress.weekStats.assigned}</b> (${progress.weekStats.pending} pending)`,
    `• Streak: <b>${progress.streakDays}d</b> (best ${progress.longestStreakDays}d)`,
    `• Revisions due: <b>${progress.revisionsDue.length}</b>`,
    '',
    `Easy ${progress.totals.easySolved}/${progress.totals.easyTotal} · Medium ${progress.totals.mediumSolved}/${progress.totals.mediumTotal} · Hard ${progress.totals.hardSolved}/${progress.totals.hardTotal}`,
  ].join('\n');
}

async function callTelegramApi(
  botToken: string,
  method: string,
  body: Record<string, unknown>
): Promise<{ ok: boolean; status: number; description?: string }> {
  const res = await fetch(`${TELEGRAM_API_BASE}/bot${botToken}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let description: string | undefined;
  try {
    const json = (await res.json()) as { ok?: boolean; description?: string };
    if (json && typeof json.ok === 'boolean') {
      return { ok: res.ok && json.ok, status: res.status, description: json.description };
    }
    description = json?.description;
  } catch {
    // ignore parse failure
  }
  return { ok: res.ok, status: res.status, description };
}

export async function sendTelegramChatAction(
  botToken: string,
  chatId: string,
  action: 'typing' = 'typing'
): Promise<void> {
  await callTelegramApi(botToken, 'sendChatAction', { chat_id: chatId, action }).catch(() => {});
}

export async function sendTelegramHtmlMessage(
  botToken: string,
  chatId: string,
  htmlText: string,
  options?: {
    replyMarkup?: TelegramInlineKeyboardMarkup;
    disableWebPagePreview?: boolean;
  }
): Promise<boolean> {
  const payload: Record<string, unknown> = {
    chat_id: chatId,
    text: htmlText.slice(0, TELEGRAM_MAX_MESSAGE_LENGTH),
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: options?.disableWebPagePreview ?? true },
  };
  if (options?.replyMarkup) {
    payload.reply_markup = options.replyMarkup;
  }
  const res = await callTelegramApi(botToken, 'sendMessage', payload);
  if (res.ok) return true;
  // Graceful fallback to plain text if Telegram rejects HTML entities
  if (res.status === 400 && /parse entities/i.test(res.description ?? '')) {
    const plain = htmlText.replace(/<[^>]+>/g, '').slice(0, TELEGRAM_MAX_MESSAGE_LENGTH);
    const retryPayload: Record<string, unknown> = {
      chat_id: chatId,
      text: plain,
      link_preview_options: { is_disabled: true },
    };
    if (options?.replyMarkup) retryPayload.reply_markup = options.replyMarkup;
    const retry = await callTelegramApi(botToken, 'sendMessage', retryPayload);
    return retry.ok;
  }
  return false;
}

/**
 * Splits a markdown message safely and sends all chunks formatted as clean Telegram HTML.
 * Guarantees every outgoing request stays <= 4096 characters.
 */
export async function sendTelegramMarkdown(
  botToken: string,
  chatId: string,
  markdown: string,
  options?: { replyMarkup?: TelegramInlineKeyboardMarkup }
): Promise<number> {
  const sourceChunks = splitTelegramMessage(markdown, TELEGRAM_HTML_SAFE_SOURCE_CHUNK);
  if (sourceChunks.length === 0) return 0;

  let sent = 0;
  for (let i = 0; i < sourceChunks.length; i++) {
    const chunk = sourceChunks[i];
    const isLast = i === sourceChunks.length - 1;
    const html = markdownToTelegramHtml(chunk);
    const markup = isLast ? options?.replyMarkup : undefined;

    if (html.length <= TELEGRAM_MAX_MESSAGE_LENGTH) {
      const ok = await sendTelegramHtmlMessage(botToken, chatId, html, { replyMarkup: markup });
      if (ok) sent++;
    } else {
      // Heavy entity escaping exceeded 4096; send plain text chunks safely <= 4096
      const plainChunks = splitTelegramMessage(chunk, TELEGRAM_MAX_MESSAGE_LENGTH);
      for (let j = 0; j < plainChunks.length; j++) {
        const res = await callTelegramApi(botToken, 'sendMessage', {
          chat_id: chatId,
          text: plainChunks[j],
          link_preview_options: { is_disabled: true },
          ...(isLast && j === plainChunks.length - 1 && markup ? { reply_markup: markup } : {}),
        });
        if (res.ok) sent++;
      }
    }
  }
  return sent;
}

export async function editTelegramHtmlMessage(
  botToken: string,
  chatId: string,
  messageId: number,
  htmlText: string,
  replyMarkup?: TelegramInlineKeyboardMarkup
): Promise<boolean> {
  const payload: Record<string, unknown> = {
    chat_id: chatId,
    message_id: messageId,
    text: htmlText.slice(0, TELEGRAM_MAX_MESSAGE_LENGTH),
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
  };
  if (replyMarkup) {
    payload.reply_markup = replyMarkup;
  }
  const res = await callTelegramApi(botToken, 'editMessageText', payload);
  return res.ok;
}

export async function answerTelegramCallbackQuery(
  botToken: string,
  callbackQueryId: string,
  text?: string
): Promise<void> {
  await callTelegramApi(botToken, 'answerCallbackQuery', {
    callback_query_id: callbackQueryId,
    ...(text ? { text: text.slice(0, 180) } : {}),
  }).catch(() => {});
}

export interface ProcessTelegramUpdateDeps {
  store: CoachStore;
  config: TelegramEnvConfig;
  runSync: () => Promise<SyncResult>;
  leetcodeCreds?: LeetCodeCreds;
  createAiStream:
    | ((params: {
        input: Array<Record<string, unknown>>;
        systemInstruction: string;
        tools: typeof GEMINI_FUNCTION_TOOLS;
        thinkingLevel?: ThinkingLevel;
        signal?: AbortSignal;
        timeoutMs?: number;
      }) => Promise<AsyncIterable<StreamEventLike>>)
    | null;
}

/**
 * Processes an already-authorized & already-claimed Telegram update.
 * Commands (/start, /help, /today, /progress, /sync) and inline buttons work with NO AI model.
 * Free-form text routes through the exact same `runCoachAgentTurn` agent, tools, and chat history.
 */
export async function processTelegramUpdate(
  update: TelegramUpdate,
  deps: ProcessTelegramUpdateDeps
): Promise<void> {
  const botToken = deps.config.botToken?.trim();
  const chatId = deps.config.chatId?.trim();
  if (!botToken || !chatId) return;

  const todayKey = getIstDateKey();

  // --- Inline button callbacks under /today problems ---
  if (update.callback_query) {
    const cq = update.callback_query;
    const data = cq.data ?? '';
    const match = /^tg:(hard|swap|skip):(.+)$/.exec(data);
    if (!match) {
      await answerTelegramCallbackQuery(botToken, cq.id);
      return;
    }

    const action = match[1];
    const assignmentId = match[2];
    let toast = 'Updated.';

    try {
      if (action === 'hard') {
        const marked = await markProblemHard(deps.store, assignmentId, todayKey);
        toast = marked.rampUpAssignment
          ? `Added to revision + easier warm-up: ${marked.rampUpAssignment.problem?.title ?? marked.rampUpAssignment.slug}.`
          : 'Added to revision queue (3, 7, 21 days).';
      } else if (action === 'swap') {
        const swapped = await swapAssignedProblem(deps.store, assignmentId, todayKey);
        toast = swapped.added
          ? `Swapped for ${swapped.added.problem?.title ?? swapped.added.slug}.`
          : 'Skipped. No more unsolved free problems in this topic.';
      } else {
        await skipTodayProblems(deps.store, todayKey, assignmentId);
        toast = 'Skipped for today.';
      }

      await answerTelegramCallbackQuery(botToken, cq.id, toast);

      // Refresh the /today message inline so buttons stay accurate (sequential to avoid duplicate D1 reads)
      if (cq.message?.message_id) {
        const settings = await deps.store.getSettings();
        const weekPlan = await ensureWeeklyPlan(deps.store, todayKey, { settings });
        const today = await ensureDailyPlan(deps.store, todayKey, new Date().toISOString(), {
          settings,
          weekPlan,
        });
        const backlog = await listBacklogAssignments(deps.store, todayKey, { todayItems: today });
        const formatted = formatTodayTelegram(
          todayKey,
          weekPlan.topicName ?? 'Practice',
          today,
          {
            importCompleted: settings.importCompleted,
            importCursorSkip: settings.importCursorSkip,
            profileTotalSolved: settings.profileTotalSolved,
            backlogCount: backlog.length,
          }
        );
        await editTelegramHtmlMessage(
          botToken,
          chatId,
          cq.message.message_id,
          formatted.text,
          formatted.replyMarkup
        );
      }
    } catch (err) {
      await answerTelegramCallbackQuery(
        botToken,
        cq.id,
        err instanceof Error ? err.message : 'Could not update problem.'
      );
    }
    return;
  }

  // --- Text messages & commands ---
  const rawText = update.message?.text?.trim() ?? '';
  if (!rawText) return;

  const command = rawText.split(/\s+/)[0].toLowerCase().replace(/@[a-z0-9_]+$/i, '');

  if (command === '/start' || command === '/help') {
    const help = [
      '<b>Algorythm</b> is connected.',
      '',
      '• /today — today\'s problems with LeetCode links & buttons',
      '• /progress — streak, week progress & revisions due',
      '• /sync — sync recent LeetCode submissions',
      '• /tutor <problem> — switch to the tutor for one problem (or /tutor alone)',
      '• /hint — get the next hint ladder step for the active tutor problem',
      '• /main — switch back to Algorythm (main chat)',
      '',
      'Or use @tutor <problem> / @main, or just message normally for plans, check-ins, or help.',
    ].join('\n');
    await sendTelegramHtmlMessage(botToken, chatId, help);
    return;
  }

  if (command === '/today') {
    const settings = await deps.store.getSettings();
    const weekPlan = await ensureWeeklyPlan(deps.store, todayKey, { settings });
    const today = await ensureDailyPlan(deps.store, todayKey, new Date().toISOString(), {
      settings,
      weekPlan,
    });
    const backlog = await listBacklogAssignments(deps.store, todayKey, { todayItems: today });
    const formatted = formatTodayTelegram(todayKey, weekPlan.topicName ?? 'Practice', today, {
      importCompleted: settings.importCompleted,
      importCursorSkip: settings.importCursorSkip,
      profileTotalSolved: settings.profileTotalSolved,
      backlogCount: backlog.length,
    });
    await sendTelegramHtmlMessage(botToken, chatId, formatted.text, {
      replyMarkup: formatted.replyMarkup,
    });
    return;
  }

  if (command === '/progress') {
    const progress = await computeProgress(deps.store, todayKey);
    await sendTelegramHtmlMessage(botToken, chatId, formatProgressTelegram(progress, todayKey));
    return;
  }

  if (command === '/sync') {
    await sendTelegramChatAction(botToken, chatId, 'typing');
    const result = await deps.runSync();
    if (!result.ok) {
      await sendTelegramHtmlMessage(
        botToken,
        chatId,
        `<b>Sync paused:</b> ${escapeTelegramHtml(result.message || 'Could not reach LeetCode.')}`
      );
      return;
    }
    const solvedPart =
      result.newlyMarkedSolved.length > 0
        ? `🎉 Newly solved: <b>${result.newlyMarkedSolved.length}</b> (${escapeTelegramHtml(result.newlyMarkedSolved.join(', '))})`
        : 'No new solves since last sync.';
    const warnPart = result.missedWarning
      ? `\n\n⚠️ ${escapeTelegramHtml(result.missedWarning)}`
      : '';
    await sendTelegramHtmlMessage(
      botToken,
      chatId,
      `<b>Sync done.</b> Checked ${result.fetchedCount} submission(s).\n${solvedPart}${warnPart}`
    );
    return;
  }

  // /hint maps directly to the active tutor problem's next hint-ladder step.
  let effectiveRawText = rawText;
  if (command === '/hint') {
    const routing = await deps.store.getChatRoutingState('telegram');
    if (routing?.activeAgent !== 'tutor' || !routing.activeProblemSlug) {
      await sendTelegramHtmlMessage(
        botToken,
        chatId,
        'Open a problem tutor first with <code>/tutor &lt;problem&gt;</code>, then send /hint.'
      );
      return;
    }
    effectiveRawText = HINT_REQUEST_MARKER;
  }

  // Code-based routing for /tutor, @tutor, /main, @main, sticky tutor mode, and problem-help handoffs.
  const decision = await routeIncomingChatMessage(deps.store, 'telegram', effectiveRawText, todayKey);
  if (decision.kind === 'direct_reply') {
    let extraNote = '';
    if (decision.routing.activeAgent === 'tutor' && decision.routing.activeProblemSlug) {
      const stmt = await ensureProblemStatement(
        deps.store,
        decision.routing.activeProblemSlug,
        deps.leetcodeCreds
      );
      if (!stmt.record) {
        extraNote = '\n\n(I could not fetch the problem statement from LeetCode—paste it here so I do not guess.)';
      }
    }
    const prefix =
      decision.routing.activeAgent === 'tutor' && decision.routing.activeProblemTitle
        ? `**${decision.routing.activeProblemTitle}**\n\n`
        : '';
    await sendTelegramMarkdown(botToken, chatId, `${prefix}${decision.text}${extraNote}`);
    return;
  }

  if (!deps.createAiStream) {
    await sendTelegramHtmlMessage(
      botToken,
      chatId,
      'AI chat is not configured on the server right now. /today, /progress, and /sync still work normally.'
    );
    return;
  }

  await sendTelegramChatAction(botToken, chatId, 'typing');
  try {
    const assistantMsg = await runCoachAgentTurn({
      store: deps.store,
      runSync: deps.runSync,
      userMessage: decision.message,
      createStream: deps.createAiStream,
      timeoutMs: 25_000,
      role: decision.role,
      problemSlug: decision.problemSlug,
      thread: decision.thread,
      leetcodeCreds: deps.leetcodeCreds,
      callbacks: {},
    });

    let outgoing = assistantMsg.content;
    if (decision.role === 'tutor' && decision.problemSlug) {
      const label = formatTelegramTutorPrefix({
        title: decision.thread?.problemTitle ?? decision.routing.activeProblemTitle ?? decision.problemSlug,
        slug: decision.problemSlug,
        frontendId: decision.thread?.frontendId ?? null,
      });
      outgoing = `**${label}**\n\n${outgoing}`;
    }
    if (assistantMsg.changedEntities.length > 0) {
      outgoing += `\n\n**What changed:** ${assistantMsg.changedEntities.join(' · ')}`;
    }
    await sendTelegramMarkdown(botToken, chatId, outgoing);
  } catch (err) {
    await sendTelegramHtmlMessage(
      botToken,
      chatId,
      escapeTelegramHtml(formatAgentError(err))
    );
  }
}

/**
 * Convenience helper for schedulers to deliver proactive updates (morning, evening,
 * idle warnings, solve prompts, stuck hints, weekly review) to Telegram without throwing.
 */
export async function sendProactiveToTelegram(
  config: TelegramEnvConfig,
  markdownText: string
): Promise<number> {
  const botToken = config.botToken?.trim();
  const chatId = config.chatId?.trim();
  if (!botToken || !chatId || !/^\d+$/.test(chatId)) return 0;
  try {
    return await sendTelegramMarkdown(botToken, chatId, markdownText);
  } catch {
    return 0;
  }
}
