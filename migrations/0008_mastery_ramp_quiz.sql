-- 0008_mastery_ramp_quiz.sql
-- Adds one-line pick reasons & ramp-up links on daily_assignments,
-- pattern mastery tracking (new solve <= 1 hint + follow-up 7d later <= 1 hint),
-- and 5-question pattern-naming quiz history.

ALTER TABLE daily_assignments ADD COLUMN pick_reason TEXT;
ALTER TABLE daily_assignments ADD COLUMN ramp_for_slug TEXT;

CREATE TABLE IF NOT EXISTS pattern_mastery (
  topic_slug TEXT NOT NULL,
  pattern TEXT NOT NULL,
  first_clean_slug TEXT,
  first_clean_solved_at TEXT,
  followup_clean_slug TEXT,
  followup_clean_solved_at TEXT,
  mastered_override INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (topic_slug, pattern)
);

CREATE TABLE IF NOT EXISTS quiz_sessions (
  id TEXT PRIMARY KEY,
  score INTEGER NOT NULL,
  total INTEGER NOT NULL,
  questions_json TEXT NOT NULL,
  completed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_quiz_sessions_completed ON quiz_sessions(completed_at DESC);
