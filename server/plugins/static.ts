import type { FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import fp from 'fastify-plugin';

async function staticPlugin(fastify: FastifyInstance): Promise<void> {
  // In production, client build is at dist/client/ relative to project root
  const clientDir = resolve(process.cwd(), 'dist/client');

  if (!existsSync(clientDir)) {
    fastify.get('/', async () => {
      return { ok: true, message: 'zyes API server running. Frontend not built yet.' };
    });
    return;
  }

  await fastify.register(fastifyStatic, {
    root: clientDir,
    prefix: '/',
    decorateReply: true,
  });

  // SPA fallback: serve index.html for all non-API routes
  fastify.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api/')) {
      return reply.status(404).send({ ok: false, error: 'Not found', code: 'NOT_FOUND' });
    }
    return reply.sendFile('index.html');
  });
}

// Without fp(), both the @fastify/static decorator and setNotFoundHandler
// stay trapped in this plugin scope, so unknown /api/* requests fall through
// to Fastify's default 404 instead of the app's JSON error shape.
export default fp(staticPlugin, { name: 'zyes-static' });
