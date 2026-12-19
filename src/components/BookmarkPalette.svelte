<script lang="ts">
  import type { Bookmark, Category } from '../lib/types';
  import { t } from '../lib/i18n';
  import { trapFocus, truncateUrl, parseIcon, getFaviconUrls } from '../lib/utils';
  import { getIconBlobUrl } from '../lib/iconCache.svelte';
  import IconView from './IconView.svelte';

  let {
    bookmarks,
    categories,
    activeCategoryId,
    onopen,
    onclose,
  }: {
    bookmarks: Bookmark[];
    categories: Category[];
    activeCategoryId: string;
    onopen: (bookmark: Bookmark) => void;
    onclose: () => void;
  } = $props();

  let query = $state('');
  let scope = $state<'all' | 'current'>('all');
  let rawSelected = $state(0);
  let listEl: HTMLDivElement | undefined = $state();

  const categoryById = $derived(new Map(categories.map((c) => [c.id, c])));
  const currentCategory = $derived(categories.find((c) => c.id === activeCategoryId) ?? null);
  const canScopeCurrent = $derived(activeCategoryId !== 'all');

  function categoryName(categoryId: string): string {
    return categoryById.get(categoryId)?.name ?? t('grid.uncategorized');
  }

  let results = $derived.by(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const scoped = scope === 'current' && activeCategoryId !== 'all'
      ? bookmarks.filter((b) => b.categoryId === activeCategoryId)
      : bookmarks;
    const rows: { bookmark: Bookmark; score: number; index: number }[] = [];

    scoped.forEach((bookmark, index) => {
      const title = bookmark.title.toLowerCase();
      const url = bookmark.url.toLowerCase();
      const desc = (bookmark.description || '').toLowerCase();
      const cat = categoryName(bookmark.categoryId).toLowerCase();
      const haystack = `${title}\n${url}\n${desc}\n${cat}`;
      if (tokens.length && !tokens.every((tok) => haystack.includes(tok))) return;

      let score = 0;
      if (tokens.length) {
        if (tokens.every((tok) => title.includes(tok))) score = title.startsWith(tokens[0]) ? 0 : 1;
        else if (tokens.every((tok) => url.includes(tok))) score = 2;
        else if (tokens.every((tok) => desc.includes(tok))) score = 3;
        else score = 4;
      }
      rows.push({ bookmark, score, index });
    });

    rows.sort((a, b) => a.score - b.score || a.index - b.index);
    return rows.map((r) => r.bookmark);
  });

  const selected = $derived(results.length ? Math.min(rawSelected, results.length - 1) : 0);

  function scrollSelectedIntoView(index: number) {
    queueMicrotask(() => {
      listEl?.querySelector<HTMLElement>(`[data-idx="${index}"]`)?.scrollIntoView({ block: 'nearest' });
    });
  }

  function setQuery(value: string) {
    query = value;
    rawSelected = 0;
    if (listEl) listEl.scrollTop = 0;
  }

  function setScope(next: 'all' | 'current') {
    scope = next;
    rawSelected = 0;
    if (listEl) listEl.scrollTop = 0;
  }

  function handleInputKeydown(e: KeyboardEvent) {
    // Ignore keys while an IME composition is active (e.g. Chinese pinyin):
    // Enter confirms the candidate, not a bookmark.
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!results.length) return;
      e.preventDefault();
      const dir = e.key === 'ArrowDown' ? 1 : -1;
      const next = (selected + dir + results.length) % results.length;
      rawSelected = next;
      scrollSelectedIntoView(next);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const target = results[selected];
      if (target) onopen(target);
    }
  }

  function handleDialogKeydown(e: KeyboardEvent) {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      onclose();
    }
  }
</script>

<div
  class="fixed inset-0 z-[80] flex items-start justify-center p-4 pt-[10vh] sm:pt-[14vh]"
  role="dialog"
  aria-modal="true"
  aria-label={t('palette.title')}
  tabindex="-1"
  use:trapFocus
  onkeydown={handleDialogKeydown}
>
  <button
    type="button"
    class="absolute inset-0 bg-black/45 backdrop-blur-sm anim-fade"
    onclick={onclose}
    aria-label={t('about.close')}
    tabindex="-1"
  ></button>

  <div class="relative w-full max-w-xl overflow-hidden rounded-3xl border border-border/80 dark:border-border-dark/80 bg-surface dark:bg-surface-dark shadow-2xl shadow-black/10 dark:shadow-black/50 anim-pop">
    <!-- Search input -->
    <div class="flex items-center gap-3 border-b border-border/70 dark:border-border-dark/70 px-4 py-3.5">
      <svg class="w-4.5 h-4.5 shrink-0 text-text-secondary dark:text-text-secondary-dark" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
      </svg>
      <input
        type="text"
        value={query}
        oninput={(e) => setQuery(e.currentTarget.value)}
        onkeydown={handleInputKeydown}
        placeholder={t('palette.placeholder')}
        aria-label={t('palette.placeholder')}
        autocomplete="off"
        spellcheck="false"
        autofocus
        class="flex-1 min-w-0 bg-transparent outline-none text-sm text-text dark:text-text-dark placeholder:text-text-secondary/60 dark:placeholder:text-text-secondary-dark/60"
      />
      <kbd class="hidden sm:inline-flex items-center rounded-md border border-border/80 dark:border-border-dark/80 bg-bg dark:bg-bg-dark px-1.5 py-0.5 text-[10px] font-mono text-text-secondary dark:text-text-secondary-dark">Esc</kbd>
    </div>

    <!-- Scope + count -->
    <div class="flex items-center justify-between gap-2 border-b border-border/70 dark:border-border-dark/70 bg-bg/40 dark:bg-bg-dark/40 px-4 py-2">
      {#if canScopeCurrent}
        <div class="inline-flex items-center rounded-lg border border-border/80 dark:border-border-dark/80 bg-surface/70 dark:bg-surface-dark/70 p-0.5">
          <button
            type="button"
            onclick={() => setScope('all')}
            aria-pressed={scope === 'all'}
            class="px-2.5 py-1 rounded-md text-[11px] font-medium transition-all cursor-pointer {scope === 'all' ? 'bg-text text-bg dark:bg-text-dark dark:text-bg-dark shadow-xs' : 'text-text-secondary dark:text-text-secondary-dark hover:text-text dark:hover:text-text-dark'}"
          >
            {t('palette.all')}
          </button>
          <button
            type="button"
            onclick={() => setScope('current')}
            aria-pressed={scope === 'current'}
            title={currentCategory?.name ?? t('grid.uncategorized')}
            class="px-2.5 py-1 rounded-md text-[11px] font-medium transition-all cursor-pointer {scope === 'current' ? 'bg-text text-bg dark:bg-text-dark dark:text-bg-dark shadow-xs' : 'text-text-secondary dark:text-text-secondary-dark hover:text-text dark:hover:text-text-dark'}"
          >
            {t('palette.current')}
          </button>
        </div>
      {:else}
        <span class="text-[11px] font-medium text-text-secondary dark:text-text-secondary-dark">{t('palette.all')}</span>
      {/if}
      <span class="text-[11px] tabular-nums text-text-secondary dark:text-text-secondary-dark">
        {t('palette.count', { n: String(results.length) })}
      </span>
    </div>

    <!-- Results -->
    {#if results.length === 0}
      <div class="flex flex-col items-center justify-center px-4 py-12 text-center">
        <div class="w-12 h-12 rounded-2xl bg-primary/5 dark:bg-primary/10 border border-primary/10 dark:border-primary/20 flex items-center justify-center text-primary mb-3">
          <svg class="w-6 h-6 opacity-80" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
          </svg>
        </div>
        <p class="text-sm font-medium text-text dark:text-text-dark">{t('palette.empty')}</p>
        <p class="mt-1 text-xs text-text-secondary dark:text-text-secondary-dark">{t('palette.emptyHint')}</p>
      </div>
    {:else}
      <div bind:this={listEl} class="max-h-[55vh] overflow-y-auto thin-scroll p-2" role="listbox" aria-label={t('palette.placeholder')}>
        {#each results as bookmark, i (bookmark.id)}
          {@const iconSrc = parseIcon(bookmark.icon)}
          {@const isAuto = iconSrc.kind === 'none' || iconSrc.kind === 'favicon'}
          {@const pinned = iconSrc.kind === 'favicon' ? iconSrc.source : ''}
          <button
            type="button"
            role="option"
            aria-selected={i === selected}
            data-idx={i}
            onclick={() => onopen(bookmark)}
            onmouseenter={() => (rawSelected = i)}
            class="w-full flex items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-colors cursor-pointer {i === selected ? 'bg-bg dark:bg-bg-dark' : 'hover:bg-bg/60 dark:hover:bg-bg-dark/60'}"
          >
            <span class="w-9 h-9 rounded-xl bg-bg/80 dark:bg-bg-dark/80 border border-border/60 dark:border-border-dark/60 flex items-center justify-center shrink-0 overflow-hidden">
              <IconView
                source={iconSrc}
                proxyUrl={isAuto ? getIconBlobUrl(bookmark.url, pinned) : ''}
                fallbackUrls={getFaviconUrls(bookmark.url)}
                title={bookmark.title}
                url={bookmark.url}
                size="sm"
                class="w-full h-full"
              />
            </span>
            <span class="flex-1 min-w-0">
              <span class="block truncate text-sm font-semibold text-text dark:text-text-dark">{bookmark.title}</span>
              <span class="block truncate text-xs text-text-secondary dark:text-text-secondary-dark">
                <span class="font-mono">{truncateUrl(bookmark.url, 52)}</span>
                {#if bookmark.description}
                  <span class="mx-1.5 opacity-40">·</span><span>{bookmark.description}</span>
                {/if}
              </span>
            </span>
            <span class="shrink-0 max-w-[7rem] truncate rounded-full bg-bg/80 dark:bg-bg-dark/80 px-2 py-0.5 text-[10px] font-medium text-text-secondary dark:text-text-secondary-dark">
              {categoryName(bookmark.categoryId)}
            </span>
          </button>
        {/each}
      </div>
    {/if}

    <!-- Footer hints -->
    <div class="flex items-center justify-between gap-2 border-t border-border/70 dark:border-border-dark/70 px-4 py-2.5 text-[11px] text-text-secondary dark:text-text-secondary-dark">
      <span>{t('palette.hint')}</span>
      <span class="hidden sm:inline font-mono opacity-70">⌘K / Ctrl+K</span>
    </div>
  </div>
</div>
