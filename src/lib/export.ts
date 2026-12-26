// Client-side ZIP bundling (Zip-Slip safe), CSV export (formula-injection safe), JSON metadata & direct download

import JSZip from 'jszip';
import type { ExtractedPost, VaultEntry } from './types';

const ALLOWED_MEDIA_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'mp4']);
const ALLOWED_DOWNLOAD_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'mp4', 'zip', 'json', 'csv']);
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

/**
 * Converts a caption into a readable, filesystem-safe filename slug.
 */
export function slugifyCaptionTitle(caption: string | undefined | null, maxLen = 48): string {
  if (!caption || typeof caption !== 'string') return '';
  let text = caption
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/^[\d,.\s]+likes?,\s*[\d,.\s]+comments?\s*-\s*[^:]{1,80}:\s*/i, '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[#@][a-zA-Z0-9._-]+/g, ' ')
    .replace(/^["'\u201c\u201d\u2018\u2019]+|["'\u201c\u201d\u2018\u2019]+$/g, '');

  const lines = text
    .split(/[\r\n|]+/)
    .map((l) => l.trim())
    .filter((l) => /[a-zA-Z0-9]{2,}/.test(l));
  text = lines[0] ?? text;

  const words = text
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0 && /[a-zA-Z0-9]/.test(w));

  let slug = '';
  for (const word of words) {
    const candidate = slug ? `${slug}-${word}` : word;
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

export function buildSmartZipName(posts: ExtractedPost[]): string {
  const datePart = new Date().toISOString().slice(0, 10);
  if (posts.length === 1 && posts[0]) {
    const p = posts[0];
    const title = slugifyCaptionTitle(p.caption, 44);
    const stem = title ? `${title}_${p.shortcode}` : `${p.username}_${p.shortcode}`;
    return safeDownloadFileName(`${stem}.zip`, 'zip');
  }
  const firstTitle = slugifyCaptionTitle(posts[0]?.caption, 30);
  const stem = firstTitle
    ? `suprasuta_${posts.length}-posts_${firstTitle}_${datePart}`
    : `suprasuta_${posts.length}-posts_${datePart}`;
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

export async function downloadPostsAsZip(
  posts: ExtractedPost[],
  options: {
    zipName?: string;
    includeJson?: boolean;
    includeCsv?: boolean;
    onProgress?: (done: number, total: number) => void;
  } = {},
): Promise<{ filesAdded: number; failed: number }> {
  const zip = new JSZip();
  const allItems = posts.flatMap((post) => post.media.map((item) => ({ post, item })));
  let done = 0;
  let failed = 0;
  const usedNames = new Set<string>();

  for (const { item } of allItems) {
    try {
      const res = await fetch(item.downloadUrl, { credentials: 'include' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();

      let entryName = safeFileName(item.filename);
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
    const cleanMeta = posts.map((p) => ({
      shortcode: p.shortcode,
      username: p.username,
      postKind: p.postKind,
      canonicalUrl: p.canonicalUrl,
      caption: p.caption,
      timestamp: p.timestamp,
      extractedAt: p.extractedAt,
      mediaCount: p.mediaCount,
      files: p.media.map((m) => ({ index: m.index, kind: m.kind, filename: safeFileName(m.filename) })),
    }));
    zip.file('metadata.json', JSON.stringify(cleanMeta, null, 2));
  }

  if (options.includeCsv) {
    zip.file('metadata.csv', buildMetadataCsv(posts));
  }

  const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/zip', compression: 'STORE' });
  const rawZipName = options.zipName ?? buildSmartZipName(posts);
  const finalName = safeDownloadFileName(rawZipName, 'zip').replace(/\.[a-z0-9]+$/i, '') + '.zip';
  triggerBlobDownload(blob, finalName, 'zip');

  return { filesAdded: usedNames.size, failed };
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
