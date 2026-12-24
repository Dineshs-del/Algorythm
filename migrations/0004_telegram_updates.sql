-- Migration 0004: Telegram webhook update deduplication
-- Ensures retried Telegram updates with the same update_id are never processed twice.

CREATE TABLE IF NOT EXISTS telegram_processed_updates (
  update_id INTEGER PRIMARY KEY,
  processed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tg_updates_processed_at ON telegram_processed_updates (processed_at);
