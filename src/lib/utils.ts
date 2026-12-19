// Favicon auto-fetch is routed through the backend icon proxy at
//   GET /api/icon?url=<bookmark url>
// The backend fetches the favicon sources (icon.horse → Google → DuckDuckGo →
// the site's own /favicon.ico) server-side, caches the bytes (Workers: Cache
// API / 30d; Node: in-memory Map), and streams them back. Moving fetch off the client has two wins: the favicon
// is fetched once per edge node instead of per-device-per-pageload, and the
// user's IP is no longer exposed to the favicon providers.
//
// The client-side icon fetch + blob URL caching lives in iconCache.svelte.ts.
// It uses fetch() with an Authorization header (NOT a ?t= query param) so the
// JWT never appears in a URL. Components call ensureIcon() + getIconBlobUrl()
// from that module instead of building /api/icon URLs directly here.


// Legacy multi-source favicon list, still used as a final client-side fallback
// if the proxy itself errors (e.g. token expired / network blip). Kept so the
// <img onerror> chain has somewhere to fall through to. The site's own
// /favicon.ico goes FIRST: when the proxy has already failed, the third-party
// services are often unreachable too (blocked networks), but the bookmarked
// site itself is usually reachable — you bookmarked it to visit it.
const FAVICON_SOURCES = [
  (d: string) => `https://${d}/favicon.ico`,
  (d: string) => `https://icon.horse/icon/${d}?fallback=404`,
  (d: string) => `https://www.google.com/s2/favicons?domain=${d}&sz=64`,
  (d: string) => `https://icons.duckduckgo.com/ip3/${d}.ico`,
];

// Favicon proxy sources the user can PIN via the icon picker, stored in
// bookmark.icon as "favicon:<id>". Pinning exists because the auto chain takes
// the FIRST 200 — and e.g. icon.horse answers 200 with a generated letter
// placeholder for sites it doesn't know, shadowing a real icon Google has.
// The proxy accepts the id as ?s=<id> and fetches only that source.
export const FAVICON_SOURCES_UI = [
  { id: 'iconhorse', label: 'icon.horse' },
  { id: 'google', label: 'Google' },
  { id: 'ddg', label: 'DuckDuckGo' },
  { id: 'site', label: 'favicon.ico' },
] as const;

// Direct URLs of the third-party favicon services. Old data may carry one of
// these in bookmark.icon (the icon picker used to store the picked candidate's
// direct URL): map them onto the SAME pinned-source behaviour — the URL was
// generated from the bookmark's own host, so proxying that source fetches the
// same icon, cached server-side and reachable regardless of whether the
// browser can reach the third party itself.
const LEGACY_SERVICE_URLS: { id: string; re: RegExp }[] = [
  { id: 'iconhorse', re: /^https?:\/\/icon\.horse\/icon\//i },
  { id: 'google', re: /^https?:\/\/www\.google\.com\/s2\/favicons(?:\?|$)/i },
  { id: 'ddg', re: /^https?:\/\/icons\.duckduckgo\.com\/ip3\//i },
];

export function getFaviconUrls(url: string): string[] {
  try {
    const domain = new URL(url).hostname;
    return FAVICON_SOURCES.map((fn) => fn(domain));
  } catch {
    return [];
  }
}

// Back-compat single-URL form (still used by a couple of call sites).
export function getFaviconUrl(url: string): string {
  return getFaviconUrls(url)[0] ?? '';
}

export function isValidUrl(str: string): boolean {
  try {
    const u = new URL(str);
    // Reject non-http(s) protocols (javascript:, data:, etc.) to prevent
    // XSS via window.open() when a bookmark is clicked.
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

// True on touch-primary devices (phones/tablets). Used to gate the drag-to-
// reorder feature, which is too jittery on small touchscreens by default.
// `pointer: coarse` covers modern touch devices; ontouchstart is the legacy
// fallback. Guarded for SSR / envs without window/matchMedia.
export function isTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.matchMedia) {
    const coarse = window.matchMedia('(pointer: coarse)');
    if (typeof coarse.matches === 'boolean') return coarse.matches;
  }
  return 'ontouchstart' in window;
}

export function truncateUrl(url: string, maxLen = 40): string {
  try {
    const u = new URL(url);
    const display = u.hostname + u.pathname;
    return display.length > maxLen ? display.slice(0, maxLen) + '...' : display;
  } catch {
    return url;
  }
}

export function getInitialColor(name: string): string {
  const colors = [
    '#6366f1', '#8b5cf6', '#ec4899', '#f43f5e',
    '#f97316', '#eab308', '#22c55e', '#14b8a6',
    '#06b6d4', '#3b82f6',
  ];
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  return colors[Math.abs(hash) % colors.length];
}

import { parseGeneratedSpec, type GeneratedIconOptions } from './fallbackIcon';

// A custom bookmark icon source: iconify (prefix "iconify:"), a remote image
// URL, an emoji, an auto favicon pinned to one proxy source (prefix "favicon:"),
// a name-generated badge (optional "generated:..." params), or none (auto chain).
export const GENERATED_ICON = 'generated';

export type IconSource =
  | { kind: 'iconify'; name: string }                        // e.g. "mdi:github"
  | { kind: 'image'; url: string }                           // http(s) image URL
  | { kind: 'emoji'; char: string }                          // literal emoji (e.g. "🚀")
  | { kind: 'favicon'; source: string }                      // auto favicon via ONE pinned proxy source
  | { kind: 'generated'; options: GeneratedIconOptions }     // force the generated badge (+ optional overrides)
  | { kind: 'none' };                                        // auto favicon (proxy chain, first hit wins)

function isEmojiIcon(v: string): boolean {
  if (!v || v.length > 16 || /\s/.test(v) || v.includes(':') || v.includes('/')) return false;
  return /\p{Extended_Pictographic}/u.test(v) || /^[\u{1F1E6}-\u{1F1FF}]{2}$/u.test(v);
}

export function parseIcon(icon: string | null | undefined): IconSource {
  if (!icon) return { kind: 'none' };
  const v = icon.trim();
  if (!v) return { kind: 'none' };
  if (v === GENERATED_ICON || v.startsWith(`${GENERATED_ICON}:`)) {
    return { kind: 'generated', options: parseGeneratedSpec(v) };
  }
  if (v.startsWith('emoji:')) {
    const char = v.slice('emoji:'.length).trim();
    return char ? { kind: 'emoji', char: Array.from(char).slice(0, 2).join('') } : { kind: 'none' };
  }
  if (v.startsWith('iconify:')) {
    const name = v.slice('iconify:'.length).trim();
    return name ? { kind: 'iconify', name } : { kind: 'none' };
  }
  // Pinned proxy source ("favicon:google" etc, written by the icon picker).
  // Must be checked before the bare includes(':') iconify heuristic below.
  if (v.startsWith('favicon:')) {
    const source = v.slice('favicon:'.length).trim();
    return source ? { kind: 'favicon', source } : { kind: 'none' };
  }
  if (/^https?:\/\//i.test(v)) {
    // Legacy stored favicon-service URL → same pinned-source behaviour. No
    // data migration needed: the URL was generated from the bookmark's own
    // host, so proxying that source fetches the same icon.
    const legacy = LEGACY_SERVICE_URLS.find((s) => s.re.test(v));
    if (legacy) return { kind: 'favicon', source: legacy.id };
    return { kind: 'image', url: v };
  }
  // Bare iconify name like "mdi:github" (contains a colon) — treat as iconify.
  if (v.includes(':')) return { kind: 'iconify', name: v };
  if (isEmojiIcon(v)) return { kind: 'emoji', char: v };
  return { kind: 'none' };
}

// A category icon source. Categories may store an emoji (the default), an
// iconify name (e.g. "mdi:github" / "iconify:mdi:github"), or a remote image URL.
export type CategoryIconSource =
  | { kind: 'iconify'; name: string }
  | { kind: 'image'; url: string }
  | { kind: 'emoji'; char: string };   // literal emoji / short text, rendered as-is

export function parseCategoryIcon(icon: string | null | undefined, fallback = 'lucide:folder'): CategoryIconSource {
  if (!icon) return { kind: 'iconify', name: fallback };
  const v = icon.trim();
  if (!v) return { kind: 'iconify', name: fallback };
  if (v.startsWith('iconify:')) {
    const name = v.slice('iconify:'.length).trim();
    return name ? { kind: 'iconify', name } : { kind: 'iconify', name: fallback };
  }
  if (/^https?:\/\//i.test(v)) return { kind: 'image', url: v };
  // iconify name (e.g. "lucide:folder" / "mdi:github") — contains a colon
  if (v.includes(':')) return { kind: 'iconify', name: v };
  // plain emoji / short text
  return { kind: 'emoji', char: v };
}

// Brand rendering for built-in search engines in SearchBar / EngineSwitcher.
// iconify "simple-icons" set is monochrome; color is applied via the provided hex.
export const SEARCH_ENGINE_ICONS: Record<string, { icon: string; color: string }> = {
  google: { icon: 'simple-icons:google', color: '#4285F4' },
  bing: { icon: 'mdi:microsoft-bing', color: '#008373' },
  duckduckgo: { icon: 'simple-icons:duckduckgo', color: '#DE5833' },
  github: { icon: 'simple-icons:github', color: '#181717' },
  yahoo: { icon: 'simple-icons:yahoo', color: '#6001D2' },
  yandex: { icon: 'simple-icons:yandex', color: '#FC3F1D' },
  baidu: { icon: 'simple-icons:baidu', color: '#2932E1' },
};

export function getSearchEngineIcon(id: string): { icon: string; color: string } | null {
  return SEARCH_ENGINE_ICONS[id] ?? null;
}

// Svelte action for dialogs: move focus inside on mount, keep Tab/Shift+Tab
// cycling within the dialog, and restore focus to the opener on destroy.
// Backdrop buttons are tabindex="-1" so they are clickable but never receive
// keyboard focus — the first real control gets focus when a dialog opens.
export function trapFocus(node: HTMLElement): { destroy(): void } {
  const previous = document.activeElement as HTMLElement | null;
  const selector =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const focusable = () => Array.from(node.querySelectorAll<HTMLElement>(selector))
    // Backdrops carry tabindex="-1" but still match "button" in the selector;
    // without this filter focus lands on the full-screen closer.
    .filter((el) => el.getAttribute('tabindex') !== '-1' && el.tabIndex >= 0)
    .filter((el) => el.offsetParent !== null || el === document.activeElement);

  queueMicrotask(() => {
    // Respect an explicit autofocus (e.g. the bookmark title input) before
    // falling back to the dialog's first tabbable control.
    const preferred = node.querySelector<HTMLElement>('[autofocus]');
    (preferred ?? focusable()[0] ?? node).focus();
  });

  function onKeydown(e: KeyboardEvent) {
    if (e.key !== 'Tab') return;
    const items = focusable();
    const active = document.activeElement as HTMLElement;
    if (!items.length) {
      e.preventDefault();
      node.focus();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && (active === first || !node.contains(active))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !node.contains(active))) {
      e.preventDefault();
      first.focus();
    }
  }

  node.addEventListener('keydown', onKeydown);
  return {
    destroy() {
      node.removeEventListener('keydown', onKeydown);
      if (previous && document.contains(previous)) previous.focus();
    },
  };
}

