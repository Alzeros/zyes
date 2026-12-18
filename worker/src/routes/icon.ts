import { Hono } from 'hono';
import type { Env } from '../types';
import { tokenFromRequest, verifyQueryToken } from '../auth';

// Mounted under /api/icon. Auth-gated (JWT accepted from either the
// Authorization header OR the `t` query param — <img> can't set headers, so the
// frontend appends ?t=<jwt>). Streams a cached favicon fetched server-side.
//
// Cache strategy: Workers Cache API (caches.default). Keyed by target hostname.
// On miss we fetch the favicon sources in order (icon.horse → Google →
// DuckDuckGo → the site's own /favicon.ico as a last resort), store the first
// 200 image body in the edge cache for `CACHE_TTL`, and return the bytes.
// Cache hits return the stored Response directly — no upstream fetch.
// Long-tail eviction is fine: favicons are regenerable.
//
// Privacy win: the upstream favicon providers see Cloudflare's edge IP, never
// the user's browser IP.

// Cache API keys must be valid absolute URLs, so use a synthetic internal host.
const CACHE_HOST = 'https://zyes.internal/icon';
const CACHE_TTL = 30 * 24 * 60 * 60; // 30 days, in seconds (max-age header)
// Guard the server-side favicon fetch against SSRF: only public http(s) hosts.
function isBlockedIconHost(rawHost: string): boolean {
  const h = rawHost.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.internal') || h === '::1') return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) || /^0\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^f[cd]00:/i.test(h) || /^fe80:/i.test(h)) return true;
  return false;
}


// Upstream sources by id. The auto chain walks them in this order (the site's
// own /favicon.ico last: no third-party dependency, but often low-res). The
// client may pin ONE source via ?s=<id> — the icon picker offers this because
// the auto chain takes the FIRST 200, and e.g. icon.horse answers 200 with a
// generated letter placeholder for sites it doesn't know, shadowing a real
// icon another source has. Ids are shared with src/lib/utils.ts
// FAVICON_SOURCES_UI and the Node backend.
const SOURCES_BY_ID = (host: string): Record<string, string> => ({
  iconhorse: `https://icon.horse/icon/${host}`,
  google: `https://www.google.com/s2/favicons?domain=${host}&sz=64`,
  ddg: `https://icons.duckduckgo.com/ip3/${host}.ico`,
  site: `https://${host}/favicon.ico`,
});

export function iconRoutes(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();

  app.get('/', async (c) => {
    // Token check: <img> requests carry ?t=<jwt>; verify it. (The /api/* auth
    // gate in index.ts also reads `t`, but double-checking here keeps this
    // route self-contained for GET-with-no-header cases.)
    const tok = tokenFromRequest(c);
    if (!tok || !(await verifyQueryToken(tok, c.env.JWT_SECRET))) {
      return c.json({ ok: false, error: 'Unauthorized', code: 'UNAUTHORIZED' }, 401);
    }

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

    // Pinned source (?s=<id>): fetch ONLY that upstream; unknown/absent id
    // walks the auto chain. Pinned lookups cache under their own key so
    // switching sources never fights the auto entry.
    const byId = SOURCES_BY_ID(host);
    const sParam = c.req.query('s') || '';
    // hasOwnProperty guard: a bare byId[sParam] would resolve inherited keys
    // like "constructor" to a function and feed it to fetch().
    const pinned = Object.prototype.hasOwnProperty.call(byId, sParam) ? byId[sParam] : undefined;
    const sources = pinned ? [pinned] : Object.values(byId);

    const cacheKey = new Request(`${CACHE_HOST}/${encodeURIComponent(host)}${pinned ? `--${sParam}` : ''}`);
    const cache = caches.default;

    // Cache hit: return as-is (already carries Content-Type + Cache-Control).
    const cached = await cache.match(cacheKey);
    if (cached) return cached.clone();

    // Miss: try each source, return the first 200 with a readable body.
    for (const src of sources) {
      try {
        const up = await fetch(src, {
          // Let Cloudflare also cache the upstream response so repeated misses
        // before we store our own don't hammer the provider.
          cf: { cacheTtl: CACHE_TTL, cacheEverything: true },
        });
        if (!up.ok || up.status !== 200) continue;
        const contentType = up.headers.get('Content-Type') || 'image/x-icon';
        // A site's own /favicon.ico may 200 with an HTML body (SPA catch-all
        // routes). Only accept image-ish payloads so a page never gets cached
        // as an icon for 30 days.
        if (!/^image\/|^application\/octet-stream/i.test(contentType)) continue;
        const body = await up.arrayBuffer();
        if (body.byteLength === 0) continue;
        const res = new Response(body, {
          status: 200,
          headers: {
            'Content-Type': contentType,
            'Cache-Control': `public, max-age=${CACHE_TTL}, immutable`,
          },
        });
        // Store a clone (put consumes the body) and return the other clone.
        c.executionCtx.waitUntil(cache.put(cacheKey, res.clone()));
        return res;
      } catch {
        // network error on this source — try the next
      }
    }

    // All sources failed: 404. The client <img onerror> then advances to the
    // direct multi-source fallback list (legacy behaviour).
    return c.notFound();
  });

  return app;
}
