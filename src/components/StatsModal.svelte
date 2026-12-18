<script lang="ts">
  import { t } from '../lib/i18n';
  import { trapFocus } from '../lib/utils';
  import type { Bookmark, Category, ClickStatRow, StatsEvents } from '../lib/types';
  import StatsPanel from './StatsPanel.svelte';

  // Standalone stats window, opened from the header chart button. Kept apart
  // from SettingsModal on purpose: stats are read-only, opened often, and
  // mixing them into the settings form made both feel heavier. The feed is
  // refreshed on every open so numbers are current without polling.
  let {
    lang,
    statsRows,
    statsEvents,
    todayKey,
    bookmarks,
    categories,
    onrefreshStats,
    onclose,
  }: {
    lang: string;
    statsRows: ClickStatRow[];
    statsEvents: StatsEvents;
    todayKey: string;
    bookmarks: Bookmark[];
    categories: Category[];
    onrefreshStats: () => Promise<void>;
    onclose: () => void;
  } = $props();

  void lang; // kept for future locale-specific formatting (dates in the panel)

  function cancel() {
    onclose();
  }

  $effect(() => {
    void onrefreshStats();
  });

  $effect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') cancel();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });
</script>

<div class="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4" role="dialog" aria-modal="true" aria-labelledby="stats-title" tabindex="-1" use:trapFocus>
  <button type="button" class="absolute inset-0 bg-black/50 backdrop-blur-md anim-fade" onclick={cancel} aria-label={t('about.close')} tabindex="-1"></button>

  <div class="relative w-full max-w-2xl h-[80vh] max-h-[620px] bg-surface dark:bg-surface-dark rounded-3xl border border-border/80 dark:border-border-dark/80 shadow-2xl flex flex-col overflow-hidden anim-pop">
    <!-- Header -->
    <div class="flex items-center justify-between px-6 py-4 border-b border-border/70 dark:border-border-dark/70 shrink-0">
      <h2 id="stats-title" class="text-base font-semibold text-text dark:text-text-dark">{t('stats.title')}</h2>
      <button
        type="button"
        onclick={cancel}
        class="p-1.5 rounded-xl hover:bg-bg dark:hover:bg-bg-dark transition-colors cursor-pointer text-text-secondary dark:text-text-secondary-dark"
        aria-label="close"
      >
        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
    </div>

    <!-- Body -->
    <div class="flex-1 overflow-y-auto p-6 min-h-0 thin-scroll">
      <StatsPanel {statsRows} {statsEvents} {todayKey} {bookmarks} {categories} />
    </div>
  </div>
</div>
