# LeetCode Coach

A single-user study coach that syncs your solved LeetCode problems automatically, plans each week around one topic (starting with Strings), assigns 2–3 free unsolved problems per day, queues spaced revisions (3, 7, 21 days), sends IST reminders via Web Push, and connects to both a streaming Gemini chat agent and a remote MCP server.

---

## What is included

- **Web App + API + Scheduler + Gemini Agent + MCP server** (`server.ts`, `server/`, `src/`) — runs locally or in this workspace with SQLite (`migrations/0001_init.sql`).
- **Cloudflare Worker + D1 adapter** (`wrangler.toml`, `worker/index.ts`, `worker/d1-store.ts`) — ready to deploy on Cloudflare's free tier.
- **Curated seed lists** (`shared/seed.ts`) — all 12 topics ordered easy to hard, with Strings split across all 7 patterns (frequency counting, two pointers, sliding window, palindromes, stack-based parsing, string matching, trie).
- **Agent rules** (`SKILL.md`).
- **Automated tests** (`tests/coach.test.ts`) covering planning, unsolved/free filtering, carry-over cap, spaced revision requiring a new accepted submission, Asia/Kolkata timezone boundaries, and passphrase hashing.

---

## Important Note About Step 1 (LeetCode Egress Check)

LeetCode does **not** have an official public API and occasionally blocks datacenter IP addresses (including Cloudflare Workers) behind Cloudflare bot checks.
Before relying on automatic sync in production:

1. Deploy the Worker (`wrangler deploy`).
2. Call `GET https://<your-worker>.workers.dev/api/probe-leetcode` with `Authorization: Bearer <MCP_TOKEN>`.
3. If it returns `{ "ok": false, "blocked": true }`, LeetCode is blocking Worker egress. Run the sync locally on your laptop via cron/Task Scheduler instead (e.g., `npm run start` or a scheduled Node script calling `runIncrementalSync`).

---

## Beginner Deployment Steps (Cloudflare Workers Free Tier)

### 1. Create accounts
- [Cloudflare account](https://dash.cloudflare.com/sign-up) (free plan).
- [Google AI Studio](https://aistudio.google.com/apikey) to create a free-tier `GEMINI_API_KEY`.
- Your logged-in [LeetCode](https://leetcode.com) account.

### 2. Get your LeetCode cookie (read-only)
1. Sign in to `https://leetcode.com` in Chrome or Firefox.
2. Open DevTools (`F12`) → **Application** (Chrome) or **Storage** (Firefox) → **Cookies** → `https://leetcode.com`.
3. Copy the values of:
   - `LEETCODE_SESSION`
   - `csrftoken` (stored as `LEETCODE_CSRF_TOKEN`)
4. **Never share or commit these cookies.** When they expire, LeetCode Coach shows a warning banner and sends one notification without marking anything unsolved.

### 3. Generate Web Push (VAPID) keys and secrets
Run in your terminal:
```bash
npx web-push generate-vapid-keys
```
Generate a long random token for MCP:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### 4. Create the D1 database and run migrations
```bash
npm install
npx wrangler login
npx wrangler d1 create leetcode-coach-db
```
Copy the printed `database_id` into `wrangler.toml`, then apply the schema:
```bash
npx wrangler d1 execute leetcode-coach-db --remote --file=./migrations/0001_init.sql
```

### 5. Set Worker secrets
```bash
npx wrangler secret put LEETCODE_SESSION
npx wrangler secret put LEETCODE_CSRF_TOKEN
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put APP_PASSPHRASE
npx wrangler secret put MCP_TOKEN
npx wrangler secret put VAPID_PUBLIC_KEY
npx wrangler secret put VAPID_PRIVATE_KEY
```
To change the Gemini model later without editing code, update `GEMINI_MODEL` in `wrangler.toml` (or `.env`).

### 6. Build and deploy
```bash
npm run build
npx wrangler deploy
```

### 7. Install on Android & Desktop
- **Android (Chrome):** Open your deployed HTTPS URL → tap **Settings → Install app** (or Chrome menu → **Install app**). Enable notifications inside **Settings → Enable notifications**.
- **Desktop (Chrome/Edge):** Open your URL → click the install icon in the address bar or **Settings → Install app**, then enable notifications.

### 8. Add the MCP server to Claude as a custom connector
Because bearer-token headers on custom connectors are still limited to certain Claude organisations, use the **secret URL path** fallback (bearer header auth on `/mcp` also works if your org supports it):
1. Open Claude → **Settings → Connectors → Add custom connector**.
2. URL: `https://<your-worker-url>/mcp/<your-long-MCP_TOKEN>`
3. Leave custom auth blank (the long random token in the path authenticates the request; treat that URL like a password and never share it).
4. Optional header alternative: `https://<your-worker-url>/mcp` with `Authorization: Bearer <your MCP_TOKEN>`.
5. Tools exposed: `get_today`, `get_week_plan`, `set_week_topic`, `swap_problem`, `skip_today`, `mark_hard`, `get_progress`, `sync_now`.

### 9. Replacing an expired LeetCode cookie
1. Grab a fresh `LEETCODE_SESSION` (and `csrftoken`) from browser DevTools.
2. Run:
   ```bash
   npx wrangler secret put LEETCODE_SESSION
   npx wrangler secret put LEETCODE_CSRF_TOKEN
   ```
3. Open **Settings** in the app and tap **Sync now**. The warning banner clears automatically once sync succeeds.

---

## Local Testing & Development

```bash
npm test      # Run planner, carry-over, revision, IST timezone, and auth tests
npm run lint  # Type-check with TypeScript
npm run build # Build production frontend & PWA service worker
npm run dev   # Start Express + SQLite + Vite on http://localhost:3000
```
