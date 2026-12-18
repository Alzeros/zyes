import type { FastifyInstance } from 'fastify';
import type { Category } from '../types.js';
import * as store from '../services/store.service.js';

export async function categoryRoutes(fastify: FastifyInstance): Promise<void> {
  // GET /api/categories
  fastify.get('/', async () => {
    const data = store.getData();
    const sorted = [...data.categories].sort((a, b) => a.sortOrder - b.sortOrder);
    return { ok: true, data: sorted };
  });

  // POST /api/categories
  fastify.post('/', async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) {
      return reply.status(400).send({ ok: false, error: 'name is required', code: 'BAD_REQUEST' });
    }
    if (body.displayMode !== undefined && body.displayMode !== 'compact' && body.displayMode !== 'detail') {
      return reply.status(400).send({ ok: false, error: 'Invalid displayMode', code: 'INVALID_MODE' });
    }
    if (body.icon !== undefined && typeof body.icon !== 'string') {
      return reply.status(400).send({ ok: false, error: 'Invalid icon', code: 'BAD_REQUEST' });
    }
    const data = store.getData();
    const sortOrder = data.categories.length;
    const category = store.addCategory({
      name,
      icon: typeof body.icon === 'string' ? body.icon : '',
      displayMode: body.displayMode === 'compact' || body.displayMode === 'detail' ? body.displayMode : 'detail',
      sortOrder,
    });
    return { ok: true, data: category };
  });

  // PUT /api/categories/reorder — must precede /:id (static path vs param).
  fastify.put('/reorder', async (request, reply) => {
    const body = (request.body ?? {}) as { items?: { id: string; sortOrder: number }[] };
    if (!Array.isArray(body.items)) {
      return reply.status(400).send({ ok: false, error: 'items must be an array', code: 'BAD_REQUEST' });
    }
    store.reorderCategories(body.items);
    return { ok: true, data: { updated: body.items.length } };
  });

  // PUT /api/categories/:id
  fastify.put('/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as Record<string, unknown>;
    const patch: Partial<Pick<Category, 'name' | 'icon' | 'sortOrder' | 'displayMode'>> = {};
    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || !body.name.trim()) {
        return reply.status(400).send({ ok: false, error: 'Invalid name', code: 'BAD_REQUEST' });
      }
      patch.name = body.name.trim();
    }
    if (body.icon !== undefined) {
      if (typeof body.icon !== 'string') {
        return reply.status(400).send({ ok: false, error: 'Invalid icon', code: 'BAD_REQUEST' });
      }
      patch.icon = body.icon;
    }
    if (body.sortOrder !== undefined) {
      if (typeof body.sortOrder !== 'number' || !Number.isFinite(body.sortOrder)) {
        return reply.status(400).send({ ok: false, error: 'Invalid sortOrder', code: 'BAD_REQUEST' });
      }
      patch.sortOrder = body.sortOrder;
    }
    if (body.displayMode !== undefined) {
      if (body.displayMode !== 'compact' && body.displayMode !== 'detail') {
        return reply.status(400).send({ ok: false, error: 'Invalid displayMode', code: 'INVALID_MODE' });
      }
      patch.displayMode = body.displayMode;
    }
    const category = store.updateCategory(id, patch);
    if (!category) {
      return reply.status(404).send({ ok: false, error: 'Category not found', code: 'NOT_FOUND' });
    }
    return { ok: true, data: category };
  });

  // DELETE /api/categories/:id
  fastify.delete('/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const { strategy } = request.query as { strategy?: string };
    const deleted = store.deleteCategory(id, strategy === 'cascade' ? 'cascade' : 'move');
    if (!deleted) {
      return reply.status(404).send({ ok: false, error: 'Category not found', code: 'NOT_FOUND' });
    }
    return { ok: true, data: { deleted: true } };
  });
}
