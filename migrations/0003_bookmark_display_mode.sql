-- Historical no-op. 0001_init.sql already creates bookmarks.display_mode,
-- and worker/src/migrations.ts v3 probes + ALTERs pre-v1 databases at runtime.
-- Keeping a bare ADD COLUMN here breaks fresh databases with
-- "duplicate column name: display_mode".
SELECT 1;
