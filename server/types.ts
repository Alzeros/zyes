// Shared types for server-side use (mirrors frontend types)
export interface Bookmark {
  id: string;
  categoryId: string;
  title: string;
  url: string;
  description: string;
  icon: string | null;
  openTarget: 'new' | 'self';
  displayMode: 'compact' | 'detail';
  // Pinned bookmarks appear in the favorites view / pinned section. Optional on
  // the wire/backups so old snapshots without the field still import cleanly.
  pinned?: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface Category {
  id: string;
  name: string;
  icon: string;
  sortOrder: number;
  displayMode: 'compact' | 'detail';
  createdAt: string;
}

export interface SearchEngine {
  id: string;
  name: string;
  url: string;
  icon: string;
  isActive: boolean;
}

export interface ViewSettings {
  allViewMode: 'compact' | 'detail';
  // On the wire these are always filled in by getSettings(); the optional
  // markers are kept for partial patches and old snapshots.
  cardSize?: 'xs' | 'sm' | 'md' | 'lg';
  siteName?: string;
  // Custom site logo: iconify name or image URL. Empty = built-in Z wordmark.
  // Mirror of the Worker's siteLogo; persisted to data.settings so local Node
  // dev preview survives restarts (same pattern as cardSize/siteName above).
  siteLogo?: string;
  // Default search engine id. Mirror of the Worker's default_engine settings
  // key; persisted to data.settings (same pattern as the fields above).
  defaultEngine?: string;
  // Whether cards clicked today show the click-count badge (mirror of the
  // Worker's click_badge settings key; defaults to true when unset).
  clickBadge?: boolean;
  // Whether executed web searches are recorded in search_events (defaults to true).
  searchHistory?: boolean;
}

export interface AppData {
  categories: Category[];
  bookmarks: Bookmark[];
  searchEngines: SearchEngine[];
  settings?: ViewSettings;
}

export interface AppConfig {
  passwordHash: string;
  jwtSecret: string;
  jwtExpiry: string;
  port: number;
  host: string;
}

// Portable snapshot for export/import. Mirrors frontend ExportData in
// src/lib/types.ts. searchEngines omitted (fixed default set). Import preserves
// original ids so bookmark.categoryId refs stay intact.
export interface ExportData {
  version: 1;
  exportedAt: string;
  categories: Category[];
  bookmarks: Bookmark[];
  settings: ViewSettings;
}
