// Local browser vault for extracted AI notes/video metadata & cross-session duplicate tracking
// Never stores passwords, cookies, or signed media tokens.

import type { ExtractedPost, VaultEntry } from './types';

const VAULT_KEY = 'suprasuta_media_vault_v1';
const THEME_KEY = 'suprasuta_theme_v1';
const MAX_VAULT_ITEMS = 500;

export function loadVault(): VaultEntry[] {
  try {
    const raw = localStorage.getItem(VAULT_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is VaultEntry => {
      return (
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as VaultEntry).shortcode === 'string' &&
        typeof (item as VaultEntry).canonicalUrl === 'string'
      );
    });
  } catch {
    return [];
  }
}

export function saveVault(entries: VaultEntry[]): void {
  try {
    localStorage.setItem(VAULT_KEY, JSON.stringify(entries.slice(0, MAX_VAULT_ITEMS)));
  } catch {
    // Ignore quota errors gracefully
  }
}

export function addPostToVault(current: VaultEntry[], post: ExtractedPost): VaultEntry[] {
  const entry: VaultEntry = {
    shortcode: post.shortcode,
    canonicalUrl: post.canonicalUrl,
    postKind: post.postKind,
    username: post.username,
    caption: post.caption.slice(0, 1200),
    mediaCount: post.mediaCount,
    mediaKinds: post.media.map((m) => m.kind),
    filenames: post.media.map((m) => m.filename),
    extractedAt: post.extractedAt,
    timestamp: post.timestamp,
  };
  const next = [entry, ...current.filter((e) => e.shortcode !== post.shortcode)].slice(0, MAX_VAULT_ITEMS);
  saveVault(next);
  return next;
}

export function removeFromVault(current: VaultEntry[], shortcode: string): VaultEntry[] {
  const next = current.filter((e) => e.shortcode !== shortcode);
  saveVault(next);
  return next;
}

export function clearVault(): VaultEntry[] {
  try {
    localStorage.removeItem(VAULT_KEY);
  } catch {
    // ignore
  }
  return [];
}

export function loadTheme(): 'dark' | 'light' {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // ignore
  }
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)').matches) {
    return 'light';
  }
  return 'dark';
}

export function saveTheme(theme: 'dark' | 'light'): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // ignore
  }
}
