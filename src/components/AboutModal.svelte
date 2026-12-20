<script lang="ts">
  import { t } from '../lib/i18n';
  import { APP_VERSION } from '../lib/version';
  import Icon from '@iconify/svelte';
  import { parseIcon, trapFocus } from '../lib/utils';

  let {
    lang,
    siteName = 'Zyes',
    siteLogo,
    onclose,
  }: {
    lang: string;
    siteName?: string;
    siteLogo: string;
    onclose: () => void;
  } = $props();

  void lang;

  let copied = $state<'idle' | 'ok' | 'err'>('idle');
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const bookmarklet = `javascript:(()=>{const u=encodeURIComponent(location.href);const t=encodeURIComponent(document.title);location.href='${origin}/?add='+u+'&title='+t})();`;

  async function copyBookmarklet() {
    try {
      await navigator.clipboard.writeText(bookmarklet);
      copied = 'ok';
    } catch {
      copied = 'err';
    }
  }

  // Custom logo replaces the whole brand block (Z mark + "Zyes" wordmark),
  // matching Header/LoginScreen's "replace the whole group" behaviour.
  let logoSrc = $derived(parseIcon(siteLogo));

  $effect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onclose();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });
</script>

<div class="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="about-title" tabindex="-1" use:trapFocus>
  <button type="button" class="absolute inset-0 bg-black/50 backdrop-blur-md anim-fade" onclick={onclose} aria-label={t('about.close')} tabindex="-1"></button>
  <div class="relative w-full max-w-sm bg-surface dark:bg-surface-dark rounded-3xl border border-border/80 dark:border-border-dark/80 p-7 shadow-2xl text-center anim-pop">
    {#if logoSrc.kind === 'none'}
      <!-- Default brand mark: matches Header/main brand styling (neutral tone, sharp miter Z) -->
      <div class="mx-auto mb-4 w-14 h-14 rounded-2xl bg-text/5 dark:bg-text-dark/10 border border-border/60 dark:border-border-dark/60 flex items-center justify-center text-text dark:text-text-dark shadow-xs">
        <svg width="26" height="34" viewBox="6 5 17 22" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <path d="M 9 8 H 22 L 10 24 H 23" stroke="currentColor" stroke-width="3" stroke-linejoin="miter" stroke-linecap="square" />
        </svg>
      </div>

      <h2 id="about-title" class="text-xl font-bold mb-1 text-text dark:text-text-dark tracking-tight">{siteName || 'Zyes'}</h2>
    {:else if logoSrc.kind === 'iconify'}
      <div class="mx-auto mb-4 w-14 h-14 rounded-2xl bg-text/5 dark:bg-text-dark/10 border border-border/60 dark:border-border-dark/60 flex items-center justify-center text-text dark:text-text-dark shadow-xs">
        <Icon icon={logoSrc.name} width={32} height={32} class="shrink-0" inline />
      </div>
      <h2 id="about-title" class="text-xl font-bold mb-1 text-text dark:text-text-dark tracking-tight">{siteName || 'Zyes'}</h2>
    {:else if logoSrc.kind === 'emoji'}
      <div class="mx-auto mb-4 w-14 h-14 rounded-2xl bg-text/5 dark:bg-text-dark/10 border border-border/60 dark:border-border-dark/60 flex items-center justify-center text-3xl leading-none shadow-xs">
        {logoSrc.char}
      </div>
      <h2 id="about-title" class="text-xl font-bold mb-1 text-text dark:text-text-dark tracking-tight">{siteName || 'Zyes'}</h2>
    {:else if logoSrc.kind === 'image'}
      <div class="mx-auto mb-4 flex items-center justify-center" style="height:56px">
        <img src={logoSrc.url} alt="" class="shrink-0 object-contain w-auto max-h-14 rounded-xl" />
      </div>
      <h2 id="about-title" class="text-xl font-bold mb-1 text-text dark:text-text-dark tracking-tight">{siteName || 'Zyes'}</h2>
    {:else}
      <div class="mx-auto mb-4 w-14 h-14 rounded-2xl bg-text/5 dark:bg-text-dark/10 border border-border/60 dark:border-border-dark/60 flex items-center justify-center text-text dark:text-text-dark shadow-xs">
        <svg width="26" height="34" viewBox="6 5 17 22" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <path d="M 9 8 H 22 L 10 24 H 23" stroke="currentColor" stroke-width="3" stroke-linejoin="miter" stroke-linecap="square" />
        </svg>
      </div>
      <h2 id="about-title" class="text-xl font-bold mb-1 text-text dark:text-text-dark tracking-tight">{siteName || 'Zyes'}</h2>
    {/if}
    <p class="text-sm text-text-secondary dark:text-text-secondary-dark mb-5 leading-relaxed">
      {t('about.tagline')}
    </p>

    <div class="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-bg/80 dark:bg-bg-dark/80 border border-border/80 dark:border-border-dark/80 mb-6 shadow-2xs">
      <span class="text-xs text-text-secondary dark:text-text-secondary-dark font-medium">{t('about.version')}</span>
      <span class="text-xs font-semibold text-text/80 dark:text-text-dark/80 font-mono">v{APP_VERSION}</span>
    </div>

    <div class="mb-6 text-left rounded-2xl border border-border/80 dark:border-border-dark/80 bg-bg/50 dark:bg-bg-dark/50 p-3.5">
      <p class="text-xs font-semibold text-text dark:text-text-dark mb-1">{t('about.quickAdd')}</p>
      <p class="text-[11px] leading-relaxed text-text-secondary dark:text-text-secondary-dark mb-2.5">{t('about.quickAddHint')}</p>
      <button
        type="button"
        onclick={copyBookmarklet}
        class="w-full px-3 py-2 rounded-xl text-xs font-semibold bg-surface dark:bg-surface-dark border border-border/80 dark:border-border-dark/80 text-text dark:text-text-dark hover:border-text/30 dark:hover:border-text-dark/30 transition-all cursor-pointer"
      >
        {copied === 'ok' ? t('about.copied') : copied === 'err' ? t('about.copyFailed') : t('about.copyBookmarklet')}
      </button>
    </div>

    <div class="flex justify-center">
      <button
        type="button"
        onclick={onclose}
        class="w-full py-2.5 px-5 rounded-xl text-sm font-semibold bg-text hover:bg-text/85 text-bg dark:bg-text-dark dark:hover:bg-text-dark/85 dark:text-bg-dark shadow-sm transition-all cursor-pointer active:scale-[0.98]"
      >
        {t('about.close')}
      </button>
    </div>
  </div>
</div>
