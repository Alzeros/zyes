-- Pinned bookmarks (favorites) are added by the runtime self-heal migration v8.
-- This SQL file is a marker for the wrangler d1 migrations chain: keeping it as
-- SELECT 1 avoids a duplicate-column failure when the runtime already applied
-- v8, while first deployment still self-heals to schema_version 8 on request.
SELECT 1;
