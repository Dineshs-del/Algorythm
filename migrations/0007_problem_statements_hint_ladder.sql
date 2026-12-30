-- Migration 0007: Cached LeetCode problem statements and tutor hint-ladder progress
CREATE TABLE IF NOT EXISTS problem_statements (
  slug TEXT PRIMARY KEY,
  statement_text TEXT NOT NULL,
  examples_text TEXT NOT NULL DEFAULT '',
  constraints_text TEXT NOT NULL DEFAULT '',
  sample_test_case TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'leetcode',
  fetched_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

ALTER TABLE tutor_threads ADD COLUMN hint_step INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tutor_threads ADD COLUMN tried_asked INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tutor_threads ADD COLUMN lesson_offered INTEGER NOT NULL DEFAULT 0;
