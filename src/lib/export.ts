// Client-side ZIP bundling (Zip-Slip safe), CSV export (formula-injection safe), JSON metadata & direct download

import JSZip from 'jszip';
import { PERSONAL_USE_NOTICE } from './disclaimer';
import type { ExtractedPost, VaultEntry } from './types';

const ALLOWED_MEDIA_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif', 'mp4', 'webm']);
const ALLOWED_DOWNLOAD_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif', 'mp4', 'webm', 'zip', 'json', 'csv']);
const WIN_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function sanitizeWithAllowlist(raw: string, allowlist: Set<string>, fallbackExt: string): string {
  const base = raw.split(/[\\/]/).pop() ?? `media.${fallbackExt}`;
  const dot = base.lastIndexOf('.');
  const rawStem = dot > 0 ? base.slice(0, dot) : base;
  const rawExt = dot > 0 ? base.slice(dot + 1).toLowerCase() : fallbackExt;
  let stem = rawStem
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\.\.+/g, '_')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_.-]+|[_.-]+$/g, '')
    .slice(0, 80);
  if (!stem || WIN_RESERVED.test(stem)) stem = 'media';
  const ext = allowlist.has(rawExt) ? (rawExt === 'jpeg' ? 'jpg' : rawExt) : fallbackExt;
  return `${stem}.${ext}`;
}

export function safeFileName(raw: string): string {
  return sanitizeWithAllowlist(raw, ALLOWED_MEDIA_EXT, 'jpg');
}

export function safeDownloadFileName(raw: string, fallbackExt = 'zip'): string {
  return sanitizeWithAllowlist(raw, ALLOWED_DOWNLOAD_EXT, fallbackExt);
}

const CTA_LINE_RE =
  /\b(want\s+(?:this\s+|the\s+)?(?:pdf|notes?|guide|cheatsheet|cheat\s+sheet|template|link|prompt)|comment\b.{0,28}\b(below|pdf|link|guide|notes?|dm|free|ai|send|get|i\s+will)|dm\s+(?:me|us|for)|link\s+in\s+(?:bio|comments?)|follow\s+(?:me|us|for)|save\s+(?:this|for\s+later)|share\s+(?:this|with)|tag\s+a\s+friend|send\s+this\s+to|drop\s+(?:a|the)\b|type\s+["'\u201c]|tap\s+(?:the\s+)?link|swipe\s+(?:left|right|through)|read\s+(?:the\s+)?caption|check\s+(?:the\s+)?caption|like\s+and\s+(?:follow|share))\b/i;

/**
 * Converts a caption into a readable, filesystem-safe filename slug using underscores.
 * Skips engagement-bait CTA lines ("Want pdf? Comment 'pdf' below").
 */
export function slugifyCaptionTitle(caption: string | undefined | null, maxLen = 48): string {
  if (!caption || typeof caption !== 'string') return '';
  const cleanedFull = caption
    .replace(/[\u0000-\u001f\u007f]/g, (ch) => (ch === '\n' || ch === '\r' ? '\n' : ' '))
    .replace(/^[\d,.\s]+likes?,\s*[\d,.\s]+comments?\s*-\s*[^:]{1,80}:\s*/i, '')
    .replace(/^[a-zA-Z0-9._-]{1,40}\s+on\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+\d{4}:\s*/i, '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[#@][a-zA-Z0-9._-]+/g, ' ');

  const candidates = cleanedFull
    .split(/[\r\n|]+|(?<=[.?!])\s+/)
    .map((l) => l.replace(/^["'\u201c\u201d\u2018\u2019\s:;-]+|["'\u201c\u201d\u2018\u2019\s:;-]+$/g, '').trim())
    .filter((l) => /[a-zA-Z]{2,}/.test(l));

  const nonCta = candidates.filter((line) => !CTA_LINE_RE.test(line));
  const picked = nonCta[0] ?? candidates[0] ?? '';
  if (!picked) return '';

  const words = picked
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0 && /[a-zA-Z0-9]/.test(w));

  let slug = '';
  for (const word of words) {
    const candidate = slug ? `${slug}_${word}` : word;
    if (candidate.length > maxLen) {
      if (!slug) slug = word.slice(0, maxLen);
      break;
    }
    slug = candidate;
  }
  slug = slug.replace(/^[-_]+|[-_]+$/g, '');
  if (!slug || slug.length < 3 || WIN_RESERVED.test(slug)) return '';
  return slug;
}

export function buildSmartZipName(posts: ExtractedPost[], customTitle?: string): string {
  const datePart = new Date().toISOString().slice(0, 10);
  if (customTitle && customTitle.trim()) {
    const clean = slugifyCaptionTitle(customTitle, 64);
    if (clean) return safeDownloadFileName(`${clean}.zip`, 'zip');
  }
  if (posts.length === 1 && posts[0]) {
    const p = posts[0];
    const title = slugifyCaptionTitle(p.caption, 48);
    // Clean standalone title when found (e.g. Guardrails_in_Agentic_AI.zip)
    const stem = title || `${p.username}_${p.shortcode}`;
    return safeDownloadFileName(`${stem}.zip`, 'zip');
  }
  const firstTitle = slugifyCaptionTitle(posts[0]?.caption, 32);
  const stem = firstTitle
    ? `suprasuta_${posts.length}_posts_${firstTitle}_${datePart}`
    : `suprasuta_${posts.length}_posts_${datePart}`;
  return safeDownloadFileName(`${stem}.zip`, 'zip');
}

export function sanitizeCsvCell(value: unknown): string {
  let str = value === null || value === undefined ? '' : String(value);
  str = str.replace(/\u0000/g, '');
  if (/^[\s]*[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

export function triggerBlobDownload(blob: Blob, filename: string, fallbackExt = 'zip'): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeDownloadFileName(filename, fallbackExt);
  a.rel = 'noopener noreferrer';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function triggerUrlDownload(downloadUrl: string, filename: string): void {
  // Only allow same-origin relative /api/media URLs
  if (!downloadUrl.startsWith('/api/media?')) return;
  const a = document.createElement('a');
  a.href = downloadUrl;
  a.download = safeFileName(filename);
  a.rel = 'noopener noreferrer';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function buildMetadataCsv(posts: Array<ExtractedPost | VaultEntry>): string {
  const headers = ['shortcode', 'username', 'post_kind', 'media_count', 'canonical_url', 'caption', 'extracted_at', 'filenames'];
  const rows = posts.map((p) => {
    const mediaCount = 'mediaCount' in p ? p.mediaCount : 0;
    const filenames = 'filenames' in p ? p.filenames.join(' | ') : p.media.map((m) => m.filename).join(' | ');
    return [
      sanitizeCsvCell(p.shortcode),
      sanitizeCsvCell(p.username),
      sanitizeCsvCell(p.postKind),
      sanitizeCsvCell(mediaCount),
      sanitizeCsvCell(p.canonicalUrl),
      sanitizeCsvCell(p.caption),
      sanitizeCsvCell(p.extractedAt),
      sanitizeCsvCell(filenames),
    ].join(',');
  });
  return [headers.join(','), ...rows].join('\r\n');
}

// Global in-flight + short cooldown guard prevents accidental double-ZIP downloads
const recentZipDownloads = new Map<string, number>();
const inFlightZipKeys = new Set<string>();
const ZIP_COOLDOWN_MS = 3500;

export async function downloadPostsAsZip(
  posts: ExtractedPost[],
  options: {
    zipName?: string;
    customTitle?: string;
    includeJson?: boolean;
    includeCsv?: boolean;
    onProgress?: (done: number, total: number) => void;
    onWriteToFolder?: (blob: Blob, filename: string) => Promise<void>;
  } = {},
): Promise<{ filesAdded: number; failed: number; savedToFolder?: boolean; skippedDuplicate?: boolean }> {
  const dedupeKey = posts.map((p) => `${p.platform ?? 'ig'}:${p.shortcode}`).sort().join('|');
  const lastAt = recentZipDownloads.get(dedupeKey) ?? 0;
  if (inFlightZipKeys.has(dedupeKey) || Date.now() - lastAt < ZIP_COOLDOWN_MS) {
    return { filesAdded: 0, failed: 0, skippedDuplicate: true };
  }

  inFlightZipKeys.add(dedupeKey);
  try {
    const zip = new JSZip();
    const allItems = posts.flatMap((post) => post.media.map((item) => ({ post, item })));
    const customSlug = options.customTitle ? slugifyCaptionTitle(options.customTitle, 64) : '';
    let done = 0;
    let failed = 0;
    const usedNames = new Set<string>();

    for (const { post, item } of allItems) {
      try {
        const res = await fetch(item.downloadUrl, { credentials: 'include' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();

        let entryName = safeFileName(item.filename);
        if (customSlug && posts.length === 1) {
          const padWidth = Math.max(2, String(post.media.length).length);
          const idx = String(item.index).padStart(padWidth, '0');
          entryName = safeFileName(`${customSlug}_${idx}.${item.ext}`);
        }
        if (usedNames.has(entryName)) {
          const dot = entryName.lastIndexOf('.');
          entryName = `${entryName.slice(0, dot)}_${done + 1}${entryName.slice(dot)}`;
        }
        usedNames.add(entryName);
        zip.file(entryName, blob);
      } catch {
        failed += 1;
      } finally {
        done += 1;
        options.onProgress?.(done, allItems.length);
      }
    }

    if (options.includeJson) {
      const cleanMeta = {
        notice: PERSONAL_USE_NOTICE,
        license: 'Free for personal, non-commercial use only',
        posts: posts.map((p) => ({
          shortcode: p.shortcode,
          username: p.username,
          postKind: p.postKind,
          canonicalUrl: p.canonicalUrl,
          caption: p.caption,
          timestamp: p.timestamp,
          extractedAt: p.extractedAt,
          mediaCount: p.mediaCount,
          files: p.media.map((m) => ({ index: m.index, kind: m.kind, filename: safeFileName(m.filename) })),
        })),
      };
      zip.file('metadata.json', JSON.stringify(cleanMeta, null, 2));
    }

    if (options.includeCsv) {
      zip.file('metadata.csv', buildMetadataCsv(posts));
    }

    const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/zip', compression: 'STORE' });
    const rawZipName = options.zipName ?? buildSmartZipName(posts, options.customTitle);
    const finalName = safeDownloadFileName(rawZipName, 'zip').replace(/\.[a-z0-9]+$/i, '') + '.zip';

    let savedToFolder = false;
    if (options.onWriteToFolder) {
      try {
        await options.onWriteToFolder(blob, finalName);
        savedToFolder = true;
      } catch {
        savedToFolder = false;
      }
    }

    if (!savedToFolder) {
      triggerBlobDownload(blob, finalName, 'zip');
    }

    recentZipDownloads.set(dedupeKey, Date.now());
    return { filesAdded: usedNames.size, failed, savedToFolder };
  } finally {
    inFlightZipKeys.delete(dedupeKey);
  }
}

export function downloadTextFile(content: string, filename: string, mime: string): void {
  const safeBase = filename.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.\.+/g, '_');
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeBase;
  a.rel = 'noopener noreferrer';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
