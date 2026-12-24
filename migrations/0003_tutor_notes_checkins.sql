-- Algorythm tutor memory & daily check-ins
-- Migration 0003: learner_notes (goals, weak spots, stuck reasons) and daily_check_ins (work logs & weekly skip day).

CREATE TABLE IF NOT EXISTS learner_notes (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL CHECK (category IN ('goal', 'weak_spot', 'stuck_reason', 'general')),
  content TEXT NOT NULL,
  topic TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_learner_notes_updated ON learner_notes (updated_at DESC);

CREATE TABLE IF NOT EXISTS daily_check_ins (
  date_key TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('work', 'skip')),
  summary TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_check_ins_date ON daily_check_ins (date_key DESC);
