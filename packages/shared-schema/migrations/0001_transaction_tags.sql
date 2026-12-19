-- Phase 4: free-form tags on transactions (comma-separated labels).
-- Apply after 0000_initial.sql; PRAGMA user_version = 2.
ALTER TABLE transactions ADD COLUMN tags TEXT;
