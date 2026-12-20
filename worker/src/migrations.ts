import type { D1Database } from '@cloudflare/workers-types';
import type { Env } from './types';

// ── Versioned, self-healing schema for D1 ─────────────────────────────────
//
// Why this exists: `wrangler deploy` (the push-triggered Workers Build) only
// ships Worker code + static assets — it NEVER applies D1 migrations. The
// `wrangler d1 migrations apply` step is separate and requires the deployer's
// own Cloudflare auth, so forkers who "Deploy to Cloudflare" or sync updates
// never run it. Result: code ships expecting a column the DB doesn't have,
// writes blow up (the display_mode bug). This module makes the Worker heal its
// own schema on cold start, so any deployment — forked or not — converges to
// the schema the code expects, with zero config / secrets / CI.
//
// Model: a monotonically increasing `schema_version` stored in `meta`. Each
// entry in MIGRATIONS is a forward step { v, run }; code declares TARGET =
// highest v. On cold start we read the stored version; if it's < TARGET we run
// every migration from (stored+1) up to TARGET in order, then stamp TARGET.
// Every step MUST be idempotent (re-runnable on a DB that already has the
// change) because a half-applied migration + crash would otherwise leave us
// unable to re-run. New schema changes = APPEND a migration + bump TARGET;
// never edit an existing migration (a live DB may be parked on it).
//
// `meta` itself is created by v1, so the version read before v1 runs must
// tolerate a missing table (returns 0 → run v1).

export interface Migration {
  v: number;
  desc: string;
  // Receives env.DB. Each statement wrapped in its own try so one failure
  // doesn't abort the rest of that step (D1's exec is all-or-nothing per call;
  // we want best-effort + a recorded result, like the old /api/init).
  run: (db: D1Database) => Promise<{ ok: boolean; error?: string }>;
}

// The schema version the CURRENT code expects. Bump this when appending a
// migration. Stored in meta.schema_version after a successful run.
export const TARGET_SCHEMA_VERSION = 8;

// D1 EXEC gotcha: `db.exec(sql)` only accepts statements delimited by newlines
// and chokes on multi-line single statements (it splits on \n and tries each
// "line" as its own statement → "incomplete input" on `CREATE TABLE ... (\n`).
// `prepare().run()` compiles the whole string as one statement and handles
// multi-line DDL correctly, so we use that for every migration statement.
const safeExec = async (db: D1Database, sql: string): Promise<{ ok: boolean; error?: string }> => {
  try {
    await db.prepare(sql).run();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
};

// Each migration is the FULL forward step from v-1 → v. They are written to be
// idempotent: CREATE TABLE IF NOT EXISTS, INSERT ... ON CONFLICT DO
// NOTHING/UPDATE, and ALTER guarded by a pragma_table_info probe (SQLite
// errors on duplicate column, so we must check before ADD COLUMN).
const columnExists = async (db: D1Database, table: string, col: string): Promise<boolean> => {
  const row = await db
    .prepare(`SELECT name FROM pragma_table_info(?) WHERE name = ?`)
    .bind(table, col)
    .first<{ name: string }>();
  return !!row;
};

export const MIGRATIONS: Migration[] = [
  {
    v: 1,
    desc: 'initial schema: categories / bookmarks / search_engines / settings / meta + seed engines + base settings',
    run: async (db) => {
      // Each statement individually guarded so the recorded result reflects
      // exactly which failed (matches old /api/init behaviour). D1 exec runs
      // one statement per call cleanly when separated.
      const stmts = [
        `CREATE TABLE IF NOT EXISTS categories (
          id           TEXT PRIMARY KEY,
          name         TEXT NOT NULL,
          icon         TEXT NOT NULL DEFAULT '',
          sort_order   INTEGER NOT NULL DEFAULT 0,
          display_mode TEXT NOT NULL DEFAULT 'detail' CHECK (display_mode IN ('compact', 'detail')),
          created_at   TEXT NOT NULL
        )`,
        `CREATE INDEX IF NOT EXISTS idx_categories_sort ON categories(sort_order)`,

        `CREATE TABLE IF NOT EXISTS bookmarks (
          id           TEXT PRIMARY KEY,
          category_id  TEXT NOT NULL DEFAULT '',
          title        TEXT NOT NULL,
          url          TEXT NOT NULL,
          description  TEXT NOT NULL DEFAULT '',
          icon         TEXT,
          open_target  TEXT NOT NULL DEFAULT 'new' CHECK (open_target IN ('new', 'self')),
          display_mode TEXT NOT NULL DEFAULT 'compact' CHECK (display_mode IN ('compact', 'detail')),
          sort_order   INTEGER NOT NULL DEFAULT 0,
          created_at   TEXT NOT NULL,
          updated_at   TEXT NOT NULL
        )`,
        `CREATE INDEX IF NOT EXISTS idx_bookmarks_cat ON bookmarks(category_id, sort_order)`,

        `CREATE TABLE IF NOT EXISTS search_engines (
          id        TEXT PRIMARY KEY,
          name      TEXT NOT NULL,
          url       TEXT NOT NULL,
          icon      TEXT NOT NULL,
          is_active INTEGER NOT NULL DEFAULT 1
        )`,

        `CREATE TABLE IF NOT EXISTS settings (
          key   TEXT PRIMARY KEY,
          value TEXT NOT NULL
        )`,

        `CREATE TABLE IF NOT EXISTS meta (
          key   TEXT PRIMARY KEY,
          value TEXT NOT NULL
        )`,
      ];
      let allOk = true;
      let firstError: string | undefined;
      for (const s of stmts) {
        const r = await safeExec(db, s);
        if (!r.ok && allOk) { allOk = false; firstError = r.error; }
      }
      return { ok: allOk, error: firstError };
    },
  },
  {
    v: 2,
    desc: 'seed search engines + base view settings (idempotent upserts)',
    run: async (db) => {
      const stmts = [
        `INSERT INTO search_engines (id, name, url, icon, is_active) VALUES
          ('google',     'Google',     'https://www.google.com/search?q={query}', 'google',     1),
          ('bing',       'Bing',       'https://www.bing.com/search?q={query}',   'bing',       1),
          ('duckduckgo', 'DuckDuckGo', 'https://duckduckgo.com/?q={query}',        'duckduckgo', 1),
          ('github',     'GitHub',     'https://github.com/search?q={query}',      'github',     1)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          url  = excluded.url,
          icon = excluded.icon`,
        `INSERT INTO settings (key, value) VALUES ('all_view_mode', 'detail') ON CONFLICT(key) DO NOTHING`,
      ];
      let allOk = true;
      let firstError: string | undefined;
      for (const s of stmts) {
        const r = await safeExec(db, s);
        if (!r.ok && allOk) { allOk = false; firstError = r.error; }
      }
      return { ok: allOk, error: firstError };
    },
  },
  {
    v: 3,
    desc: 'card_size + site_name settings keys; backfill bookmarks.display_mode for pre-v1 DBs',
    run: async (db) => {
      const results: { ok: boolean; error?: string }[] = [];

      // card_size / site_name default settings (idempotent — only seed if absent).
      const settingsStmts = [
        `INSERT INTO settings (key, value) VALUES ('card_size', 'md') ON CONFLICT(key) DO NOTHING`,
        `INSERT INTO settings (key, value) VALUES ('site_name', 'zyes') ON CONFLICT(key) DO NOTHING`,
      ];
      for (const s of settingsStmts) results.push(await safeExec(db, s));

      // Backfill display_mode on bookmarks created before v1 added the column.
      // v1's CREATE TABLE IF NOT EXISTS won't add a column to an existing table,
      // so a DB that predates this code still lacks it. Probe + ALTER only if
      // missing. (A freshly-init'd DB already has it from v1 → skip.)
      try {
        const has = await columnExists(db, 'bookmarks', 'display_mode');
        if (!has) {
          results.push(
            await safeExec(
              db,
              `ALTER TABLE bookmarks ADD COLUMN display_mode TEXT NOT NULL DEFAULT 'compact' CHECK (display_mode IN ('compact', 'detail'))`
            )
          );
        } else {
          results.push({ ok: true });
        }
      } catch (e) {
        results.push({ ok: false, error: String(e) });
      }

      const failed = results.filter((r) => !r.ok);
      return {
        ok: failed.length === 0,
        error: failed.length ? failed.map((r) => r.error).join('; ') : undefined,
      };
    },
  },
  {
    v: 4,
    desc: 'site_logo settings key (custom site logo for Header/LoginScreen/About)',
    run: async (db) => {
      const results: { ok: boolean; error?: string }[] = [];
      // Idempotent seed. Empty value = use the built-in Z wordmark. Existing
      // DBs that predate this key get it created here; fresh DBs got it from
      // the v1 seed already (harmless duplicate-guard via ON CONFLICT).
      const settingsStmts = [
        `INSERT INTO settings (key, value) VALUES ('site_logo', '') ON CONFLICT(key) DO NOTHING`,
      ];
      for (const s of settingsStmts) results.push(await safeExec(db, s));
      const failed = results.filter((r) => !r.ok);
      return {
        ok: failed.length === 0,
        error: failed.length ? failed.map((r) => r.error).join('; ') : undefined,
      };
    },
  },
  {
    v: 5,
    desc: 'seed additional search engines (yahoo, yandex, baidu) + default_engine settings key',
    run: async (db) => {
      const results: { ok: boolean; error?: string }[] = [];
      // Seed the three new engines as inactive by default. The user opts in
      // via the Search settings panel. ON CONFLICT DO NOTHING so existing
      // installs that already customised their engines keep their state.
      // The original four (google/bing/ddg/github) stay as-is from v2.
      const engineStmts = [
        `INSERT INTO search_engines (id, name, url, icon, is_active) VALUES
          ('yahoo',  'Yahoo',  'https://search.yahoo.com/search?p={query}',   'yahoo',  0),
          ('yandex', 'Yandex', 'https://yandex.com/search/?text={query}',      'yandex', 0),
          ('baidu',  'Baidu',  'https://www.baidu.com/s?wd={query}',            'baidu',  0)
        ON CONFLICT(id) DO NOTHING`,
      ];
      for (const s of engineStmts) results.push(await safeExec(db, s));
      // Default search engine. Defaults to google (same as pre-setting behavior).
      // ON CONFLICT DO NOTHING preserves any existing value.
      results.push(
        await safeExec(db, `INSERT INTO settings (key, value) VALUES ('default_engine', 'google') ON CONFLICT(key) DO NOTHING`)
      );
      const failed = results.filter((r) => !r.ok);
      return {
        ok: failed.length === 0,
        error: failed.length ? failed.map((r) => r.error).join('; ') : undefined,
      };
    },
  },
  {
    v: 6,
    desc: 'click_stats table (per-card per-day click counters for usage stats)',
    run: async (db) => {
      const results: { ok: boolean; error?: string }[] = [];
      // (card_id, day) PK: one row per card per local day, upserted with
      // count+1 at click time. day is the client's local YYYY-MM-DD.
      results.push(
        await safeExec(
          db,
          `CREATE TABLE IF NOT EXISTS click_stats (
            card_id TEXT NOT NULL,
            day     TEXT NOT NULL,
            count   INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (card_id, day)
          )`
        )
      );
      results.push(
        await safeExec(db, `CREATE INDEX IF NOT EXISTS idx_click_stats_day ON click_stats(day)`)
      );
      const failed = results.filter((r) => !r.ok);
      return {
        ok: failed.length === 0,
        error: failed.length ? failed.map((r) => r.error).join('; ') : undefined,
      };
    },
  },
  {
    v: 7,
    desc: 'stats event tracking: click_events + search_events + activity_events',
    run: async (db) => {
      const results: { ok: boolean; error?: string }[] = [];
      const stmts = [
        `CREATE TABLE IF NOT EXISTS click_events (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          card_id    TEXT NOT NULL,
          clicked_at TEXT NOT NULL,
          day        TEXT NOT NULL,
          source     TEXT NOT NULL DEFAULT 'card'
        )`,
        `CREATE INDEX IF NOT EXISTS idx_click_events_day ON click_events(day)`,
        `CREATE INDEX IF NOT EXISTS idx_click_events_card ON click_events(card_id)`,
        `CREATE INDEX IF NOT EXISTS idx_click_events_at ON click_events(clicked_at)`,
        `CREATE TABLE IF NOT EXISTS search_events (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          engine_id   TEXT NOT NULL,
          query       TEXT NOT NULL,
          day         TEXT NOT NULL,
          searched_at TEXT NOT NULL
        )`,
        `CREATE INDEX IF NOT EXISTS idx_search_events_day ON search_events(day)`,
        `CREATE INDEX IF NOT EXISTS idx_search_events_engine ON search_events(engine_id)`,
        `CREATE INDEX IF NOT EXISTS idx_search_events_at ON search_events(searched_at)`,
        `CREATE TABLE IF NOT EXISTS activity_events (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          kind       TEXT NOT NULL,
          target_id  TEXT NOT NULL DEFAULT '',
          meta       TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        )`,
        `CREATE INDEX IF NOT EXISTS idx_activity_events_kind ON activity_events(kind)`,
        `CREATE INDEX IF NOT EXISTS idx_activity_events_at ON activity_events(created_at)`,
      ];
      for (const s of stmts) results.push(await safeExec(db, s));
      const failed = results.filter((r) => !r.ok);
      return {
        ok: failed.length === 0,
        error: failed.length ? failed.map((r) => r.error).join('; ') : undefined,
      };
    },
  },
  {
    v: 8,
    desc: 'pinned flag on bookmarks for favorites / pinned section',
    run: async (db) => {
      const results: { ok: boolean; error?: string }[] = [];
      try {
        const hasPinned = await columnExists(db, 'bookmarks', 'pinned');
        if (!hasPinned) {
          results.push(await safeExec(db, 'ALTER TABLE bookmarks ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0'));
        } else {
          results.push({ ok: true });
        }
      } catch (e) {
        results.push({ ok: false, error: String(e) });
      }
      results.push(await safeExec(db, 'CREATE INDEX IF NOT EXISTS idx_bookmarks_pinned ON bookmarks(pinned)'));
      const failed = results.filter((r) => !r.ok);
      return {
        ok: failed.length === 0,
        error: failed.length ? failed.map((r) => r.error).join('; ') : undefined,
      };
    },
  },
];

// ── Version read/write ─────────────────────────────────────────────────────
// Stored in `meta.schema_version`. Before v1 runs, `meta` may not exist →
// reading returns null → treat as version 0.

async function readSchemaVersion(db: D1Database): Promise<number> {
  try {
    const row = await db
      .prepare(`SELECT value FROM meta WHERE key = 'schema_version'`)
      .first<{ value: string }>();
    if (!row) return 0;
    const n = parseInt(row.value, 10);
    return Number.isFinite(n) ? n : 0;
  } catch {
    // meta table missing (pre-v1 DB) — not an error, just version 0.
    return 0;
  }
}

async function writeSchemaVersion(db: D1Database, version: number): Promise<void> {
  await db
    .prepare(`INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
    .bind(String(version))
    .run();
}

// Module-level guard: dedupe concurrent cold-start calls on the same isolate.
// Failures MUST clear the promise so the next request (or POST /api/init) can
// retry a partially-applied migration instead of being stuck on a broken schema.
let ensuredPromise: Promise<EnsureResult> | null = null;

export interface EnsureResult {
  ran: boolean;        // did we actually run migrations (version was behind)?
  fromVersion: number; // version before this run
  toVersion: number;   // highest version reached
  steps: { v: number; desc: string; ok: boolean; error?: string }[];
  ok: boolean;         // every step that ran succeeded
}

async function runEnsureSchema(db: D1Database): Promise<EnsureResult> {
  const fromVersion = await readSchemaVersion(db);
  if (fromVersion >= TARGET_SCHEMA_VERSION) {
    return { ran: false, fromVersion, toVersion: fromVersion, steps: [], ok: true };
  }

  // Run every migration with v in (fromVersion, TARGET]. A failing step is
  // recorded and stops the chain; the last successful version is stamped so
  // a retry only re-runs the step that failed.
  const steps: { v: number; desc: string; ok: boolean; error?: string }[] = [];
  let reached = fromVersion;
  let allOk = true;
  for (const m of MIGRATIONS) {
    if (m.v <= fromVersion) continue;
    if (m.v > TARGET_SCHEMA_VERSION) break;
    const r = await m.run(db);
    steps.push({ v: m.v, desc: m.desc, ok: r.ok, error: r.error });
    if (r.ok) {
      reached = m.v;
      await writeSchemaVersion(db, m.v);
    } else {
      allOk = false;
      break;
    }
  }
  return { ran: true, fromVersion, toVersion: reached, steps, ok: allOk };
}

// Bring the DB up to TARGET_SCHEMA_VERSION. Safe to call on every request:
// concurrent callers share one in-flight run, successful runs are cached for
// the isolate, and failures are retried on the next call. `force` (used by
// POST /api/init) bypasses the cache to force an immediate re-check.
export async function ensureSchema(env: Env, opts: { force?: boolean } = {}): Promise<EnsureResult> {
  if (!opts.force && ensuredPromise) return ensuredPromise;
  const run = runEnsureSchema(env.DB);
  if (!opts.force) {
    ensuredPromise = run;
    void run.then(
      (result) => { if (!result.ok && ensuredPromise === run) ensuredPromise = null; },
      () => { if (ensuredPromise === run) ensuredPromise = null; }
    );
  }
  return run;
}

