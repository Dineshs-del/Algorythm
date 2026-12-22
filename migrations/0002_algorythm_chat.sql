-- Algorythm unified chat metadata
-- Migration 0002: track message origin (user / assistant / proactive) and avatar mood.

ALTER TABLE chat_messages ADD COLUMN origin TEXT NOT NULL DEFAULT 'assistant';
ALTER TABLE chat_messages ADD COLUMN mood TEXT;
