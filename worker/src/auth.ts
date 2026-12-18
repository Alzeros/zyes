import { SignJWT, jwtVerify } from 'jose';

// ── Password ──────────────────────────────────────────────────────────────────
// The forker-friendly deployment model stores the login password as a plain
// Worker variable (env.ZYES_PASSWORD) — set in the Cloudflare dashboard. We
// compare directly at login time (constant-time) and never persist it to D1.
// This drops the bcrypt/PBKDF2 + meta-table machinery used by the Node
// backend, which keeps "fork + deploy" to a single variable to fill in.
export async function verifyPassword(plain: string, stored: string | undefined): Promise<boolean> {
  if (!stored) return false;
  const a = new TextEncoder().encode(plain);
  const b = new TextEncoder().encode(stored);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// ── JWT via jose (Web Crypto native, Workers-compatible) ───────────────────────
const enc = new TextEncoder();
const MIN_JWT_SECRET_BYTES = 32;
const PLACEHOLDER_JWT_SECRET = 'must-set-a-random-32-byte-hex-string';

// Missing / placeholder JWT_SECRET used to sign HS256 tokens with an empty key,
// making every token forgeable. Validate once, at every signing/verifying edge.
export function isJwtSecretValid(secret: unknown): secret is string {
  return typeof secret === 'string' &&
    secret.length >= MIN_JWT_SECRET_BYTES &&
    secret !== PLACEHOLDER_JWT_SECRET;
}

export async function signToken(secret: string, expiresIn: string): Promise<string> {
  if (!isJwtSecretValid(secret)) {
    throw new Error('JWT_SECRET must be a random string of at least ' + MIN_JWT_SECRET_BYTES + ' characters');
  }
  return new SignJWT({})
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(enc.encode(secret));
}

export async function verifyToken(token: string, secret: string): Promise<boolean> {
  if (!isJwtSecretValid(secret)) return false;
  try {
    await jwtVerify(token, enc.encode(secret));
    return true;
  } catch {
    return false;
  }
}

// Pull a JWT from a request, accepting EITHER the Authorization: Bearer header
// (used by the regular API client) OR a `t` query param. The `t` param exists
// because <img src> requests can't set Authorization headers - the icon proxy
// route's <img> consumers append ?t=<jwt>. Returns '' when neither is present.
export function tokenFromRequest(c: { req: { header: (n: string) => string | undefined; query: (k: string) => string | undefined } }): string {
  const auth = c.req.header('authorization');
  if (auth && auth.startsWith('Bearer ')) return auth.slice('Bearer '.length).trim();
  const q = c.req.query('t');
  return q ? q.trim() : '';
}

// Alias kept for clarity at call sites that conceptually "verify a query token"
// - same verify under the hood.
export const verifyQueryToken = verifyToken;
