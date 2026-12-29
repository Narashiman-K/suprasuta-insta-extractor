// Parses the #import=<base64url> handoff fragment sent by the Suprasūtā browser extension.
// Strictly validates structure & HTTPS protocol; server re-validates CDN allowlist before signing tokens.

import type { MediaPlatform } from './types';

export interface ExtensionImportItem {
  kind: 'image' | 'video';
  url: string;
  ext?: string;
}

export interface ExtensionImportPayload {
  v: 1;
  platform?: MediaPlatform;
  canonicalUrl?: string;
  shortcode?: string;
  caption?: string;
  username?: string;
  items: ExtensionImportItem[];
}

const MAX_HASH_LENGTH = 36_000;
const MAX_ITEMS = 30;
const VALID_PLATFORMS = new Set<MediaPlatform>([
  'instagram',
  'facebook',
  'x',
  'linkedin',
  'bluesky',
  'reddit',
  'pinterest',
  'threads',
  'youtube',
]);

function decodeBase64UrlUtf8(input: string): string | null {
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(input)) return null;
    const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return null;
  }
}

export function parseImportHash(hash: string): ExtensionImportPayload | null {
  if (typeof hash !== 'string' || !hash.startsWith('#import=')) return null;
  if (hash.length > MAX_HASH_LENGTH) return null;

  const encoded = hash.slice('#import='.length).trim();
  if (!encoded) return null;

  const jsonStr = decodeBase64UrlUtf8(encoded);
  if (!jsonStr) return null;

  let raw: unknown;
  try {
    raw = JSON.parse(jsonStr);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;

  const obj = raw as Record<string, unknown>;
  if (obj.v !== 1 || !Array.isArray(obj.items)) return null;

  const items: ExtensionImportItem[] = [];
  for (const entry of obj.items.slice(0, MAX_ITEMS)) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const kind = rec.kind === 'video' ? 'video' : rec.kind === 'image' ? 'image' : null;
    const url = typeof rec.url === 'string' ? rec.url.trim() : '';
    if (!kind || !url || url.length > 4096) continue;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) continue;
    } catch {
      continue;
    }
    const ext = typeof rec.ext === 'string' ? rec.ext.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 5) : undefined;
    items.push({ kind, url: parsedSafeString(url), ext: ext || undefined });
  }

  if (items.length === 0) return null;

  const platform =
    typeof obj.platform === 'string' && VALID_PLATFORMS.has(obj.platform as MediaPlatform)
      ? (obj.platform as MediaPlatform)
      : undefined;

  return {
    v: 1,
    platform,
    canonicalUrl: typeof obj.canonicalUrl === 'string' ? obj.canonicalUrl.slice(0, 512) : undefined,
    shortcode: typeof obj.shortcode === 'string' ? obj.shortcode.slice(0, 48) : undefined,
    username: typeof obj.username === 'string' ? obj.username.slice(0, 40) : undefined,
    caption: typeof obj.caption === 'string' ? obj.caption.slice(0, 2200) : undefined,
    items,
  };
}

function parsedSafeString(u: string): string {
  return new URL(u).toString();
}
