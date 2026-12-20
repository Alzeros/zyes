<script lang="ts">
  import type { Bookmark, Category, CardSize } from '../lib/types';
  import BookmarkGroup from './BookmarkGroup.svelte';
  import BookmarkModal from './BookmarkModal.svelte';
  import { t } from '../lib/i18n';

  let {
    lang,
    bookmarks,
    categories,
    activeCategoryId,
    cardSize,
    editMode = false,
    hasPendingChanges = false,
    clickToday,
    clickTotal,
    onenterEdit,
    onexitEdit,
    onapplyEdits,
    onopenfilter,
    onadd,
    onupdate,
    ondelete,
    onreconcile,
    onclicked,
  }: {
    lang: string;
    bookmarks: Bookmark[];
    categories: Category[];
    activeCategoryId: string;
    cardSize: CardSize;
    editMode?: boolean;
    hasPendingChanges?: boolean;
    clickToday?: Map<string, number>;
    clickTotal?: Map<string, number>;
    onenterEdit: () => void;
    onexitEdit: () => void;
    onapplyEdits: () => Promise<void> | void;
    onopenfilter: () => void;
    onadd: (bookmark: Omit<Bookmark, 'id' | 'createdAt' | 'updatedAt'>) => Promise<void>;
    onupdate: (id: string, patch: Partial<Bookmark>) => Promise<void>;
    ondelete: (id: string) => Promise<void>;
    onreconcile: (groupId: string, ids: string[]) => Promise<void>;
    onclicked?: (id: string) => void;
  } = $props();

  let showEmptyAddModal = $state(false);
  const shortcutLabel =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)
      ? '⌘K'
      : 'Ctrl K';

  // The "All" view renders a pinned group (if any) plus a group per category
  // and a trailing "Uncategorized" group. A single selected category renders
  // just one group; the favorites view renders one non-draggable pinned group.
  const PINNED_ID = '__pinned__';
  let isAll = $derived(activeCategoryId === 'all');
  let isPinnedView = $derived(activeCategoryId === PINNED_ID);

  // ── Card entrance stagger control ─────────────────────────────────────────
  // Cards fade/rise in on mount (see .card-enter in app.css). But
  // BookmarkGroup wraps its grid in {#key cardSize}, so a card-size change
  // REMOUNTS every card — with many bookmarks the staggered entrance replays
  // as a multi-second wave, which reads as "Apply hung". So: the stagger only
  // runs on genuine navigation (initial mount / category switch), NOT on
  // card-size or edit-mode remounts.
  //
  // `prevKey` detects a real cardSize/editMode change (vs. unrelated effect
  // re-runs). When it changes we flip animateOff for longer than the stagger
  // cap (260ms in CSS + 300ms duration → 500ms buffer), so every remounted
  // card renders with animation disabled; then it re-arms for the next
  // genuine navigation (category switch / full reload).
  let animateOff = $state(false);
  let prevKey = '';
  $effect(() => {
    const key = `${cardSize}|${editMode}`;
    if (prevKey === '') {
      prevKey = key; // initial mount: keep the entrance stagger
      return;
    }
    if (key === prevKey) return;
    prevKey = key;
    animateOff = true;
    const timer = setTimeout(() => (animateOff = false), 500);
    return () => clearTimeout(timer);
  });

  // Groups for the "All" view: a pinned shortcut group (duplicates from real
  // categories), then each known category (in its sortOrder) with all its
  // bookmarks, then uncategorized. Pinned is a quick-access layer, not a move.
  // `icon` carries the raw category icon (emoji / iconify name / image URL); the header
  // renders it via CategoryIcon so iconify glyphs work, not just literal emojis.
  // Each group's items are sorted by sortOrder so the displayed order tracks the
  // saved one — without this, a local patch to sortOrder (e.g. after applying an
  // edit-mode reorder) wouldn't re-sort the already-rendered array, and detail
  // cards could appear out of their dragged position.
  const bySort = (a: Bookmark, b: Bookmark) => a.sortOrder - b.sortOrder;
  let groups = $derived<{ title: string; icon: string; categoryId: string; items: Bookmark[]; collapsible: boolean; shortcut: boolean }[]>(
    isPinnedView
      ? [{
          title: t('sidebar.pinned'),
          icon: 'lucide:star',
          categoryId: PINNED_ID,
          items: [...bookmarks].sort(bySort),
          collapsible: false,
          shortcut: true,
        }]
      : isAll
        ? [
            ...(() => {
              const pinned = bookmarks.filter((b) => b.pinned === true).sort(bySort);
              return pinned.length
                ? [{
                    title: t('sidebar.pinned'),
                    icon: 'lucide:star',
                    categoryId: PINNED_ID,
                    items: pinned,
                    collapsible: false,
                    shortcut: true,
                  }]
                : [];
            })(),
            ...[...categories]
              .sort((a, b) => a.sortOrder - b.sortOrder)
              .map((c) => ({
                title: c.name,
                icon: c.icon,
                categoryId: c.id,
                items: bookmarks.filter((b) => b.categoryId === c.id).sort(bySort),
                collapsible: false,
                shortcut: false,
              })),
            {
              title: t('grid.uncategorized'),
              icon: 'openmoji:card-index-dividers',
              categoryId: '',
              items: bookmarks.filter((b) => b.categoryId === '').sort(bySort),
              collapsible: true, // hidden when empty
              shortcut: false,
            },
          ]
        : [
            {
              title: (() => {
                const c = categories.find((x) => x.id === activeCategoryId);
                return c ? c.name : t('grid.uncategorized');
              })(),
              icon: (() => {
                const c = categories.find((x) => x.id === activeCategoryId);
                return c ? c.icon : 'openmoji:card-index-dividers';
              })(),
              categoryId: activeCategoryId,
              items: [...bookmarks].sort(bySort), // App already filtered for a single category
              collapsible: false,
              shortcut: false,
            },
          ]
  );
</script>

<!-- Toolbar: local filter + edit mode toggle -->
<div class="flex items-center justify-between mb-4 gap-2">
  <button
    type="button"
    onclick={() => onopenfilter()}
    class="inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium bg-surface dark:bg-surface-dark border border-border/80 dark:border-border-dark/80 text-text-secondary dark:text-text-secondary-dark hover:text-primary hover:border-primary/40 shadow-2xs transition-all cursor-pointer"
    title={t('palette.trigger')}
  >
    <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
    </svg>
    <span>{t('palette.trigger')}</span>
    <kbd class="hidden sm:inline-flex items-center rounded-md border border-border/80 dark:border-border-dark/80 bg-bg dark:bg-bg-dark px-1.5 py-0.5 text-[10px] font-mono">{shortcutLabel}</kbd>
  </button>
  {#if editMode}
    <div class="inline-flex items-center gap-1.5 p-1 rounded-full bg-surface dark:bg-surface-dark border border-border/80 dark:border-border-dark/80 shadow-xs">
      <button
        type="button"
        onclick={() => onexitEdit()}
        class="px-3 py-1 rounded-full text-xs font-medium text-text-secondary dark:text-text-secondary-dark hover:bg-bg dark:hover:bg-bg-dark transition-all cursor-pointer"
      >
        {t('grid.editCancel')}
      </button>
      <button
        type="button"
        onclick={() => onapplyEdits()}
        disabled={!hasPendingChanges}
        class="px-3.5 py-1 rounded-full text-xs font-medium bg-primary hover:bg-primary-hover text-white shadow-xs transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
      >
        {t('grid.editApply')}
      </button>
    </div>
  {:else}
    <button
      type="button"
      onclick={() => onenterEdit()}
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

{#if bookmarks.length === 0 && (!isAll || categories.length === 0)}
  <div class="text-center py-20 flex flex-col items-center justify-center">
    <div class="w-16 h-16 rounded-2xl bg-primary/5 dark:bg-primary/10 border border-primary/10 dark:border-primary/20 flex items-center justify-center text-primary mb-3">
      <svg class="w-8 h-8 opacity-80" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z" />
      </svg>
    </div>
    <p class="text-text-secondary dark:text-text-secondary-dark text-sm font-medium">{t('grid.empty')}</p>
    <button
      type="button"
      onclick={() => (showEmptyAddModal = true)}
      class="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-primary hover:bg-primary-hover text-white text-sm font-medium shadow-xs transition-all cursor-pointer"
    >
      <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4" />
      </svg>
      {t('modal.addBookmark')}
    </button>
  </div>
{:else}
  {#each groups as g (g.categoryId || '__uncat__')}
    <BookmarkGroup
      {lang}
      bookmarks={g.items}
      {categories}
      {cardSize}
      canDrag={editMode && g.categoryId !== PINNED_ID}
      allowAdd={g.categoryId !== PINNED_ID}
      shortcut={g.shortcut}
      enterAnim={!animateOff}
      title={g.title}
      icon={g.icon}
      addCategoryId={g.categoryId}
      collapsible={g.collapsible}
      {clickToday}
      {clickTotal}
      {onadd}
      {onupdate}
      {ondelete}
      {onreconcile}
      {onclicked}
    />
  {/each}
{/if}

{#if showEmptyAddModal}
  <BookmarkModal
    {lang}
    {categories}
    defaultCategoryId={isAll || isPinnedView ? '' : activeCategoryId}
    onclose={() => (showEmptyAddModal = false)}
    onsave={async (data) => {
      await onadd(data);
      showEmptyAddModal = false;
    }}
  />
{/if}
