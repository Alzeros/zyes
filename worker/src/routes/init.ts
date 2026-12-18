import { Hono } from 'hono';
import type { Env } from '../types';
import { ensureSchema, TARGET_SCHEMA_VERSION } from '../migrations';

// Mounted under /api/init. Both methods require a valid token (see index.ts):
// schema details are internal state and POST actively runs D1 migrations.
// POST forces a fresh check/retry even if this isolate already cached a
// successful or failed run; GET is a lightweight status probe.
export function initRoutes(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();

  app.post('/', async (c) => {
    const result = await ensureSchema(c.env, { force: true });
    return c.json({
      ok: result.ok,
      data: {
        targetVersion: TARGET_SCHEMA_VERSION,
        fromVersion: result.fromVersion,
        toVersion: result.toVersion,
        ran: result.ran,
        steps: result.steps,
      },
    }, result.ok ? 200 : 500);
  });

  // GET check — returns whether the schema has been initialised at all (the
  // `meta` table exists + a schema_version row is present).
  app.get('/', async (c) => {
    try {
      const row = await c.env.DB.prepare(
        `SELECT value FROM meta WHERE key = 'schema_version'`
      ).first<{ value: string }>();
      return c.json({ ok: true, data: { initialized: !!row, schemaVersion: row ? parseInt(row.value, 10) : 0, target: TARGET_SCHEMA_VERSION } });
    } catch {
      return c.json({ ok: true, data: { initialized: false, schemaVersion: 0, target: TARGET_SCHEMA_VERSION } });
    }
  });

  return app;
}
