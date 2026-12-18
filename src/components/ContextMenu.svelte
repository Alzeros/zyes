<script lang="ts">
  export type ContextMenuItem =
    | { type: 'item'; key: string; label: string; danger?: boolean }
    | { type: 'separator' };

  let {
    x,
    y,
    items,
    onselect,
    onclose,
  }: {
    x: number;
    y: number;
    items: ContextMenuItem[];
    onselect: (key: string) => void;
    onclose: () => void;
  } = $props();

  let menuEl: HTMLDivElement;
  // Remember what was focused before the menu stole focus so closing it
  // returns the keyboard user to the card/row/button that opened it.
  let opener: HTMLElement | null = null;
  // True when focus moved to another interactive control outside the menu:
  // in that case cleanup must not yank focus back to the opener.
  let focusMovedOutside = false;

  // Clamp the menu inside the viewport so it never overflows near edges.
  let pos = $derived.by(() => {
    const w = 180;
    const h = items.length * 40 + 8;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 9999;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 9999;
    const nx = Math.min(x, vw - w - 8);
    const ny = Math.min(y, vh - h - 8);
    return { left: Math.max(8, nx), top: Math.max(8, ny) };
  });

  function handleKey(e: KeyboardEvent) {
    if (e.key === 'Escape') onclose();
  }

  $effect(() => {
    if (!opener) opener = document.activeElement as HTMLElement | null;
    const items = () => Array.from(menuEl?.querySelectorAll<HTMLButtonElement>('button') ?? []);
    // Keyboard-opened menus must take focus; otherwise Enter keeps activating
    // the card/row that opened them and Tab wanders off leaving the menu open.
    queueMicrotask(() => items()[0]?.focus());

    function onMenuKeydown(e: KeyboardEvent) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const list = items();
        if (!list.length) return;
        const active = list.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.key === 'ArrowDown'
          ? (active + 1) % list.length
          : (active - 1 + list.length) % list.length;
        list[next].focus();
      } else if (e.key === 'Tab') {
        onclose();
      }
    }

    let pointerDownInside = false;
    let focusOutTimer: ReturnType<typeof setTimeout> | undefined;

    function onMenuPointerDown() {
      pointerDownInside = true;
    }

    function onGlobalPointerUp() {
      pointerDownInside = false;
    }

    function onFocusOut(e: FocusEvent) {
      const next = e.relatedTarget as Node | null;
      if (next && menuEl?.contains(next)) return;
      if (next) {
        focusMovedOutside = true;
        onclose();
        return;
      }
      // On Safari / macOS Firefox, clicking a <button> inside the menu fires
      // focusout with relatedTarget === null before click. Wait one tick so
      // menu item selection runs instead of unmounting early.
      clearTimeout(focusOutTimer);
      focusOutTimer = setTimeout(() => {
        if (pointerDownInside || menuEl?.contains(document.activeElement)) return;
        onclose();
      }, 0);
    }

    function onClick(e: MouseEvent) {
      if (!menuEl?.contains(e.target as Node)) onclose();
    }
    function onContext(e: MouseEvent) {
      if (!menuEl?.contains(e.target as Node)) onclose();
    }
    // Defer one tick so the opening click/contextmenu doesn't immediately close it.
    const timer = setTimeout(() => {
      document.addEventListener('click', onClick);
      document.addEventListener('contextmenu', onContext);
      document.addEventListener('keydown', handleKey);
    }, 0);
    menuEl?.addEventListener('pointerdown', onMenuPointerDown);
    document.addEventListener('pointerup', onGlobalPointerUp);
    menuEl?.addEventListener('keydown', onMenuKeydown);
    menuEl?.addEventListener('focusout', onFocusOut);
    return () => {
      clearTimeout(timer);
      clearTimeout(focusOutTimer);
      document.removeEventListener('click', onClick);
      document.removeEventListener('contextmenu', onContext);
      document.removeEventListener('keydown', handleKey);
      document.removeEventListener('pointerup', onGlobalPointerUp);
      menuEl?.removeEventListener('pointerdown', onMenuPointerDown);
      menuEl?.removeEventListener('keydown', onMenuKeydown);
      menuEl?.removeEventListener('focusout', onFocusOut);
      const active = document.activeElement;
      const focusStillHere = !active || active === document.body || menuEl?.contains(active);
      if (!focusMovedOutside && focusStillHere && opener && document.contains(opener)) opener.focus();
    };
  });
</script>

<div
  bind:this={menuEl}
  style="left:{pos.left}px;top:{pos.top}px;transform-origin:top left"
  role="menu"
  class="fixed z-[60] w-48 p-1.5 bg-surface/95 dark:bg-surface-dark/95 backdrop-blur-xl rounded-2xl border border-border/80 dark:border-border-dark/80 shadow-2xl shadow-black/10 dark:shadow-black/40 anim-pop-anchor-l"
>
  {#each items as item}
    {#if item.type === 'separator'}
      <div class="my-1 mx-1.5 h-px bg-border/70 dark:bg-border-dark/70"></div>
    {:else}
      <button
        type="button"
        role="menuitem"
        onclick={() => onselect(item.key)}
        class="w-full text-left px-3 py-2 text-[13px] font-medium rounded-xl transition-all cursor-pointer flex items-center justify-between {item.danger ? 'text-danger hover:bg-danger/10 active:bg-danger/15' : 'text-text dark:text-text-dark hover:bg-bg/80 dark:hover:bg-bg-dark/80 active:scale-[0.98]'}"
      >
        <span>{item.label}</span>
      </button>
    {/if}
  {/each}
</div>
