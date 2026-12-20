<script lang="ts">
  import type { Bookmark, CardSize } from '../lib/types';
  import { getFaviconUrls, truncateUrl, parseIcon } from '../lib/utils';
  import { ensureIcon, getIconBlobUrl } from '../lib/iconCache.svelte';
  import { t } from '../lib/i18n';
  import { reportClick } from '../lib/api';
  import IconView from './IconView.svelte';
  import { sizeSpec } from '../lib/cardSize';

  let {
    bookmark,
    lang,
    cardSize = 'md',
    interactive = true,
    enterAnim = true,
    index = 0,
    clickToday = 0,
    clickTotal = 0,
    onedit,
    ondelete,
    oncontext,
    onclicked,
  }: {
    bookmark: Bookmark;
    lang: string;
    cardSize?: CardSize;
    interactive?: boolean;   // false for non-interactive previews (no nav, no ctx menu)
    enterAnim?: boolean;     // mount fade/rise stagger; off for previews + while dragging
    index?: number;          // grid position → stagger delay (see .card-enter in app.css)
    clickToday?: number;     // clicks recorded today (badge; hidden when 0)
    clickTotal?: number;     // all-time clicks (badge tooltip)
    onedit: () => void;
    ondelete: () => void;
    oncontext: (e: MouseEvent) => void;
    onclicked?: (id: string) => void;  // notify App for the optimistic badge bump
  } = $props();

  // displayMode is now a per-bookmark attribute, not a group/global setting.
  // Default to 'compact' for any unknown/legacy value (older bookmarks without
  // the field render as compact, matching the migrate() backfill).
  let displayMode = $derived(bookmark.displayMode === 'detail' ? 'detail' : 'compact');

  let spec = $derived(sizeSpec(cardSize));
  let iconSource = $derived(parseIcon(bookmark.icon));
  // Auto favicon = no custom icon ('none', proxy walks its source chain) or a
  // pinned proxy source ('favicon', e.g. "favicon:google" — the user picked a
  // specific provider because the auto chain returned a wrong/placeholder icon).
  let isAutoIcon = $derived(iconSource.kind === 'none' || iconSource.kind === 'favicon');
  let pinnedSource = $derived(iconSource.kind === 'favicon' ? iconSource.source : '');
  // Route the favicon load through the backend icon proxy (server-side fetch +
  // cache). The blob URL is populated asynchronously by ensureIcon() and
  // reactively updates this derived.
  let proxyUrl = $derived(isAutoIcon ? getIconBlobUrl(bookmark.url, pinnedSource) : '');
  // Trigger the authed fetch (Bearer header, no token in URL). getIconBlobUrl
  // returns '' until the blob is ready; the reactive cache update re-evaluates
  // proxyUrl and the <img> re-renders.
  $effect(() => {
    if (isAutoIcon) ensureIcon(bookmark.url, pinnedSource);
  });

  // Col-span drives the grid layout: compact = 1 cell (square), detail = 2
  // cells (a 2:1 wide box whose height tracks the compact cell height). This
  // lets compact and detail cards coexist in one grid row.
  let colSpan = $derived(displayMode === 'detail' ? 'col-span-2' : 'col-span-1');

  function openBookmark() {
    // Stats first: the report is fire-and-forget (keepalive survives the
    // _self unload below) and the badge bump is pure local state, so neither
    // can delay or break the navigation itself.
    if (interactive) {
      reportClick(bookmark.id, 'card');
      onclicked?.(bookmark.id);
    }
    window.open(bookmark.url, bookmark.openTarget === 'self' ? '_self' : '_blank', 'noopener,noreferrer');
  }

  function handleKeydown(e: KeyboardEvent) {
    // The card root is the keyboard target; keys from the nested "more"
    // button must not also activate the bookmark.
    if (e.target !== e.currentTarget) return;
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault();
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      oncontext(new MouseEvent('contextmenu', { clientX: rect.left + 8, clientY: rect.bottom, bubbles: true }));
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openBookmark();
    }
  }

  function handleContext(e: MouseEvent) {
    e.preventDefault();
    oncontext(e);
  }

  // Keyboard-triggered clicks have clientX/clientY = 0; anchor the menu to
  // the button's bounding box instead of the viewport's top-left corner.
  function openMenuFromButton(e: MouseEvent) {
    e.stopPropagation();
    if (e.detail !== 0 && (e.clientX !== 0 || e.clientY !== 0)) {
      oncontext(e);
      return;
    }
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    oncontext(new MouseEvent('contextmenu', { clientX: rect.left, clientY: rect.bottom, bubbles: true }));
  }
</script>

{#if displayMode === 'compact'}
  <div class="group relative {colSpan} {interactive ? 'hover:-translate-y-1' : ''} transition-transform duration-200 ease-out" style="--i:{index}">
    <div
      onclick={interactive ? openBookmark : undefined}
      onkeydown={interactive ? handleKeydown : undefined}
      oncontextmenu={interactive ? handleContext : undefined}
      role={interactive ? 'button' : undefined}
      tabindex={interactive ? 0 : undefined}
      title={bookmark.url}
      class="group relative {enterAnim && interactive ? 'card-enter' : ''} flex flex-col aspect-square bg-surface dark:bg-surface-dark rounded-2xl border border-border/80 dark:border-border-dark/80 transition-all duration-200 ease-out text-center select-none shadow-xs {interactive ? 'hover:shadow-lg hover:shadow-black/5 dark:hover:shadow-black/50 hover:border-text/25 dark:hover:border-text-dark/25 cursor-pointer' : ''}"
    >
    <!-- Today-clicks badge: Frosted Glass Micro-Pill with smooth Hover Reveal -->
    {#if interactive && clickToday > 0}
      <span
        class="absolute top-1.5 {bookmark.pinned === true ? 'right-8' : 'right-1.5'} z-10 min-w-5 h-4.5 px-1.5 flex items-center justify-center rounded-full bg-surface/90 dark:bg-surface-dark/90 backdrop-blur-md border border-border/90 dark:border-border-dark/90 text-[10px] font-mono font-semibold text-text/80 dark:text-text-dark/80 pointer-events-none shadow-2xs opacity-0 group-hover:opacity-100 scale-90 group-hover:scale-100 transition-all duration-200 ease-out"
        title={t('stats.badge', { today: String(clickToday), total: String(clickTotal) })}
      >
        {clickToday > 99 ? '99+' : clickToday}
      </span>
    {/if}

    {#if bookmark.pinned === true}
      <span
        class="absolute top-1.5 right-1.5 z-10 w-4 h-4 flex items-center justify-center rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 pointer-events-none shadow-2xs"
        title={t('sidebar.pinned')}
        aria-label={t('sidebar.pinned')}
      >
        <svg class="w-2.5 h-2.5" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 3l2.9 6 6.6.9-4.8 4.7 1.1 6.6L12 18l-5.8 3.2 1.1-6.6L2.5 9.9 9.1 9z" />
        </svg>
      </span>
    {/if}

    <!-- Full-title hover tooltip bubble -->
    <div class="pointer-events-none absolute bottom-[calc(100%+6px)] left-1/2 -translate-x-1/2 z-30 opacity-0 group-hover:opacity-100 scale-90 group-hover:scale-100 transition-all duration-150 ease-out whitespace-nowrap">
      <div class="px-2.5 py-1 rounded-xl bg-surface/95 dark:bg-surface-dark/95 backdrop-blur-2xl border border-border/90 dark:border-border-dark/90 shadow-xl text-xs font-semibold text-text dark:text-text-dark max-w-[220px] truncate text-center">
        {bookmark.title}
      </div>
      <div class="w-2 h-2 bg-surface dark:bg-surface-dark border-r border-b border-border/90 dark:border-border-dark/90 rotate-45 mx-auto -mt-1"></div>
    </div>

    <!-- Icon area -->
    <div class="flex-1 flex items-center justify-center min-h-0 p-1">
      <IconView source={iconSource} proxyUrl={proxyUrl} fallbackUrls={getFaviconUrls(bookmark.url)} title={bookmark.title} url={bookmark.url} fill class="h-full aspect-square card-icon-zoom" />
    </div>

    <!-- Title pinned to the bottom: single-line truncate so every icon in the tier has identical height -->
    <div class="px-1.5 pb-1.5 pt-0.5 shrink-0 overflow-hidden w-full">
      <h3 class="font-medium text-text dark:text-text-dark truncate leading-tight {spec.compactTitle}">
        {bookmark.title}
      </h3>
    </div>
    </div>
    {#if interactive}
      <button
        type="button"
        onclick={openMenuFromButton}
        onkeydown={(e) => e.stopPropagation()}
        aria-label={t('grid.more')}
        class="absolute top-1.5 left-1.5 z-20 w-6 h-6 flex items-center justify-center rounded-lg bg-surface/90 dark:bg-surface-dark/90 border border-border/80 dark:border-border-dark/80 text-text-secondary dark:text-text-secondary-dark opacity-0 group-hover:opacity-100 focus:opacity-100 focus:outline-none transition-opacity cursor-pointer shadow-2xs"
      >
        <svg class="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 16 16" aria-hidden="true"><circle cx="3" cy="8" r="1.3" /><circle cx="8" cy="8" r="1.3" /><circle cx="13" cy="8" r="1.3" /></svg>
      </button>
    {/if}
  </div>
{:else}
  <!-- Detail card: spans 2 columns -->
  <div class="group relative {colSpan} {interactive ? 'hover:-translate-y-1' : ''} transition-transform duration-200 ease-out" style="--i:{index}">
    <div
      onclick={interactive ? openBookmark : undefined}
      onkeydown={interactive ? handleKeydown : undefined}
      oncontextmenu={interactive ? handleContext : undefined}
      role={interactive ? 'button' : undefined}
      tabindex={interactive ? 0 : undefined}
      class="group relative {enterAnim && interactive ? 'card-enter' : ''} {spec.detailPad} aspect-[2/1] bg-surface dark:bg-surface-dark rounded-2xl border border-border/80 dark:border-border-dark/80 transition-all duration-200 ease-out text-left select-none shadow-xs {interactive ? 'hover:shadow-lg hover:shadow-black/5 dark:hover:shadow-black/50 hover:border-text/25 dark:hover:border-text-dark/25 cursor-pointer' : ''}"
    >
    <!-- Full-title hover tooltip bubble for detail card -->
    <div class="pointer-events-none absolute bottom-[calc(100%+6px)] left-1/2 -translate-x-1/2 z-30 opacity-0 group-hover:opacity-100 scale-90 group-hover:scale-100 transition-all duration-150 ease-out whitespace-nowrap">
      <div class="px-2.5 py-1 rounded-xl bg-surface/95 dark:bg-surface-dark/95 backdrop-blur-2xl border border-border/90 dark:border-border-dark/90 shadow-xl text-xs font-semibold text-text dark:text-text-dark max-w-[260px] truncate text-center">
        {bookmark.title}
      </div>
      <div class="w-2 h-2 bg-surface dark:bg-surface-dark border-r border-b border-border/90 dark:border-border-dark/90 rotate-45 mx-auto -mt-1"></div>
    </div>
    {#if interactive && clickToday > 0}
      <span
        class="absolute top-2 {bookmark.pinned === true ? 'right-9' : 'right-2'} z-10 min-w-5 h-4.5 px-1.5 flex items-center justify-center rounded-full bg-surface/90 dark:bg-surface-dark/90 backdrop-blur-md border border-border/90 dark:border-border-dark/90 text-[10px] font-mono font-semibold text-text/80 dark:text-text-dark/80 pointer-events-none shadow-2xs opacity-0 group-hover:opacity-100 scale-90 group-hover:scale-100 transition-all duration-200 ease-out"
        title={t('stats.badge', { today: String(clickToday), total: String(clickTotal) })}
      >
        {clickToday > 99 ? '99+' : clickToday}
      </span>
    {/if}
    {#if bookmark.pinned === true}
      <span
        class="absolute top-2 right-2 z-10 w-4 h-4 flex items-center justify-center rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 pointer-events-none shadow-2xs"
        title={t('sidebar.pinned')}
        aria-label={t('sidebar.pinned')}
      >
        <svg class="w-2.5 h-2.5" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 3l2.9 6 6.6.9-4.8 4.7 1.1 6.6L12 18l-5.8 3.2 1.1-6.6L2.5 9.9 9.1 9z" />
        </svg>
      </span>
    {/if}
    <div class="flex items-start gap-3 mb-1.5">
      <div class="w-10 h-10 rounded-xl bg-bg/60 dark:bg-bg-dark/60 flex items-center justify-center shrink-0 border border-border/60 dark:border-border-dark/60 overflow-hidden">
        <IconView source={iconSource} proxyUrl={proxyUrl} fallbackUrls={getFaviconUrls(bookmark.url)} title={bookmark.title} url={bookmark.url} size="sm" class="w-full h-full" />
      </div>
      <div class="flex-1 min-w-0">
        <h3 class="font-semibold text-text dark:text-text-dark truncate {spec.detailTitle}">{bookmark.title}</h3>
        <p class="text-xs text-text-secondary dark:text-text-secondary-dark truncate mt-0.5 font-mono opacity-80">
          {truncateUrl(bookmark.url)}
        </p>
      </div>
    </div>

    {#if bookmark.description}
      <p class="text-xs text-text-secondary dark:text-text-secondary-dark line-clamp-1 leading-relaxed">
        {bookmark.description}
      </p>
    {/if}
    </div>
    {#if interactive}
      <button
        type="button"
        onclick={openMenuFromButton}
        onkeydown={(e) => e.stopPropagation()}
        aria-label={t('grid.more')}
        class="absolute top-1.5 left-1.5 z-20 w-6 h-6 flex items-center justify-center rounded-lg bg-surface/90 dark:bg-surface-dark/90 border border-border/80 dark:border-border-dark/80 text-text-secondary dark:text-text-secondary-dark opacity-0 group-hover:opacity-100 focus:opacity-100 focus:outline-none transition-opacity cursor-pointer shadow-2xs"
      >
        <svg class="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 16 16" aria-hidden="true"><circle cx="3" cy="8" r="1.3" /><circle cx="8" cy="8" r="1.3" /><circle cx="13" cy="8" r="1.3" /></svg>
      </button>
    {/if}
  </div>
{/if}
