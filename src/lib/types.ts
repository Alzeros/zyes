export interface Bookmark {
  id: string;
  categoryId: string;
  title: string;
  url: string;
  description: string;
  icon: string | null;
  openTarget: 'new' | 'self';
  displayMode: 'compact' | 'detail';
  // Pinned bookmarks appear in the favorites view / pinned section. Optional on
  // the wire/backups so old snapshots without the field still import cleanly.
  pinned?: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface Category {
  id: string;
  name: string;
  icon: string;
  sortOrder: number;
  displayMode: 'compact' | 'detail';
  createdAt: string;
}

export interface SearchEngine {
  id: string;
  name: string;
  url: string;
  icon: string;
  isActive: boolean;
}

export type CardSize = 'xs' | 'sm' | 'md' | 'lg';

export interface ViewSettings {
  allViewMode: 'compact' | 'detail';
  cardSize: CardSize;
  siteName: string;
  // Custom site logo: an iconify name (e.g. "mdi:github") or an image URL.
  // Empty string = render the built-in Z SVG + "yes" wordmark everywhere it
  // appears (Header / LoginScreen / AboutModal). Stored server-side so it
  // syncs across devices, same as siteName.
  siteLogo: string;
  // The default search engine id (e.g. "google"). Stored server-side so it
  // syncs across devices. SearchBar uses this as the initial engine when no
  // local preference has been set.
  defaultEngine: string;
  // Whether cards clicked today show the click-count badge. Optional on the
  // wire: backends older than this field omit it, and the client treats
  // undefined as true (badges were unconditional before the toggle existed).
  clickBadge?: boolean;
  // Whether executed web searches are recorded in search_events. Defaults to true.
  searchHistory?: boolean;
}

export interface AppData {
  categories: Category[];
  bookmarks: Bookmark[];
  searchEngines: SearchEngine[];
  settings?: ViewSettings;
}

// ── Click statistics ────────────────────────────────────────────────────────
// One aggregated counter row per (card, local day). The server stores `day`
// exactly as the client reported it (browser-local YYYY-MM-DD), so "today"
// always means the viewer's own calendar day with no timezone conversion.
export interface ClickStatRow {
  cardId: string;
  day: string;   // 'YYYY-MM-DD', client-local
  count: number;
}

// ── Event tracking (timestamps / sources / search history) ────────────────
// Aggregated click_stats stays the source for badges & existing stats. The
// raw event feeds below are recorded now so richer stats can be derived later.
export type ClickSource = 'card' | 'menu' | 'palette';

export interface ClickEvent {
  cardId: string;
  clickedAt: string;  // ISO timestamp (UTC)
  day: string;        // client-local 'YYYY-MM-DD'
  source: ClickSource;
}

export interface SearchEvent {
  engineId: string;
  query: string;
  day: string;        // client-local 'YYYY-MM-DD'
  searchedAt: string; // ISO timestamp (UTC)
}

export interface ActivityEvent {
  kind: string;       // e.g. bookmark.add / bookmark.update / data.import
  targetId: string;   // entity id when applicable
  meta: string;       // JSON string with small non-sensitive details
  createdAt: string;  // ISO timestamp (UTC)
}

export interface StatsEvents {
  clicks: ClickEvent[];
  searches: SearchEvent[];
  activities: ActivityEvent[];
}

// POST /api/stats/click response: the clicked card's fresh counters, so the
// client badge can reconcile its optimistic local bump with the server.
export interface ClickReportResult {
  today: number;
  total: number;
}

export interface LoginRequest {
  password: string;
}

export interface LoginResponse {
  ok: boolean;
  data: {
    token: string;
    expiresIn: string;
  };
}

export interface ApiResponse<T> {
  ok: boolean;
  data: T;
}

export interface ApiError {
  ok: false;
  error: string;
  code: string;
}

// ── Data export / import format ────────────────────────────────────────────
// A portable snapshot of the user's bookmarks, categories, and settings. Used
// by GET /api/data/export (download) and POST /api/data/import (overwrite).
// searchEngines are NOT included — they're a fixed default set seeded on init,
// so carrying them across instances is noise. Import preserves original ids so
// bookmark.categoryId references stay intact.
//
// `version` lets future format changes migrate old exports. Bump only when the
// shape changes, and add an import migration path in the same change.
export interface ExportData {
  version: 1;
  exportedAt: string;          // ISO timestamp of the export
  categories: Category[];
  bookmarks: Bookmark[];
  settings: ViewSettings;
}
