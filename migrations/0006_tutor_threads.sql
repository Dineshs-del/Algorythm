CREATE TABLE IF NOT EXISTS tutor_threads (
  id TEXT PRIMARY KEY,
  problem_slug TEXT NOT NULL UNIQUE,
  problem_title TEXT NOT NULL,
  hints_used INTEGER NOT NULL DEFAULT 0,
  stuck_summary TEXT,
  active_cycle INTEGER NOT NULL DEFAULT 1,
  revision_folded INTEGER NOT NULL DEFAULT 0,
  last_revision_id TEXT,
  last_message_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tutor_messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  problem_slug TEXT NOT NULL,
  cycle INTEGER NOT NULL DEFAULT 1,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  tool_events_json TEXT NOT NULL DEFAULT '[]',
  changed_entities_json TEXT NOT NULL DEFAULT '[]',
  mood TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tutor_messages_thread_cycle
  ON tutor_messages(thread_id, cycle, created_at);

CREATE TABLE IF NOT EXISTS chat_routing_state (
  channel TEXT PRIMARY KEY,
  active_agent TEXT NOT NULL DEFAULT 'main',
  active_problem_slug TEXT,
  last_problem_slug TEXT,
  updated_at TEXT NOT NULL
);

ALTER TABLE chat_requests ADD COLUMN agent_role TEXT NOT NULL DEFAULT 'main';
ALTER TABLE chat_requests ADD COLUMN problem_slug TEXT;
