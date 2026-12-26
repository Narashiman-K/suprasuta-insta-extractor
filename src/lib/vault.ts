// Local browser vault for extracted AI notes/video metadata & cross-session duplicate tracking
// Mirrors to BOTH IndexedDB (primary persistent store) and localStorage (instant sync fallback).
// Never stores passwords, cookies, signed media tokens, or actual media file bytes.

import { syncHistoryToIndexedDb } from './storageDb';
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
  const trimmed = entries.slice(0, MAX_VAULT_ITEMS);
  try {
    localStorage.setItem(VAULT_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore quota errors gracefully
  }
  void syncHistoryToIndexedDb(trimmed);
}

export function addPostToVault(current: VaultEntry[], post: ExtractedPost, folderName?: string): VaultEntry[] {
  const u = post.canonicalUrl;
  const platform =
    post.platform ??
    (u.includes('facebook') || u.includes('fb.watch')
      ? 'facebook'
      : u.includes('x.com') || u.includes('twitter.com')
        ? 'x'
        : u.includes('linkedin.com') || u.includes('lnkd.in')
          ? 'linkedin'
          : u.includes('bsky.app')
            ? 'bluesky'
            : u.includes('reddit.com') || u.includes('redd.it')
              ? 'reddit'
              : u.includes('pinterest.com') || u.includes('pin.it')
                ? 'pinterest'
                : u.includes('threads.net') || u.includes('threads.com')
                  ? 'threads'
                  : u.includes('youtube.com') || u.includes('youtu.be')
                    ? 'youtube'
                    : 'instagram');
  const entry: VaultEntry = {
    shortcode: post.shortcode,
    platform,
    canonicalUrl: post.canonicalUrl,
    postKind: post.postKind,
    username: post.username,
    caption: post.caption.slice(0, 1200),
    mediaCount: post.mediaCount,
    mediaKinds: post.media.map((m) => m.kind),
    filenames: post.media.map((m) => m.filename),
    folderName,
    extractedAt: post.extractedAt,
    timestamp: post.timestamp,
  };
  const next = [entry, ...current.filter((e) => !(e.shortcode === post.shortcode && (e.platform ?? 'instagram') === platform))].slice(
    0,
    MAX_VAULT_ITEMS,
  );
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
  void syncHistoryToIndexedDb([]);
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
