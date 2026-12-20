import { Hono } from 'hono';
import { nanoid } from 'nanoid';
import type { Bookmark } from '../../../src/lib/types';
import type { Env } from '../types';
import { dbOf } from '../db';

function isValidHttpUrl(url: string): boolean {
  try {
    const parsedUrl = new URL(url);
    return parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:';
  } catch {
    return false;
  }
}

// Mounted under /api/bookmarks. Mirrors server/routes/bookmark.routes.ts.
export function bookmarkRoutes(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();

  // GET /api/bookmarks[?categoryId=]
  app.get('/', async (c) => {
    const db = dbOf(c.env);
    const categoryId = c.req.query('categoryId');
    const bookmarks =
      categoryId !== undefined ? await db.bookmarksByCategory(categoryId) : await db.allBookmarks();
    return c.json({ ok: true, data: bookmarks });
  });

  // POST /api/bookmarks
  app.post('/', async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body || typeof body !== 'object') {
      return c.json({ ok: false, error: 'Invalid JSON body', code: 'BAD_REQUEST' }, 400);
    }
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const url = typeof body.url === 'string' ? body.url : '';
    const categoryId = typeof body.categoryId === 'string' ? body.categoryId : '';
    if (!title) {
      return c.json({ ok: false, error: 'title is required', code: 'BAD_REQUEST' }, 400);
    }
    if (!url || !isValidHttpUrl(url)) {
      return c.json({ ok: false, error: 'Invalid URL (only http/https allowed)', code: 'INVALID_URL' }, 400);
    }
    if (body.displayMode !== undefined && body.displayMode !== 'compact' && body.displayMode !== 'detail') {
      return c.json({ ok: false, error: 'Invalid displayMode', code: 'INVALID_MODE' }, 400);
    }
    if (body.openTarget !== undefined && body.openTarget !== 'new' && body.openTarget !== 'self') {
      return c.json({ ok: false, error: 'Invalid openTarget', code: 'INVALID_TARGET' }, 400);
    }
    if (body.description !== undefined && typeof body.description !== 'string') {
      return c.json({ ok: false, error: 'Invalid description', code: 'BAD_REQUEST' }, 400);
    }
    if (body.pinned !== undefined && typeof body.pinned !== 'boolean') {
      return c.json({ ok: false, error: 'Invalid pinned', code: 'BAD_REQUEST' }, 400);
    }
    if (body.icon !== undefined && body.icon !== null && typeof body.icon !== 'string') {
      return c.json({ ok: false, error: 'Invalid icon', code: 'BAD_REQUEST' }, 400);
    }

    const db = dbOf(c.env);
    const sortOrder = await db.nextSortOrder(categoryId);
    const now = new Date().toISOString();
    const bookmark = await db.insertBookmark(
      {
        categoryId,
        title,
        url,
        description: typeof body.description === 'string' ? body.description.trim() : '',
        pinned: body.pinned === true,
        icon: typeof body.icon === 'string' && body.icon ? body.icon : null,
        openTarget: body.openTarget === 'self' ? 'self' : 'new',
        displayMode: body.displayMode === 'detail' ? 'detail' : 'compact',
        sortOrder,
        createdAt: now,
        updatedAt: now,
      },
      nanoid(10)
    );
    return c.json({ ok: true, data: bookmark });
  });

  // PUT /api/bookmarks/reorder (static path declared before /:id)
  app.put('/reorder', async (c) => {
    const body = await c.req.json<{ items?: { id: string; sortOrder: number }[] }>().catch(() => null);
    if (!body?.items || !Array.isArray(body.items)) {
      return c.json({ ok: false, error: 'Invalid payload', code: 'INVALID_PAYLOAD' }, 400);
    }
    await dbOf(c.env).reorderBookmarks(body.items);
    return c.json({ ok: true, data: { reordered: true } });
  });

  // PUT /api/bookmarks/reassign (static path declared before /:id)
  app.put('/reassign', async (c) => {
    const body = await c.req.json<{ items?: { id: string; categoryId: string; sortOrder: number }[] }>().catch(() => null);
    if (!body?.items || !Array.isArray(body.items)) {
      return c.json({ ok: false, error: 'Invalid payload', code: 'INVALID_PAYLOAD' }, 400);
    }
    await dbOf(c.env).reassignBookmarks(body.items);
    return c.json({ ok: true, data: { reassigned: body.items.length } });
  });

  // PUT /api/bookmarks/:id
  app.put('/:id', async (c) => {
    const id = c.req.param('id');
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body || typeof body !== 'object') {
      return c.json({ ok: false, error: 'Invalid JSON body', code: 'BAD_REQUEST' }, 400);
    }
    const patch: Partial<Bookmark> = {};
    if (body.categoryId !== undefined) {
      if (typeof body.categoryId !== 'string') {
        return c.json({ ok: false, error: 'Invalid categoryId', code: 'BAD_REQUEST' }, 400);
      }
      patch.categoryId = body.categoryId;
    }
    if (body.title !== undefined) {
      if (typeof body.title !== 'string' || !body.title.trim()) {
        return c.json({ ok: false, error: 'Invalid title', code: 'BAD_REQUEST' }, 400);
      }
      patch.title = body.title.trim();
    }
    if (body.url !== undefined) {
      if (typeof body.url !== 'string' || !isValidHttpUrl(body.url)) {
        return c.json({ ok: false, error: 'Invalid URL (only http/https allowed)', code: 'INVALID_URL' }, 400);
      }
      patch.url = body.url;
    }
    if (body.description !== undefined) {
      if (typeof body.description !== 'string') {
        return c.json({ ok: false, error: 'Invalid description', code: 'BAD_REQUEST' }, 400);
      }
      patch.description = body.description.trim();
    }
    if (body.icon !== undefined) {
      if (body.icon !== null && typeof body.icon !== 'string') {
        return c.json({ ok: false, error: 'Invalid icon', code: 'BAD_REQUEST' }, 400);
      }
      patch.icon = body.icon;
    }
    if (body.pinned !== undefined) {
      if (typeof body.pinned !== 'boolean') {
        return c.json({ ok: false, error: 'Invalid pinned', code: 'BAD_REQUEST' }, 400);
      }
      patch.pinned = body.pinned;
    }
    // Reject unknown enum values rather than hitting a DB CHECK constraint (500).
    if (body.displayMode !== undefined) {
      if (body.displayMode !== 'compact' && body.displayMode !== 'detail') {
        return c.json({ ok: false, error: 'Invalid displayMode', code: 'INVALID_MODE' }, 400);
      }
      patch.displayMode = body.displayMode;
    }
    if (body.openTarget !== undefined) {
      if (body.openTarget !== 'new' && body.openTarget !== 'self') {
        return c.json({ ok: false, error: 'Invalid openTarget', code: 'INVALID_TARGET' }, 400);
      }
      patch.openTarget = body.openTarget;
    }
    if (body.sortOrder !== undefined) {
      if (typeof body.sortOrder !== 'number' || !Number.isFinite(body.sortOrder)) {
        return c.json({ ok: false, error: 'Invalid sortOrder', code: 'BAD_REQUEST' }, 400);
      }
      patch.sortOrder = body.sortOrder;
    }
    const updated = await dbOf(c.env).updateBookmark(id, patch);
    if (!updated) return c.json({ ok: false, error: 'Bookmark not found', code: 'NOT_FOUND' }, 404);
    return c.json({ ok: true, data: updated });
  });

  // DELETE /api/bookmarks/:id
  app.delete('/:id', async (c) => {
    const id = c.req.param('id');
    const deleted = await dbOf(c.env).deleteBookmark(id);
    if (!deleted) return c.json({ ok: false, error: 'Bookmark not found', code: 'NOT_FOUND' }, 404);
    return c.json({ ok: true, data: { deleted: true } });
  });

  return app;
}
