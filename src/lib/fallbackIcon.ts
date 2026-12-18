// Deterministic placeholder icons for sites with no usable favicon.
//
// Plan A (default): a styled wordmark / monogram taken DIRECTLY from the site
// name (bookmark title, falling back to hostname). The name chooses the
// visual style (palette + one of several typographic layouts), never the
// letters, so the icon is always tied to the site name.
//
// Plan B (small, explicit keywords only): a handful of unmistakable name
// words (mail / code / docs / music / video / forum / AI / server / search)
// map to a simple line glyph. No category-based heuristics.
//
// The generated output is a self-contained SVG data URI (offline, deterministic,
// cached by normalized name+host). An LLM-generated icon can later replace the
// same function's output using the same cache key.

const PALETTES: readonly [string, string][] = [
  ['#2563eb', '#4f46e5'],
  ['#4f46e5', '#7c3aed'],
  ['#7c3aed', '#c026d3'],
  ['#a21caf', '#db2777'],
  ['#db2777', '#e11d48'],
  ['#be123c', '#ea580c'],
  ['#c2410c', '#f59e0b'],
  ['#b45309', '#d97706'],
  ['#15803d', '#16a34a'],
  ['#047857', '#0d9488'],
  ['#0f766e', '#0891b2'],
  ['#0e7490', '#2563eb'],
  ['#0369a1', '#4f46e5'],
  ['#1d4ed8', '#0ea5e9'],
  ['#4338ca', '#7e22ce'],
  ['#6d28d9', '#2563eb'],
  ['#9d174d', '#9333ea'],
  ['#155e75', '#4338ca'],
  ['#166534', '#65a30d'],
  ['#7e22ce', '#e11d48'],
  ['#334155', '#1e3a8a'],
  ['#312e81', '#1d4ed8'],
  ['#3f6212', '#15803d'],
  ['#065f46', '#0f766e'],
  ['#9f1239', '#c2410c'],
  ['#831843', '#6d28d9'],
  ['#1e40af', '#0f766e'],
  ['#4d7c0f', '#0f766e'],
];

const ICON_GLYPHS = {
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><polyline points="22,7 12,13 2,7"/>',
  code: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/><line x1="14" y1="4" x2="10" y2="20"/>',
  book: '<path d="M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z"/><path d="M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z"/>',
  music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  video: '<rect x="2" y="4" width="20" height="16" rx="3"/><polygon points="10 8.5 16 12 10 15.5" fill="#fff" stroke="none"/>',
  chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  sparkles: '<path d="M12 3l1.7 4.5L18 9.2l-4.3 1.7L12 15.4l-1.7-4.5L6 9.2l4.3-1.7z"/><path d="M19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/><path d="M5 15l.6 1.5L7 17l-1.4.6L5 19l-.6-1.4L3 17l1.4-.5z"/>',
  server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
} as const;

type GlyphName = keyof typeof ICON_GLYPHS;

const KEYWORD_ICONS: { icon: GlyphName; re: RegExp }[] = [
  { icon: 'mail', re: /gmail|outlook|proton|hotmail|webmail|(?:^|[^a-z])e?mail(?:[^a-z]|$)|邮箱|邮件|郵箱/ },
  { icon: 'code', re: /github|gitlab|gitee|bitbucket|codeberg|codepen|代码|源码|编程/ },
  { icon: 'book', re: /notion|(?:^|[^a-z])docs?(?:[^a-z]|$)|wiki|语雀|yuque|手册|文档|笔记/ },
  { icon: 'music', re: /music|spotify|podcast|网易云|音乐|音频|播客/ },
  { icon: 'video', re: /youtube|bilibili|哔哩|netflix|twitch|vimeo|影视|视频|电影|追剧/ },
  { icon: 'chat', re: /v2ex|zhihu|知乎|reddit|discord|(?:^|[^a-z])(?:forum|bbs)(?:[^a-z]|$)|论坛|社区|聊天|问答/ },
  { icon: 'sparkles', re: /(?:^|[^a-z])(?:ai|gpt)(?:[^a-z]|$)|chatgpt|claude|gemini|openai|人工智能|大模型/ },
  { icon: 'server', re: /cloudflare|(?:^|[^a-z])(?:server|vps|panel)(?:[^a-z]|$)|控制台|控制面板|服务器|运维|主机/ },
  { icon: 'search', re: /(?:^|[^a-z])(?:search|duckduckgo)(?:[^a-z]|$)|搜索/ },
];

const EXACT_SEARCH_NAMES = new Set(['google', 'bing', 'baidu', 'google search', 'bing search', 'baidu search', '谷歌', '必应', '百度']);

function hash32(str: string, seed = 0): number {
  let h = (2166136261 ^ seed) >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

function firstMeaningfulChars(value: string, max = 3): string {
  return Array.from(value).filter((ch) => /[\p{L}\p{N}]/u.test(ch)).slice(0, max).join('');
}

function firstMeaningfulChar(value: string): string {
  return firstMeaningfulChars(value, 1);
}

// Derive a short 1-3 character mark directly from the site name.
function extractMark(rawName: string): { mark: string; cjk: boolean } {
  const cleaned = (rawName || '').trim().replace(/\.[a-z]{2,}$/i, '');
  if (!cleaned) return { mark: 'Z', cjk: false };

  // Names that start with CJK: use up to 3 characters for exact 2/3-char
  // names (豆瓣 -> 豆瓣, 少数派 -> 少数派), but avoid awkward mid-word
  // truncation on longer names (个人主页 -> 个人, 哔哩哔哩 -> 哔哩).
  const firstChar = firstMeaningfulChar(cleaned);
  if (firstChar && CJK_RE.test(firstChar)) {
    const all = Array.from(cleaned).filter((ch) => /[\p{L}\p{N}]/u.test(ch));
    const chars = all.length <= 3 ? all.slice(0, 3) : all.slice(0, 2);
    return { mark: chars.join('') || 'Z', cjk: true };
  }

  // Split words on separators AND camelCase boundaries so "Docker Hub",
  // "DockerHub", "docker-hub" all yield the same tokens ["Docker", "Hub"].
  // The first pass also splits acronym runs: XMLHttpRequest -> XML Http Request.
  const spaced = cleaned
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  const words = spaced
    .split(/[\s\-_·|\\.,:;!?()[\]{}<>"'“”‘’/]+/)
    .map((w) => w.trim())
    .filter(Boolean);
  const meaningful = words.filter((w) => firstMeaningfulChars(w, 1));

  if (meaningful.length === 0) return { mark: 'Z', cjk: false };

  // Short all-caps acronyms ("AI 工具", "UI 设计") read better as-is.
  // Check the full first token so "ADMIN Panel" yields "AP", not "ADM".
  if (meaningful.length === 2 && /^[A-Z0-9]{2,3}$/.test(meaningful[0])) {
    return { mark: meaningful[0], cjk: false };
  }

  // Multiple words -> initials of the first up to three words:
  // Docker Hub / DockerHub -> DH, Visual Studio Code -> VSC, GitHub -> GH.
  if (meaningful.length >= 2) {
    return {
      mark: meaningful.slice(0, 3).map((w) => firstMeaningfulChars(w, 1)).join('').toUpperCase(),
      cjk: false,
    };
  }

  // Single word -> first 3 meaningful characters (haruka -> HAR, Figma -> FIG).
  // Short single words stay shorter (AI -> AI, V2 -> V2).
  return { mark: firstMeaningfulChars(meaningful[0], 3).toUpperCase(), cjk: false };
}

function wordmarkText(mark: string, x: number, y: number, size: number, anchor: 'middle' | 'start', spacing: number): string {
  return (
    `<text x="${x}" y="${y}" text-anchor="${anchor}" dominant-baseline="central" ` +
    `font-family="'SF Pro Display','Helvetica Neue','PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif" ` +
    `font-weight="800" font-size="${size}" letter-spacing="${spacing}" fill="#fff" fill-opacity="0.96" ` +
    `filter="url(#ds)">${escapeXml(mark)}</text>`
  );
}

const DROP_SHADOW_FILTER =
  `<filter id="ds" x="-25%" y="-25%" width="150%" height="150%">` +
  `<feDropShadow dx="0" dy="1.6" stdDeviation="1.1" flood-color="#000" flood-opacity="0.24"/>` +
  `</filter>`;

function keywordSvg(icon: GlyphName, c1: string, c2: string): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">` +
    `<defs>` +
    `<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient>` +
    `<radialGradient id="h" cx="0.22" cy="0.16" r="0.9"><stop offset="0" stop-color="#fff" stop-opacity="0.30"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>` +
    DROP_SHADOW_FILTER +
    `</defs>` +
    `<rect width="96" height="96" fill="url(#g)"/>` +
    `<rect width="96" height="96" fill="url(#h)"/>` +
    `<circle cx="48" cy="48" r="31" fill="#fff" fill-opacity="0.10"/>` +
    `<circle cx="48" cy="48" r="31" fill="none" stroke="#fff" stroke-opacity="0.20" stroke-width="1.6"/>` +
    `<g transform="translate(24 24) scale(2)" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="0.96" filter="url(#ds)">${ICON_GLYPHS[icon]}</g>` +
    `</svg>`
  );
}

function monogramSvg(mark: string, cjk: boolean, c1: string, c2: string, h2: number): string {
  const len = Array.from(mark).length;
  const style = (h2 >>> 2) % 8;
  const isCjkMark = cjk || CJK_RE.test(mark);
  let fontSize: number;
  let spacing: number;
  if (len <= 1) {
    fontSize = 47;
    spacing = 0;
  } else if (len === 2) {
    fontSize = isCjkMark ? 32 : 40;
    spacing = isCjkMark ? 0 : -2;
  } else {
    fontSize = isCjkMark ? 24 : 31;
    spacing = isCjkMark ? 0 : -1.5;
  }
  if (style === 1 || style === 5) fontSize -= len >= 3 ? 1 : 2;
  if (style === 4) fontSize -= 1;

  let decoration = '';
  let text = '';

  // Shared base layers.
  const filterDef = DROP_SHADOW_FILTER;

  if (style === 0) {
    // Centered classic + underline accent.
    decoration =
      `<circle cx="48" cy="48" r="38" fill="#fff" fill-opacity="0.07"/>` +
      `<rect x="34" y="72" width="28" height="3.6" rx="1.8" fill="#fff" fill-opacity="0.55"/>`;
    text = wordmarkText(mark, 48, 48, fontSize, 'middle', spacing);
  } else if (style === 1) {
    // Editorial bottom-left, soft orb top-right.
    decoration =
      `<circle cx="86" cy="10" r="38" fill="#fff" fill-opacity="0.11"/>` +
      `<circle cx="86" cy="10" r="20" fill="none" stroke="#fff" stroke-opacity="0.16" stroke-width="2"/>` +
      `<rect x="13" y="74" width="22" height="3.2" rx="1.6" fill="#fff" fill-opacity="0.5"/>`;
    text = wordmarkText(mark, 13, 50, fontSize, 'start', spacing);
  } else if (style === 2) {
    // Diagonal ribbon.
    decoration =
      `<path d="M-18 74 L70 -20 L112 14 L24 108 Z" fill="#fff" fill-opacity="0.11"/>` +
      `<path d="M-18 88 L80 -14" stroke="#fff" stroke-opacity="0.2" stroke-width="1.6"/>`;
    text = wordmarkText(mark, 48, 50, fontSize, 'middle', spacing);
  } else if (style === 3) {
    // Ring / halo frame.
    decoration =
      `<circle cx="48" cy="48" r="34" fill="#fff" fill-opacity="0.06"/>` +
      `<circle cx="48" cy="48" r="34" fill="none" stroke="#fff" stroke-opacity="0.34" stroke-width="2.2"/>` +
      `<circle cx="48" cy="48" r="27" fill="none" stroke="#fff" stroke-opacity="0.14" stroke-width="1.4"/>`;
    text = wordmarkText(mark, 48, 50, fontSize - 1, 'middle', spacing);
  } else if (style === 4) {
    // Offset translucent cards.
    decoration =
      `<rect x="34" y="-10" width="72" height="72" rx="22" fill="#fff" fill-opacity="0.10" transform="rotate(22 48 48)"/>` +
      `<rect x="-10" y="34" width="72" height="72" rx="22" fill="#fff" fill-opacity="0.07" transform="rotate(22 48 48)"/>`;
    text = wordmarkText(mark, 48, 48, fontSize, 'middle', spacing);
  } else if (style === 5) {
    // Oversized ghost initial in the background.
    const ghostChar = escapeXml(Array.from(mark)[0] || 'Z');
    decoration =
      `<text x="82" y="86" text-anchor="middle" dominant-baseline="central" font-family="'SF Pro Display','Helvetica Neue','PingFang SC','Microsoft YaHei',sans-serif" font-weight="800" font-size="92" fill="#fff" fill-opacity="0.13">${ghostChar}</text>` +
      `<rect x="12" y="72" width="26" height="3.2" rx="1.6" fill="#fff" fill-opacity="0.45"/>`;
    text = wordmarkText(mark, 12, 46, fontSize, 'start', spacing);
  } else if (style === 6) {
    // Soft wave at the bottom + centered mark.
    decoration =
      `<path d="M0 68 C18 58 30 70 48 68 C66 66 78 56 96 64 V96 H0 Z" fill="#fff" fill-opacity="0.11"/>` +
      `<circle cx="16" cy="18" r="3" fill="#fff" fill-opacity="0.28"/>` +
      `<circle cx="25" cy="25" r="1.8" fill="#fff" fill-opacity="0.22"/>`;
    text = wordmarkText(mark, 48, 45, fontSize, 'middle', spacing);
  } else {
    // Inner frame + corner accent.
    const dotX = 66 + ((h2 >>> 9) % 12);
    const dotY = 18 + ((h2 >>> 13) % 10);
    decoration =
      `<rect x="9" y="9" width="78" height="78" rx="20" fill="none" stroke="#fff" stroke-opacity="0.34" stroke-width="2"/>` +
      `<circle cx="${dotX}" cy="${dotY}" r="3.6" fill="#fff" fill-opacity="0.5"/>`;
    text = wordmarkText(mark, 48, 50, fontSize - 1, 'middle', spacing);
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">` +
    `<defs>` +
    `<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient>` +
    `<radialGradient id="h" cx="0.22" cy="0.16" r="0.9"><stop offset="0" stop-color="#fff" stop-opacity="0.30"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>` +
    filterDef +
    `</defs>` +
    `<rect width="96" height="96" fill="url(#g)"/>` +
    `<rect width="96" height="96" fill="url(#h)"/>` +
    decoration +
    text +
    `</svg>`
  );
}

const MAX_CACHE_ENTRIES = 500;
const cache = new Map<string, string>();

function hostOf(urlOrHost: string): string {
  const trimmed = (urlOrHost || '').trim();
  if (!trimmed || /\s/.test(trimmed)) return '';
  try {
    const candidate = trimmed.includes('://') ? trimmed : `https://${trimmed}`;
    return new URL(candidate).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function getGeneratedSiteIcon(name: string, urlOrHost = ''): string {
  const rawName = (name || '').trim();
  const host = urlOrHost.includes('://') || urlOrHost.includes('.') ? hostOf(urlOrHost) : (urlOrHost || '').toLowerCase();
  const seedName = rawName || host || 'zyes';
  // Preserve case in the cache key: camelCase boundaries (DockerHub) affect
  // the extracted mark, so it must not collide with lowercase "dockerhub".
  const key = `${seedName}|${host}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const normalizedName = seedName.toLowerCase();
  const h1 = hash32(normalizedName, 0);
  const h2 = hash32(normalizedName, 0x9e3779b9);
  const [c1, c2] = PALETTES[h1 % PALETTES.length];
  const context = `${seedName} ${host}`.toLowerCase();
  const matchedIcon: GlyphName | null =
    KEYWORD_ICONS.find((entry) => entry.re.test(context))?.icon ??
    (EXACT_SEARCH_NAMES.has(normalizedName) ? 'search' : null);
  const markInfo = extractMark(seedName);

  const svg = matchedIcon
    ? keywordSvg(matchedIcon, c1, c2)
    : monogramSvg(markInfo.mark, markInfo.cjk, c1, c2, h2);

  const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, dataUrl);
  return dataUrl;
}
