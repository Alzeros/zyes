<script lang="ts">
  import type { Bookmark, Category } from '../lib/types';
  import BookmarkCard from './BookmarkCard.svelte';
  import BookmarkModal from './BookmarkModal.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import ContextMenu, { type ContextMenuItem } from './ContextMenu.svelte';
  import CategoryIcon from './CategoryIcon.svelte';
  import { t } from '../lib/i18n';
  import { reportClick } from '../lib/api';
  import { dndzone } from 'svelte-dnd-action';
  import { sizeSpec } from '../lib/cardSize';
  import type { CardSize } from '../lib/types';

  let {
    lang,
    bookmarks,
    categories,
    cardSize = 'md',
    canDrag = true,
    allowAdd = true,
    shortcut = false,
    enterAnim = true,
    title,
    icon,
    addCategoryId,        // categoryId to default the add-modal to ('' for uncategorized)
    collapsible = false,  // "Uncategorized" group is hidden entirely when empty
    clickToday,           // cardId → clicks today (badge source)
    clickTotal,           // cardId → all-time clicks (badge tooltip)
    onadd,
    onupdate,
    ondelete,
    onreconcile,
    onclicked,
  }: {
    lang: string;
    bookmarks: Bookmark[];
    categories: Category[];
    cardSize?: CardSize;
    canDrag?: boolean;
    allowAdd?: boolean;       // pinned/favorites view is read-only for adding
    shortcut?: boolean;       // pinned group is a fast-access duplicate
    // Card entrance stagger. Passed down to each card; the parent grid turns
    // it off while a card-size change remounts the grid (via {#key cardSize})
    // so a settings Apply doesn't replay a slow N-card fade — without this,
    // resizing cards with many bookmarks looks like a multi-second hang.
    enterAnim?: boolean;
    title: string;
    icon?: string;                // raw category icon (emoji / iconify / image URL)
    addCategoryId: string;        // '' for uncategorized
    collapsible?: boolean;
    clickToday?: Map<string, number>;
    clickTotal?: Map<string, number>;
    onadd: (bookmark: Omit<Bookmark, 'id' | 'createdAt' | 'updatedAt'>) => Promise<void>;
    onupdate: (id: string, patch: Partial<Bookmark>) => Promise<void>;
    ondelete: (id: string) => Promise<void>;
    // Report this group's final card id order after any drag settle. The parent
    // reconciles categoryId and sortOrder — including cards dragged in from /
    // out to other groups (all groups share a dnd type so events fire on both).
    onreconcile: (groupId: string, ids: string[]) => Promise<void>;
    onclicked?: (id: string) => void;
  } = $props();

  let showAddModal = $state(false);
  let editingBookmark = $state<Bookmark | null>(null);
  let deletingBookmark = $state<Bookmark | null>(null);
  let contextMenu = $state<{ bookmark: Bookmark; x: number; y: number } | null>(null);

  // The grid uses ONE column count (the compact one) for the whole group.
  // Cards opt into compact (span 1) or detail (span 2) individually via their
  // own displayMode — see BookmarkCard's col-span class. Spec is size-only now.
  let spec = $derived(sizeSpec(cardSize));
  let gridClass = $derived(`grid ${spec.cols} ${spec.gap}`);
  // The dashed "add card" button mirrors a compact card's layout (icon area +
  // title bar) so it renders at the exact same outer size at every cardSize.
  // Its `+` glyph scales per size to stay proportional to the compact icon.
  let addIconCls = $derived(
    ({ xs: 'w-4 h-4', sm: 'w-5 h-5', md: 'w-6 h-6', lg: 'w-8 h-8' } as const)[cardSize] ?? 'w-6 h-6'
  );

  // Right-click menu: open / pin / edit / delete. Per-card display mode is
  // set in the edit bookmark modal; pinning is a quick-toggle here.
  function contextItemsFor(bookmark: Bookmark): ContextMenuItem[] {
    return [
      { type: 'item', key: 'open', label: t('grid.open') },
      { type: 'item', key: bookmark.pinned === true ? 'unpin' : 'pin', label: t(bookmark.pinned === true ? 'grid.unpin' : 'grid.pin') },
      { type: 'separator' },
      { type: 'item', key: 'edit', label: t('grid.edit') },
      { type: 'item', key: 'delete', label: t('grid.delete'), danger: true },
    ];
  }

  // Hide the collapsible (uncategorized) group when it has no cards.
  let visible = $derived(!collapsible || bookmarks.length > 0);

  // Local mutable copy for in-group drag-reorder (drag is scoped to one group).
  let items = $state<Bookmark[]>(bookmarks);
  // morphDisabled keeps the dragged card at its native size (no stretch box);
  // dropTargetClasses highlight the hovered drop slot with the dashed outline.
  // A shared `type` lets cards move between groups in the "All" view.
  let dndConfig = $derived({
    items,
    type: 'bookmark',
    flipDurationMs: 150,
    morphDisabled: true,
    dropTargetClasses: ['cat-dnd-target'],
    // When the user has disabled drag (or is on a touch device that hasn't
    // explicitly enabled it), disable drag AND drop so the zone is a no-op.
    dragDisabled: !canDrag,
    // dropFromOthersDisabled must be mirrored or cross-group drops in the "All"
    // view would bypass the local drag-disable.
    dropFromOthersDisabled: !canDrag,
    // Touch UX: require a long-press before dragging starts, so a swipe to
    // scroll the page doesn't launch a drag. Only meaningful when drag is on.
    delayTouchStart: 140,
  });
  $effect(() => {
    void bookmarks;
    items = [...bookmarks];
  });

  function handleContextMenu(e: MouseEvent, bookmark: Bookmark) {
    e.preventDefault();
    contextMenu = { bookmark, x: e.clientX, y: e.clientY };
  }

  function handleContextSelect(key: string) {
    const target = contextMenu?.bookmark;
    contextMenu = null;
    if (!target) return;
    if (key === 'open') {
      // Same stats path as the card's own click handler (see BookmarkCard).
      reportClick(target.id, 'menu');
      onclicked?.(target.id);
      window.open(target.url, target.openTarget === 'self' ? '_self' : '_blank', 'noopener,noreferrer');
    }
    else if (key === 'pin' || key === 'unpin') {
      const pinned = key === 'pin';
      onupdate(target.id, { pinned }).catch((err) => console.error('Pin failed:', err));
    }
    else if (key === 'edit') editingBookmark = target;
    else if (key === 'delete') deletingBookmark = target;
  }

  function handleDndConsider(e: CustomEvent<{ items: Bookmark[] }>) {
    items = e.detail.items;
  }

  async function handleDndFinalize(e: CustomEvent<{ items: Bookmark[] }>) {
    items = e.detail.items;
    // Report this group's final id order; the parent reconciles categoryId +
    // sortOrder. For cross-group drags the source group also fires finalize
    // with the card removed, so both sides stay consistent.
    const ids = items.map((b) => b.id);
    try {
      await onreconcile(addCategoryId, ids);
    } catch (err) {
      console.error('Reconcile failed:', err);
    }
  }
</script>

{#if visible}
  <div class="mb-8 last:mb-0">
    <div class="flex items-center justify-between mb-3.5">
      <h2 class="flex items-center gap-2 text-sm font-semibold text-text dark:text-text-dark tracking-wide">
        <span class="w-6 h-6 rounded-lg bg-surface dark:bg-surface-dark border border-border/60 dark:border-border-dark/60 flex items-center justify-center text-sm shadow-2xs">
          <CategoryIcon icon={icon} />
        </span>
        <span>{title}</span>
        {#if shortcut}
          <span class="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400">{t('grid.shortcut')}</span>
        {/if}
        <span class="text-xs font-normal text-text-secondary/70 dark:text-text-secondary-dark/70 font-mono">({items.length})</span>
      </h2>
    </div>

      <div
        use:dndzone={dndConfig}
        onconsider={handleDndConsider}
        onfinalize={handleDndFinalize}
        class="cat-dnd-host {gridClass}"
      >
        {#each items as bookmark, i (bookmark.id)}
          <BookmarkCard
            {bookmark}
            {lang}
            {cardSize}
            index={i}
            enterAnim={enterAnim && !canDrag}
            clickToday={clickToday?.get(bookmark.id) ?? 0}
            clickTotal={clickTotal?.get(bookmark.id) ?? 0}
            onedit={() => (editingBookmark = bookmark)}
            ondelete={() => (deletingBookmark = bookmark)}
            oncontext={(e) => handleContextMenu(e, bookmark)}
            {onclicked}
          />
        {/each}

        {#if allowAdd}
        <button
          onclick={() => (showAddModal = true)}
          class="col-span-1 flex flex-col aspect-square rounded-2xl border border-dashed border-border/80 dark:border-border-dark/80 bg-surface/30 dark:bg-surface-dark/30 text-text-secondary/60 dark:text-text-secondary-dark/60 hover:border-text/30 dark:hover:border-text-dark/30 hover:text-text dark:hover:text-text-dark hover:bg-surface dark:hover:bg-surface-dark hover:scale-[1.02] transition-all duration-200 cursor-pointer group/add"
        >
          <div class="flex-1 flex items-center justify-center min-h-0 p-1">
            <span class="w-8 h-8 rounded-full bg-bg/80 dark:bg-bg-dark/80 flex items-center justify-center group-hover/add:bg-text group-hover/add:text-bg dark:group-hover/add:bg-text-dark dark:group-hover/add:text-bg-dark transition-all shadow-2xs">
              <svg class="{addIconCls}" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4" />
              </svg>
            </span>
          </div>
          <div class="px-1.5 pb-2 pt-0.5 shrink-0 overflow-hidden text-center">
            <span class="font-medium line-clamp-1 break-all leading-tight text-xs">{t('grid.addCard')}</span>
          </div>
        </button>
        {/if}
      </div>
  </div>
{/if}

{#if showAddModal}
  <BookmarkModal
    {lang}
    {categories}
    defaultCategoryId={addCategoryId}
    onclose={() => (showAddModal = false)}
    onsave={async (data) => {
      await onadd(data);
      showAddModal = false;
    }}
  />
{/if}

{#if editingBookmark}
  <BookmarkModal
    {lang}
    {categories}
    bookmark={editingBookmark}
    onclose={() => (editingBookmark = null)}
    onsave={async (data) => {
      await onupdate(editingBookmark!.id, data);
      editingBookmark = null;
    }}
  />
{/if}

{#if deletingBookmark}
  <ConfirmDialog
    {lang}
    title={t('confirm.deleteBookmark')}
    message={t('confirm.deleteBookmarkMsg', { name: deletingBookmark.title })}
    onclose={() => (deletingBookmark = null)}
    onconfirm={async () => {
      await ondelete(deletingBookmark!.id);
      deletingBookmark = null;
    }}
  />
{/if}

{#if contextMenu}
  <ContextMenu
    x={contextMenu.x}
    y={contextMenu.y}
    items={contextMenu ? contextItemsFor(contextMenu.bookmark) : []}
    onselect={handleContextSelect}
    onclose={() => (contextMenu = null)}
  />
{/if}
