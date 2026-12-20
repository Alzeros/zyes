import { readFileSync, existsSync, mkdirSync, copyFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getDataDir } from '../config.js';
import writeFileAtomic from 'write-file-atomic';
import { nanoid } from 'nanoid';
import type { AppData, Bookmark, Category, ExportData, SearchEngine, ViewSettings } from '../types.js';
import type { ActivityEvent, ClickEvent, ClickSource, SearchEvent, StatsEvents } from '../../src/lib/types.js';
import { parseNetscape } from '../../src/lib/netscape.js';

export const DEFAULT_SEARCH_ENGINES: SearchEngine[] = [
  { id: 'google', name: 'Google', url: 'https://www.google.com/search?q={query}', icon: 'google', isActive: true },
  { id: 'bing', name: 'Bing', url: 'https://www.bing.com/search?q={query}', icon: 'bing', isActive: true },
  { id: 'duckduckgo', name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q={query}', icon: 'duckduckgo', isActive: true },
  { id: 'github', name: 'GitHub', url: 'https://github.com/search?q={query}', icon: 'github', isActive: true },
  // Kept in sync with the Worker's runtime v5 seed so both backends expose the
  // same engine set. Opt-in engines are inactive unless the user enables them.
  { id: 'yahoo', name: 'Yahoo', url: 'https://search.yahoo.com/search?p={query}', icon: 'yahoo', isActive: false },
  { id: 'yandex', name: 'Yandex', url: 'https://yandex.com/search/?text={query}', icon: 'yandex', isActive: false },
  { id: 'baidu', name: 'Baidu', url: 'https://www.baidu.com/s?wd={query}', icon: 'baidu', isActive: false },
];

function getStorePath(): string {
  return resolve(getDataDir(), 'data.json');
}

let cache: AppData | null = null;

function ensureDataDir(): void {
  const dir = getDataDir();
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

function defaultData(): AppData {
  return {
    categories: [],
    bookmarks: [],
    searchEngines: [...DEFAULT_SEARCH_ENGINES],
  };
}

export function loadData(): AppData {
  if (cache) return cache;
  ensureDataDir();
  const storePath = getStorePath();
  if (!existsSync(storePath)) {
    cache = defaultData();
    saveData(cache);
    return cache;
  }
  try {
    const raw = readFileSync(storePath, 'utf-8');
    cache = migrateData(JSON.parse(raw) as AppData);
  } catch {
    cache = defaultData();
    saveData(cache);
  }
  return cache;
}

// Backfill new fields on data written by older versions.
function migrateData(data: AppData): AppData {
  for (const cat of data.categories) {
    if (cat.displayMode !== 'compact' && cat.displayMode !== 'detail') {
      cat.displayMode = 'detail';
    }
  }
  for (const b of data.bookmarks) {
    if (b.openTarget !== 'new' && b.openTarget !== 'self') {
      b.openTarget = 'new';
    }
    // Backfill per-card display mode (added in the per-card-display-mode change).
    // Old bookmarks written before this field existed default to compact.
    if (b.displayMode !== 'compact' && b.displayMode !== 'detail') {
      b.displayMode = 'compact';
    }
    // Pinned field (favorites view) added after initial schema: old files default false.
    if (typeof b.pinned !== 'boolean') b.pinned = false;
  }
  if (!data.settings) {
    data.settings = { allViewMode: 'detail' };
  } else if (data.settings.allViewMode !== 'compact' && data.settings.allViewMode !== 'detail') {
    // Fix the one bad field in place — replacing the whole object would wipe
    // cardSize/siteName/siteLogo/defaultEngine.
    data.settings.allViewMode = 'detail';
  }
  // Prune to the whitelisted engines and ensure all defaults are present,
  // preserving any per-engine isActive toggles the user already set.
  const existing = new Map(data.searchEngines.map((e) => [e.id, e]));
  data.searchEngines = DEFAULT_SEARCH_ENGINES.map((def) => {
    const cur = existing.get(def.id);
    return cur ? { ...def, isActive: cur.isActive } : def;
  });
  return data;
}

export function getData(): AppData {
  return loadData();
}

export function saveData(data: AppData): void {
  ensureDataDir();
  cache = data;
  const storePath = getStorePath();
  writeFileAtomic.sync(storePath, JSON.stringify(data, null, 2), 'utf-8');
}

// Bookmark operations
export function addBookmark(input: Omit<Bookmark, 'id' | 'createdAt' | 'updatedAt'>): Bookmark {
  const data = getData();
  const now = new Date().toISOString();
  const bookmark: Bookmark = {
    ...input,
    pinned: input.pinned === true,
    id: nanoid(10),
    createdAt: now,
    updatedAt: now,
  };
  data.bookmarks.push(bookmark);
  saveData(data);
  recordActivity('bookmark.add', bookmark.id, { categoryId: bookmark.categoryId });
  return bookmark;
}

export function updateBookmark(id: string, patch: Partial<Bookmark>): Bookmark | null {
  const data = getData();
  const idx = data.bookmarks.findIndex((b) => b.id === id);
  if (idx === -1) return null;
  data.bookmarks[idx] = {
    ...data.bookmarks[idx],
    ...patch,
    id,
    updatedAt: new Date().toISOString(),
  };
  saveData(data);
  recordActivity('bookmark.update', id, { fields: Object.keys(patch) });
  return data.bookmarks[idx];
}

export function deleteBookmark(id: string): boolean {
  const data = getData();
  const idx = data.bookmarks.findIndex((b) => b.id === id);
  if (idx === -1) return false;
  const title = data.bookmarks[idx].title;
  data.bookmarks.splice(idx, 1);
  saveData(data);
  recordActivity('bookmark.delete', id, { title });
  return true;
}

// Bulk reorder: update sortOrder for many bookmarks in one write.
export function reorderBookmarks(items: { id: string; sortOrder: number }[]): void {
  const data = getData();
  const orderById = new Map(items.map((it) => [it.id, it.sortOrder]));
  let changed = false;
  for (const b of data.bookmarks) {
    const next = orderById.get(b.id);
    if (next !== undefined && next !== b.sortOrder) {
      b.sortOrder = next;
      changed = true;
    }
  }
  if (changed) {
    saveData(data);
    recordActivity('bookmark.reorder', '', { count: items.length });
  }
}

// Bulk reassign: set categoryId and sortOrder for many bookmarks in one write.
// Used for cross-category drag: each entry pins a card to a target group at an index.
export function reassignBookmarks(items: { id: string; categoryId: string; sortOrder: number }[]): void {
  const data = getData();
  const patchById = new Map(items.map((it) => [it.id, it]));
  let changed = false;
  for (const b of data.bookmarks) {
    const patch = patchById.get(b.id);
    if (!patch) continue;
    if (b.categoryId !== patch.categoryId) { b.categoryId = patch.categoryId; changed = true; }
    if (b.sortOrder !== patch.sortOrder) { b.sortOrder = patch.sortOrder; changed = true; }
  }
  if (changed) {
    saveData(data);
    recordActivity('bookmark.reassign', '', { count: items.length });
  }
}

// Category operations
export function addCategory(input: Omit<Category, 'id' | 'createdAt'>): Category {
  const data = getData();
  const category: Category = {
    ...input,
    id: nanoid(10),
    createdAt: new Date().toISOString(),
  };
  data.categories.push(category);
  saveData(data);
  recordActivity('category.add', category.id);
  return category;
}

export function updateCategory(id: string, patch: Partial<Category>): Category | null {
  const data = getData();
  const idx = data.categories.findIndex((c) => c.id === id);
  if (idx === -1) return null;
  data.categories[idx] = { ...data.categories[idx], ...patch, id };
  saveData(data);
  recordActivity('category.update', id, { fields: Object.keys(patch) });
  return data.categories[idx];
}

// Bulk reorder: update sortOrder for many categories in one write.
// The "All" page groups render in sortOrder, so this also reorders those sections.
export function reorderCategories(items: { id: string; sortOrder: number }[]): void {
  const data = getData();
  const orderById = new Map(items.map((it) => [it.id, it.sortOrder]));
  let changed = false;
  for (const c of data.categories) {
    const next = orderById.get(c.id);
    if (next !== undefined && next !== c.sortOrder) {
      c.sortOrder = next;
      changed = true;
    }
  }
  if (changed) {
    saveData(data);
    recordActivity('category.reorder', '', { count: items.length });
  }
}

export function deleteCategory(id: string, strategy: 'move' | 'cascade' = 'move'): boolean {
  const data = getData();
  const idx = data.categories.findIndex((c) => c.id === id);
  if (idx === -1) return false;
  const name = data.categories[idx].name;
  data.categories.splice(idx, 1);

  if (strategy === 'cascade') {
    data.bookmarks = data.bookmarks.filter((b) => b.categoryId !== id);
  } else {
    // Move bookmarks to uncategorized (empty categoryId)
    data.bookmarks.forEach((b) => {
      if (b.categoryId === id) b.categoryId = '';
    });
  }
  saveData(data);
  recordActivity('category.delete', id, { strategy, name });
  return true;
}

// Search engine operations
export function updateSearchEngine(id: string, patch: Partial<SearchEngine>): SearchEngine | null {
  const data = getData();
  const idx = data.searchEngines.findIndex((e) => e.id === id);
  if (idx === -1) return null;
  data.searchEngines[idx] = { ...data.searchEngines[idx], ...patch };
  saveData(data);
  recordActivity('engine.update', id, { fields: Object.keys(patch) });
  return data.searchEngines[idx];
}

// Bulk-apply engine active state + default engine in one write. Mirrors the
// Worker's Db.saveEnginesConfig: `engines` is the full desired state
// (id -> isActive); `defaultEngine` (optional) is persisted to settings.
// Returns the refreshed engine list, same as the Worker's PUT /engines.
export function saveEnginesConfig(engines: { id: string; isActive: boolean }[], defaultEngine?: string): SearchEngine[] {
  const data = getData();
  const desired = new Map(engines.map((e) => [e.id, e.isActive]));
  for (const e of data.searchEngines) {
    const next = desired.get(e.id);
    if (next !== undefined) e.isActive = next;
  }
  if (typeof defaultEngine === 'string') {
    const s = data.settings ?? (data.settings = { allViewMode: 'detail' });
    s.defaultEngine = defaultEngine.slice(0, 64).trim() || 'google';
  }
  saveData(data);
  recordActivity('engines.update', '', { count: engines.length, hasDefaultEngine: typeof defaultEngine === 'string' });
  return data.searchEngines;
}

// View settings (global). Persisted to data.settings as a key/value blob so
// cardSize/siteName survive across restarts (previously only allViewMode was
// saved, which made the settings panel's card-size change silently no-op on
// the Node backend). getSettings returns a complete object with defaults.
//
// Read-only: does NOT call saveData. The correction of missing/invalid
// fields happens in memory (cache is mutated in place) so all subsequent
// reads see the fixed values; the next write operation (any CRUD) will
// naturally persist them. This avoids a synchronous disk write on every
// GET /api/settings/view call — which is public (unauthenticated) for the
// login screen to fetch siteLogo.
export function getSettings(): ViewSettings {
  const data = getData();
  const s = data.settings ?? (data.settings = { allViewMode: 'detail' } as any);
  if (s.allViewMode !== 'compact' && s.allViewMode !== 'detail') s.allViewMode = 'detail';
  if (s.cardSize !== 'xs' && s.cardSize !== 'sm' && s.cardSize !== 'md' && s.cardSize !== 'lg') s.cardSize = 'md';
  if (typeof s.siteName !== 'string') s.siteName = 'zyes';
  if (typeof s.siteLogo !== 'string') s.siteLogo = '';
  if (typeof s.defaultEngine !== 'string' || !s.defaultEngine.trim()) s.defaultEngine = 'google';
  if (typeof s.clickBadge !== 'boolean') s.clickBadge = true;
  if (typeof s.searchHistory !== 'boolean') s.searchHistory = true;
  return {
    allViewMode: s.allViewMode,
    cardSize: s.cardSize,
    siteName: s.siteName,
    siteLogo: s.siteLogo,
    defaultEngine: s.defaultEngine,
    clickBadge: s.clickBadge,
    searchHistory: s.searchHistory,
  };
}

export function updateSettings(
  patch: {
    allViewMode?: 'compact' | 'detail';
    cardSize?: 'xs' | 'sm' | 'md' | 'lg';
    siteName?: string;
    siteLogo?: string;
    defaultEngine?: string;
    clickBadge?: boolean;
    searchHistory?: boolean;
  },
  opts: { recordActivity?: boolean } = {}
): ViewSettings {
  const data = getData();
  const s = data.settings ?? (data.settings = { allViewMode: 'detail' } as any);
  if (s.allViewMode !== 'compact' && s.allViewMode !== 'detail') s.allViewMode = 'detail';
  if (s.cardSize !== 'xs' && s.cardSize !== 'sm' && s.cardSize !== 'md' && s.cardSize !== 'lg') s.cardSize = 'md';
  if (typeof s.siteName !== 'string') s.siteName = 'zyes';
  if (typeof s.siteLogo !== 'string') s.siteLogo = '';
  if (typeof s.defaultEngine !== 'string' || !s.defaultEngine.trim()) s.defaultEngine = 'google';
  if (typeof s.clickBadge !== 'boolean') s.clickBadge = true;
  if (typeof s.searchHistory !== 'boolean') s.searchHistory = true;
  if (patch.allViewMode === 'compact' || patch.allViewMode === 'detail') s.allViewMode = patch.allViewMode;
  if (patch.cardSize === 'xs' || patch.cardSize === 'sm' || patch.cardSize === 'md' || patch.cardSize === 'lg') s.cardSize = patch.cardSize;
  if (typeof patch.siteName === 'string') s.siteName = patch.siteName.slice(0, 64).trim() || 'zyes';
  if (typeof patch.siteLogo === 'string') s.siteLogo = patch.siteLogo.slice(0, 256).trim();
  if (typeof patch.defaultEngine === 'string') s.defaultEngine = patch.defaultEngine.slice(0, 64).trim() || 'google';
  if (typeof patch.clickBadge === 'boolean') s.clickBadge = patch.clickBadge;
  if (typeof patch.searchHistory === 'boolean') s.searchHistory = patch.searchHistory;
  saveData(data);
  if (opts.recordActivity !== false) {
    const fields = Object.keys(patch).filter((k) => (patch as Record<string, unknown>)[k] !== undefined);
    if (fields.length) recordActivity('settings.update', '', { fields });
  }
  return {
    allViewMode: s.allViewMode,
    cardSize: s.cardSize,
    siteName: s.siteName,
    siteLogo: s.siteLogo,
    defaultEngine: s.defaultEngine,
    clickBadge: s.clickBadge,
    searchHistory: s.searchHistory,
  };
}

// ── Click statistics (per-card per-day counters) ───────────────────────────
// Mirrors the Worker's click_stats D1 table, but stored in its OWN file
// (click-stats.json) instead of data.json — stats are high-frequency,
// low-stakes writes, and keeping them out of the bookmark store means a
// corrupted stat file can never take bookmarks down with it. Shape mirrors
// the D1 schema: { [cardId]: { [day: string]: count } }. Totals are derived
// by summing days at read time (never stored redundantly). Rows for deleted
// bookmarks are left in place — harmless orphans the frontend filters out.

type ClickStore = { [cardId: string]: { [day: string]: number } };

let clickCache: ClickStore | null = null;

function getClickStorePath(): string {
  return resolve(getDataDir(), 'click-stats.json');
}

export function loadClickStats(): ClickStore {
  if (clickCache) return clickCache;
  ensureDataDir();
  const path = getClickStorePath();
  if (!existsSync(path)) {
    clickCache = {};
    return clickCache;
  }
  try {
    const raw = JSON.parse(readFileSync(path, 'utf-8')) as ClickStore;
    clickCache = raw && typeof raw === 'object' ? raw : {};
  } catch {
    clickCache = {};
  }
  return clickCache;
}

function saveClickStats(store: ClickStore): void {
  ensureDataDir();
  clickCache = store;
  writeFileAtomic.sync(getClickStorePath(), JSON.stringify(store), 'utf-8');
}

// Record one click on (cardId, day) and return the card's fresh today/total
// so the client can reconcile its optimistic badge bump. Also appends a raw
// event (exact timestamp + entry source) for future stats; the event write is
// best-effort and never blocks the existing aggregate counter.
export function recordClick(
  cardId: string,
  day: string,
  event?: { clickedAt?: string; source?: ClickSource }
): { today: number; total: number } {
  const store = loadClickStats();
  const days = store[cardId] ?? (store[cardId] = {});
  days[day] = (days[day] ?? 0) + 1;
  let total = 0;
  for (const n of Object.values(days)) total += n;
  saveClickStats(store);
  try {
    const events = loadStatsEvents();
    events.clicks.push({
      cardId,
      clickedAt: event?.clickedAt ?? new Date().toISOString(),
      day,
      source: event?.source ?? 'card',
    });
    scheduleSaveStatsEvents(events);
  } catch (e) {
    console.error('Failed to record click event (non-fatal):', String(e));
  }
  return { today: days[day], total };
}

// ── Raw event feeds (click events / searches / activity log) ───────────────
// Stored apart from both data.json and click-stats.json in stats-events.json.
// Each feed is capped at MAX_STORED_EVENTS_PER_FEED and writes are debounced
// (flushed on exit and explicit clears) so high-frequency events don't rewrite
// the full JSON file synchronously on every request.
const MAX_STORED_EVENTS_PER_FEED = 20000;
const EVENTS_FLUSH_DEBOUNCE_MS = 1000;

interface StatsEventStore {
  clicks: ClickEvent[];
  searches: SearchEvent[];
  activities: ActivityEvent[];
}

let statsEventCache: StatsEventStore | null = null;
let statsEventDirty = false;
let statsEventFlushTimer: ReturnType<typeof setTimeout> | null = null;
let exitHookRegistered = false;

function getStatsEventsPath(): string {
  return resolve(getDataDir(), 'stats-events.json');
}

function emptyStatsEvents(): StatsEventStore {
  return { clicks: [], searches: [], activities: [] };
}

function trimFeed<T>(rows: T[]): T[] {
  return rows.length > MAX_STORED_EVENTS_PER_FEED ? rows.slice(-MAX_STORED_EVENTS_PER_FEED) : rows;
}

export function flushStatsEvents(): void {
  if (statsEventFlushTimer) {
    clearTimeout(statsEventFlushTimer);
    statsEventFlushTimer = null;
  }
  if (!statsEventDirty || !statsEventCache) return;
  try {
    ensureDataDir();
    writeFileAtomic.sync(getStatsEventsPath(), JSON.stringify(statsEventCache), 'utf-8');
    statsEventDirty = false;
  } catch (e) {
    console.error('Failed to flush stats events (non-fatal):', String(e));
  }
}

function registerExitFlush(): void {
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  process.once('exit', () => flushStatsEvents());
}

function loadStatsEvents(): StatsEventStore {
  if (statsEventCache) return statsEventCache;
  ensureDataDir();
  const path = getStatsEventsPath();
  if (!existsSync(path)) {
    statsEventCache = emptyStatsEvents();
    return statsEventCache;
  }
  try {
    const raw = JSON.parse(readFileSync(path, 'utf-8')) as Partial<StatsEventStore>;
    statsEventCache = {
      clicks: Array.isArray(raw.clicks) ? trimFeed(raw.clicks) : [],
      searches: Array.isArray(raw.searches) ? trimFeed(raw.searches) : [],
      activities: Array.isArray(raw.activities) ? trimFeed(raw.activities) : [],
    };
  } catch (e) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = `${path}.corrupt.${stamp}`;
    console.error(`Failed to parse ${path}; backing up to ${backupPath}:`, String(e));
    try {
      copyFileSync(path, backupPath);
    } catch (backupErr) {
      console.error('Failed to back up corrupted stats-events.json:', String(backupErr));
    }
    statsEventCache = emptyStatsEvents();
  }
  return statsEventCache;
}

function scheduleSaveStatsEvents(store: StatsEventStore, immediate = false): void {
  store.clicks = trimFeed(store.clicks);
  store.searches = trimFeed(store.searches);
  store.activities = trimFeed(store.activities);
  statsEventCache = store;
  statsEventDirty = true;
  registerExitFlush();
  if (immediate) {
    flushStatsEvents();
    return;
  }
  if (statsEventFlushTimer) return;
  statsEventFlushTimer = setTimeout(() => {
    statsEventFlushTimer = null;
    flushStatsEvents();
  }, EVENTS_FLUSH_DEBOUNCE_MS);
  statsEventFlushTimer.unref?.();
}

export function clearStats(scope: 'searches' | 'events' | 'all' = 'all'): void {
  const events = loadStatsEvents();
  if (scope === 'searches') {
    events.searches = [];
    scheduleSaveStatsEvents(events, true);
    return;
  }
  events.clicks = [];
  events.searches = [];
  events.activities = [];
  scheduleSaveStatsEvents(events, true);
  if (scope === 'all') {
    saveClickStats({});
  }
}

export function recordSearch(event: SearchEvent): void {
  try {
    const events = loadStatsEvents();
    events.searches.push(event);
    scheduleSaveStatsEvents(events);
  } catch (e) {
    console.error('Failed to record search event (non-fatal):', String(e));
  }
}

export function recordActivity(kind: string, targetId = '', meta: Record<string, unknown> | string = ''): void {
  try {
    const events = loadStatsEvents();
    events.activities.push({
      kind,
      targetId,
      meta: typeof meta === 'string' ? meta : JSON.stringify(meta),
      createdAt: new Date().toISOString(),
    });
    scheduleSaveStatsEvents(events);
  } catch (e) {
    console.error('Failed to record activity event (non-fatal):', String(e));
  }
}

function recentOf<T>(rows: T[], limit: number): T[] {
  return rows.slice(-limit).reverse();
}

export function getStatsEvents(limit = 5000): StatsEvents {
  const events = loadStatsEvents();
  return {
    clicks: recentOf(events.clicks, limit),
    searches: recentOf(events.searches, limit),
    activities: recentOf(events.activities, limit),
  };
}

// Flatten the store into the same row shape the Worker's GET /api/stats/clicks
// returns ({ cardId, day, count }), newest day first.
export function getClickRows(): { cardId: string; day: string; count: number }[] {
  const store = loadClickStats();
  const rows: { cardId: string; day: string; count: number }[] = [];
  for (const [cardId, days] of Object.entries(store)) {
    for (const [day, count] of Object.entries(days)) {
      rows.push({ cardId, day, count });
    }
  }
  rows.sort((a, b) => b.day.localeCompare(a.day));
  return rows;
}

// ── Export / import (portable JSON snapshot) ──────────────────────────────

// Build the portable snapshot. Strips nothing from bookmarks/categories — the
// ids are carried so an import preserves categoryId references. searchEngines
// are intentionally omitted (fixed default set, no value in carrying them).
export function buildExport(): ExportData {
  const data = getData();
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    categories: data.categories,
    bookmarks: data.bookmarks,
    settings: getSettings(),
  };
}

// Validate + normalize an untrusted import payload. Rejects malformed shapes
// early (before touching the store) so a bad file can't half-overwrite data.
// - version must be 1 (future versions route through a migration switch here).
// - categories/bookmarks must be arrays; each row is coerced to a safe shape.
// - settings is coerced to a complete ViewSettings via updateSettings defaults.
function parseImport(raw: unknown): { categories: Category[]; bookmarks: Bookmark[]; settings: ViewSettings } | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Import file is not a JSON object' };
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1) return { error: `Unsupported export version: ${String(obj.version)}` };
  if (!Array.isArray(obj.categories)) return { error: 'categories is missing or not an array' };
  if (!Array.isArray(obj.bookmarks)) return { error: 'bookmarks is missing or not an array' };

  const categories: Category[] = obj.categories.map((c, i) => {
    const r = c as Record<string, unknown>;
    return {
      id: typeof r.id === 'string' ? r.id : nanoid(10),
      name: typeof r.name === 'string' ? r.name : `分类 ${i + 1}`,
      icon: typeof r.icon === 'string' ? r.icon : '',
      sortOrder: typeof r.sortOrder === 'number' ? r.sortOrder : i,
      displayMode: r.displayMode === 'compact' || r.displayMode === 'detail' ? r.displayMode : 'detail',
      createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date().toISOString(),
    };
  });

  const bookmarks: Bookmark[] = obj.bookmarks.map((b, i) => {
    const r = b as Record<string, unknown>;
    const now = new Date().toISOString();
    return {
      id: typeof r.id === 'string' ? r.id : nanoid(10),
      categoryId: typeof r.categoryId === 'string' ? r.categoryId : '',
      title: typeof r.title === 'string' ? r.title : `书签 ${i + 1}`,
      url: typeof r.url === 'string' ? r.url : '',
      description: typeof r.description === 'string' ? r.description : '',
      icon: r.icon === null || typeof r.icon === 'string' ? r.icon : null,
      openTarget: r.openTarget === 'self' ? 'self' : 'new',
      displayMode: r.displayMode === 'compact' || r.displayMode === 'detail' ? r.displayMode : 'compact',
      pinned: r.pinned === true,
      sortOrder: typeof r.sortOrder === 'number' ? r.sortOrder : i,
      createdAt: typeof r.createdAt === 'string' ? r.createdAt : now,
      updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : now,
    };
  });

  // Filter out non-http(s) URLs (javascript:, data:, etc.) to prevent XSS.
  const validBookmarks = bookmarks.filter((b) => {
    try { const u = new URL(b.url); return u.protocol === 'http:' || u.protocol === 'https:'; }
    catch { return false; }
  });

  // Coerce settings to a complete object; missing/invalid fields fall back to
  // defaults (mirrors updateSettings). We persist via updateSettings below.
  const sIn = (obj.settings ?? {}) as Record<string, unknown>;
  const settings: ViewSettings = {
    allViewMode: sIn.allViewMode === 'compact' || sIn.allViewMode === 'detail' ? sIn.allViewMode : 'detail',
    cardSize: sIn.cardSize === 'xs' || sIn.cardSize === 'sm' || sIn.cardSize === 'md' || sIn.cardSize === 'lg' ? sIn.cardSize : 'md',
    siteName: typeof sIn.siteName === 'string' ? sIn.siteName : 'zyes',
    siteLogo: typeof sIn.siteLogo === 'string' ? sIn.siteLogo : '',
    defaultEngine: typeof sIn.defaultEngine === 'string' && sIn.defaultEngine.trim() ? sIn.defaultEngine.slice(0, 64).trim() : 'google',
    clickBadge: typeof sIn.clickBadge === 'boolean' ? sIn.clickBadge : true,
    searchHistory: typeof sIn.searchHistory === 'boolean' ? sIn.searchHistory : true,
  };

  return { categories, bookmarks: validBookmarks, settings };
}

// Overwrite the store with the imported snapshot. REPLACE strategy: existing
// categories + bookmarks are wiped first. Before touching anything, the current
// data.json is copied to data.json.bak as a manual-recovery safety net (the
// caller confirmed this twice in the UI; the .bak is the last resort if the
// import turns out wrong). searchEngines are preserved (import doesn't touch
// them). Returns the freshly-imported settings so the client can refresh.
export function importData(raw: unknown): { ok: true; settings: ViewSettings } | { ok: false; error: string } {
  const parsed = parseImport(raw);
  if ('error' in parsed) return { ok: false, error: parsed.error };

  // Safety backup: copy current data.json → data.json.bak (overwrites prior
  // .bak; we keep only the most recent pre-import state, which is the one you'd
  // actually want to recover to).
  const dataPath = getStorePath();
  if (existsSync(dataPath)) {
    try {
      copyFileSync(dataPath, `${dataPath}.bak`);
    } catch (e) {
      // Backup failure shouldn't block the import — log and continue. The
      // user already confirmed overwrite; a missing .bak just means no auto
      // safety net (they can still re-export before future imports).
      console.error('import backup copy failed (non-fatal):', String(e));
    }
  }

  const data = getData();
  data.categories = parsed.categories;
  data.bookmarks = parsed.bookmarks;
  saveData(data);

  // Persist settings through updateSettings so defaults/validation apply.
  // Suppress the nested settings.update log so one import yields one entry.
  const settings = updateSettings(parsed.settings, { recordActivity: false });
  recordActivity('data.import', '', { categories: parsed.categories.length, bookmarks: parsed.bookmarks.length });
  return { ok: true, settings };
}

// ── HTML import (NETSCAPE-Bookmark-file-1) ────────────────────────────────
// Lets users pull in bookmarks exported from any browser. Parsing is shared
// with the Worker via src/lib/netscape.ts (pure functions, no DOM). The parsed
// tree is flattened: top-level folders → categories, nested folders' bookmarks
// attach to their top-level ancestor, root-level bookmarks → uncategorized.
// Icons are dropped (re-fetched via the icon proxy).
//
// mode='replace': wipe + write (like importData). Backs up first.
// mode='merge': keep existing data; reuse a category by name if it exists,
//   else create it; append bookmarks with fresh ids and continuing sortOrder.
//   Duplicate URLs are allowed (the user de-dupes by hand later).
export function importHtmlData(
  html: string,
  mode: 'replace' | 'merge'
): { ok: true; settings: ViewSettings } | { ok: false; error: string } {
  let parsed: ReturnType<typeof parseNetscape>;
  try {
    parsed = parseNetscape(html);
  // Filter out non-http(s) URLs (javascript:, data:, etc.) to prevent XSS.
  for (const c of parsed.categories) c.bookmarks = c.bookmarks.filter((b) => {
    try { const u = new URL(b.url); return u.protocol === 'http:' || u.protocol === 'https:'; }
    catch { return false; }
  });
  parsed.unfiled = parsed.unfiled.filter((b) => {
    try { const u = new URL(b.url); return u.protocol === 'http:' || u.protocol === 'https:'; }
    catch { return false; }
  });
  } catch (e) {
    return { ok: false, error: `解析 HTML 失败: ${String(e)}` };
  }

  const totalBookmarks = parsed.unfiled.length + parsed.categories.reduce((n, c) => n + c.bookmarks.length, 0);
  if (totalBookmarks === 0) {
    return { ok: false, error: '文件中未找到任何书签(可能不是有效的 NETSCAPE 书签文件)' };
  }

  // Helper: build a Bookmark from a parsed entry at a given categoryId/sortOrder.
  const now = () => new Date().toISOString();
  const safeDate = (seconds: number | undefined): string => {
    if (!seconds || !Number.isFinite(seconds)) return now();
    const ms = seconds * 1000;
    // new Date(ms).toISOString() throws RangeError outside ±8.64e15 ms.
    if (!Number.isFinite(ms) || Math.abs(ms) > 8.64e15) return now();
    try { return new Date(ms).toISOString(); } catch { return now(); }
  };
  const toBookmark = (b: { title: string; url: string; addDate?: number }, categoryId: string, sortOrder: number): Bookmark => ({
    id: nanoid(10),
    categoryId,
    title: b.title || b.url,
    url: b.url,
    description: '',
    icon: null,
    openTarget: 'new',
    displayMode: 'compact',
    pinned: false,
    sortOrder,
    createdAt: safeDate(b.addDate),
    updatedAt: safeDate(b.addDate),
  });

  // Safety backup before any mutation (both modes — merge can also go wrong,
  // and the user confirmed).
  const dataPath = getStorePath();
  if (existsSync(dataPath)) {
    try { copyFileSync(dataPath, `${dataPath}.bak`); } catch (e) { console.error('html import backup failed (non-fatal):', String(e)); }
  }

  const data = getData();

  if (mode === 'replace') {
    // Wipe + write. Build categories/bookmarks from the parsed tree.
    const categories: Category[] = [];
    const bookmarks: Bookmark[] = [];
    parsed.categories.forEach((c, ci) => {
      const catId = nanoid(10);
      categories.push({
        id: catId, name: c.name, icon: '', sortOrder: ci, displayMode: 'detail', createdAt: now(),
      });
      c.bookmarks.forEach((b, bi) => bookmarks.push(toBookmark(b, catId, bi)));
    });
    parsed.unfiled.forEach((b, i) => bookmarks.push(toBookmark(b, '', i)));
    data.categories = categories;
    data.bookmarks = bookmarks;
    saveData(data);
    recordActivity('data.import_html', '', { mode, categories: categories.length, bookmarks: bookmarks.length });
    return { ok: true, settings: getSettings() };
  }

  // merge: reuse existing categories by name, create missing ones, append.
  const existingByName = new Map(data.categories.map((c) => [c.name, c]));
  const maxSortByCat = new Map<string, number>();
  for (const b of data.bookmarks) {
    const cur = maxSortByCat.get(b.categoryId) ?? -1;
    if (b.sortOrder > cur) maxSortByCat.set(b.categoryId, b.sortOrder);
  }
  const nextSort = (catId: string): number => {
    const cur = maxSortByCat.get(catId) ?? -1;
    const next = cur + 1;
    maxSortByCat.set(catId, next);
    return next;
  };

  parsed.categories.forEach((c, ci) => {
    let cat = existingByName.get(c.name);
    if (!cat) {
      cat = {
        id: nanoid(10), name: c.name, icon: '',
        sortOrder: data.categories.length + ci, displayMode: 'detail', createdAt: now(),
      };
      data.categories.push(cat);
      existingByName.set(c.name, cat);
    }
    c.bookmarks.forEach((b) => data.bookmarks.push(toBookmark(b, cat!.id, nextSort(cat!.id))));
  });
  // Unfiled → uncategorized (categoryId ''), continuing that bucket's order.
  parsed.unfiled.forEach((b) => data.bookmarks.push(toBookmark(b, '', nextSort(''))));

  saveData(data);
  recordActivity('data.import_html', '', { mode, categories: data.categories.length, bookmarks: data.bookmarks.length });
  return { ok: true, settings: getSettings() };
}
