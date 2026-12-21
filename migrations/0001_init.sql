-- LeetCode Coach D1 / SQLite Schema
-- Migration 0001: Core tables for problems, sync state, plans, revision queue,
-- chat history, push subscriptions, settings, notifications, and authentication.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS problems (
  slug TEXT PRIMARY KEY,
  frontend_id INTEGER,
  title TEXT NOT NULL,
  difficulty TEXT NOT NULL CHECK (difficulty IN ('Easy', 'Medium', 'Hard')),
  topic_tags TEXT NOT NULL DEFAULT '[]',
  paid_only INTEGER NOT NULL DEFAULT 0,
  curated_topic TEXT,
  curated_pattern TEXT,
  curated_order INTEGER,
  validated_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_problems_curated ON problems (curated_topic, curated_order);
CREATE INDEX IF NOT EXISTS idx_problems_difficulty ON problems (difficulty);

CREATE TABLE IF NOT EXISTS solved_records (
  slug TEXT PRIMARY KEY REFERENCES problems(slug) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'unsolved' CHECK (status IN ('unsolved', 'attempted', 'solved')),
  first_accepted_at TEXT,
  last_accepted_at TEXT,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  last_failed_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_solved_status ON solved_records (status);

CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  status_display TEXT NOT NULL,
  submitted_at TEXT NOT NULL,
  lang TEXT,
  is_accepted INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_submissions_slug_time ON submissions (slug, submitted_at DESC);

CREATE TABLE IF NOT EXISTS topic_lists (
  topic_slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  patterns TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS weekly_plans (
  week_start TEXT PRIMARY KEY,
  topic_slug TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed')),
  summary_text TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_assignments (
  id TEXT PRIMARY KEY,
  date_key TEXT NOT NULL,
  slug TEXT NOT NULL REFERENCES problems(slug) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('new', 'revision', 'carry_over')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'solved', 'skipped')),
  carry_over_from TEXT,
  revision_id TEXT,
  revision_stage INTEGER,
  scheduled_at TEXT NOT NULL,
  completed_at TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  notes TEXT
);

CREATE INDEX IF NOT EXISTS idx_daily_date_pos ON daily_assignments (date_key, position);
CREATE INDEX IF NOT EXISTS idx_daily_slug_status ON daily_assignments (slug, status);

CREATE TABLE IF NOT EXISTS revision_queue (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL REFERENCES problems(slug) ON DELETE CASCADE,
  stage INTEGER NOT NULL DEFAULT 1,
  due_date TEXT NOT NULL,
  scheduled_at TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('marked_hard', 'failed_before_solve')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'assigned', 'completed', 'cancelled')),
  completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_revision_due ON revision_queue (status, due_date);
CREATE INDEX IF NOT EXISTS idx_revision_slug ON revision_queue (slug, status);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  tool_events TEXT NOT NULL DEFAULT '[]',
  changed_entities TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_created ON chat_messages (created_at ASC);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  device_label TEXT,
  created_at TEXT NOT NULL,
  last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_log (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL CHECK (mode IN ('full_import', 'incremental', 'manual')),
  status TEXT NOT NULL CHECK (status IN ('running', 'ok', 'auth_error', 'error')),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  fetched_count INTEGER NOT NULL DEFAULT 0,
  solved_count INTEGER NOT NULL DEFAULT 0,
  cursor_skip INTEGER NOT NULL DEFAULT 0,
  error_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_sync_started ON sync_log (started_at DESC);

CREATE TABLE IF NOT EXISTS notification_log (
  dedupe_key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  recipient_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS auth_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  passphrase_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at);
