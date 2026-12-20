import type { FastifyInstance } from 'fastify';
import type { Bookmark } from '../types.js';
import * as store from '../services/store.service.js';

function isValidHttpUrl(url: string): boolean {
  try {
    const parsedUrl = new URL(url);
    return parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:';
  } catch {
    return false;
  }
}

export async function bookmarkRoutes(fastify: FastifyInstance): Promise<void> {
  // GET /api/bookmarks
  fastify.get('/', async (request) => {
    const { categoryId } = request.query as { categoryId?: string };
    const data = store.getData();
    let bookmarks = [...data.bookmarks].sort((a, b) => a.sortOrder - b.sortOrder);
    if (categoryId !== undefined) {
      bookmarks = bookmarks.filter((b) => b.categoryId === categoryId);
    }
    return { ok: true, data: bookmarks };
  });

  // POST /api/bookmarks
  fastify.post('/', async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const url = typeof body.url === 'string' ? body.url : '';
    const categoryId = typeof body.categoryId === 'string' ? body.categoryId : '';

    if (!title) {
      return reply.status(400).send({ ok: false, error: 'title is required', code: 'BAD_REQUEST' });
    }
    if (!url || !isValidHttpUrl(url)) {
      return reply.status(400).send({ ok: false, error: 'Invalid URL (only http/https allowed)', code: 'INVALID_URL' });
    }
    if (body.displayMode !== undefined && body.displayMode !== 'compact' && body.displayMode !== 'detail') {
      return reply.status(400).send({ ok: false, error: 'Invalid displayMode', code: 'INVALID_MODE' });
    }
    if (body.openTarget !== undefined && body.openTarget !== 'new' && body.openTarget !== 'self') {
      return reply.status(400).send({ ok: false, error: 'Invalid openTarget', code: 'INVALID_TARGET' });
    }
    if (body.description !== undefined && typeof body.description !== 'string') {
      return reply.status(400).send({ ok: false, error: 'Invalid description', code: 'BAD_REQUEST' });
    }
    if (body.pinned !== undefined && typeof body.pinned !== 'boolean') {
      return reply.status(400).send({ ok: false, error: 'Invalid pinned', code: 'BAD_REQUEST' });
    }
    if (body.icon !== undefined && body.icon !== null && typeof body.icon !== 'string') {
      return reply.status(400).send({ ok: false, error: 'Invalid icon', code: 'BAD_REQUEST' });
    }

    const data = store.getData();
    const sortOrder = data.bookmarks.filter((b) => b.categoryId === categoryId).length;
    const bookmark = store.addBookmark({
      categoryId,
      title,
      url,
      description: typeof body.description === 'string' ? body.description.trim() : '',
      pinned: body.pinned === true,
      icon: typeof body.icon === 'string' && body.icon ? body.icon : null,
      openTarget: body.openTarget === 'self' ? 'self' : 'new',
      displayMode: body.displayMode === 'detail' ? 'detail' : 'compact',
      sortOrder,
    });
    return { ok: true, data: bookmark };
  });

  // PUT /api/bookmarks/:id
  fastify.put('/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as Record<string, unknown>;
    const patch: Partial<Pick<Bookmark, 'categoryId' | 'title' | 'url' | 'description' | 'icon' | 'openTarget' | 'displayMode' | 'pinned' | 'sortOrder'>> = {};

    if (body.categoryId !== undefined) {
      if (typeof body.categoryId !== 'string') {
        return reply.status(400).send({ ok: false, error: 'Invalid categoryId', code: 'BAD_REQUEST' });
      }
      patch.categoryId = body.categoryId;
    }
    if (body.title !== undefined) {
      if (typeof body.title !== 'string' || !body.title.trim()) {
        return reply.status(400).send({ ok: false, error: 'Invalid title', code: 'BAD_REQUEST' });
      }
      patch.title = body.title.trim();
    }
    if (body.url !== undefined) {
      if (typeof body.url !== 'string' || !isValidHttpUrl(body.url)) {
        return reply.status(400).send({ ok: false, error: 'Invalid URL (only http/https allowed)', code: 'INVALID_URL' });
      }
      patch.url = body.url;
    }
    if (body.description !== undefined) {
      if (typeof body.description !== 'string') {
        return reply.status(400).send({ ok: false, error: 'Invalid description', code: 'BAD_REQUEST' });
      }
      patch.description = body.description.trim();
    }
    if (body.icon !== undefined) {
      if (body.icon !== null && typeof body.icon !== 'string') {
        return reply.status(400).send({ ok: false, error: 'Invalid icon', code: 'BAD_REQUEST' });
      }
      patch.icon = body.icon;
    }
    if (body.pinned !== undefined) {
      if (typeof body.pinned !== 'boolean') {
        return reply.status(400).send({ ok: false, error: 'Invalid pinned', code: 'BAD_REQUEST' });
      }
      patch.pinned = body.pinned;
    }
    if (body.displayMode !== undefined) {
      if (body.displayMode !== 'compact' && body.displayMode !== 'detail') {
        return reply.status(400).send({ ok: false, error: 'Invalid displayMode', code: 'INVALID_MODE' });
      }
      patch.displayMode = body.displayMode;
    }
    if (body.openTarget !== undefined) {
      if (body.openTarget !== 'new' && body.openTarget !== 'self') {
        return reply.status(400).send({ ok: false, error: 'Invalid openTarget', code: 'INVALID_TARGET' });
      }
      patch.openTarget = body.openTarget;
    }
    if (body.sortOrder !== undefined) {
      if (typeof body.sortOrder !== 'number' || !Number.isFinite(body.sortOrder)) {
        return reply.status(400).send({ ok: false, error: 'Invalid sortOrder', code: 'BAD_REQUEST' });
      }
      patch.sortOrder = body.sortOrder;
    }

    const bookmark = store.updateBookmark(id, patch);
    if (!bookmark) {
      return reply.status(404).send({ ok: false, error: 'Bookmark not found', code: 'NOT_FOUND' });
    }
    return { ok: true, data: bookmark };
  });

  // DELETE /api/bookmarks/:id
  fastify.delete('/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const deleted = store.deleteBookmark(id);
    if (!deleted) {
      return reply.status(404).send({ ok: false, error: 'Bookmark not found', code: 'NOT_FOUND' });
    }
    return { ok: true, data: { deleted: true } };
  });

  // PUT /api/bookmarks/reorder — bulk update sortOrder across many bookmarks.
  fastify.put('/reorder', async (request, reply) => {
    const body = (request.body ?? {}) as { items?: { id: string; sortOrder: number }[] };
    if (!Array.isArray(body.items)) {
      return reply.status(400).send({ ok: false, error: 'Invalid payload', code: 'INVALID_PAYLOAD' });
    }
    store.reorderBookmarks(body.items);
    return { ok: true, data: { reordered: true } };
  });

  // PUT /api/bookmarks/reassign — bulk set categoryId + sortOrder across many
  // bookmarks. Used for cross-category drag: each entry pins a card to a group.
  fastify.put('/reassign', async (request, reply) => {
    const body = (request.body ?? {}) as {
      items?: { id: string; categoryId: string; sortOrder: number }[];
    };
    if (!Array.isArray(body.items)) {
      return reply.status(400).send({ ok: false, error: 'Invalid payload', code: 'INVALID_PAYLOAD' });
    }
    store.reassignBookmarks(body.items);
    return { ok: true, data: { reassigned: body.items.length } };
  });
}
