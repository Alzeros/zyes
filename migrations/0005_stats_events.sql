-- Event tracking tables: raw click events (timestamp + source), search
-- history, and bookmark/import/export activity log. Existing click_stats
-- remains the per-card per-day aggregate used by badges and stats panel.

CREATE TABLE IF NOT EXISTS click_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  card_id    TEXT NOT NULL,
  clicked_at TEXT NOT NULL,
  day        TEXT NOT NULL,
  source     TEXT NOT NULL DEFAULT 'card'
);
CREATE INDEX IF NOT EXISTS idx_click_events_day ON click_events(day);
CREATE INDEX IF NOT EXISTS idx_click_events_card ON click_events(card_id);
CREATE INDEX IF NOT EXISTS idx_click_events_at ON click_events(clicked_at);

CREATE TABLE IF NOT EXISTS search_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  engine_id   TEXT NOT NULL,
  query       TEXT NOT NULL,
  day         TEXT NOT NULL,
  searched_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_search_events_day ON search_events(day);
CREATE INDEX IF NOT EXISTS idx_search_events_engine ON search_events(engine_id);
CREATE INDEX IF NOT EXISTS idx_search_events_at ON search_events(searched_at);

CREATE TABLE IF NOT EXISTS activity_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT NOT NULL,
  target_id  TEXT NOT NULL DEFAULT '',
  meta       TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_activity_events_kind ON activity_events(kind);
CREATE INDEX IF NOT EXISTS idx_activity_events_at ON activity_events(created_at);

-- Keep the runtime self-heal version counter in sync after a SQL-only apply.
INSERT INTO meta (key, value) VALUES ('schema_version', '7')
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
