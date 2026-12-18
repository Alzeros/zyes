import { Hono } from 'hono';
import type { Env } from '../types';
import type { ClickSource } from '../../../src/lib/types';
import { dbOf } from '../db';

// Mounted under /api/stats.
// click_stats holds per-(card, day) aggregates (badges and existing stats).
// Raw click_events keeps exact timestamp + entry source; search_events and
// activity_events are bounded append-only event feeds.

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const CLICK_SOURCES: readonly ClickSource[] = ['card', 'menu', 'palette'];
const CLEAR_SCOPES = ['searches', 'events', 'all'] as const;
type ClearScope = (typeof CLEAR_SCOPES)[number];
const MAX_EVENT_LIMIT = 20000;
const DEFAULT_EVENT_LIMIT = 5000;
const MAX_STORED_EVENTS = 20000;

function isValidDay(day: string): boolean {
  if (!DAY_RE.test(day)) return false;
  const [y, m, d] = day.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function normalizeTimestamp(raw: unknown): string | null {
  if (raw === undefined) return new Date().toISOString();
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function parseLimit(raw: unknown): number {
  const n = typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n <= 0) return DEFAULT_EVENT_LIMIT;
  return Math.min(MAX_EVENT_LIMIT, n);
}

// Opportunistic retention pruning (~2% of writes) so D1 event tables stay
// bounded without adding a DELETE query to every single click or search.
async function maybePrune(db: D1Database, table: 'click_events' | 'search_events' | 'activity_events'): Promise<void> {
  if (Math.random() >= 0.02) return;
  try {
    await db
      .prepare(`DELETE FROM ${table} WHERE id <= (SELECT id FROM ${table} ORDER BY id DESC LIMIT 1 OFFSET ?)`)
      .bind(MAX_STORED_EVENTS)
      .run();
  } catch (e) {
    console.error(`Failed to prune ${table} (non-fatal):`, String(e));
  }
}

export function statsRoutes(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();

  // POST /click — record one click. Body: { cardId, day, clickedAt?, source? }
  app.post('/click', async (c) => {
    const body = await c.req.json<{
      cardId?: unknown;
      day?: unknown;
      clickedAt?: unknown;
      source?: unknown;
    }>().catch(() => null);
    const cardId = typeof body?.cardId === 'string' ? body.cardId.trim() : '';
    const day = typeof body?.day === 'string' ? body.day.trim() : '';
    if (!cardId || cardId.length > 64) {
      return c.json({ ok: false, error: 'Invalid cardId', code: 'BAD_REQUEST' }, 400);
    }
    if (!isValidDay(day)) {
      return c.json({ ok: false, error: 'Invalid day', code: 'BAD_REQUEST' }, 400);
    }
    const clickedAt = normalizeTimestamp(body?.clickedAt);
    if (!clickedAt) {
      return c.json({ ok: false, error: 'Invalid clickedAt', code: 'BAD_REQUEST' }, 400);
    }
    const source: ClickSource = body?.source === undefined ? 'card' : (body.source as ClickSource);
    if (!CLICK_SOURCES.includes(source)) {
      return c.json({ ok: false, error: 'Invalid source', code: 'BAD_REQUEST' }, 400);
    }

    const db = c.env.DB;
    await db.batch([
      db
        .prepare(
          `INSERT INTO click_stats (card_id, day, count) VALUES (?, ?, 1)
           ON CONFLICT(card_id, day) DO UPDATE SET count = count + 1`
        )
        .bind(cardId, day),
      db
        .prepare('INSERT INTO click_events (card_id, clicked_at, day, source) VALUES (?, ?, ?, ?)')
        .bind(cardId, clickedAt, day, source),
    ]);
    c.executionCtx.waitUntil(maybePrune(db, 'click_events'));

    const today = await db
      .prepare(`SELECT count FROM click_stats WHERE card_id = ? AND day = ?`)
      .bind(cardId, day)
      .first<{ count: number }>();
    const total = await db
      .prepare(`SELECT COALESCE(SUM(count), 0) AS n FROM click_stats WHERE card_id = ?`)
      .bind(cardId)
      .first<{ n: number }>();

    return c.json({ ok: true, data: { today: today?.count ?? 1, total: total?.n ?? 1 } });
  });

  // POST /search — record one executed web search when searchHistory is on.
  app.post('/search', async (c) => {
    const body = await c.req.json<{
      engineId?: unknown;
      query?: unknown;
      day?: unknown;
      searchedAt?: unknown;
    }>().catch(() => null);
    const engineId = typeof body?.engineId === 'string' ? body.engineId.trim() : '';
    const query = typeof body?.query === 'string' ? body.query.trim() : '';
    const day = typeof body?.day === 'string' ? body.day.trim() : '';
    if (!engineId || engineId.length > 64) {
      return c.json({ ok: false, error: 'Invalid engineId', code: 'BAD_REQUEST' }, 400);
    }
    if (!query || query.length > 500) {
      return c.json({ ok: false, error: 'Invalid query', code: 'BAD_REQUEST' }, 400);
    }
    if (!isValidDay(day)) {
      return c.json({ ok: false, error: 'Invalid day', code: 'BAD_REQUEST' }, 400);
    }
    const searchedAt = normalizeTimestamp(body?.searchedAt);
    if (!searchedAt) {
      return c.json({ ok: false, error: 'Invalid searchedAt', code: 'BAD_REQUEST' }, 400);
    }

    const settings = await dbOf(c.env).getSettingsData();
    if (settings.searchHistory === false) {
      return c.json({ ok: true, data: { recorded: false } });
    }

    await c.env.DB
      .prepare('INSERT INTO search_events (engine_id, query, day, searched_at) VALUES (?, ?, ?, ?)')
      .bind(engineId, query, day, searchedAt)
      .run();
    c.executionCtx.waitUntil(maybePrune(c.env.DB, 'search_events'));

    return c.json({ ok: true, data: { recorded: true } });
  });

  // GET /clicks — the full per-day aggregate feed, newest day first.
  app.get('/clicks', async (c) => {
    const { results } = await c.env.DB
      .prepare(`SELECT card_id AS cardId, day, count FROM click_stats ORDER BY day DESC LIMIT 20000`)
      .all<{ cardId: string; day: string; count: number }>();
    return c.json({ ok: true, data: { rows: results ?? [] } });
  });

  // GET /events?limit= — raw event feeds, newest first.
  app.get('/events', async (c) => {
    const limit = parseLimit(c.req.query('limit'));
    const db = c.env.DB;
    const [clicks, searches, activities] = await Promise.all([
      db
        .prepare(
          `SELECT card_id AS cardId, clicked_at AS clickedAt, day, source
           FROM click_events ORDER BY id DESC LIMIT ?`
        )
        .bind(limit)
        .all<{ cardId: string; clickedAt: string; day: string; source: string }>(),
      db
        .prepare(
          `SELECT engine_id AS engineId, query, day, searched_at AS searchedAt
           FROM search_events ORDER BY id DESC LIMIT ?`
        )
        .bind(limit)
        .all<{ engineId: string; query: string; day: string; searchedAt: string }>(),
      db
        .prepare(
          `SELECT kind, target_id AS targetId, meta, created_at AS createdAt
           FROM activity_events ORDER BY id DESC LIMIT ?`
        )
        .bind(limit)
        .all<{ kind: string; targetId: string; meta: string; createdAt: string }>(),
    ]);
    return c.json({
      ok: true,
      data: {
        clicks: clicks.results ?? [],
        searches: searches.results ?? [],
        activities: activities.results ?? [],
      },
    });
  });

  // DELETE /api/stats?scope=searches|events|all — clear recorded stats/history.
  app.delete('/', async (c) => {
    const rawScope = c.req.query('scope');
    const scope: ClearScope = rawScope === undefined ? 'all' : (rawScope as ClearScope);
    if (!CLEAR_SCOPES.includes(scope)) {
      return c.json({ ok: false, error: 'Invalid scope', code: 'BAD_REQUEST' }, 400);
    }
    const db = c.env.DB;
    if (scope === 'searches') {
      await db.prepare('DELETE FROM search_events').run();
    } else if (scope === 'events') {
      await db.batch([
        db.prepare('DELETE FROM click_events'),
        db.prepare('DELETE FROM search_events'),
        db.prepare('DELETE FROM activity_events'),
      ]);
    } else {
      await db.batch([
        db.prepare('DELETE FROM click_stats'),
        db.prepare('DELETE FROM click_events'),
        db.prepare('DELETE FROM search_events'),
        db.prepare('DELETE FROM activity_events'),
      ]);
    }
    return c.json({ ok: true, data: { cleared: scope } });
  });

  return app;
}
