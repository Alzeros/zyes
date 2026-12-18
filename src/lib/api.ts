import { getToken, maybeRefresh, refreshToken, forceLogout } from './auth';
import { API_BASE as BASE } from './base';
import type { ApiResponse, ApiError, ClickSource } from './types';

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  // Proactively renew the token if it is inside the refresh window (see
  // auth.ts). This is the primary keep-alive: as long as requests keep
  // flowing, the session never reaches expiry. Expired tokens (outside the
  // window) are left for the 401 fallback below.
  await maybeRefresh();

  const token = getToken();
  // Only attach a body (and the JSON content-type) when there IS a body.
  // Fastify rejects a request that declares Content-Type: application/json but
  // sends an empty body (FST_ERR_CTP_EMPTY_JSON_BODY -> 400), which would break
  // every bodyless DELETE / GET. So GET/DELETE with no body send no body and no
  // content-type at all.
  const hasBody = body !== undefined;
  const headers: Record<string, string> = {};
  if (hasBody) {
    headers['Content-Type'] = 'application/json';
  }
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const doFetch = (authHeader?: string) =>
    fetch(`${BASE}${path}`, {
      method,
      headers: authHeader ? { ...headers, Authorization: `Bearer ${authHeader}` } : headers,
      body: hasBody ? JSON.stringify(body) : undefined,
    });

  let res = await doFetch();

  if (res.status === 401) {
    // Last-resort recovery: try a single refresh, then replay the original
    // request with the new token. This covers the narrow race where the token
    // expired between the maybeRefresh() check above and this request. If
    // refresh also fails (token truly dead, e.g. JWT_SECRET rotated), fall
    // through to an in-place logout (see auth.ts forceLogout) instead of a
    // jarring full-page reload.
    const newToken = await refreshToken();
    if (newToken) {
      res = await doFetch(newToken);
      if (res.status !== 401) {
        const retryJson: ApiResponse<T> | ApiError = await res.json();
        if (!retryJson.ok) throw new Error((retryJson as ApiError).error || 'Request failed');
        return (retryJson as ApiResponse<T>).data;
      }
    }
    forceLogout();
    throw new Error('Unauthorized');
  }

  const json: ApiResponse<T> | ApiError = await res.json();

  if (!json.ok) {
    throw new Error((json as ApiError).error || 'Request failed');
  }

  return (json as ApiResponse<T>).data;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body),
  delete: <T>(path: string) => request<T>('DELETE', path),
};

// ── Click statistics ────────────────────────────────────────────────────────
// Local calendar day as 'YYYY-MM-DD'. Used both when REPORTING a click (the
// server stores the client's day verbatim, so "today" matches the user's
// clock without server-side timezone math) and when aggregating stats in the
// settings panel. Exported so StatsPanel and App share one definition.
export function dayKey(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Fire-and-forget click report. Deliberately NOT routed through api.request():
// this call must never block the navigation it accompanies, never throw into
// the caller, and survives the page unloading on openTarget='self' jumps
// (keepalive:true lets the request outlive the document). A dropped report
// only loses one count — stats are best-effort by design.
export function reportClick(cardId: string, source: ClickSource = 'card'): void {
  const token = getToken();
  if (!token) return;
  const now = new Date();
  try {
    void fetch(`${BASE}/api/stats/click`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        cardId,
        day: dayKey(now),
        clickedAt: now.toISOString(),
        source,
      }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Stats are best-effort; never let reporting break a click.
  }
}

// Fire-and-forget search report: records which engine was used and the query.
// Called right before opening the search engine URL; failures are silent.
export function reportSearch(engineId: string, query: string): void {
  const token = getToken();
  const q = query.trim();
  if (!token || !engineId || !q) return;
  const now = new Date();
  try {
    void fetch(`${BASE}/api/stats/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        engineId,
        query: q.slice(0, 500),
        day: dayKey(now),
        searchedAt: now.toISOString(),
      }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Search reporting must never block opening the search URL.
  }
}