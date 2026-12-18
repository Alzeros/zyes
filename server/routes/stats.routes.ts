import type { FastifyInstance } from 'fastify';
import * as store from '../services/store.service.js';
import type { ClickSource } from '../../src/lib/types.js';

// Mounted under /api/stats. Mirrors the Worker's routes/stats.ts exactly —
// same paths, same bodies, same responses — so the frontend client works
// against either backend unchanged.

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const CLICK_SOURCES: readonly ClickSource[] = ['card', 'menu', 'palette'];
const CLEAR_SCOPES = ['searches', 'events', 'all'] as const;
type ClearScope = (typeof CLEAR_SCOPES)[number];
const MAX_EVENT_LIMIT = 20000;
const DEFAULT_EVENT_LIMIT = 5000;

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

export async function statsRoutes(fastify: FastifyInstance): Promise<void> {
  // POST /api/stats/click — record one click. Body: { cardId, day, clickedAt?, source? }
  fastify.post('/click', async (request, reply) => {
    const body = (request.body ?? {}) as {
      cardId?: unknown;
      day?: unknown;
      clickedAt?: unknown;
      source?: unknown;
    };
    const cardId = typeof body.cardId === 'string' ? body.cardId.trim() : '';
    const day = typeof body.day === 'string' ? body.day.trim() : '';
    if (!cardId || cardId.length > 64) {
      return reply.status(400).send({ ok: false, error: 'Invalid cardId', code: 'BAD_REQUEST' });
    }
    if (!isValidDay(day)) {
      return reply.status(400).send({ ok: false, error: 'Invalid day', code: 'BAD_REQUEST' });
    }
    const clickedAt = normalizeTimestamp(body.clickedAt);
    if (!clickedAt) {
      return reply.status(400).send({ ok: false, error: 'Invalid clickedAt', code: 'BAD_REQUEST' });
    }
    const source: ClickSource = body.source === undefined ? 'card' : (body.source as ClickSource);
    if (!CLICK_SOURCES.includes(source)) {
      return reply.status(400).send({ ok: false, error: 'Invalid source', code: 'BAD_REQUEST' });
    }
    const result = store.recordClick(cardId, day, { clickedAt, source });
    return { ok: true, data: result };
  });

  // POST /api/stats/search — record one executed web search when searchHistory is on.
  fastify.post('/search', async (request, reply) => {
    const body = (request.body ?? {}) as {
      engineId?: unknown;
      query?: unknown;
      day?: unknown;
      searchedAt?: unknown;
    };
    const engineId = typeof body.engineId === 'string' ? body.engineId.trim() : '';
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    const day = typeof body.day === 'string' ? body.day.trim() : '';
    if (!engineId || engineId.length > 64) {
      return reply.status(400).send({ ok: false, error: 'Invalid engineId', code: 'BAD_REQUEST' });
    }
    if (!query || query.length > 500) {
      return reply.status(400).send({ ok: false, error: 'Invalid query', code: 'BAD_REQUEST' });
    }
    if (!isValidDay(day)) {
      return reply.status(400).send({ ok: false, error: 'Invalid day', code: 'BAD_REQUEST' });
    }
    const searchedAt = normalizeTimestamp(body.searchedAt);
    if (!searchedAt) {
      return reply.status(400).send({ ok: false, error: 'Invalid searchedAt', code: 'BAD_REQUEST' });
    }
    if (store.getSettings().searchHistory === false) {
      return { ok: true, data: { recorded: false } };
    }
    store.recordSearch({ engineId, query, day, searchedAt });
    return { ok: true, data: { recorded: true } };
  });

  // GET /api/stats/clicks — the full per-day aggregate feed, newest day first.
  fastify.get('/clicks', async () => {
    return { ok: true, data: { rows: store.getClickRows() } };
  });

  // GET /api/stats/events?limit= — raw event feeds, newest first.
  fastify.get('/events', async (request) => {
    const limit = parseLimit((request.query as { limit?: unknown } | undefined)?.limit);
    return { ok: true, data: store.getStatsEvents(limit) };
  });

  // DELETE /api/stats?scope=searches|events|all — clear recorded stats/history.
  fastify.delete('/', async (request, reply) => {
    const rawScope = (request.query as { scope?: unknown } | undefined)?.scope;
    const scope: ClearScope = rawScope === undefined ? 'all' : (rawScope as ClearScope);
    if (!CLEAR_SCOPES.includes(scope)) {
      return reply.status(400).send({ ok: false, error: 'Invalid scope', code: 'BAD_REQUEST' });
    }
    store.clearStats(scope);
    return { ok: true, data: { cleared: scope } };
  });
}
