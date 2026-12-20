import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { isJwtSecretValid, verifyToken, tokenFromRequest } from './auth';
import { ensureSchema } from './migrations';
import type { Env } from './types';
import { authRoutes } from './routes/auth';
import { bookmarkRoutes } from './routes/bookmarks';
import { categoryRoutes } from './routes/categories';
import { searchRoutes } from './routes/search';
import { settingsRoutes } from './routes/settings';
import { initRoutes } from './routes/init';
import { iconRoutes } from './routes/icon';
import { dataRoutes } from './routes/data';
import { statsRoutes } from './routes/stats';

const app = new Hono<{ Bindings: Env }>();

// Same-origin by default; set CORS_ORIGINS (comma-separated) for explicit
// cross-origin frontends instead of reflecting arbitrary Origins.
app.use('*', cors({
  origin: (origin, c) => {
    const allow = String((c.env as Env).CORS_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!origin || !allow.length) return null;
    return allow.includes(origin) ? origin : null;
  },
  credentials: true,
}));

const PUBLIC_PATHS = new Set(['/api/auth/login']);
// GET-only public reads: non-sensitive display state, so the login screen can
// render a custom site logo before auth. PUT on the same paths stays gated.
const PUBLIC_GET = ['/api/search/engines', '/api/settings/view'];

function isPublic(method: string, url: string): boolean {
  const path = url.split('?')[0];
  if (PUBLIC_PATHS.has(path)) return true;
  if (method === 'GET' && PUBLIC_GET.some((p) => path === p || path.startsWith(`${p}/`))) return true;
  if (!path.startsWith('/api/')) return true; // static assets handled by [assets] binding
  return false;
}

// Schema self-heal runs for EVERY /api request, including public GETs — a
// fresh DB must have tables before the login page queries settings/engines.
// /api/init stays reachable even when a migration fails so it can diagnose
// and force a retry; everything else gets 503 rather than confusing SQL errors.
// Auth requires Authorization: Bearer (query-param tokens are no longer
// accepted so JWTs never leak into URLs, history, or Referer headers).
app.use('/api/*', async (c, next) => {
  let schemaOk = true;
  let schemaError = '';
  try {
    const result = await ensureSchema(c.env);
    schemaOk = result.ok;
    if (!schemaOk) {
      schemaError = result.steps.filter((s) => !s.ok).map((s) => 'v' + s.v + ': ' + s.error).join('; ');
    }
  } catch (e) {
    schemaOk = false;
    schemaError = String(e);
    console.error('ensureSchema threw:', String(e));
  }
  const path = c.req.path;
  const isInit = path === '/api/init' || path.startsWith('/api/init/');
  // Login never touches D1 (password + JWT both come from env), so it must
  // stay reachable when a migration fails — otherwise nobody can obtain the
  // token needed by POST /api/init to retry the migration.
  const bypassSchemaFailure = isInit || path === '/api/auth/login';
  if (!schemaOk && !bypassSchemaFailure) {
    return c.json({ ok: false, error: 'Database schema is not ready', code: 'SCHEMA_NOT_READY', data: { detail: schemaError } }, 503);
  }
  if (isPublic(c.req.method, path)) return next();
  if (!isJwtSecretValid(c.env.JWT_SECRET)) {
    return c.json({ ok: false, error: 'Server not initialized. Set JWT_SECRET to a random string of at least 32 characters.', code: 'NOT_INITIALIZED' }, 503);
  }
  const token = tokenFromRequest(c);
  if (!token) return c.json({ ok: false, error: 'Unauthorized', code: 'UNAUTHORIZED' }, 401);
  if (!(await verifyToken(token, c.env.JWT_SECRET))) {
    return c.json({ ok: false, error: 'Unauthorized', code: 'UNAUTHORIZED' }, 401);
  }
  return next();
});

// Route modules.
app.route('/api/auth', authRoutes());
app.route('/api/bookmarks', bookmarkRoutes());
app.route('/api/categories', categoryRoutes());
app.route('/api/search', searchRoutes());
app.route('/api/settings', settingsRoutes());
app.route('/api/init', initRoutes());
app.route('/api/icon', iconRoutes());
app.route('/api/data', dataRoutes());
app.route('/api/stats', statsRoutes());

// SPA fallback: any non-/api path serves the built client via the assets binding.
// Workers Assets returns a raw 404 for unknown paths (e.g. an installed PWA's
// old "/share" share-target action), so fall back to index.html for HTML
// navigations while keeping missing static files as real 404s.
app.get('*', async (c) => {
  const res = await c.env.ASSETS.fetch(c.req.raw);
  if (res.status !== 404) return res;
  const isShareRoute = c.req.path === '/share';
  const wantsHtml = (c.req.header('accept') || '').includes('text/html');
  if (!isShareRoute && !wantsHtml) return res;
  const rootUrl = new URL('/', c.req.url);
  return c.env.ASSETS.fetch(new Request(rootUrl.toString(), c.req.raw));
});

export default app;
