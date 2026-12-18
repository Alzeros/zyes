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
// v2 busts entries cached before icon.horse switched to fallback=404 (those
// could contain the old generated letter placeholder).
const CACHE_HOST = 'https://zyes.internal/icon-v2';
const CACHE_TTL = 30 * 24 * 60 * 60; // 30 days, in seconds (max-age header)
// Guard the favicon proxy against SSRF. Literal addresses are fully parsed
// (including IPv4-mapped IPv6) instead of matched by string prefix. DNS names
// are intentionally not resolved here: the Worker cannot do arbitrary DNS.
function parseIpv4(host: string): number[] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

function isPrivateIpv4(o: number[]): boolean {
  const [a, b] = o;
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224 // multicast / reserved
  );
}

function parseIpv6(raw: string): number[] | null {
  let h = raw.replace(/^\[|\]$/g, '').toLowerCase();
  const lastColon = h.lastIndexOf(':');
  const tail = h.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseIpv4(tail);
    if (!v4) return null;
    h = h.slice(0, lastColon + 1) + ((v4[0] << 8) | v4[1]).toString(16) + ':' + ((v4[2] << 8) | v4[3]).toString(16);
  }
  const dbl = h.indexOf('::');
  let groups: string[];
  if (dbl >= 0) {
    const left = h.slice(0, dbl).split(':').filter(Boolean);
    const right = h.slice(dbl + 2).split(':').filter(Boolean);
    if (left.length + right.length > 7) return null;
    groups = [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
  } else {
    groups = h.split(':').filter(Boolean);
    if (groups.length !== 8) return null;
  }
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  const bytes: number[] = [];
  for (const g of groups) {
    const n = parseInt(g, 16);
    bytes.push(n >> 8, n & 0xff);
  }
  return bytes;
}

function isPrivateIpv6(b: number[]): boolean {
  const a = b[0];
  const c = b[1];
  // NAT64 64:ff9b::/96 — embedded IPv4 is in the last 32 bits.
  if (a === 0x00 && c === 0x64 && b[2] === 0xff && b[3] === 0x9b && b.slice(4, 10).every((x) => x === 0)) return true;
  if (a === 0x20 && c === 0x02) return true; // 6to4 2002::/16
  if (a === 0xfe && (c & 0xc0) === 0xc0) return true; // site-local fec0::/10
  if (a === 0xff) return true; // multicast ff00::/8
  if (a === 0xfc || a === 0xfd) return true; // ULA fc00::/7
  if (a === 0xfe && (c & 0xc0) === 0x80) return true; // link-local fe80::/10
  const zeroPrefix = b.slice(0, 10).every((x) => x === 0);
  if (zeroPrefix) {
    if (b[10] === 0xff && b[11] === 0xff) {
      // IPv4-mapped ::ffff:a.b.c.d — inspect the embedded IPv4.
      return isPrivateIpv4([b[12], b[13], b[14], b[15]]);
    }
    if (b[10] === 0 && b[11] === 0) return true; // ::, ::1, IPv4-compatible
  }
  return false;
}

function isBlockedIconHost(rawHost: string): boolean {
  const h = rawHost.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.internal') || h.endsWith('.local')) return true;
  const v4 = parseIpv4(h);
  if (v4) return isPrivateIpv4(v4);
  const v6 = parseIpv6(h);
  if (v6) return isPrivateIpv6(v6);
  return false;
}


// Upstream sources by id. The auto chain walks them in this order (the site's
// own /favicon.ico last: no third-party dependency, but often low-res). The
// client may pin ONE source via ?s=<id> — the icon picker offers this because
// the auto chain takes the FIRST 200, and e.g. icon.horse answers 200 with a
// generated letter placeholder for sites it doesn't know, shadowing a real
// icon another source has. Ids are shared with src/lib/utils.ts
// FAVICON_SOURCES_UI and the Node backend.
// `fallback=404` makes icon.horse return 404 instead of a generated letter
// tile when a site has no icon, so the chain can fall through to our own
// curated placeholder instead of caching a fake "B"-style icon.
const SOURCES_BY_ID = (host: string): Record<string, string> => ({
  iconhorse: `https://icon.horse/icon/${host}?fallback=404`,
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
          // Never follow a 3xx: the initial host check would be meaningless
          // if the upstream could redirect us into a private network.
          redirect: 'manual',
          // Let Cloudflare also cache the upstream response so repeated misses
        // before we store our own don't hammer the provider.
          cf: { cacheTtl: CACHE_TTL, cacheEverything: true },
        });
        if (up.status >= 300 && up.status < 400) continue;
        // Extra guard in case a provider ignores ?fallback=404 and still returns
        // a generated placeholder image.
        if (up.headers.get('x-icon-fallback') === 'true') continue;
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
