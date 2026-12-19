<script lang="ts">
  import { isValidUrl, parseIcon, FAVICON_SOURCES_UI, trapFocus, GENERATED_ICON } from '../lib/utils';
  import {
    GENERATED_PALETTES,
    GENERATED_STYLE_COUNT,
    GLYPH_NAMES,
    PICKER_PALETTE_INDICES,
    getGeneratedSiteIcon,
    resolveGeneratedDefaults,
    serializeGeneratedSpec,
    type GeneratedIconOptions,
    type GeneratedMode,
    type GlyphName,
  } from '../lib/fallbackIcon';
  import { ensureIcon, getIconBlobUrl } from '../lib/iconCache.svelte';
  import Icon from '@iconify/svelte';
  import { t } from '../lib/i18n';

  let {
    lang,
    url,
    currentIcon = '',
    title = '',
    onclose,
    onsave,
  }: {
    lang: string;
    url: string;
    currentIcon?: string;
    title?: string;
    onclose: () => void;
    onsave: (icon: string) => void;
  } = $props();

  void lang;

  // The working icon value (what will be saved). Empty = auto favicon chain.
  let icon = $state(currentIcon || '');
  let previewImageFailed = $state(false);
  let textComposing = $state(false);
  let badgeTextDraft = $state('');

  // Parsed view-model for the live big preview.
  let previewSource = $derived(parseIcon(icon.trim()));

  $effect(() => {
    void (previewSource.kind === 'image' ? previewSource.url : '');
    previewImageFailed = false;
  });
  $effect(() => {
    if (!textComposing) {
      badgeTextDraft = previewSource.kind === 'generated' ? (previewSource.options.text ?? '') : '';
    }
  });

  // ── Favicon source candidates ────────────────────────────────────────────
  // Every candidate is loaded through the authed icon proxy (blob URL — the
  // exact pipeline a card uses). Picking a candidate stores "favicon:<id>",
  // which pins the proxy to that one source (?s=<id>).
  let urlOk = $derived(!!url && isValidUrl(url));
  let genDefaults = $derived(resolveGeneratedDefaults(title, url));
  let genOpts = $derived<GeneratedIconOptions>(previewSource.kind === 'generated' ? previewSource.options : {});
  let defaultGeneratedSrc = $derived(getGeneratedSiteIcon(title, url));
  let activeGeneratedSrc = $derived(
    previewSource.kind === 'generated' ? getGeneratedSiteIcon(title, url, previewSource.options) : defaultGeneratedSrc
  );

  let autoBlob = $derived(urlOk ? getIconBlobUrl(url) : '');
  let sourceBlobs = $derived(
    Object.fromEntries(FAVICON_SOURCES_UI.map((s) => [s.id, urlOk ? getIconBlobUrl(url, s.id) : '']))
  );
  $effect(() => {
    if (!urlOk) return;
    ensureIcon(url);
    for (const s of FAVICON_SOURCES_UI) ensureIcon(url, s.id);
  });

  let autoSelected = $derived(!icon.trim());
  let generatedSelected = $derived(previewSource.kind === 'generated');
  let pinnedSelected = $derived(previewSource.kind === 'favicon' ? previewSource.source : '');
  let pinnedBlob = $derived(pinnedSelected ? sourceBlobs[pinnedSelected] ?? '' : '');

  // Effective badge settings (explicit override or deterministic site default).
  let effectivePalette = $derived(genOpts.palette ?? genDefaults.palette);
  let effectiveStyle = $derived(genOpts.style ?? genDefaults.style);
  let effectiveMode = $derived<GeneratedMode>(
    genOpts.mode === 'glyph' && genOpts.glyph
      ? 'glyph'
      : genOpts.mode === 'text' || genOpts.text
        ? 'text'
        : 'auto'
  );
  let effectiveGlyph = $derived<GlyphName>(genOpts.glyph ?? genDefaults.matchedGlyph ?? 'sparkles');
  let isCustomGenerated = $derived(
    generatedSelected && (
      !!genOpts.text ||
      genOpts.palette !== undefined ||
      genOpts.style !== undefined ||
      genOpts.mode !== undefined ||
      genOpts.glyph !== undefined
    )
  );
  let swatchIndices = $derived(
    PICKER_PALETTE_INDICES.includes(effectivePalette)
      ? [...PICKER_PALETTE_INDICES]
      : [...PICKER_PALETTE_INDICES, effectivePalette]
  );
  const STYLE_INDICES = Array.from({ length: GENERATED_STYLE_COUNT }, (_, i) => i);

  function clearIcon() {
    icon = '';
  }
  function pinSource(id: string) {
    icon = `favicon:${id}`;
  }
  function updateGenerated(patch: Partial<GeneratedIconOptions>) {
    const next: GeneratedIconOptions = { ...genOpts, ...patch };
    icon = serializeGeneratedSpec(next);
  }
  function commitBadgeText(raw: string) {
    const val = Array.from(raw.trim()).slice(0, 4).join('');
    badgeTextDraft = val;
    updateGenerated({
      text: val || undefined,
      mode: val ? 'text' : genOpts.mode === 'text' ? 'text' : undefined,
      glyph: undefined,
    });
  }
  function setBadgeMode(mode: GeneratedMode) {
    if (mode === 'auto') {
      updateGenerated({ mode: undefined, glyph: undefined, text: undefined });
    } else if (mode === 'text') {
      updateGenerated({ mode: 'text', glyph: undefined });
    } else {
      updateGenerated({ mode: 'glyph', glyph: effectiveGlyph, text: undefined });
    }
  }
  function shuffleBadge() {
    let nextP = Math.floor(Math.random() * GENERATED_PALETTES.length);
    if (nextP === effectivePalette) nextP = (nextP + 1) % GENERATED_PALETTES.length;
    let nextS = Math.floor(Math.random() * GENERATED_STYLE_COUNT);
    if (nextS === effectiveStyle) nextS = (nextS + 1) % GENERATED_STYLE_COUNT;
    if (effectiveMode === 'glyph') {
      updateGenerated({ palette: nextP });
    } else {
      // Force text mode when shuffling a site that would otherwise stay locked on a keyword glyph.
      updateGenerated({
        palette: nextP,
        style: nextS,
        mode: genDefaults.matchedGlyph && effectiveMode === 'auto' ? 'text' : genOpts.mode,
      });
    }
  }

  $effect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onclose();
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });
</script>

<div class="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="icon-picker-title" tabindex="-1" use:trapFocus>
  <button type="button" class="absolute inset-0 bg-black/50 backdrop-blur-md anim-fade" onclick={onclose} aria-label={t('about.close')} tabindex="-1"></button>
  <div class="relative w-full max-w-[560px] bg-surface/95 dark:bg-surface-dark/95 backdrop-blur-2xl rounded-3xl border border-border/80 dark:border-border-dark/80 p-6 sm:p-7 shadow-2xl shadow-black/10 dark:shadow-black/40 anim-pop max-h-[90vh] overflow-y-auto thin-scroll">
    <div class="flex items-center justify-between mb-5">
      <h2 id="icon-picker-title" class="text-lg font-bold tracking-tight text-text dark:text-text-dark">{t('modal.icon')}</h2>
      <button
        type="button"
        onclick={onclose}
        class="p-1.5 rounded-xl hover:bg-bg dark:hover:bg-bg-dark transition-colors cursor-pointer text-text-secondary dark:text-text-secondary-dark"
        aria-label="close"
      >
        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
    </div>

    <!-- Big live preview -->
    <div class="flex items-center gap-3.5 mb-6 p-3.5 bg-bg/50 dark:bg-bg-dark/50 rounded-2xl border border-border/60 dark:border-border-dark/60">
      <div class="flex items-center justify-center rounded-2xl bg-surface dark:bg-surface-dark border border-border/80 dark:border-border-dark/80 w-16 h-16 shrink-0 overflow-hidden shadow-2xs">
        {#if previewSource.kind === 'iconify'}
          <Icon icon={previewSource.name} width={32} height={32} />
        {:else if previewSource.kind === 'image' && !previewImageFailed}
          <img
            src={previewSource.url}
            alt=""
            class="object-contain w-full h-full"
            style="padding:6%"
            onerror={() => { previewImageFailed = true; }}
          />
        {:else if previewSource.kind === 'emoji'}
          <span class="text-3xl leading-none select-none">{previewSource.char}</span>
        {:else if previewSource.kind === 'generated'}
          <img src={activeGeneratedSrc} alt="" class="object-cover w-full h-full" />
        {:else if previewSource.kind === 'favicon'}
          {#if pinnedBlob}
            <img src={pinnedBlob} alt="" class="object-contain w-full h-full" style="padding:6%" />
          {:else}
            <img src={defaultGeneratedSrc} alt="" class="object-cover w-full h-full" />
          {/if}
        {:else if autoBlob}
          <!-- Auto mode: show the proxied favicon the card will actually render. -->
          <img src={autoBlob} alt="" class="object-contain w-full h-full" style="padding:6%" />
        {:else}
          <img src={defaultGeneratedSrc} alt="" class="object-cover w-full h-full" />
        {/if}
      </div>
      <div class="flex-1 min-w-0">
        <input
          type="text"
          bind:value={icon}
          placeholder={t('modal.iconPlaceholder')}
          class="w-full px-3.5 py-2.5 rounded-xl bg-surface dark:bg-surface-dark border border-border/80 dark:border-border-dark/80 text-text dark:text-text-dark placeholder-text-secondary/60 dark:placeholder-text-secondary-dark/60 focus:outline-none focus:ring-2 focus:ring-text/10 focus:border-text/40 dark:focus:border-text-dark/40 transition-all text-sm"
        />
        <p class="mt-1.5 text-xs text-text-secondary dark:text-text-secondary-dark leading-relaxed">
          {t('modal.iconHintPrefix')}
          <a
            href="https://icon-sets.iconify.design/"
            target="_blank"
            rel="noopener noreferrer"
            class="text-text dark:text-text-dark underline font-medium"
            onclick={(e) => e.stopPropagation()}
          >icon-sets.iconify.design</a>
          {t('modal.iconHintSuffix')}
        </p>
      </div>
    </div>

    <!-- Icon source picker: always exposes Auto + Name badge; proxy sources appear when URL is valid -->
    <div class="mb-5">
      <span class="block text-xs font-semibold uppercase tracking-wider text-text-secondary dark:text-text-secondary-dark mb-2.5">{t('modal.iconSourceTitle')}</span>
      <div class="grid {urlOk ? 'grid-cols-3 sm:grid-cols-6' : 'grid-cols-2'} gap-2 w-full">
        <button
          type="button"
          onclick={clearIcon}
          title={t('modal.iconSourceAuto')}
          class="rounded-2xl flex flex-col items-center gap-1.5 py-2 sm:py-2.5 px-1 sm:px-2 transition-all cursor-pointer {autoSelected ? 'bg-surface dark:bg-surface-dark ring-2 ring-text dark:ring-text-dark shadow-xs' : 'bg-bg/70 dark:bg-bg-dark/70 border border-border/80 dark:border-border-dark/80 hover:bg-surface dark:hover:bg-surface-dark hover:border-text/30'}"
        >
          <span class="w-8 h-8 sm:w-9 sm:h-9 flex items-center justify-center shrink-0 overflow-hidden rounded-lg">
            {#if autoBlob}
              <img src={autoBlob} alt="" class="w-full h-full object-contain" />
            {:else}
              <img src={defaultGeneratedSrc} alt="" class="w-full h-full object-cover" />
            {/if}
          </span>
          <span class="text-[10px] sm:text-[11px] font-semibold leading-tight text-text-secondary dark:text-text-secondary-dark truncate w-full text-center tracking-tight">{t('modal.iconSourceAuto')}</span>
        </button>

        <button
          type="button"
          onclick={() => { if (!generatedSelected) icon = GENERATED_ICON; }}
          title={t('modal.iconSourceGenerated')}
          class="rounded-2xl flex flex-col items-center gap-1.5 py-2 sm:py-2.5 px-1 sm:px-2 transition-all cursor-pointer {generatedSelected ? 'bg-surface dark:bg-surface-dark ring-2 ring-text dark:ring-text-dark shadow-xs' : 'bg-bg/70 dark:bg-bg-dark/70 border border-border/80 dark:border-border-dark/80 hover:bg-surface dark:hover:bg-surface-dark hover:border-text/30'}"
        >
          <span class="w-8 h-8 sm:w-9 sm:h-9 flex items-center justify-center shrink-0 overflow-hidden rounded-lg">
            <img src={activeGeneratedSrc} alt="" class="w-full h-full object-cover" />
          </span>
          <span class="text-[10px] sm:text-[11px] font-semibold leading-tight text-text-secondary dark:text-text-secondary-dark truncate w-full text-center tracking-tight">{t('modal.iconSourceGenerated')}</span>
        </button>

        {#if urlOk}
          {#each FAVICON_SOURCES_UI as s (s.id)}
            <button
              type="button"
              onclick={() => pinSource(s.id)}
              title={s.label}
              class="rounded-2xl flex flex-col items-center gap-1.5 py-2 sm:py-2.5 px-1 sm:px-2 transition-all cursor-pointer {pinnedSelected === s.id ? 'bg-surface dark:bg-surface-dark ring-2 ring-text dark:ring-text-dark shadow-xs' : 'bg-bg/70 dark:bg-bg-dark/70 border border-border/80 dark:border-border-dark/80 hover:bg-surface dark:hover:bg-surface-dark hover:border-text/30'}"
            >
              <span class="w-8 h-8 sm:w-9 sm:h-9 flex items-center justify-center shrink-0">
                {#if sourceBlobs[s.id]}
                  <img src={sourceBlobs[s.id]} alt={s.label} class="w-full h-full object-contain" />
                {:else}
                  <span class="text-xs text-text-secondary/50 dark:text-text-secondary-dark/50">—</span>
                {/if}
              </span>
              <span class="text-[10px] sm:text-[11px] font-medium leading-tight text-text-secondary dark:text-text-secondary-dark truncate w-full text-center tracking-tight">{s.label}</span>
            </button>
          {/each}
        {/if}
      </div>
      {#if urlOk}
        <p class="mt-2.5 text-xs text-text-secondary/80 dark:text-text-secondary-dark/80 leading-relaxed">{t('modal.iconSourceHint')}</p>
      {/if}
    </div>

    <!-- Name badge customizer (expands only when Name badge is selected) -->
    {#if generatedSelected}
      <div class="mb-6 rounded-2xl border border-border/80 dark:border-border-dark/80 bg-bg/50 dark:bg-bg-dark/50 p-4 space-y-4">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-semibold uppercase tracking-wider text-text-secondary dark:text-text-secondary-dark">
            {t('modal.badgeTitle')}
          </span>
          <div class="flex items-center gap-1.5">
            {#if isCustomGenerated}
              <button
                type="button"
                onclick={() => (icon = GENERATED_ICON)}
                class="px-2.5 py-1 rounded-lg text-[11px] font-medium text-text-secondary dark:text-text-secondary-dark hover:text-text dark:hover:text-text-dark hover:bg-surface dark:hover:bg-surface-dark transition-colors cursor-pointer"
              >
                {t('modal.badgeReset')}
              </button>
            {/if}
            <button
              type="button"
              onclick={shuffleBadge}
              class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-surface dark:bg-surface-dark border border-border/80 dark:border-border-dark/80 text-text dark:text-text-dark hover:border-text/40 dark:hover:border-text-dark/40 transition-all cursor-pointer shadow-2xs"
            >
              <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h5M20 20v-5h-5M20 9A8 8 0 006.34 5.34L4 9m16 6l-2.34 3.66A8 8 0 014 15" />
              </svg>
              {t('modal.badgeShuffle')}
            </button>
          </div>
        </div>

        <!-- Mode + custom text -->
        <div class="flex flex-col sm:flex-row sm:items-center gap-2.5">
          <div class="inline-flex items-center gap-0.5 p-0.5 rounded-xl bg-surface dark:bg-surface-dark border border-border/80 dark:border-border-dark/80 shrink-0">
            {#each (['auto', 'text', 'glyph'] as const) as mode}
              <button
                type="button"
                onclick={() => setBadgeMode(mode)}
                aria-pressed={effectiveMode === mode}
                class="px-2.5 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer {effectiveMode === mode ? 'bg-text text-bg dark:bg-text-dark dark:text-bg-dark shadow-xs font-semibold' : 'text-text-secondary dark:text-text-secondary-dark hover:text-text dark:hover:text-text-dark'}"
              >
                {mode === 'auto' ? t('modal.badgeModeAuto') : mode === 'text' ? t('modal.badgeModeText') : t('modal.badgeModeGlyph')}
              </button>
            {/each}
          </div>

          {#if effectiveMode !== 'glyph'}
            <div class="flex-1 min-w-0 flex items-center gap-2">
              <input
                type="text"
                value={badgeTextDraft}
                placeholder={genDefaults.mark}
                aria-label={t('modal.badgeTextLabel')}
                oncompositionstart={() => { textComposing = true; }}
                oncompositionend={(e) => {
                  textComposing = false;
                  commitBadgeText(e.currentTarget.value);
                }}
                oninput={(e) => {
                  badgeTextDraft = e.currentTarget.value;
                  if (!textComposing && !(e as InputEvent).isComposing) {
                    commitBadgeText(e.currentTarget.value);
                  }
                }}
                class="w-full px-3 py-1.5 rounded-xl bg-surface dark:bg-surface-dark border border-border/80 dark:border-border-dark/80 text-xs font-semibold text-text dark:text-text-dark placeholder:text-text-secondary/50 focus:outline-none focus:border-text/40 dark:focus:border-text-dark/40 transition-all"
              />
              <span class="hidden sm:inline shrink-0 text-[11px] text-text-secondary/70 dark:text-text-secondary-dark/70">{t('modal.badgeTextHint')}</span>
            </div>
          {/if}
        </div>

        <!-- Palette swatches -->
        <div>
          <span class="block text-[11px] font-medium text-text-secondary dark:text-text-secondary-dark mb-2">{t('modal.badgeColor')}</span>
          <div class="flex flex-wrap items-center gap-2">
            {#each swatchIndices as idx (idx)}
              {@const [c1, c2] = GENERATED_PALETTES[idx]}
              <button
                type="button"
                onclick={() => updateGenerated({ palette: idx })}
                aria-label="{t('modal.badgeColor')} {idx + 1}"
                aria-pressed={effectivePalette === idx}
                class="w-7 h-7 rounded-full transition-transform cursor-pointer {effectivePalette === idx ? 'ring-2 ring-offset-2 ring-text dark:ring-text-dark ring-offset-bg dark:ring-offset-bg-dark scale-110' : 'hover:scale-110 opacity-90 hover:opacity-100'}"
                style="background: linear-gradient(135deg, {c1}, {c2})"
              ></button>
            {/each}
          </div>
        </div>

        <!-- Glyph picker (when mode === 'glyph') OR Layout thumbnails (when text/auto) -->
        {#if effectiveMode === 'glyph'}
          <div>
            <span class="block text-[11px] font-medium text-text-secondary dark:text-text-secondary-dark mb-2">{t('modal.badgeGlyph')}</span>
            <div class="grid grid-cols-8 gap-1.5">
              {#each GLYPH_NAMES as g (g)}
                {@const glyphPreview = getGeneratedSiteIcon(title, url, { palette: effectivePalette, mode: 'glyph', glyph: g })}
                <button
                  type="button"
                  onclick={() => updateGenerated({ mode: 'glyph', glyph: g, text: undefined })}
                  title={g}
                  aria-label={g}
                  aria-pressed={effectiveGlyph === g}
                  class="aspect-square rounded-xl overflow-hidden transition-all cursor-pointer {effectiveGlyph === g ? 'ring-2 ring-offset-1 ring-text dark:ring-text-dark ring-offset-bg dark:ring-offset-bg-dark scale-105 shadow-xs' : 'opacity-80 hover:opacity-100 hover:scale-105'}"
                >
                  <img src={glyphPreview} alt="" class="w-full h-full object-cover" />
                </button>
              {/each}
            </div>
          </div>
        {:else}
          <div>
            <span class="block text-[11px] font-medium text-text-secondary dark:text-text-secondary-dark mb-2">{t('modal.badgeStyle')}</span>
            <div class="grid grid-cols-4 sm:grid-cols-8 gap-1.5">
              {#each STYLE_INDICES as sIdx (sIdx)}
                {@const stylePreview = getGeneratedSiteIcon(title, url, {
                  text: genOpts.text,
                  palette: effectivePalette,
                  style: sIdx,
                  mode: 'text',
                })}
                {@const styleActive = effectiveStyle === sIdx && !(effectiveMode === 'auto' && genDefaults.matchedGlyph)}
                <button
                  type="button"
                  onclick={() => updateGenerated({
                    style: sIdx,
                    mode: genDefaults.matchedGlyph && effectiveMode === 'auto' ? 'text' : genOpts.mode,
                  })}
                  aria-label="{t('modal.badgeStyle')} {sIdx + 1}"
                  aria-pressed={styleActive}
                  class="aspect-square rounded-xl overflow-hidden transition-all cursor-pointer {styleActive ? 'ring-2 ring-offset-1 ring-text dark:ring-text-dark ring-offset-bg dark:ring-offset-bg-dark scale-105 shadow-xs' : 'opacity-85 hover:opacity-100 hover:scale-105'}"
                >
                  <img src={stylePreview} alt="" class="w-full h-full object-cover" />
                </button>
              {/each}
            </div>
          </div>
        {/if}
      </div>
    {/if}

    <div class="flex justify-end gap-2.5 pt-2 border-t border-border/40 dark:border-border-dark/40">
      <button
        type="button"
        onclick={clearIcon}
        disabled={autoSelected}
        class="px-3.5 py-2.5 rounded-xl text-sm font-medium text-text-secondary dark:text-text-secondary-dark hover:bg-bg dark:hover:bg-bg-dark active:scale-[0.98] transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed mr-auto"
      >
        {t('modal.resetAuto')}
      </button>
      <button
        type="button"
        onclick={onclose}
        class="px-4 py-2.5 rounded-xl text-sm font-medium text-text-secondary dark:text-text-secondary-dark hover:bg-bg dark:hover:bg-bg-dark active:scale-[0.98] transition-all cursor-pointer"
      >
        {t('modal.cancel')}
      </button>
      <button
        type="button"
        onclick={() => onsave(icon)}
        class="px-5 py-2.5 rounded-xl text-sm font-semibold bg-text hover:bg-text/85 text-bg dark:bg-text-dark dark:hover:bg-text-dark/85 dark:text-bg-dark shadow-sm active:scale-[0.98] transition-all cursor-pointer"
      >
        {t('modal.apply')}
      </button>
    </div>
  </div>
</div>
