// Shared SSRF guard + fetch limits for the favicon proxy (Node server & Worker).
// Zero runtime-specific imports so both tsconfig.server.json and tsconfig.worker.json
// compile this directly alongside src/lib/netscape.ts.

export const MAX_ICON_BYTES = 2 * 1024 * 1024; // 2 MiB
export const MAX_ICON_REDIRECTS = 3;
export const ICON_FETCH_TIMEOUT_MS = 8000;

export const ICON_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "sandbox; default-src 'none'",
} as const;

export function parseIpv4(host: string): number[] | null {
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

export function isPrivateIpv4(o: number[]): boolean {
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

export function parseIpv6(raw: string): number[] | null {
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

export function isPrivateIpv6(b: number[]): boolean {
  const a = b[0];
  const c = b[1];
  // NAT64 well-known prefix 64:ff9b::/96 and local-use 64:ff9b:1::/48 (RFC 8215).
  if (a === 0x00 && c === 0x64 && b[2] === 0xff && b[3] === 0x9b) {
    if (b.slice(4, 10).every((x) => x === 0)) return true;
    if (b[4] === 0x00 && b[5] === 0x01) return true;
  }
  // Discard-only 100::/64 (RFC 6666).
  if (a === 0x01 && c === 0x00 && b.slice(2, 8).every((x) => x === 0)) return true;
  // Teredo 2001::/32 (can tunnel arbitrary IPv4).
  if (a === 0x20 && c === 0x01 && b[2] === 0x00 && b[3] === 0x00) return true;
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

export function isBlockedIconHost(rawHost: string): boolean {
  const h = rawHost.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.internal') || h.endsWith('.local')) return true;
  const v4 = parseIpv4(h);
  if (v4) return isPrivateIpv4(v4);
  const v6 = parseIpv6(h);
  if (v6) return isPrivateIpv6(v6);
  return false;
}

export function isAllowedIconContentType(contentType: string): boolean {
  return /^image\/|^application\/octet-stream/i.test(contentType);
}

// Read up to `maxBytes` from a Response body without trusting Content-Length
// alone, so chunked oversized payloads cannot exhaust memory.
export async function readBoundedBody(res: Response, maxBytes = MAX_ICON_BYTES): Promise<Uint8Array | null> {
  const lenHeader = res.headers.get('content-length');
  if (lenHeader !== null) {
    const len = Number(lenHeader);
    if (Number.isFinite(len) && len > maxBytes) {
      try { await res.body?.cancel(); } catch {}
      return null;
    }
  }
  if (!res.body) {
    const ab = await res.arrayBuffer();
    if (ab.byteLength === 0 || ab.byteLength > maxBytes) return null;
    return new Uint8Array(ab);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch {}
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  if (total === 0) return null;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

// Follow at most MAX_ICON_REDIRECTS hops manually while validating every target
// URL (protocol + literal private IP + optional async DNS check) before fetch.
export async function fetchWithSafeRedirects(
  startUrl: string,
  init: RequestInit,
  checkHost?: (host: string) => Promise<boolean>
): Promise<Response | null> {
  let current = startUrl;
  for (let hop = 0; hop <= MAX_ICON_REDIRECTS; hop++) {
    let parsed: URL;
    try {
      parsed = new URL(current);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname || isBlockedIconHost(parsed.hostname)) return null;
    if (checkHost && (await checkHost(parsed.hostname))) return null;

    const res = await fetch(current, {
      ...init,
      redirect: 'manual',
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      try { await res.body?.cancel(); } catch {}
      if (!location || hop === MAX_ICON_REDIRECTS) return null;
      try {
        current = new URL(location, parsed).toString();
      } catch {
        return null;
      }
      continue;
    }
    return res;
  }
  return null;
}
