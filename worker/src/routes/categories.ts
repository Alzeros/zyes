import { Hono } from 'hono';
import { nanoid } from 'nanoid';
import type { Category } from '../../../src/lib/types';
import type { Env } from '../types';
import { dbOf } from '../db';

// Mounted under /api/categories. Mirrors server/routes/category.routes.ts.
export function categoryRoutes(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();

  // GET /api/categories (sorted by sortOrder)
  app.get('/', async (c) => {
    const categories = await dbOf(c.env).allCategories();
    return c.json({ ok: true, data: categories });
  });

  // POST /api/categories
  app.post('/', async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body || typeof body !== 'object') {
      return c.json({ ok: false, error: 'Invalid JSON body', code: 'BAD_REQUEST' }, 400);
    }
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) {
      return c.json({ ok: false, error: 'name is required', code: 'BAD_REQUEST' }, 400);
    }
    if (body.displayMode !== undefined && body.displayMode !== 'compact' && body.displayMode !== 'detail') {
      return c.json({ ok: false, error: 'Invalid displayMode', code: 'INVALID_MODE' }, 400);
    }
    if (body.icon !== undefined && typeof body.icon !== 'string') {
      return c.json({ ok: false, error: 'Invalid icon', code: 'BAD_REQUEST' }, 400);
    }
    const db = dbOf(c.env);
    // Next sort index = current count (append at end), mirroring the server.
    const existing = await db.allCategories();
    const sortOrder = existing.length;
    const category = await db.insertCategory(
      {
        name,
        icon: typeof body.icon === 'string' ? body.icon : '',
        sortOrder,
        displayMode: body.displayMode === 'compact' || body.displayMode === 'detail' ? body.displayMode : 'detail',
        createdAt: new Date().toISOString(),
      },
      nanoid(10)
    );
    return c.json({ ok: true, data: category });
  });

  // PUT /api/categories/reorder (static path before /:id)
  app.put('/reorder', async (c) => {
    const body = await c.req.json<{ items?: { id: string; sortOrder: number }[] }>().catch(() => null);
    if (!Array.isArray(body?.items)) {
      return c.json({ ok: false, error: 'items must be an array', code: 'BAD_REQUEST' }, 400);
    }
    await dbOf(c.env).reorderCategories(body.items);
    return c.json({ ok: true, data: { updated: body.items.length } });
  });

  // PUT /api/categories/:id
  app.put('/:id', async (c) => {
    const id = c.req.param('id');
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body || typeof body !== 'object') {
      return c.json({ ok: false, error: 'Invalid JSON body', code: 'BAD_REQUEST' }, 400);
    }
    const patch: Partial<Category> = {};
    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || !body.name.trim()) {
        return c.json({ ok: false, error: 'Invalid name', code: 'BAD_REQUEST' }, 400);
      }
      patch.name = body.name.trim();
    }
    if (body.icon !== undefined) {
      if (typeof body.icon !== 'string') {
        return c.json({ ok: false, error: 'Invalid icon', code: 'BAD_REQUEST' }, 400);
      }
      patch.icon = body.icon;
    }
    if (body.sortOrder !== undefined) {
      if (typeof body.sortOrder !== 'number' || !Number.isFinite(body.sortOrder)) {
        return c.json({ ok: false, error: 'Invalid sortOrder', code: 'BAD_REQUEST' }, 400);
      }
      patch.sortOrder = body.sortOrder;
    }
    if (body.displayMode !== undefined) {
      if (body.displayMode !== 'compact' && body.displayMode !== 'detail') {
        return c.json({ ok: false, error: 'Invalid displayMode', code: 'INVALID_MODE' }, 400);
      }
      patch.displayMode = body.displayMode;
    }
    const updated = await dbOf(c.env).updateCategory(id, patch);
    if (!updated) return c.json({ ok: false, error: 'Category not found', code: 'NOT_FOUND' }, 404);
    return c.json({ ok: true, data: updated });
  });

  // DELETE /api/categories/:id?strategy=move|cascade
  app.delete('/:id', async (c) => {
    const id = c.req.param('id');
    const strategy = c.req.query('strategy') === 'cascade' ? 'cascade' : 'move';
    const deleted = await dbOf(c.env).deleteCategory(id, strategy);
    if (!deleted) return c.json({ ok: false, error: 'Category not found', code: 'NOT_FOUND' }, 404);
    return c.json({ ok: true, data: { deleted: true } });
  });

  return app;
}
