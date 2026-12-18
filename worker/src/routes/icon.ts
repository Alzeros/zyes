import { Hono } from 'hono';
import type { Env } from '../types';
import {
  ICON_FETCH_TIMEOUT_MS,
  ICON_SECURITY_HEADERS,
  MAX_ICON_BYTES,
  fetchWithSafeRedirects,
  isAllowedIconContentType,
  isBlockedIconHost,
  readBoundedBody,
} from '../../../src/lib/iconGuard';

// Mounted under /api/icon. Auth-gated (Authorization: Bearer JWT in index.ts).
// Streams a cached favicon fetched server-side via Cloudflare Cache API.

// Cache API keys must be valid absolute URLs, so use a synthetic internal host.
// v2 busts entries cached before icon.horse switched to fallback=404.
const CACHE_HOST = 'https://zyes.internal/icon-v2';
const CACHE_TTL = 30 * 24 * 60 * 60; // 30 days, in seconds (max-age header)

// Upstream sources by id. Mirrors server/routes/icon.routes.ts and
// src/lib/utils.ts FAVICON_SOURCES_UI.
const SOURCES_BY_ID = (host: string): Record<string, string> => ({
  iconhorse: `https://icon.horse/icon/${host}?fallback=404`,
  google: `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64`,
  ddg: `https://icons.duckduckgo.com/ip3/${host}.ico`,
  site: `https://${host}/favicon.ico`,
});

function withSecurityHeaders(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(ICON_SECURITY_HEADERS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}

export function iconRoutes(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();

  app.get('/', async (c) => {
    const target = c.req.query('url');
    if (!target) return c.json({ ok: false, error: 'Missing url', code: 'BAD_REQUEST' }, 400);

    let parsed: URL;
    try {
      parsed = new URL(target);
    } catch {
      return c.json({ ok: false, error: 'Invalid url', code: 'BAD_REQUEST' }, 400);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return c.json({ ok: false, error: 'Only http(s) URLs allowed', code: 'BAD_REQUEST' }, 400);
    }
    const host = parsed.hostname;
    if (!host || isBlockedIconHost(host)) {
      return c.json({ ok: false, error: 'Private or invalid URL host', code: 'BAD_REQUEST' }, 400);
    }

    const byId = SOURCES_BY_ID(host);
    const sParam = c.req.query('s') || '';
    // hasOwnProperty guard: a bare byId[sParam] would resolve inherited keys
    // like "constructor" to a function and feed it to fetch().
    const pinned = Object.prototype.hasOwnProperty.call(byId, sParam) ? byId[sParam] : undefined;
    const sources = pinned ? [pinned] : Object.values(byId);

    const cacheKey = new Request(`${CACHE_HOST}/${encodeURIComponent(host)}${pinned ? `--${sParam}` : ''}`);
    const cache = caches.default;

    const cached = await cache.match(cacheKey);
    if (cached) return withSecurityHeaders(cached.clone());

    // Miss: try each source, return the first 200 with a valid bounded image body.
    for (const src of sources) {
      try {
        const up = await fetchWithSafeRedirects(src, {
          signal: AbortSignal.timeout(ICON_FETCH_TIMEOUT_MS),
          cf: { cacheTtl: CACHE_TTL, cacheEverything: true },
        } as RequestInit);
        if (!up) continue;
        // Extra guard in case a provider ignores ?fallback=404 and still returns
        // a generated placeholder image.
        if (up.headers.get('x-icon-fallback') === 'true') {
          try { await up.body?.cancel(); } catch {}
          continue;
        }
        if (!up.ok || up.status !== 200) {
          try { await up.body?.cancel(); } catch {}
          continue;
        }
        const contentType = up.headers.get('Content-Type') || 'image/x-icon';
        if (!isAllowedIconContentType(contentType)) {
          try { await up.body?.cancel(); } catch {}
          continue;
        }
        const body = await readBoundedBody(up, MAX_ICON_BYTES);
        if (!body) continue;
        const res = new Response(body, {
          status: 200,
          headers: {
            'Content-Type': contentType,
            'Cache-Control': `public, max-age=${CACHE_TTL}, immutable`,
            ...ICON_SECURITY_HEADERS,
          },
        });
        c.executionCtx.waitUntil(cache.put(cacheKey, res.clone()));
        return res;
      } catch {
        // network error / timeout on this source — try the next
      }
    }

    // All sources failed: 404. The client <img onerror> then advances to its
    // direct multi-source fallback list.
    return c.notFound();
  });

  return app;
}
