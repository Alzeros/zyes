<script lang="ts">
  import { t } from '../lib/i18n';
  import type { ActivityEvent, Bookmark, Category, ClickEvent, ClickSource, ClickStatRow, SearchEvent } from '../lib/types';

  // "Usage profile" bento section of the stats modal: derives fun insights
  // from the raw event feeds (clicks with timestamps/source, searches, activity)
  // plus the current bookmark collection. Every card degrades gracefully while
  // there is not enough data yet.
  let {
    clickEvents = [],
    searchEvents = [],
    activityEvents = [],
    statsRows = [],
    bookmarks,
    categories,
    everClickedCount = 0,
  }: {
    clickEvents?: ClickEvent[];
    searchEvents?: SearchEvent[];
    activityEvents?: ActivityEvent[];
    statsRows?: ClickStatRow[];
    bookmarks: Bookmark[];
    categories: Category[];
    everClickedCount?: number;
  } = $props();

  const SOURCE_COLORS: Record<ClickSource, string> = {
    card: 'var(--color-primary)',
    menu: '#f59e0b',
    palette: '#10b981',
  };
  const SOURCE_KEYS: Record<ClickSource, string> = {
    card: 'stats.profile.source.card',
    menu: 'stats.profile.source.menu',
    palette: 'stats.profile.source.palette',
  };
  const SOURCE_ORDER: ClickSource[] = ['card', 'menu', 'palette'];
  const WORD_THEMES = [
    'text-text dark:text-text-dark',
    'text-primary bg-primary/10',
    'text-text-secondary dark:text-text-secondary-dark',
    'text-amber-600 dark:text-amber-400 bg-amber-500/10',
  ];
  const WEEKDAY_KEYS = [
    'stats.weekday.mon',
    'stats.weekday.tue',
    'stats.weekday.wed',
    'stats.weekday.thu',
    'stats.weekday.fri',
    'stats.weekday.sat',
    'stats.weekday.sun',
  ];
  const ENGINE_LABELS: Record<string, string> = {
    google: 'Google',
    bing: 'Bing',
    duckduckgo: 'DuckDuckGo',
    github: 'GitHub',
    yahoo: 'Yahoo',
    yandex: 'Yandex',
    baidu: 'Baidu',
  };
  const ENGINE_COLORS = ['#14b8a6', 'var(--color-primary)', '#f59e0b', '#9ca3af', '#8b5cf6', '#ec4899'];

  let cardById = $derived(new Map(bookmarks.map((b) => [b.id, b])));
  let catNameById = $derived(new Map(categories.map((c) => [c.id, c.name])));

  function engineLabel(id: string): string {
    if (ENGINE_LABELS[id]) return ENGINE_LABELS[id];
    return id ? id.charAt(0).toUpperCase() + id.slice(1) : '—';
  }
  function pad2(n: number): string {
    return String(n).padStart(2, '0');
  }
  function hourLabel(h: number): string {
    return `${pad2(((h % 24) + 24) % 24)}:00`;
  }

  let validClicks = $derived(clickEvents.filter((e) => cardById.has(e.cardId)));

  // ── Daily rhythm ─────────────────────────────────────────────────────────
  let hourCounts = $derived.by(() => {
    const arr = Array.from({ length: 24 }, () => 0);
    for (const e of validClicks) {
      const d = new Date(e.clickedAt);
      if (!Number.isNaN(d.getTime())) arr[d.getHours()] += 1;
    }
    return arr;
  });
  let hourTotal = $derived(hourCounts.reduce((a, b) => a + b, 0));
  let hourMax = $derived(Math.max(1, ...hourCounts));
  let peakHour = $derived.by(() => {
    if (!hourTotal) return -1;
    const max = Math.max(...hourCounts);
    return hourCounts.indexOf(max);
  });
  let peakWindow = $derived.by(() => {
    if (!hourTotal) return { start: 0, count: 0 };
    let bestStart = 0;
    let bestCount = -1;
    for (let h = 0; h < 24; h++) {
      const c = hourCounts[h] + hourCounts[(h + 1) % 24];
      if (c > bestCount) {
        bestCount = c;
        bestStart = h;
      }
    }
    return { start: bestStart, count: bestCount };
  });
  let rhythmRange = $derived(`${hourLabel(peakWindow.start)} – ${hourLabel(peakWindow.start + 2)}`);
  let personaKey = $derived.by(() => {
    const h = peakWindow.start;
    if (h >= 20 || h < 4) return 'stats.profile.persona.night';
    if (h >= 4 && h < 9) return 'stats.profile.persona.early';
    if (h >= 13 && h < 17) return 'stats.profile.persona.afternoon';
    return 'stats.profile.persona.day';
  });
  let busiestWeekday = $derived.by(() => {
    const counts = Array.from({ length: 7 }, () => 0);
    for (const e of validClicks) {
      const d = new Date(e.clickedAt);
      if (!Number.isNaN(d.getTime())) counts[(d.getDay() + 6) % 7] += 1;
    }
    const max = Math.max(...counts);
    if (!max) return -1;
    return counts.indexOf(max);
  });
  let hourBars = $derived(
    hourCounts.map((count, h) => ({
      h,
      count,
      height: Math.max(7, Math.round((count / hourMax) * 100)),
      cls:
        h === peakHour
          ? 'bg-primary shadow-[0_0_0_2px_var(--color-primary-subtle)]'
          : count > 0
            ? 'bg-primary/35'
            : 'bg-text/10 dark:bg-text-dark/10',
    }))
  );

  // ── Entry habits ─────────────────────────────────────────────────────────
  let sourceCounts = $derived.by(() => {
    const counts: Record<ClickSource, number> = { card: 0, menu: 0, palette: 0 };
    for (const e of validClicks) {
      if (Object.prototype.hasOwnProperty.call(counts, e.source)) counts[e.source] += 1;
    }
    return counts;
  });
  let sourceTotal = $derived(SOURCE_ORDER.reduce((sum, s) => sum + sourceCounts[s], 0));
  let sourceRows = $derived(
    SOURCE_ORDER.map((source) => {
      const count = sourceCounts[source];
      const pct = sourceTotal ? Math.round((count / sourceTotal) * 100) : 0;
      return { source, count, pct, color: SOURCE_COLORS[source] };
    })
  );
  let sourceGradient = $derived.by(() => {
    if (!sourceTotal) return '';
    const p1 = (sourceCounts.card / sourceTotal) * 100;
    const p2 = p1 + (sourceCounts.menu / sourceTotal) * 100;
    return `conic-gradient(${SOURCE_COLORS.card} 0 ${p1}%, ${SOURCE_COLORS.menu} ${p1}% ${p2}%, ${SOURCE_COLORS.palette} ${p2}% 100%)`;
  });
  let dominantSource = $derived.by(() => {
    let best = sourceRows[0];
    for (const row of sourceRows) if (row.count > best.count) best = row;
    return best;
  });

  // ── Search profile ───────────────────────────────────────────────────────
  let searchTotal = $derived(searchEvents.length);
  let engineRows = $derived.by(() => {
    const m = new Map<string, number>();
    for (const e of searchEvents) m.set(e.engineId, (m.get(e.engineId) ?? 0) + 1);
    const total = [...m.values()].reduce((a, b) => a + b, 0) || 1;
    return [...m.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([id, count], i) => ({
        id,
        label: engineLabel(id),
        count,
        pct: Math.round((count / total) * 100),
        width: Math.max(5, Math.round((count / total) * 100)),
        color: ENGINE_COLORS[i % ENGINE_COLORS.length],
      }));
  });
  let queryTerms = $derived.by(() => {
    const m = new Map<string, { text: string; count: number }>();
    for (const e of searchEvents) {
      const q = e.query.trim();
      if (!q) continue;
      const key = q.toLowerCase();
      const cur = m.get(key);
      if (cur) cur.count += 1;
      else m.set(key, { text: q, count: 1 });
    }
    const all = [...m.values()].sort((a, b) => b.count - a.count || a.text.localeCompare(b.text));
    const top = all.slice(0, 12);
    const maxCount = top[0]?.count ?? 1;
    return top.map((row, i) => {
      const short = row.text.length > 20 ? `${row.text.slice(0, 19)}…` : row.text;
      const scale = maxCount > 1 ? row.count / maxCount : 0.45;
      return {
        ...row,
        short,
        size: Math.round(11 + scale * 7),
        cls: WORD_THEMES[i % WORD_THEMES.length],
      };
    });
  });
  let topQuery = $derived(queryTerms[0]?.text ?? '');
  let searchRatioText = $derived.by(() => {
    const searches = searchTotal;
    const opens = validClicks.length;
    if (!searches || !opens) return '';
    if (searches <= opens) {
      return t('stats.profile.ratio', { a: '1', b: (opens / searches).toFixed(1).replace(/\.0$/, '') });
    }
    return t('stats.profile.ratio', { a: (searches / opens).toFixed(1).replace(/\.0$/, ''), b: '1' });
  });

  // ── Recent trail ─────────────────────────────────────────────────────────
  interface TrailItem {
    key: string;
    kind: 'click' | 'search' | 'add' | 'edit' | 'other';
    time: string;
    fullTime: string;
    prefix: string;
    target?: string;
    code?: string;
    suffix?: string;
    order: number;
  }

  function localTimeLabel(iso: string, full = false): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    if (full) return d.toLocaleString();
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    if (sameDay) return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`;
  }

  function parseMetaField(meta: string, key: 'title' | 'name'): string | undefined {
    if (!meta) return undefined;
    try {
      const obj = JSON.parse(meta) as Record<string, unknown>;
      const val = obj?.[key];
      return typeof val === 'string' && val.trim() ? val.trim() : undefined;
    } catch {
      return undefined;
    }
  }

  function activityTrail(kind: string, targetId: string, meta = ''): { kind: TrailItem['kind']; prefix: string; target?: string } {
    const bookmarkTitle = cardById.get(targetId)?.title;
    const categoryName = catNameById.get(targetId);
    switch (kind) {
      case 'bookmark.add':
        return { kind: 'add', prefix: t('stats.profile.actAddBookmark'), target: bookmarkTitle };
      case 'bookmark.update':
        return { kind: 'edit', prefix: t('stats.profile.actEditBookmark'), target: bookmarkTitle };
      case 'bookmark.delete': {
        const deletedTitle = parseMetaField(meta, 'title');
        return deletedTitle
          ? { kind: 'edit', prefix: t('stats.profile.actDeleteBookmarkNamed'), target: deletedTitle }
          : { kind: 'edit', prefix: t('stats.profile.actDeleteBookmark') };
      }
      case 'bookmark.reorder':
        return { kind: 'edit', prefix: t('stats.profile.actReorderBookmarks') };
      case 'bookmark.reassign':
        return { kind: 'edit', prefix: t('stats.profile.actReassignBookmarks') };
      case 'category.add':
        return { kind: 'add', prefix: t('stats.profile.actAddCategory'), target: categoryName };
      case 'category.update':
        return { kind: 'edit', prefix: t('stats.profile.actEditCategory'), target: categoryName };
      case 'category.delete': {
        const deletedName = parseMetaField(meta, 'name');
        return deletedName
          ? { kind: 'edit', prefix: t('stats.profile.actDeleteCategoryNamed'), target: deletedName }
          : { kind: 'edit', prefix: t('stats.profile.actDeleteCategory') };
      }
      case 'category.reorder':
        return { kind: 'edit', prefix: t('stats.profile.actReorderCategories') };
      case 'engine.update':
      case 'engines.update':
        return { kind: 'edit', prefix: t('stats.profile.actEngine') };
      case 'settings.update':
        return { kind: 'edit', prefix: t('stats.profile.actSettings') };
      case 'data.import':
        return { kind: 'add', prefix: t('stats.profile.actImport') };
      case 'data.import_html':
        return { kind: 'add', prefix: t('stats.profile.actImportHtml') };
      case 'data.export':
        return { kind: 'other', prefix: t('stats.profile.actExport') };
      case 'data.export_html':
        return { kind: 'other', prefix: t('stats.profile.actExportHtml') };
      default:
        return { kind: 'other', prefix: kind };
    }
  }

  let trail = $derived.by(() => {
    const rows: { item: TrailItem; timestamp: number }[] = [];
    let order = 0;
    for (const e of validClicks) {
      const ts = new Date(e.clickedAt).getTime();
      if (Number.isNaN(ts)) continue;
      rows.push({
        timestamp: ts,
        item: {
          key: `click-${order}-${e.clickedAt}`,
          kind: 'click',
          time: localTimeLabel(e.clickedAt),
          fullTime: localTimeLabel(e.clickedAt, true),
          prefix: t('stats.profile.actOpen'),
          target: cardById.get(e.cardId)?.title ?? '',
          order: order++,
        },
      });
    }
    for (const e of searchEvents) {
      const ts = new Date(e.searchedAt).getTime();
      if (Number.isNaN(ts)) continue;
      rows.push({
        timestamp: ts,
        item: {
          key: `search-${order}-${e.searchedAt}`,
          kind: 'search',
          time: localTimeLabel(e.searchedAt),
          fullTime: localTimeLabel(e.searchedAt, true),
          prefix: t('stats.profile.actSearch'),
          code: e.query,
          suffix: `· ${engineLabel(e.engineId)}`,
          order: order++,
        },
      });
    }
    for (const e of activityEvents) {
      const ts = new Date(e.createdAt).getTime();
      if (Number.isNaN(ts)) continue;
      const info = activityTrail(e.kind, e.targetId, e.meta);
      rows.push({
        timestamp: ts,
        item: {
          key: `activity-${order}-${e.createdAt}`,
          kind: info.kind,
          time: localTimeLabel(e.createdAt),
          fullTime: localTimeLabel(e.createdAt, true),
          prefix: info.prefix,
          target: info.target,
          order: order++,
        },
      });
    }
    rows.sort((a, b) => b.timestamp - a.timestamp || b.item.order - a.item.order);
    return rows.slice(0, 6).map((r) => r.item);
  });

  // ── Collection checkup ───────────────────────────────────────────────────
  let collection = $derived.by(() => {
    const total = bookmarks.length;
    const domains = new Set<string>();
    const lastClickByCard = new Map<string, number>();
    for (const e of clickEvents) {
      const ts = new Date(e.clickedAt).getTime();
      if (Number.isNaN(ts)) continue;
      const prev = lastClickByCard.get(e.cardId) ?? 0;
      if (ts > prev) lastClickByCard.set(e.cardId, ts);
    }
    const lastDayByCard = new Map<string, string>();
    for (const r of statsRows) {
      const prev = lastDayByCard.get(r.cardId);
      if (!prev || r.day > prev) lastDayByCard.set(r.cardId, r.day);
    }
    for (const b of bookmarks) {
      try {
        const host = new URL(b.url).hostname.toLowerCase().replace(/^www\./, '');
        if (host) domains.add(host);
      } catch {}
    }
    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    let dormant = 0;
    for (const b of bookmarks) {
      const last = lastClickByCard.get(b.id);
      if (last !== undefined) {
        if (last < cutoff) dormant += 1;
        continue;
      }
      const lastDay = lastDayByCard.get(b.id);
      if (lastDay) {
        const dayEnd = new Date(`${lastDay}T23:59:59`).getTime();
        if (!Number.isNaN(dayEnd) && dayEnd < cutoff) dormant += 1;
        continue;
      }
      // Never clicked at all: count as dormant once the bookmark itself is >30d old.
      const created = new Date(b.createdAt).getTime();
      if (!Number.isNaN(created) && created < cutoff) dormant += 1;
    }
    const clicked = Math.min(everClickedCount, total);
    return {
      total,
      uniqueDomains: domains.size,
      domainPct: total ? Math.min(100, Math.round((domains.size / total) * 100)) : 0,
      clicked,
      clickedPct: total ? Math.round((clicked / total) * 100) : 0,
      dormant,
      dormantPct: total ? Math.round((dormant / total) * 100) : 0,
    };
  });
</script>

<section class="mt-7">
  <div class="flex items-end justify-between gap-3 mb-3.5">
    <div>
      <span class="block text-[9px] font-extrabold tracking-[0.16em] text-primary mb-1">USAGE PROFILE</span>
      <h3 class="text-base font-extrabold tracking-tight text-text dark:text-text-dark">{t('stats.profile.title')}</h3>
    </div>
    <span class="text-[10px] text-text-secondary dark:text-text-secondary-dark pb-0.5">{t('stats.profile.hint')}</span>
  </div>

  <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
    <!-- Daily rhythm -->
    <div class="relative overflow-hidden rounded-2xl border border-border/80 dark:border-border-dark/80 bg-surface/50 dark:bg-surface-dark/50 p-4 shadow-2xs">
      <span class="pointer-events-none absolute -right-16 -top-20 w-40 h-40 rounded-full bg-primary/10 blur-2xl"></span>
      <div class="relative flex items-center gap-2.5 mb-3">
        <span class="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 bg-primary/10 text-primary">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="9" stroke-width="1.8" /><path stroke-width="1.8" stroke-linecap="round" d="M12 7v5l3 2" />
          </svg>
        </span>
        <div class="min-w-0">
          <h4 class="text-[13px] font-bold leading-tight text-text dark:text-text-dark">{t('stats.profile.rhythm')}</h4>
          <p class="text-[10px] text-text-secondary dark:text-text-secondary-dark mt-0.5">{t('stats.profile.rhythmSub')}</p>
        </div>
        <span class="ml-auto shrink-0 px-2 py-0.5 rounded-full text-[9px] font-bold bg-bg dark:bg-bg-dark border border-border/70 dark:border-border-dark/70 text-text-secondary dark:text-text-secondary-dark">
          {hourTotal ? t(personaKey) : t('stats.profile.collecting')}
        </span>
      </div>
      <div class="relative flex items-end gap-[3px] h-[70px] pt-0.5 px-0.5" aria-hidden="true">
        {#each hourBars as bar (bar.h)}
          <span
            class="flex-1 min-w-[2px] rounded-t-full rounded-b-[3px] transition-all {bar.cls}"
            style="height:{bar.height}%"
            title="{hourLabel(bar.h)} · {bar.count}"
          ></span>
        {/each}
      </div>
      <div class="relative flex justify-between mt-1.5 px-0.5 text-[9px] tabular-nums text-text-secondary/70 dark:text-text-secondary-dark/70" aria-hidden="true">
        <span>0</span><span>6</span><span>12</span><span>18</span><span>23</span>
      </div>
      <p class="relative mt-2.5 pt-2.5 border-t border-dashed border-border/60 dark:border-border-dark/60 text-[10.5px] leading-relaxed text-text-secondary dark:text-text-secondary-dark">
        {#if hourTotal}
          {@const weekday = busiestWeekday >= 0 ? t(WEEKDAY_KEYS[busiestWeekday]) : ''}
          {t('stats.profile.rhythmInsight', { range: rhythmRange, weekday })}
        {:else}
          {t('stats.profile.rhythmEmpty')}
        {/if}
      </p>
    </div>

    <!-- Entry habits -->
    <div class="relative overflow-hidden rounded-2xl border border-border/80 dark:border-border-dark/80 bg-surface/50 dark:bg-surface-dark/50 p-4 shadow-2xs">
      <span class="pointer-events-none absolute -right-16 -top-20 w-40 h-40 rounded-full bg-amber-500/10 blur-2xl"></span>
      <div class="relative flex items-center gap-2.5 mb-3">
        <span class="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 bg-amber-500/10 text-amber-600 dark:text-amber-400">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M4 4l7.5 17 2.5-7 7-2.5z" />
          </svg>
        </span>
        <div class="min-w-0">
          <h4 class="text-[13px] font-bold leading-tight text-text dark:text-text-dark">{t('stats.profile.entry')}</h4>
          <p class="text-[10px] text-text-secondary dark:text-text-secondary-dark mt-0.5">{t('stats.profile.entrySub')}</p>
        </div>
        <span class="ml-auto shrink-0 px-2 py-0.5 rounded-full text-[9px] font-bold bg-bg dark:bg-bg-dark border border-border/70 dark:border-border-dark/70 text-text-secondary dark:text-text-secondary-dark">
          {sourceTotal ? t(SOURCE_KEYS[dominantSource.source]) : t('stats.profile.collecting')}
        </span>
      </div>
      <div class="relative flex items-center gap-3.5">
        <div
          class="w-[86px] h-[86px] rounded-full shrink-0 flex items-center justify-center {sourceTotal === 0 ? 'bg-bg dark:bg-bg-dark' : ''}"
          style="transform:rotate(-18deg);{sourceTotal ? `background:${sourceGradient};` : ''}"
        >
          <div class="w-[62px] h-[62px] rounded-full bg-surface dark:bg-surface-dark flex flex-col items-center justify-center" style="transform:rotate(18deg)">
            <b class="text-sm font-extrabold leading-none tabular-nums text-text dark:text-text-dark">{sourceTotal.toLocaleString()}</b>
            <span class="mt-0.5 text-[8.5px] text-text-secondary dark:text-text-secondary-dark">{t('stats.profile.opens')}</span>
          </div>
        </div>
        <div class="flex-1 min-w-0 flex flex-col gap-1.5">
          {#each sourceRows as row (row.source)}
            <div class="flex items-center gap-1.5 text-[10.5px] text-text-secondary dark:text-text-secondary-dark">
              <span class="w-[7px] h-[7px] rounded-full shrink-0" style="background:{row.color}"></span>
              <span class="flex-1 min-w-0 truncate">{t(SOURCE_KEYS[row.source])}</span>
              <b class="font-bold text-text dark:text-text-dark tabular-nums">{row.count}</b>
              <em class="not-italic w-8 text-right tabular-nums">{row.pct}%</em>
            </div>
          {/each}
        </div>
      </div>
      <p class="relative mt-2.5 pt-2.5 border-t border-dashed border-border/60 dark:border-border-dark/60 text-[10.5px] leading-relaxed text-text-secondary dark:text-text-secondary-dark">
        {#if sourceTotal}
          {t('stats.profile.entryInsight', { source: t(SOURCE_KEYS[dominantSource.source]), pct: String(dominantSource.pct) })}
        {:else}
          {t('stats.profile.entryEmpty')}
        {/if}
      </p>
    </div>

    <!-- Search profile -->
    <div class="relative overflow-hidden rounded-2xl border border-border/80 dark:border-border-dark/80 bg-surface/50 dark:bg-surface-dark/50 p-4 shadow-2xs">
      <span class="pointer-events-none absolute -right-16 -top-20 w-40 h-40 rounded-full bg-teal-500/10 blur-2xl"></span>
      <div class="relative flex items-center gap-2.5 mb-3">
        <span class="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 bg-teal-500/10 text-teal-600 dark:text-teal-400">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="11" cy="11" r="7" stroke-width="1.8" /><path stroke-width="1.8" stroke-linecap="round" d="M21 21l-4.3-4.3" />
          </svg>
        </span>
        <div class="min-w-0">
          <h4 class="text-[13px] font-bold leading-tight text-text dark:text-text-dark">{t('stats.profile.search')}</h4>
          <p class="text-[10px] text-text-secondary dark:text-text-secondary-dark mt-0.5">{t('stats.profile.searchSub')}</p>
        </div>
        <span class="ml-auto shrink-0 px-2 py-0.5 rounded-full text-[9px] font-bold bg-bg dark:bg-bg-dark border border-border/70 dark:border-border-dark/70 text-text-secondary dark:text-text-secondary-dark">
          {t('stats.profile.searchCountChip', { n: String(searchTotal) })}
        </span>
      </div>
      {#if searchTotal}
        <div class="relative flex flex-col gap-1.5 mb-2.5">
          {#each engineRows as row (row.id)}
            <div class="grid grid-cols-[62px_1fr_24px] items-center gap-2 text-[10px]">
              <span class="truncate font-semibold text-text dark:text-text-dark">{row.label}</span>
              <span class="h-1.5 rounded-full bg-bg dark:bg-bg-dark overflow-hidden">
                <span class="block h-full rounded-full" style="width:{row.width}%;background:{row.color}"></span>
              </span>
              <em class="not-italic text-right tabular-nums text-text-secondary/80 dark:text-text-secondary-dark/80">{row.count}</em>
            </div>
          {/each}
        </div>
        <div class="relative min-h-[84px] flex flex-wrap items-center justify-center content-center gap-x-1.5 gap-y-1 py-2 px-1 rounded-xl bg-gradient-to-b from-transparent to-bg/70 dark:to-bg-dark/70">
          {#each queryTerms as term, i (term.text)}
            <span
              class="inline-flex items-baseline leading-none px-1 py-0.5 rounded-md font-semibold tracking-tight whitespace-nowrap {term.cls}"
              style="font-size:{term.size}px"
              title="{term.text} · {term.count}"
            >
              {term.short}<small class="text-[7.5px] ml-0.5 opacity-55 font-semibold">{term.count}</small>
            </span>
          {/each}
        </div>
        <p class="relative mt-2.5 pt-2.5 border-t border-dashed border-border/60 dark:border-border-dark/60 text-[10.5px] leading-relaxed text-text-secondary dark:text-text-secondary-dark">
          {#if topQuery}{t('stats.profile.searchInsight', { top: topQuery })}{/if}
          {#if searchRatioText}<span class="mx-1 opacity-50">·</span>{searchRatioText}{/if}
        </p>
      {:else}
        <div class="relative py-10 text-center text-[11px] text-text-secondary dark:text-text-secondary-dark">
          {t('stats.profile.searchEmpty')}
        </div>
      {/if}
    </div>

    <!-- Recent trail -->
    <div class="relative overflow-hidden rounded-2xl border border-border/80 dark:border-border-dark/80 bg-surface/50 dark:bg-surface-dark/50 p-4 shadow-2xs">
      <span class="pointer-events-none absolute -right-16 -top-20 w-40 h-40 rounded-full bg-rose-500/10 blur-2xl"></span>
      <div class="relative flex items-center gap-2.5 mb-3">
        <span class="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 bg-rose-500/10 text-rose-600 dark:text-rose-400">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="6" cy="19" r="2" stroke-width="1.8" /><circle cx="18" cy="5" r="2" stroke-width="1.8" />
            <path stroke-width="1.8" stroke-linecap="round" d="M8 19h6a4 4 0 000-8H10a4 4 0 010-8h6" />
          </svg>
        </span>
        <div class="min-w-0">
          <h4 class="text-[13px] font-bold leading-tight text-text dark:text-text-dark">{t('stats.profile.trail')}</h4>
          <p class="text-[10px] text-text-secondary dark:text-text-secondary-dark mt-0.5">{t('stats.profile.trailSub')}</p>
        </div>
        <span class="ml-auto shrink-0 px-2 py-0.5 rounded-full text-[9px] font-bold bg-bg dark:bg-bg-dark border border-border/70 dark:border-border-dark/70 text-text-secondary dark:text-text-secondary-dark">
          {t('stats.profile.liveChip')}
        </span>
      </div>
      {#if trail.length}
        <ul class="relative list-none m-0 p-0">
          <span class="pointer-events-none absolute left-[53px] top-2 bottom-2 w-px bg-border/70 dark:bg-border-dark/70"></span>
          {#each trail as item (item.key)}
            <li class="relative flex items-start gap-2 pb-2.5 last:pb-0">
              <span class="w-9 shrink-0 pt-1 text-[9px] text-right font-mono text-text-secondary/70 dark:text-text-secondary-dark/70" title={item.fullTime}>
                {item.time}
              </span>
              <span
                class="relative z-[1] w-[19px] h-[19px] mt-0.5 rounded-md flex items-center justify-center shrink-0 border
                  {item.kind === 'click'
                    ? 'text-primary bg-primary/10 border-transparent'
                    : item.kind === 'search'
                      ? 'text-amber-600 dark:text-amber-400 bg-amber-500/10 border-transparent'
                      : item.kind === 'add'
                        ? 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 border-transparent'
                        : 'text-text-secondary dark:text-text-secondary-dark bg-surface dark:bg-surface-dark border-border/80 dark:border-border-dark/80'}"
              >
                <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  {#if item.kind === 'click'}
                    <path stroke-width="2" stroke-linejoin="round" d="M6 3h12a1 1 0 011 1v17l-7-4-7 4V4a1 1 0 011-1z" />
                  {:else if item.kind === 'search'}
                    <circle cx="11" cy="11" r="7" stroke-width="2" /><path stroke-width="2" stroke-linecap="round" d="M21 21l-4.3-4.3" />
                  {:else if item.kind === 'add'}
                    <path stroke-width="2" stroke-linecap="round" d="M12 5v14M5 12h14" />
                  {:else if item.kind === 'edit'}
                    <path stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z" />
                  {:else}
                    <circle cx="12" cy="12" r="7" stroke-width="2" /><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
                  {/if}
                </svg>
              </span>
              <span class="flex-1 min-w-0 pt-0.5 text-[10.5px] leading-snug text-text-secondary dark:text-text-secondary-dark">
                {item.prefix}
                {#if item.target}<b class="font-semibold text-text dark:text-text-dark"> {item.target}</b>{/if}
                {#if item.code}<code class="mx-0.5 px-1 py-px rounded bg-bg dark:bg-bg-dark font-mono text-[9.5px] text-text-secondary dark:text-text-secondary-dark">{item.code}</code>{/if}
                {#if item.suffix}<span class="ml-0.5 opacity-70">{item.suffix}</span>{/if}
              </span>
            </li>
          {/each}
        </ul>
      {:else}
        <div class="relative py-10 text-center text-[11px] text-text-secondary dark:text-text-secondary-dark">
          {t('stats.profile.trailEmpty')}
        </div>
      {/if}
    </div>

    <!-- Collection checkup (full width) -->
    <div class="md:col-span-2 relative overflow-hidden rounded-2xl border border-border/80 dark:border-border-dark/80 bg-surface/50 dark:bg-surface-dark/50 p-4 shadow-2xs">
      <div class="relative flex items-center gap-2.5 mb-3">
        <span class="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 bg-bg dark:bg-bg-dark border border-border/70 dark:border-border-dark/70 text-text-secondary dark:text-text-secondary-dark">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path stroke-width="1.8" stroke-linejoin="round" d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" />
            <path stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M9 12l2 2 4-4" />
          </svg>
        </span>
        <div class="min-w-0">
          <h4 class="text-[13px] font-bold leading-tight text-text dark:text-text-dark">{t('stats.profile.collection')}</h4>
          <p class="text-[10px] text-text-secondary dark:text-text-secondary-dark mt-0.5">{t('stats.profile.collectionSub')}</p>
        </div>
        <span class="ml-auto shrink-0 px-2 py-0.5 rounded-full text-[9px] font-bold bg-bg dark:bg-bg-dark border border-border/70 dark:border-border-dark/70 text-text-secondary dark:text-text-secondary-dark">
          {t('stats.profile.collectionChip')}
        </span>
      </div>
      <div class="relative grid grid-cols-2 sm:grid-cols-4 gap-y-3 sm:gap-y-0">
        <div class="sm:px-3 sm:first:pl-0">
          <div class="flex items-baseline gap-1 text-lg font-extrabold tracking-tight tabular-nums text-text dark:text-text-dark">
            {collection.total}<small class="text-[9px] font-semibold text-text-secondary/70 dark:text-text-secondary-dark/70">{t('stats.profile.unit')}</small>
          </div>
          <div class="mt-0.5 text-[9.5px] truncate text-text-secondary dark:text-text-secondary-dark">{t('stats.profile.totalBookmarks')}</div>
        </div>
        <div class="sm:px-3 sm:border-l border-border/60 dark:border-border-dark/60">
          <div class="flex items-baseline gap-1 text-lg font-extrabold tracking-tight tabular-nums text-text dark:text-text-dark">
            {collection.uniqueDomains}<small class="text-[9px] font-semibold text-text-secondary/70 dark:text-text-secondary-dark/70">{t('stats.profile.unit')}</small>
          </div>
          <div class="mt-0.5 text-[9.5px] truncate text-text-secondary dark:text-text-secondary-dark">{t('stats.profile.uniqueDomains')}</div>
          <div class="mt-1.5 h-[3px] rounded-full bg-bg dark:bg-bg-dark overflow-hidden">
            <span class="block h-full rounded-full bg-primary" style="width:{collection.domainPct}%"></span>
          </div>
        </div>
        <div class="sm:px-3 border-l border-border/60 dark:border-border-dark/60">
          <div class="flex items-baseline gap-0.5 text-lg font-extrabold tracking-tight tabular-nums text-text dark:text-text-dark">
            {collection.clickedPct}<small class="text-[9px] font-semibold text-text-secondary/70 dark:text-text-secondary-dark/70">%</small>
          </div>
          <div class="mt-0.5 text-[9.5px] truncate text-text-secondary dark:text-text-secondary-dark">{t('stats.profile.clickedRatio')}</div>
          <div class="mt-1.5 h-[3px] rounded-full bg-bg dark:bg-bg-dark overflow-hidden">
            <span class="block h-full rounded-full bg-success" style="width:{collection.clickedPct}%"></span>
          </div>
        </div>
        <div class="sm:px-3 border-l border-border/60 dark:border-border-dark/60">
          <div class="flex items-baseline gap-1 text-lg font-extrabold tracking-tight tabular-nums text-text dark:text-text-dark">
            {collection.dormant}<small class="text-[9px] font-semibold text-text-secondary/70 dark:text-text-secondary-dark/70">{t('stats.profile.unit')}</small>
          </div>
          <div class="mt-0.5 text-[9.5px] truncate text-text-secondary dark:text-text-secondary-dark">{t('stats.profile.dormant')}</div>
          <div class="mt-1.5 h-[3px] rounded-full bg-bg dark:bg-bg-dark overflow-hidden">
            <span class="block h-full rounded-full bg-amber-500" style="width:{collection.dormantPct}%"></span>
          </div>
        </div>
      </div>
    </div>
  </div>
</section>
