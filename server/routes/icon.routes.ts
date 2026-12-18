import type { FastifyInstance } from 'fastify';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { lookup } from 'node:dns/promises';

// Node 20 ships a global `fetch` (undici-backed); no extra import needed.

// GET /api/icon?url=<bookmark url>[&t=<jwt>] — server-side favicon fetch + cache.
// Auth-gated (JWT from Authorization header OR the `t` query param, handled by
// the root auth hook). Mirrors worker/src/routes/icon.ts but with an in-memory
// Map cache (Node is a single long-lived process; memory is fine here).
//
// Cache strategy: Map<host, { buf: Buffer, contentType: string, expiresAt: number }>.
// TTL 30 days. No persistence across restarts — on restart the cache is cold;
// favicons are regenerable so that's acceptable. LRU/size eviction is NOT done
// (favicon set is bounded by the number of distinct bookmarked domains, small).

const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
// Guard the favicon proxy against SSRF. Literal addresses are fully parsed
// (including IPv4-mapped IPv6) instead of matched by string prefix; domain
// names are additionally resolved and checked before cache-miss fetches.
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

// A hostname can resolve to a private address even when its literal form is
// public (nip.io / localtest.me / internal DNS). Check EVERY resolved address
// before making the upstream request.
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
// `fallback=404` makes icon.horse return 404 instead of a generated letter
// tile when a site has no icon, so the chain can fall through to our own
// curated placeholder instead of caching a fake "B"-style icon.
const SOURCES_BY_ID = (host: string): Record<string, string> => ({
  iconhorse: `https://icon.horse/icon/${host}?fallback=404`,
  google: `https://www.google.com/s2/favicons?domain=${host}&sz=64`,
  ddg: `https://icons.duckduckgo.com/ip3/${host}.ico`,
  site: `https://${host}/favicon.ico`,
});

interface CacheEntry {
  buf: Buffer;
  contentType: string;
  expiresAt: number;
}
const cache = new Map<string, CacheEntry>();

async function fetchIcon(sources: string[]): Promise<{ buf: Buffer; contentType: string } | null> {
  for (const src of sources) {
    try {
      // Never follow redirects automatically: a 3xx could point straight at
      // an internal service after the initial host check passed.
      const up = await fetch(src, { redirect: 'manual' });
      if (up.status >= 300 && up.status < 400) continue;
      // Extra guard in case a provider ignores ?fallback=404 and still returns
      // a generated placeholder image.
      if (up.headers.get('x-icon-fallback') === 'true') continue;
      if (!up.ok || up.status !== 200) continue;
      const contentType = up.headers.get('content-type') || 'image/x-icon';
      // A site's own /favicon.ico may 200 with an HTML body (SPA catch-all
      // routes). Only accept image-ish payloads so a page never gets cached
      // as an icon.
      if (!/^image\/|^application\/octet-stream/i.test(contentType)) continue;
      const ab = await up.arrayBuffer();
      if (ab.byteLength === 0) continue;
      return { buf: Buffer.from(ab), contentType };
    } catch {
      // network error on this source — try the next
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

    // Pinned source (?s=<id>): fetch ONLY that upstream; unknown/absent id
    // walks the auto chain. Pinned lookups cache under their own key.
    const byId = SOURCES_BY_ID(host);
    // hasOwnProperty guard: a bare byId[s] would resolve inherited keys like
    // "constructor" to a function and feed it to fetch().
    const pinned = s && Object.prototype.hasOwnProperty.call(byId, s) ? byId[s] : undefined;
    const sources = pinned ? [pinned] : Object.values(byId);
    // v2 busts entries cached before icon.horse switched to fallback=404
    // (those could contain the old generated letter placeholder).
    const cacheKey = pinned ? `v2:${host}--${s}` : `v2:${host}`;

    const cached = cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return reply
        .headers({ 'Content-Type': cached.contentType, 'Cache-Control': `public, max-age=${CACHE_TTL_MS / 1000}, immutable` })
        .send(cached.buf);
    }

    // Resolve DNS only on cache misses (keeps cached icon hits network-free),
    // and fail closed if the hostname points at any private address.
    if (await isBlockedResolvedHost(host)) {
      return reply.status(400).send({ ok: false, error: 'Private or invalid URL host', code: 'BAD_REQUEST' });
    }

    const fetched = await fetchIcon(sources);
    if (!fetched) {
      // 404 → client <img onerror> advances to its direct multi-source fallback.
      return reply.status(404).send({ ok: false, error: 'Icon not found', code: 'NOT_FOUND' });
    }

    cache.set(cacheKey, { ...fetched, expiresAt: Date.now() + CACHE_TTL_MS });
    return reply
      .headers({ 'Content-Type': fetched.contentType, 'Cache-Control': `public, max-age=${CACHE_TTL_MS / 1000}, immutable` })
      .send(fetched.buf);
  });
}
