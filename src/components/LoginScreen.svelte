<script lang="ts">
  import { api } from '../lib/api';
  import { t, toggleLang } from '../lib/i18n';
  import Icon from '@iconify/svelte';
  import { parseIcon } from '../lib/utils';

  let { lang, onlogin }: { lang: string; onlogin: (event: CustomEvent<string>) => void } = $props();

  let password = $state('');
  let error = $state('');
  let submitting = $state(false);

  // Custom site logo for the pre-auth screen. GET /api/settings/view is
  // unauthenticated (the settings route mounts it without an auth middleware),
  // so we can pull siteLogo before login and show the user's branded logo on
  // the login page itself. Empty = render the built-in Z wordmark (default).
  let siteLogo = $state('');
  let logoSrc = $derived(parseIcon(siteLogo));
  $effect(() => {
    // Fire-and-forget: a failed fetch just leaves siteLogo '' → default Z.
    api
      .get<{ siteLogo?: string }>('/api/settings/view')
      .then((s) => {
        if (s && typeof s.siteLogo === 'string') siteLogo = s.siteLogo;
      })
      .catch(() => {});
  });

  function switchLang() {
    toggleLang();
    location.reload();
  }

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (!password.trim()) return;
    error = '';
    submitting = true;
    try {
      const res = await api.post<{ token: string; expiresIn: string }>('/api/auth/login', {
        password,
      });
      onlogin(new CustomEvent('login', { detail: res.token }));
    } catch (err: any) {
      error = err.message || t('login.failed');
    } finally {
      submitting = false;
    }
  }
</script>

<div class="min-h-screen flex items-center justify-center bg-bg dark:bg-bg-dark p-4 relative overflow-hidden">
  <!-- Ambient brand glow: two soft radial blooms (top-left primary, bottom-right
       slate) that give the otherwise flat login page some depth. pointer-events
       off; opacity is deliberately faint so it reads as light, not shapes. -->
  <div class="absolute inset-0 pointer-events-none" aria-hidden="true">
    <div class="absolute -top-32 -left-32 w-[480px] h-[480px] rounded-full bg-primary/10 dark:bg-primary/20 blur-3xl"></div>
    <div class="absolute -bottom-40 -right-32 w-[520px] h-[520px] rounded-full bg-slate-400/10 dark:bg-slate-500/10 blur-3xl"></div>
  </div>

  <!-- Language toggle -->
  <button
    onclick={switchLang}
    class="absolute top-4 right-4 px-2 py-1.5 rounded-lg hover:bg-border/50 dark:hover:bg-border-dark/50 transition-colors cursor-pointer text-xs font-semibold text-text-secondary dark:text-text-secondary-dark w-9 text-center"
    aria-label="Switch language"
  >
    {lang === 'zh' ? 'EN' : '中'}
  </button>

  <div class="w-full max-w-sm">
    <div class="flex flex-col items-center justify-center mb-8">
      <div class="flex items-center gap-1 mb-2">
        {#if logoSrc.kind === 'none'}
          <span class="zyes-mark inline-grid place-items-center" style="width:28px;height:36px">
            <svg width="28" height="36" viewBox="6 5 17 22" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
              <!-- Light mode: dark slate Z -->
              <g class="zyes-light">
                <path d="M 9 8 H 22 L 10 24 H 23" stroke="#1e293b" stroke-width="3" stroke-linejoin="miter" stroke-linecap="square" />
                <path d="M 9 8 H 22 L 10 24 H 23" stroke="#1e293b" stroke-width="1" stroke-linejoin="miter" stroke-linecap="square" transform="translate(-2.5,-2.5)" opacity="0.2" />
              </g>
              <!-- Dark mode: white Z -->
              <g class="zyes-dark">
                <path d="M 9 8 H 22 L 10 24 H 23" stroke="#ffffff" stroke-width="3" stroke-linejoin="miter" stroke-linecap="square" />
                <path d="M 9 8 H 22 L 10 24 H 23" stroke="#ffffff" stroke-width="1" stroke-linejoin="miter" stroke-linecap="square" transform="translate(-2.5,-2.5)" opacity="0.3" />
              </g>
            </svg>
          </span>
          <span class="zyes-word text-4xl font-bold tracking-tight">yes</span>
        {:else if logoSrc.kind === 'iconify'}
          <Icon icon={logoSrc.name} width={36} height={36} class="shrink-0" inline />
        {:else if logoSrc.kind === 'emoji'}
          <span class="text-3xl leading-none">{logoSrc.char}</span>
        {:else if logoSrc.kind === 'image'}
          <img src={logoSrc.url} alt="" class="shrink-0 object-contain w-auto" style="max-height:36px" />
        {:else}
          <span class="zyes-mark inline-grid place-items-center" style="width:28px;height:36px">
            <svg width="28" height="36" viewBox="6 5 17 22" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
              <path d="M 9 8 H 22 L 10 24 H 23" stroke="currentColor" stroke-width="3" stroke-linejoin="miter" stroke-linecap="square" class="text-text dark:text-text-dark" />
            </svg>
          </span>
          <span class="zyes-word text-4xl font-bold tracking-tight">yes</span>
        {/if}
      </div>
      <p class="text-text-secondary dark:text-text-secondary-dark text-sm">{t('login.subtitle')}</p>
    </div>

    <form onsubmit={handleSubmit} class="bg-surface/90 dark:bg-surface-dark/90 backdrop-blur-2xl rounded-3xl p-7 border border-border/80 dark:border-border-dark/80 shadow-2xl shadow-black/10 dark:shadow-black/40">
      <label for="password" class="block text-xs font-semibold uppercase tracking-wider mb-2 text-text-secondary dark:text-text-secondary-dark">{t('login.password')}</label>
      <input
        id="password"
        type="password"
        bind:value={password}
        placeholder={t('login.placeholder')}
        class="w-full px-4 py-3 rounded-2xl bg-bg/80 dark:bg-bg-dark/80 border border-border dark:border-border-dark text-text dark:text-text-dark placeholder-text-secondary/60 dark:placeholder-text-secondary-dark/60 focus:outline-none focus:ring-2 focus:ring-primary/40 focus:border-primary transition-all text-sm"
        autofocus
      />

      {#if error}
        <p class="mt-3 text-xs font-medium text-danger bg-danger/10 p-2.5 rounded-xl border border-danger/20">{error}</p>
      {/if}

      <button
        type="submit"
        disabled={submitting || !password.trim()}
        class="w-full mt-5 py-3 px-4 rounded-2xl bg-primary hover:bg-primary-hover text-white font-medium shadow-md shadow-primary/25 active:scale-[0.98] transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
      >
        {submitting ? t('login.logging') : t('login.submit')}
      </button>
    </form>
  </div>
</div>
