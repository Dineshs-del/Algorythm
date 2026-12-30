# Algorythm

A private, single-user LeetCode & DSA study buddy built around **Asia/Kolkata (IST)** time. Solve problems directly on LeetCode (there is no in-app code editor) while Algorythm plans your day, tracks progress, sends reminders, and chats like a study buddy who knows your practice history.

## What's included

- **Two backends in parity**
  - **Cloudflare Worker + D1** (`worker/index.ts`, `worker/d1-store.ts`, `wrangler.toml`) for always-on hosting within free-plan limits.
  - **Laptop Express + SQLite** (`server.ts`, `server/`) for local development and self-hosting.
- **Daily planner & visible backlog**
  - Configurable daily target from **1 to 6 problems** (default **2**). Changing it updates today's unsolved slots immediately.
  - Carried-over problems never fill every slot — at least one new problem is kept each day (when target is `1`, it alternates between new and older). Unpicked older problems stay in a visible **Backlog queue** on Today and in `/today` on Telegram.
  - One excused **Skip day** per IST Mon–Sun week (`daily_check_ins` with `kind = 'skip'`). The Today **Skip day** button asks for inline confirmation before skipping a second time in the same week.
- **Read-only LeetCode sync**
  - **Regular sync (no cookie needed):** checks the latest 20 submissions from LeetCode's public `recentSubmissionList` using your saved `leetcodeUsername`. If 20/20 returned items are unseen and you already have history, Algorythm warns you that some solves may have been missed.
  - **Full history import (cookie required):** uses `LEETCODE_SESSION` (and optional `LEETCODE_CSRF_TOKEN`) in resumable batches. An expired cookie never stops regular public-username sync or idle-day tracking.
  - Backfills problem numbers, titles, difficulties, paid flags, and topic tags automatically.
- **No-AI core + persistent chat**
  - Planning, syncing, `/today`, `/progress`, idle-day nudges, reminders, and the **Monday morning weekly summary** (default `08:00` IST, strictly under 8 lines) all work without any AI model configured.
  - Switching tabs or closing the app never cancels an active chat reply. Only an explicit **Stop** button (`POST /api/chat/stop`) stops generation. Unanswered messages show **Retry** without duplicating saved messages or repeating mutations.
- **Private Telegram bot & Mini App** (`shared/telegram.ts`, `src/lib/telegram-miniapp.ts`)
  - Webhook protected by `X-Telegram-Bot-Api-Secret-Token` and strictly restricted to `TELEGRAM_CHAT_ID`.
  - Commands: `/today` (with inline LeetCode links + Too hard / Swap / Skip buttons), `/progress`, `/sync`, plus normal chat sharing the exact same agent, tools, and history as the web app.
- **Web Push notifications** (`server/push.ts`, `shared/webpush-crypto.ts`) and **Remote MCP server** (`/mcp` or `/mcp/<MCP_TOKEN>`).
- **Database-backed passphrase login lockout** (`shared/auth-lockout.ts`, `login_attempts` table) — locks repeated failed attempts across Worker isolates and restarts as well as SQLite.
- **Shared lazy-loaded 3D bunny** (`src/components/FloatingBunny.tsx`) that docks on Today and Chat, shrinks to a draggable corner companion elsewhere, lowers frame rate when small, pauses when hidden, respects reduced motion, and falls back cleanly without WebGL.

## Database migrations

Database schema changes live exclusively in sequential migration files (safe, non-destructive):

1. `migrations/0001_init.sql` — core tables (topics, problems, solved records, assignments, revisions, settings, sync logs, auth, sessions, push subscriptions, notifications).
2. `migrations/0002_algorythm_chat.sql` — unified chat messages & proactive mood metadata.
3. `migrations/0003_tutor_notes_checkins.sql` — `learner_notes` and `daily_check_ins` (including weekly `skip` days).
4. `migrations/0004_telegram_updates.sql` — `telegram_updates` deduplication table for webhook `update_id`.
5. `migrations/0005_backlog_lockout_chat.sql` — `login_attempts` (DB-backed login lockout) and `chat_requests` (persistent running/cancelled/error chat state).

## Running locally (laptop Express + SQLite)

```bash
npm install
cp .env.example .env   # fill in optional secrets; planning & public sync work without AI or cookie
npm run dev            # starts Express + Vite middleware on http://localhost:3000
```

On startup, `SqliteCoachStore` automatically runs all migrations (`0001`–`0005`) against the local SQLite database without losing existing data.

### Environment variables / secrets

Keep all secrets strictly server-side (`.env` locally, `wrangler secret put` on Cloudflare):

| Variable | Required | Purpose |
| --- | --- | --- |
| `APP_PASSPHRASE` | Optional | Fixed login passphrase (if unset, first-run UI setup stores a hashed passphrase in DB). |
| `LEETCODE_SESSION` | For full import | Read-only LeetCode session cookie for full history import. Regular sync only needs your username in Settings. |
| `LEETCODE_CSRF_TOKEN` | Optional | Companion CSRF token if required for cookie-authenticated GraphQL calls. |
| `GEMINI_API_KEY` | Optional | AI chat provider key (or set `AI_PROVIDER=none` to turn chat off). |
| `GEMINI_MODEL` | Optional | Defaults to `gemini-3.5-flash-lite` in `wrangler.toml`. |
| `MCP_TOKEN` | Optional | Protects `/mcp` (Bearer header) or `/mcp/<MCP_TOKEN>`. |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | Optional | Web Push notifications. |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_WEBHOOK_SECRET` / `TELEGRAM_CHAT_ID` | Optional | Private Telegram bot webhook & Mini App auth. |

## Scripts

```bash
npm test        # runs tests/coach.test.ts
npm run lint    # TypeScript check (tsc --noEmit)
npm run build   # production Vite frontend build to dist/
npm start       # production Express server serving dist/
```

## Cloudflare Worker + D1 deployment

1. Apply any new D1 migration to your remote database (`leetcode-coach-db` in `wrangler.toml`):

```bash
npx wrangler d1 execute leetcode-coach-db --file=./migrations/0001_init.sql --remote
npx wrangler d1 execute leetcode-coach-db --file=./migrations/0002_algorythm_chat.sql --remote
npx wrangler d1 execute leetcode-coach-db --file=./migrations/0003_tutor_notes_checkins.sql --remote
npx wrangler d1 execute leetcode-coach-db --file=./migrations/0004_telegram_updates.sql --remote
npx wrangler d1 execute leetcode-coach-db --file=./migrations/0005_backlog_lockout_chat.sql --remote
```

*(If upgrading an existing deployment, only run migrations you have not applied yet, e.g. `0005_backlog_lockout_chat.sql`.)*

2. Ensure secrets are configured with `npx wrangler secret put <NAME>`.
3. Build and deploy:

```bash
npm run build
npx wrangler deploy
```

4. Register or verify your Telegram webhook (if using Telegram):

```bash
curl -X POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://<your-worker-domain>/api/telegram/webhook","secret_token":"<TELEGRAM_WEBHOOK_SECRET>"}'
```

The Worker cron (`*/30 * * * *`) handles incremental sync, morning/evening reminders, event-driven solve/stuck nudges (respecting IST quiet hours `22:00–07:30` and the 4/day cap), and the Monday morning weekly summary.

## Security & privacy notes

- LeetCode integration is strictly read-only.
- Secrets, cookies, and API keys are never sent to AI models, logged, or stored in browser storage.
- Learner notes reject strings resembling tokens, cookies, passwords, or API keys.
- Telegram Mini App session tokens stay in JS memory only (never `localStorage` or `sessionStorage`).
