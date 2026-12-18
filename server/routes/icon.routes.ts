import type { FastifyInstance } from 'fastify';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { lookup } from 'node:dns/promises';
import {
  ICON_FETCH_TIMEOUT_MS,
  ICON_SECURITY_HEADERS,
  MAX_ICON_BYTES,
  fetchWithSafeRedirects,
  isAllowedIconContentType,
  isBlockedIconHost,
  isPrivateIpv4,
  isPrivateIpv6,
  parseIpv4,
  parseIpv6,
  readBoundedBody,
} from '../../src/lib/iconGuard.js';

// Node 20 ships a global `fetch` (undici-backed); no extra import needed.

// GET /api/icon?url=<bookmark url> — server-side favicon fetch + cache.
// Auth-gated (Bearer JWT handled by the root auth hook). Mirrors
// worker/src/routes/icon.ts with a bounded in-memory LRU-ish Map cache.

const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_CACHE_ENTRIES = 500;

// A hostname can resolve to a private address even when its literal form is
// public (nip.io / localtest.me / internal DNS). Check EVERY resolved address
// before making the upstream request (and on every redirect hop).
async function isBlockedResolvedHost(host: string): Promise<boolean> {
  // URL.hostname keeps the brackets on IPv6 literals, and dns.lookup rejects
  // "[...]" with ENOTFOUND. Literal addresses were already classified by
  // isBlockedIconHost (which also catches private IPv6), so no DNS needed.
  const bare = host.replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (parseIpv4(bare) || parseIpv6(bare)) return false;
  try {
    const addresses = await lookup(bare, { all: true });
    if (!addresses.length) return true;
    return addresses.some(({ address }) => {
      const v4 = parseIpv4(address);
      if (v4) return isPrivateIpv4(v4);
      const v6 = parseIpv6(address);
      return v6 ? isPrivateIpv6(v6) : true;
    });
  } catch {
    return true; // DNS failure → fail closed
  }
}

// Upstream sources by id. The auto chain walks them in this order (the site's
// own /favicon.ico last: no third-party dependency, but often low-res). The
// client may pin ONE source via ?s=<id> — mirrors worker/src/routes/icon.ts;
// ids are shared with src/lib/utils.ts FAVICON_SOURCES_UI.
const SOURCES_BY_ID = (host: string): Record<string, string> => ({
  iconhorse: `https://icon.horse/icon/${host}?fallback=404`,
  google: `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64`,
  ddg: `https://icons.duckduckgo.com/ip3/${host}.ico`,
  site: `https://${host}/favicon.ico`,
});

interface CacheEntry {
  buf: Buffer;
  contentType: string;
  expiresAt: number;
}
const cache = new Map<string, CacheEntry>();

function getCached(key: string): CacheEntry | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    return null;
  }
  // Refresh insertion order for simple LRU eviction.
  cache.delete(key);
  cache.set(key, entry);
  return entry;
}

function setCached(key: string, entry: CacheEntry): void {
  if (cache.has(key)) cache.delete(key);
  while (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  cache.set(key, entry);
}

async function fetchIcon(sources: string[]): Promise<{ buf: Buffer; contentType: string } | null> {
  for (const src of sources) {
    try {
      const up = await fetchWithSafeRedirects(
        src,
        { signal: AbortSignal.timeout(ICON_FETCH_TIMEOUT_MS) },
        isBlockedResolvedHost
      );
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
      const contentType = up.headers.get('content-type') || 'image/x-icon';
      if (!isAllowedIconContentType(contentType)) {
        try { await up.body?.cancel(); } catch {}
        continue;
      }
      const body = await readBoundedBody(up, MAX_ICON_BYTES);
      if (!body) continue;
      return { buf: Buffer.from(body), contentType };
    } catch {
      // network error / timeout on this source — try the next
    }
  }
  return null;
}

export async function iconRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get('/', async (request: FastifyRequest, reply: FastifyReply) => {
    const { url, s } = request.query as { url?: string; s?: string };
    if (!url) return reply.status(400).send({ ok: false, error: 'Missing url', code: 'BAD_REQUEST' });

    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return reply.status(400).send({ ok: false, error: 'Invalid url', code: 'BAD_REQUEST' });
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return reply.status(400).send({ ok: false, error: 'Only http(s) URLs allowed', code: 'BAD_REQUEST' });
    }
    const host = parsed.hostname;
    if (!host || isBlockedIconHost(host)) {
      return reply.status(400).send({ ok: false, error: 'Private or invalid URL host', code: 'BAD_REQUEST' });
    }

    const byId = SOURCES_BY_ID(host);
    // hasOwnProperty guard: a bare byId[s] would resolve inherited keys like
    // "constructor" to a function and feed it to fetch().
    const pinned = s && Object.prototype.hasOwnProperty.call(byId, s) ? byId[s] : undefined;
    const sources = pinned ? [pinned] : Object.values(byId);
    // v2 busts entries cached before icon.horse switched to fallback=404.
    const cacheKey = pinned ? `v2:${host}--${s}` : `v2:${host}`;

    const cached = getCached(cacheKey);
    if (cached) {
      return reply
        .headers({
          'Content-Type': cached.contentType,
          'Cache-Control': `public, max-age=${CACHE_TTL_MS / 1000}, immutable`,
          ...ICON_SECURITY_HEADERS,
        })
        .send(cached.buf);
    }

    // Resolve DNS only on cache misses (keeps cached icon hits network-free),
    // and fail closed if the target hostname points at any private address.
    if (await isBlockedResolvedHost(host)) {
      return reply.status(400).send({ ok: false, error: 'Private or invalid URL host', code: 'BAD_REQUEST' });
    }

    const fetched = await fetchIcon(sources);
    if (!fetched) {
      // 404 → client <img onerror> advances to its direct multi-source fallback.
      return reply.status(404).send({ ok: false, error: 'Icon not found', code: 'NOT_FOUND' });
    }

    setCached(cacheKey, { ...fetched, expiresAt: Date.now() + CACHE_TTL_MS });
    return reply
      .headers({
        'Content-Type': fetched.contentType,
        'Cache-Control': `public, max-age=${CACHE_TTL_MS / 1000}, immutable`,
        ...ICON_SECURITY_HEADERS,
      })
      .send(fetched.buf);
  });
}
