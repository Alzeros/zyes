<script lang="ts">
  import { isAuthenticated, getToken, setToken, removeToken, maybeRefresh, setForceLogoutHandler } from './lib/auth';
  import { revokeAll } from './lib/iconCache.svelte';
  import { api, dayKey, reportClick } from './lib/api';
  import { API_BASE } from './lib/base';
  import { getLang, toggleLang, t } from './lib/i18n';
  import { isValidUrl } from './lib/utils';
  import type { Bookmark, Category, ClickStatRow, SearchEngine, StatsEvents, ViewSettings } from './lib/types';
  import LoginScreen from './components/LoginScreen.svelte';
  import Header from './components/Header.svelte';
  import CategorySidebar from './components/CategorySidebar.svelte';
  import BookmarkGrid from './components/BookmarkGrid.svelte';
  import BookmarkPalette from './components/BookmarkPalette.svelte';
  import BookmarkModal from './components/BookmarkModal.svelte';

  let authenticated = $state(isAuthenticated());
  let loading = $state(isAuthenticated());
  let lang = $state(getLang());
  let categories = $state<Category[]>([]);
  let bookmarks = $state<Bookmark[]>([]);
  let searchEngines = $state<SearchEngine[]>([]);
  let activeCategoryId = $state<string>('all');
  let paletteOpen = $state(false);
  let sharePrefill = $state<{ title: string; url: string } | null>(null);
  const shortcutLabel =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)
      ? '⌘K'
      : 'Ctrl K';
  const SETTINGS_STORAGE_KEY = 'zyes_view_settings';
  const SHARE_STORAGE_KEY = 'zyes_pending_share';
  const PINNED_ID = '__pinned__';
  function loadStoredSettings(): ViewSettings {
    const fallback: ViewSettings = {
      allViewMode: 'detail',
      cardSize: 'md',
      siteName: 'zyes',
      siteLogo: '',
      defaultEngine: 'google',
      clickBadge: true,
      searchHistory: true,
    };
    try {
      const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
      if (raw) return { ...fallback, ...JSON.parse(raw) };
    } catch {}
    return fallback;
  }
  function persistSettings(s: ViewSettings) {
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(s));
    } catch {}
  }

  // ── Share-to-zyes / bookmarklet quick add ───────────────────────────────
  // PWA Share Target and the bookmarklet both navigate to the SPA with a URL
  // (and optional title). Remember the payload so it survives the login screen.
  function normalizeShare(rawUrl: string | null, rawTitle: string | null, rawText: string | null) {
    let url = (rawUrl || '').trim();
    let title = (rawTitle || '').trim();
    const text = (rawText || '').trim();
    if (!url && isValidUrl(text)) url = text;
    if (!title && !isValidUrl(text)) title = text;
    if (!url && isValidUrl(title)) {
      url = title;
      title = '';
    }
    if (!isValidUrl(url)) return null;
    return { title: title || new URL(url).hostname, url };
  }

  function rememberShare(prefill: { title: string; url: string }) {
    sharePrefill = prefill;
    try {
      sessionStorage.setItem(SHARE_STORAGE_KEY, JSON.stringify(prefill));
    } catch {}
  }

  function clearShare() {
    sharePrefill = null;
    try {
      sessionStorage.removeItem(SHARE_STORAGE_KEY);
    } catch {}
  }

  function restoreShare() {
    if (sharePrefill) return;
    try {
      const raw = sessionStorage.getItem(SHARE_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { title?: unknown; url?: unknown };
      if (typeof parsed.url === 'string' && isValidUrl(parsed.url)) {
        sharePrefill = {
          url: parsed.url,
          title: typeof parsed.title === 'string' ? parsed.title : new URL(parsed.url).hostname,
        };
      }
    } catch {}
  }

  function consumeShareFromLocation() {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const isShareRoute = window.location.pathname.replace(/\/$/, '') === '/share';
    const rawUrl = params.get('url') || params.get('add');
    const rawTitle = params.get('title');
    const rawText = params.get('text');
    if (!isShareRoute && !rawUrl && !rawTitle && !rawText) return;
    const prefill = normalizeShare(rawUrl, rawTitle, rawText);
    if (prefill) rememberShare(prefill);
    ['url', 'add', 'title', 'text'].forEach((k) => params.delete(k));
    const cleanPath = isShareRoute ? '/' : window.location.pathname;
    const qs = params.toString();
    history.replaceState(null, '', cleanPath + (qs ? '?' + qs : '') + window.location.hash);
  }

  consumeShareFromLocation();
  let viewSettings = $state<ViewSettings>(loadStoredSettings());
  let didInitialFetch = $state(false);

  // ── Click statistics ──────────────────────────────────────────────────────
  // Raw per-(card, day) rows from GET /api/stats/clicks. Kept as rows (not
  // pre-aggregated maps) so the settings panel's heatmap/top-list can slice
  // the same state without a second fetch.
  let clickRows = $state<ClickStatRow[]>([]);
  let statsEvents = $state<StatsEvents>({ clicks: [], searches: [], activities: [] });
  let todayKey = $state(dayKey());

  // Check if calendar day has rolled over across midnight; if so, update
  // todayKey and refresh stats so "today" badges reset cleanly.
  function checkDayRollover() {
    const currentDay = dayKey();
    if (currentDay !== todayKey) {
      todayKey = currentDay;
      if (authenticated) {
        void refreshClickStats();
      }
    }
  }

  // cardId → total clicks (all days) and cardId → clicks today. Both derived
  // so they update reactively when handleCardClick bumps clickRows optimistically.
  let clickTotal = $derived.by(() => {
    const m = new Map<string, number>();
    for (const r of clickRows) m.set(r.cardId, (m.get(r.cardId) ?? 0) + r.count);
    return m;
  });
  let clickToday = $derived.by(() => {
    const m = new Map<string, number>();
    for (const r of clickRows) if (r.day === todayKey) m.set(r.cardId, (m.get(r.cardId) ?? 0) + r.count);
    return m;
  });

  // Badge toggle (Settings → 卡片 → 点击统计). Off = cards receive empty
  // maps, so no badge renders anywhere — while click REPORTING continues
  // untouched, so the stats page keeps counting. `!== false` treats the field
  // as on when an older backend omits it.
  const NO_CLICKS = new Map<string, number>();
  let showClickBadge = $derived(viewSettings.clickBadge !== false);
  let showSearchHistory = $derived(viewSettings.searchHistory !== false);
  let badgeToday = $derived(showClickBadge ? clickToday : NO_CLICKS);
  let badgeTotal = $derived(showClickBadge ? clickTotal : NO_CLICKS);

  // Optimistic local bump fired by every card-open path (card click + context
  // menu "open"). The server report itself is fire-and-forget inside the card
  // (reportClick); this only advances the badge instantly so the UI feels live.
  // Route the day check through checkDayRollover so a post-midnight first click
  // also triggers a stats refetch (yesterday's rows flow back into clickRows).
  function handleCardClick(cardId: string) {
    checkDayRollover();
    const currentDay = todayKey;
    const i = clickRows.findIndex((r) => r.cardId === cardId && r.day === currentDay);
    if (i >= 0) clickRows[i] = { ...clickRows[i], count: clickRows[i].count + 1 };
    else clickRows = [...clickRows, { cardId, day: currentDay, count: 1 }];
  }

  function handlePaletteOpen(bookmark: Bookmark) {
    paletteOpen = false;
    reportClick(bookmark.id, 'palette');
    handleCardClick(bookmark.id);
    window.open(bookmark.url, bookmark.openTarget === 'self' ? '_self' : '_blank', 'noopener,noreferrer');
  }

  // ⌘K / Ctrl+K opens the local bookmark filter; skip while another dialog
  // or context menu is open so it never stacks over an active overlay.
  $effect(() => {
    function onKey(e: KeyboardEvent) {
      if (!authenticated || loading) return;
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== 'k') return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      e.preventDefault();
      paletteOpen = true;
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Refresh aggregated click counters (used on load / day rollover). Kept
  // separate from raw events so page load never downloads up to 15k event rows
  // that are only rendered inside StatsModal.
  let statsRefreshPromise: Promise<void> | null = null;
  async function refreshClickStats(): Promise<void> {
    if (statsRefreshPromise) return statsRefreshPromise;
    statsRefreshPromise = (async () => {
      try {
        const { rows } = await api.get<{ rows: ClickStatRow[] }>('/api/stats/clicks');
        clickRows = rows;
        todayKey = dayKey();
      } catch (err) {
        console.error('Failed to fetch click stats:', err);
      } finally {
        statsRefreshPromise = null;
      }
    })();
    return statsRefreshPromise;
  }

  let eventsRefreshPromise: Promise<void> | null = null;
  async function refreshStatsEvents(): Promise<void> {
    if (eventsRefreshPromise) return eventsRefreshPromise;
    eventsRefreshPromise = (async () => {
      try {
        statsEvents = await api.get<StatsEvents>('/api/stats/events?limit=5000');
      } catch (err) {
        // Older backends may not expose /events; keep existing stats usable.
        console.error('Failed to fetch stats events:', err);
      } finally {
        eventsRefreshPromise = null;
      }
    })();
    return eventsRefreshPromise;
  }

  async function refreshStatsAll(): Promise<void> {
    await Promise.allSettled([refreshClickStats(), refreshStatsEvents()]);
  }

  async function handleClearStats(scope: 'searches' | 'events' | 'all'): Promise<boolean> {
    try {
      await api.delete(`/api/stats?scope=${scope}`);
      if (scope === 'searches') {
        statsEvents = { ...statsEvents, searches: [] };
      } else if (scope === 'events') {
        statsEvents = { clicks: [], searches: [], activities: [] };
      } else {
        clickRows = [];
        statsEvents = { clicks: [], searches: [], activities: [] };
      }
      return true;
    } catch (err) {
      console.error('Failed to clear stats:', err);
      return false;
    }
  }

  // Keep the browser tab title in sync with the persisted site name. Falls back
  // to 'zyes' whenever the settings value is blank. (The Node backend doesn't
  // persist siteName, so GET /api/settings/view can return it missing/undefined;
  // guard against that rather than crashing the whole app.)
  $effect(() => {
    const name = viewSettings?.siteName;
    document.title = (typeof name === 'string' ? name.trim() : '') || 'zyes';
  });

  // Card edit mode: an explicit toggle next to the compact/detail switch.
  // When ON, card drag-to-reorder is enabled on EVERY device (desktop included —
  // it used to be always-on on desktop and gated on touch). Drag is now local-only
  // until the user clicks Apply: each group's finalised order is staged in
  // `pendingReorders` and reconciled to the server in one batch on Apply.
  // Exiting edit mode without Apply DISCARDS local reorder changes (the saved
  // server order is restored by re-fetching).
  let cardEditMode = $state(false);
  // groupId → final card id order reported by that group during edit mode.
  // 'all' view: one entry per category group + the 'uncategorized' (key '').
  let pendingReorders = $state<Map<string, string[]>>(new Map());
  let hasPendingChanges = $derived(pendingReorders.size > 0);

  function enterCardEdit() {
    cardEditMode = true;
    pendingReorders = new Map();
  }
  function exitCardEdit() {
    // Discard: drop staged reorders, leave edit mode, and refetch so each
    // group's local dnd `items` is reset back to the saved server order. The
    // refetch is the authoritative "undo" — it also rebuilds cross-group
    // membership cleanly (cross-group drags share a dnd type, so local-only
    // state is the messiest part to roll back by hand).
    cardEditMode = false;
    pendingReorders = new Map();
    if (authenticated) void fetchData();
  }
  async function applyCardEdits() {
    // Reconcile every changed group in one pass. Each entry pins a card to
    // (groupId, index); cross-group drags are covered because both the source
    // and target groups report their final order.
    for (const [groupId, ids] of pendingReorders) {
      const reassign = ids.map((id, i) => ({ id, categoryId: groupId, sortOrder: i }));
      try {
        await api.put('/api/bookmarks/reassign', { items: reassign });
      } catch (err) {
        console.error('Reassign failed for group', groupId, err);
        window.alert('保存排序失败，请重试 / Failed to save order, please retry');
        // Keep edit mode + staged reorders so the user can retry. Never mark
        // server state as saved when the write failed.
        return;
      }
      // Apply locally so the order/ownership sticks without a refetch.
      const patchById = new Map(reassign.map((r) => [r.id, r]));
      bookmarks = bookmarks.map((b) => {
        const p = patchById.get(b.id);
        return p ? { ...b, categoryId: p.categoryId, sortOrder: p.sortOrder } : b;
      });
    }
    cardEditMode = false;
    pendingReorders = new Map();
  }
  // Stage a group's finalised order (called by BookmarkGroup's onreconcile
  // while in edit mode). Outside edit mode this isn't wired up — drag is off.
  function stageReorder(groupId: string, ids: string[]) {
    if (!cardEditMode) return;
    const next = new Map(pendingReorders);
    next.set(groupId, ids);
    pendingReorders = next;
  }

  let filteredBookmarks = $derived(
    activeCategoryId === 'all'
      ? bookmarks
      : activeCategoryId === PINNED_ID
        ? bookmarks.filter((b) => b.pinned === true)
        : bookmarks.filter((b) => b.categoryId === activeCategoryId)
  );

  // The currently-selected category object (null for "all" / pinned).
  let activeCategory = $derived(
    activeCategoryId === 'all' || activeCategoryId === PINNED_ID
      ? null
      : categories.find((c) => c.id === activeCategoryId) ?? null
  );
  let cardSize = $derived(viewSettings.cardSize);
  let siteName = $derived(viewSettings.siteName);
  let siteLogo = $derived(viewSettings.siteLogo);

  // Per-card display mode (compact/detail) is set via each bookmark's
  // right-click menu — handled by handleBookmarkUpdate (PUT /api/bookmarks/:id).
  // There is no global/per-category view-mode switch anymore.

  // Unified "apply" from the settings panel: a single save of all edited fields.
  // cardSize/siteName go through one PUT so only one network round-trip happens
  // even when both changed. Empty/unchanged fields are omitted from the PUT body.
  // (Card drag is no longer a setting — it's the edit-mode toggle on the grid.)
  interface SettingsPatch {
    cardSize?: ViewSettings['cardSize'];
    siteName?: string;
    siteLogo?: string;
    clickBadge?: boolean;
    searchHistory?: boolean;
  }
  async function handleSaveSettings(patch: SettingsPatch): Promise<boolean> {
    try {
      const apiBody: Record<string, string | boolean> = {};
      if (patch.cardSize !== undefined && patch.cardSize !== viewSettings.cardSize) apiBody.cardSize = patch.cardSize;
      if (patch.siteName !== undefined && patch.siteName !== viewSettings.siteName) apiBody.siteName = patch.siteName.slice(0, 64).trim();
      if (patch.siteLogo !== undefined && patch.siteLogo !== viewSettings.siteLogo) apiBody.siteLogo = patch.siteLogo.slice(0, 256).trim();
      if (patch.clickBadge !== undefined && patch.clickBadge !== showClickBadge) apiBody.clickBadge = patch.clickBadge;
      if (patch.searchHistory !== undefined && patch.searchHistory !== showSearchHistory) apiBody.searchHistory = patch.searchHistory;
      if (Object.keys(apiBody).length > 0) {
        const updated = await api.put<ViewSettings>("/api/settings/view", apiBody);
        viewSettings = { ...viewSettings, ...updated };
        persistSettings(viewSettings);
      }
      return true;
    } catch (err) {
      console.error("Failed to save settings:", err);
      return false;
    }
  }

  async function handleSaveEngines(engines: { id: string; isActive: boolean }[], defaultEngine: string): Promise<boolean> {
    try {
      const updated = await api.put<SearchEngine[]>("/api/search/engines", { engines, defaultEngine });
      searchEngines = updated;
      // The engine PUT owns defaultEngine; persist the new value locally so the
      // current session (and the next page load) uses it without a refetch.
      viewSettings = { ...viewSettings, defaultEngine };
      persistSettings(viewSettings);
      return true;
    } catch (err) {
      console.error("Failed to save search engines:", err);
      return false;
    }
  }

  let categoryCounts = $derived(() => {
    const counts: Record<string, number> = {
      all: bookmarks.length,
      [PINNED_ID]: bookmarks.filter((b) => b.pinned === true).length,
    };
    for (const b of bookmarks) {
      counts[b.categoryId] = (counts[b.categoryId] || 0) + 1;
    }
    return counts;
  });

  async function fetchData() {
    loading = true;
    try {
      const [cats, bms, engines, settings] = await Promise.all([
        api.get<Category[]>('/api/categories'),
        api.get<Bookmark[]>('/api/bookmarks'),
        api.get<SearchEngine[]>('/api/search/engines'),
        api.get<ViewSettings>('/api/settings/view'),
      ]);
      categories = cats;
      bookmarks = bms;
      searchEngines = engines;
      viewSettings = settings;
      persistSettings(settings);
      // Stats load independently of the core data — an older backend without
      // the routes (or a transient failure) must never block the page.
      void refreshClickStats();
    } catch (err) {
      console.error('Failed to fetch data:', err);
    } finally {
      loading = false;
    }
  }

  async function handleLogin(event: CustomEvent<string>) {
    setToken(event.detail);
    authenticated = true;
    // Claim the initial fetch here so the $effect below doesn't fire a second,
    // concurrent fetchData() on first login.
    didInitialFetch = true;
    await fetchData();
    restoreShare();
  }

  function handleLogout() {
    revokeAll();
    removeToken();
    authenticated = false;
    categories = [];
    bookmarks = [];
    searchEngines = [];
    activeCategoryId = 'all';
    paletteOpen = false;
    clearShare();
    viewSettings = { allViewMode: 'detail', cardSize: 'md', siteName: 'zyes', siteLogo: '', defaultEngine: 'google', clickBadge: true, searchHistory: true };
    clickRows = [];
    statsEvents = { clicks: [], searches: [], activities: [] };
    didInitialFetch = false;
  }

  // Let api.ts drop us back to the login screen in place (no hard reload) when
  // a request 401s and refresh can't save it — see auth.ts forceLogout().
  setForceLogoutHandler(handleLogout);

  async function handleBookmarkAdd(bookmark: Omit<Bookmark, 'id' | 'createdAt' | 'updatedAt'>) {
    const newBm = await api.post<Bookmark>('/api/bookmarks', bookmark);
    bookmarks = [...bookmarks, newBm];
  }

  async function handleBookmarkUpdate(id: string, patch: Partial<Bookmark>) {
    const updated = await api.put<Bookmark>(`/api/bookmarks/${id}`, patch);
    bookmarks = bookmarks.map((b) => (b.id === id ? updated : b));
  }

  async function handleBookmarkDelete(id: string) {
    await api.delete(`/api/bookmarks/${id}`);
    bookmarks = bookmarks.filter((b) => b.id !== id);
  }

  // Bookmarks reconciliation is now staged during card edit mode (see
  // stageReorder/applyCardEdits). Outside edit mode drag is off, so there's no
  // per-drag reconcile handler anymore.

  async function handleCategoryAdd(cat: { name: string; icon: string }) {
    const newCat = await api.post<Category>('/api/categories', cat);
    categories = [...categories, newCat];
  }

  async function handleCategoryUpdate(id: string, patch: Partial<Category>) {
    const updated = await api.put<Category>(`/api/categories/${id}`, patch);
    categories = categories.map((c) => (c.id === id ? updated : c));
  }

  async function handleCategoryReorder(items: { id: string; sortOrder: number }[]) {
    await api.put('/api/categories/reorder', { items });
    // Apply new sortOrder locally so the sidebar and the "All" page section order
    // (which derives from categories.sortOrder) update immediately.
    const orderById = new Map(items.map((it) => [it.id, it.sortOrder]));
    categories = categories.map((c) =>
      orderById.has(c.id) ? { ...c, sortOrder: orderById.get(c.id)! } : c
    );
  }

  async function handleCategoryDelete(id: string) {
    await api.delete(`/api/categories/${id}?strategy=move`);
    categories = categories.filter((c) => c.id !== id);
    // Move bookmarks from deleted category to uncategorized
    bookmarks = bookmarks.map((b) => (b.categoryId === id ? { ...b, categoryId: '' } : b));
    if (activeCategoryId === id) activeCategoryId = 'all';
  }

  function handleSwitchLang() {
    toggleLang();
    location.reload();
  }

  // ── Data export / import ────────────────────────────────────────────────
  // Export: fetch the snapshot with the auth header (can't use api.get — it
  // parses JSON; we need the raw blob to trigger a download + read the
  // Content-Disposition filename). Build an object URL + synthetic <a> click.
  async function handleExport(): Promise<void> {
    const token = getToken();
    const res = await fetch(`${API_BASE}/api/data/export`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw new Error(`Export failed: ${res.status}`);
    // Prefer the server's filename (zyes-export-YYYY-MM-DD.json), fall back.
    const cd = res.headers.get('Content-Disposition') || '';
    const match = cd.match(/filename="?([^"]+)"?/);
    const filename = match?.[1] || `zyes-export.json`;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  // Import: POST the parsed JSON. REPLACE strategy on the backend (existing
  // data wiped, a backup stashed). On success, refetch everything so the UI
  // reflects the imported state. The UI confirms twice before calling this.
  async function handleImport(file: File): Promise<void> {
    const text = await file.text();
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new Error('文件不是有效的 JSON');
    }
    const result = await api.post<{ settings: ViewSettings }>('/api/data/import', payload);
    // Refresh all data from the server so categories/bookmarks/settings match
    // the freshly-imported state (local state is fully replaced server-side).
    await fetchData();
    // Import is REPLACE: old category ids no longer exist. Clear the selection
    // or the grid would filter everything out and look empty.
    activeCategoryId = 'all';
    // result.settings is the imported settings; fetchData already pulled the
    // canonical version, but apply immediately for snappy feedback.
    viewSettings = { ...viewSettings, ...result.settings };
  }

  // Export HTML (NETSCAPE bookmarks): same auth-header fetch + download as JSON,
  // just a different endpoint + content type.
  async function handleExportHtml(): Promise<void> {
    const token = getToken();
    const res = await fetch(`${API_BASE}/api/data/export-html`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw new Error(`Export HTML failed: ${res.status}`);
    const cd = res.headers.get('Content-Disposition') || '';
    const match = cd.match(/filename="?([^"]+)"?/);
    const filename = match?.[1] || `zyes-bookmarks.html`;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  // Import HTML (NETSCAPE bookmarks). mode = 'replace' (wipe+overwrite) or
  // 'merge' (append). The caller already confirmed; we just POST the raw HTML
  // text + mode and refresh on success.
  async function handleImportHtml(file: File, mode: 'replace' | 'merge'): Promise<void> {
    const html = await file.text();
    const result = await api.post<{ settings: ViewSettings }>('/api/data/import-html', { html, mode });
    await fetchData();
    activeCategoryId = 'all';
    viewSettings = { ...viewSettings, ...result.settings };
    persistSettings(viewSettings);
  }

  // ── All-weather date rollover & lifecycle synchronization ──────────────────
  // Keeps "today" badges, efficiency metrics, and auth tokens synchronized across
  // all operating system and browser states without requiring user clicks:
  //
  // 1. Sleep/Wake Heartbeat: Monitors wall-clock drift. If the heartbeat detects
  //    a gap (>2500ms between 1000ms ticks), the system was suspended (laptop lid
  //    closed, OS sleep, thread freezing). It immediately executes checkDayRollover()
  //    and maybeRefresh() so badges are already refreshed when the user looks at the screen.
  // 2. High-frequency rollover check: Checks if calendar day rolled over every second,
  //    guaranteeing near-instant zero-latency update at midnight even without sleep.
  // 3. Precision Midnight Strike: Schedules a sub-second timer to hit 00:00:00.050 sharp.
  // 4. Lifecycle Event Matrix: Catches window focus, tab visibilitychange, pageshow
  //    (bfcache), network online (reconnect retry), and passive pointerdown (any interaction).
  // 5. Idle token renewal: 15-minute background pulse to renew JWT long before expiry.
  $effect(() => {
    let midnightTimerId: number | undefined;

    function sync() {
      checkDayRollover();
      if (document.visibilityState === 'visible') {
        void maybeRefresh();
      }
    }

    function schedulePrecisionMidnight() {
      if (midnightTimerId !== undefined) window.clearTimeout(midnightTimerId);
      const now = new Date();
      const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 50);
      const delay = Math.max(50, nextMidnight.getTime() - now.getTime());
      midnightTimerId = window.setTimeout(() => {
        midnightTimerId = undefined;
        sync();
        schedulePrecisionMidnight();
      }, delay);
    }

    // 1. Sleep/wake detection & per-second rollover heartbeat
    let lastTick = Date.now();
    const heartbeatId = window.setInterval(() => {
      const now = Date.now();
      const drift = now - lastTick;
      lastTick = now;

      // Clock jumped forward significantly: laptop woke from sleep or tab thawed from background freeze
      if (drift > 2500) {
        sync();
        schedulePrecisionMidnight();
      } else {
        checkDayRollover();
      }
    }, 1000);

    // 2. Window & tab lifecycle events
    function onVisibility() {
      if (document.visibilityState === 'visible') {
        sync();
        schedulePrecisionMidnight();
      }
    }
    function onFocus() {
      sync();
      schedulePrecisionMidnight();
    }
    function onOnline() {
      sync();
      if (authenticated) {
        void refreshClickStats();
      }
    }
    function onPointerDown() {
      checkDayRollover();
    }

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    window.addEventListener('pageshow', onVisibility);
    window.addEventListener('online', onOnline);
    window.addEventListener('pointerdown', onPointerDown, { passive: true, capture: true });

    // 3. 15-minute proactive token renewal backstop
    const tokenIntervalId = window.setInterval(() => {
      void maybeRefresh();
    }, 15 * 60 * 1000);

    // Initial setup
    schedulePrecisionMidnight();

    return () => {
      if (midnightTimerId !== undefined) window.clearTimeout(midnightTimerId);
      window.clearInterval(heartbeatId);
      window.clearInterval(tokenIntervalId);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pageshow', onVisibility);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('pointerdown', onPointerDown, { capture: true });
    };
  });
  // Auto-fetch when becoming authenticated (runs once per login session)
  $effect(() => {
    if (authenticated && !didInitialFetch) {
      didInitialFetch = true;
      fetchData();
    }
  });
</script>

{#if !authenticated}
  <LoginScreen {lang} onlogin={handleLogin} />
{:else}
  <div class="h-screen flex flex-col bg-bg dark:bg-bg-dark">
    <Header
      {searchEngines}
      {lang}
      {cardSize}
      {siteName}
      {siteLogo}
      clickBadge={showClickBadge}
      searchHistory={showSearchHistory}
      defaultEngine={viewSettings.defaultEngine}
      statsRows={clickRows}
      {statsEvents}
      {todayKey}
      {bookmarks}
      {categories}
      onrefreshStats={refreshStatsAll}
      onclearStats={handleClearStats}
      onlogout={handleLogout}
      ontoggleLang={handleSwitchLang}
      onsave={handleSaveSettings}
      onexport={handleExport}
      onimport={handleImport}
      onexportHtml={handleExportHtml}
      onimportHtml={handleImportHtml}
      onsaveEngines={handleSaveEngines}
    />
    <div class="flex flex-1 flex-col md:flex-row overflow-hidden">
      <CategorySidebar
        {lang}
        {categories}
        counts={categoryCounts()}
        {activeCategoryId}
        onselect={(e) => (activeCategoryId = e.detail)}
        onadd={handleCategoryAdd}
        onupdate={handleCategoryUpdate}
        ondelete={handleCategoryDelete}
        onreorder={handleCategoryReorder}
      />
      <main class="flex-1 min-h-0 flex flex-col">
        <!-- Toolbar stays outside the scrolling bookmark list so search/edit are always reachable. -->
        <div class="flex items-center justify-between gap-2 px-4 pt-4 pb-3 md:px-6 lg:px-8 shrink-0 z-10 bg-bg/90 dark:bg-bg-dark/90 backdrop-blur-sm border-b border-border/60 dark:border-border-dark/60">
          <button
            type="button"
            onclick={() => (paletteOpen = true)}
            class="inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium bg-surface dark:bg-surface-dark border border-border/80 dark:border-border-dark/80 text-text-secondary dark:text-text-secondary-dark hover:text-primary hover:border-primary/40 shadow-2xs transition-all cursor-pointer"
            title={t('palette.trigger')}
          >
            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
            <span>{t('palette.trigger')}</span>
            <kbd class="hidden sm:inline-flex items-center rounded-md border border-border/80 dark:border-border-dark/80 bg-bg dark:bg-bg-dark px-1.5 py-0.5 text-[10px] font-mono">{shortcutLabel}</kbd>
          </button>
          {#if cardEditMode}
            <div class="inline-flex items-center gap-1.5 p-1 rounded-full bg-surface dark:bg-surface-dark border border-border/80 dark:border-border-dark/80 shadow-xs">
              <button
                type="button"
                onclick={exitCardEdit}
                class="px-3 py-1 rounded-full text-xs font-medium text-text-secondary dark:text-text-secondary-dark hover:bg-bg dark:hover:bg-bg-dark transition-all cursor-pointer"
              >
                {t('grid.editCancel')}
              </button>
              <button
                type="button"
                onclick={applyCardEdits}
                disabled={!hasPendingChanges}
                class="px-3.5 py-1 rounded-full text-xs font-medium bg-primary hover:bg-primary-hover text-white shadow-xs transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {t('grid.editApply')}
              </button>
            </div>
          {:else}
            <button
              type="button"
              onclick={enterCardEdit}
              class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-surface dark:bg-surface-dark border border-border/80 dark:border-border-dark/80 text-text-secondary dark:text-text-secondary-dark hover:text-primary hover:border-primary/40 shadow-2xs transition-all cursor-pointer"
              title={t('grid.editEnter')}
            >
              <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
              </svg>
              {t('grid.editEnter')}
            </button>
          {/if}
        </div>
        <div class="flex-1 min-h-0 overflow-y-scroll px-4 pb-4 pt-3 md:px-6 lg:px-8 thin-scroll [scrollbar-gutter:stable]">
          {#if loading}
            <div class="flex items-center justify-center h-64">
              <div class="w-8 h-8 border-3 border-primary border-t-transparent rounded-full animate-spin"></div>
            </div>
          {:else}
            <BookmarkGrid
              {lang}
              bookmarks={filteredBookmarks}
              {categories}
              {activeCategoryId}
              {cardSize}
              editMode={cardEditMode}
              clickToday={badgeToday}
              clickTotal={badgeTotal}
              onadd={handleBookmarkAdd}
              onupdate={handleBookmarkUpdate}
              ondelete={handleBookmarkDelete}
              onreconcile={stageReorder}
              onclicked={handleCardClick}
            />
          {/if}
        </div>
      </main>
    </div>
    {#if paletteOpen}
      <BookmarkPalette
        {bookmarks}
        {categories}
        {activeCategoryId}
        onopen={handlePaletteOpen}
        onclose={() => (paletteOpen = false)}
      />
    {/if}
    {#if sharePrefill}
      <BookmarkModal
        {lang}
        {categories}
        initialTitle={sharePrefill.title}
        initialUrl={sharePrefill.url}
        onclose={clearShare}
        onsave={async (data) => {
          await handleBookmarkAdd(data);
          clearShare();
        }}
      />
    {/if}
  </div>
{/if}
