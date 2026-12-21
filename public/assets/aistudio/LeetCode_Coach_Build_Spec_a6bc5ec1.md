# LeetCode Coach: Build Specification

## 0. Instructions to the building AI

Build the complete, working app described here, end to end.

- Deliver one finished product. No v1/v2 split, mock data, placeholders or TODOs.
- Work in the order in section 12 so faults show up early. This is a build order, not separate releases.
- LeetCode, Gemini and Cloudflare change often. Check their current docs and behaviour before relying on any endpoint, model name or limit named here.
- If something here cannot work, stop, explain why and propose the closest free fix.
- Run and test your code. Say plainly what you could not test.
- I am a beginner at deployment. Give exact steps.

## 1. What it does

A single-user study coach that knows which LeetCode problems I have solved, plans each week around one topic, picks 2-3 problems a day, reminds me, and lets me chat with an AI about it. I never have to tell it that I finished a problem.

Devices: Android phone and desktop computer, both fully supported and sharing the same data. Time zone: Asia/Kolkata.

## 2. Architecture (locked)

```
Android phone and desktop (one installable web app)
   Chat | Today | Progress
             |  ^
             v  |  replies, push notifications
Cloudflare Worker (TypeScript)
   Web app + API + Agent + Scheduler + MCP server
   Cloudflare D1 database
             |                    |
             v                    v
        Gemini API             LeetCode
```

- One Cloudflare Worker serves everything, on the free tier.
- Gemini API with a free-tier key. The model name is a config value, so I can switch to a paid key or another model without code changes.
- Web Push (VAPID) for notifications. No Telegram.
- Planning, picking, syncing and reminders are ordinary code and must work when Gemini is unavailable.

## 3. LeetCode sync

- Authenticate with my `LEETCODE_SESSION` cookie (and CSRF token if needed), stored as Worker secrets.
- LeetCode has no official public API. Use its GraphQL endpoint and confirm which queries work today.
- First run: import **all** solved problems, not only the recent ones (public recent-submission queries return a short list). Store slug, number, title, difficulty, topic tags and paid-only flag.
- Import in resumable batches that fit free-plan CPU and subrequest limits.
- Every 30 minutes: fetch new submissions, mark assigned problems solved, record failed attempts.
- "Sync now" button in the app.
- On an expired cookie or blocked request: show a banner, send one notification, and never treat missing data as "not solved".

## 4. Planning rules

**Weekly**
- One topic per week, starting with Strings. Then: Arrays and Hashing, Two Pointers, Sliding Window, Stack, Binary Search, Linked List, Trees, Heap, Backtracking, Graphs, Dynamic Programming. The order is editable.
- Each topic is split into patterns. For Strings: frequency counting, two pointers, sliding window, palindromes, stack-based parsing, string matching (KMP, Rabin-Karp), trie.
- Keep a curated list per topic and pattern, ordered easy to hard, in a seed file. Validate every slug against LeetCode.
- Plan only unsolved, free problems. If a topic runs short, fill with other unsolved problems carrying that tag.
- Sunday evening: summarise the week and create next week's plan.

**Daily**
- Pick 2-3 problems: mostly new from this week's topic, plus revision when due.
- Revision: problems I marked hard or failed before solving come back after about 3, 7 and 21 days.
- A revision counts only if there is a new accepted submission.
- Unfinished problems carry over. Never more than 3 in one day.

## 5. Notifications

| Time (IST) | Message |
|---|---|
| 8:00 AM | Today's problems |
| 9:00 PM | Only if something is unsolved; sync first |
| Sunday 7:00 PM | Week summary and next topic |

Times are editable in Settings. Send to every device where notifications are enabled. Tapping or clicking one opens the Today screen. Cron runs in UTC, so convert correctly, and make each notification send only once.

## 6. App screens

- **Chat:** message box, history, replies streamed to the screen. After an action, show what changed.
- **Today:** 2-3 cards with title, difficulty, pattern, "Open on LeetCode", and buttons Too hard, Swap, Skip.
- **Progress:** this week's plan, solved counts by topic and difficulty, streak.
- **Settings:** topic order, reminder times, enable notifications, last sync status.

One responsive web app: single column with bottom tabs on the phone, sidebar and wider layout on desktop. Installable on both (manifest and service worker). On desktop, Enter sends a chat message and Shift+Enter adds a line. Changes made on one device show on the other on refresh or focus. Everything except chat and sync should be usable by tapping, with no typed commands.

## 7. AI agent (the orchestrator, or "hero skill")

The agent sends my message, recent history and the tool list to Gemini, runs the tool calls it returns, and sends back the answer.

| Tool | Purpose |
|---|---|
| `get_today` | Today's problems and status |
| `get_week_plan` | This week's plan |
| `set_week_topic` | Change topic and replan |
| `swap_problem` | Replace one problem |
| `skip_today` | Skip the day |
| `mark_hard` | Schedule revision |
| `get_progress` | Statistics and weak areas |
| `sync_now` | Refresh from LeetCode |

Rules for the system instruction:
- Answer from tool results. Never invent solved status, counts or problem names.
- Read before changing. Confirm before replacing a whole week's plan.
- When asked for help with a problem, give hints one step at a time. Give the full solution only when asked.
- Keep replies short enough to read comfortably on a phone.
- Limit tool calls per message, and handle rate-limit errors with a clear message.

Also write these rules to `SKILL.md` in the repo.

## 8. MCP server

Expose the same tools as a remote MCP server (Streamable HTTP) on the same Worker, so I can add it to Claude as a custom connector. Protect it with a long secret token, using a method that the Claude connector supports.

## 9. Data

Design the D1 schema for: problems, solved and attempted records, topic lists, weekly plans, daily assignments, revision queue, chat messages, push subscriptions, settings, sync log. Include migration files.

## 10. Security

- Secrets (cookie, Gemini key, VAPID keys, login passphrase, MCP token) go in Worker secrets, never in code, logs, the database or the browser.
- Protect the app and API with a passphrase login and a secure session cookie.
- Never send the LeetCode cookie to Gemini.
- Sync is read-only: never submit or change anything on LeetCode.

## 11. Done when

- [ ] My full solved count matches my LeetCode profile.
- [ ] A problem I solve shows as done within 30 minutes, with no input from me.
- [ ] No already-solved problem is assigned as new.
- [ ] Notifications arrive on my Android phone with the app closed.
- [ ] Notifications arrive on my desktop while the browser is running.
- [ ] Both layouts work, and a change on one device shows on the other.
- [ ] Asking "change this week to sliding window" updates the plan and every screen.
- [ ] Planning and reminders still work with the Gemini key removed.
- [ ] An expired cookie produces a clear warning.
- [ ] Someone without the passphrase or token gets nothing.
- [ ] Automated tests cover planning, carry-over, revision and time-zone handling.

## 12. Build order

1. Deploy a tiny Worker that calls LeetCode with my cookie. **If LeetCode blocks it, stop here** and propose a fix, such as a small sync script on my laptop.
2. Database and full import.
3. Planner and tests.
4. Web app and login.
5. Scheduler and push notifications.
6. Gemini chat agent.
7. MCP server.
8. Check every item in section 11.

## 13. Deliver

Complete source code, seed problem lists, migrations, tests, `SKILL.md`, and a `README.md` with beginner steps: creating accounts, getting the Gemini key and LeetCode cookie, setting secrets, deploying, installing on Android and desktop, adding the connector, and replacing an expired cookie.
