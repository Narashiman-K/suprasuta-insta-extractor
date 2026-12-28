// Safe filename & CSV cell sanitization (Zip-Slip, path traversal, Windows reserved names, CSV injection)

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const ALLOWED_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif', 'mp4', 'webm']);

export type NamingTemplate =
  | 'smart_title'
  | 'smart_user_title'
  | 'smart_date_title'
  | 'user_code_index'
  | 'code_index'
  | 'date_user_code_index';

/**
 * Extracts a clean, human-readable filename stem from an Instagram caption.
 * Strips OG boilerplate ("1,234 likes, 5 comments - user on ...:"), URLs, hashtags,
 * @mentions, HTML tags, emojis, and unsafe characters, truncating at a word boundary.
 */
const CTA_LINE_RE =
  /\b(want\s+(?:this\s+|the\s+)?(?:pdf|notes?|guide|cheatsheet|cheat\s+sheet|template|link|prompt)|comment\b.{0,28}\b(below|pdf|link|guide|notes?|dm|free|ai|send|get|i\s+will)|dm\s+(?:me|us|for)|link\s+in\s+(?:bio|comments?)|follow\s+(?:me|us|for)|save\s+(?:this|for\s+later)|share\s+(?:this|with)|tag\s+a\s+friend|send\s+this\s+to|drop\s+(?:a|the)\b|type\s+["'\u201c]|tap\s+(?:the\s+)?link|swipe\s+(?:left|right|through)|read\s+(?:the\s+)?caption|check\s+(?:the\s+)?caption|like\s+and\s+(?:follow|share))\b/i;

export function slugifyCaptionTitle(caption: string | undefined | null, maxLen = 48): string {
  if (!caption || typeof caption !== 'string') return '';

  const cleanedFull = caption
    .replace(/[\u0000-\u001f\u007f]/g, (ch) => (ch === '\n' || ch === '\r' ? '\n' : ' '))
    .replace(/^[\d,.\s]+likes?,\s*[\d,.\s]+comments?\s*-\s*[^:]{1,80}:\s*/i, '')
    // Strip "username on December 24, 2026: " Instagram og:description header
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

  if (words.length === 0) return '';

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
  if (!slug || slug.length < 3 || WINDOWS_RESERVED.test(slug)) return '';
  return slug;
}

export function sanitizeSegment(input: string | undefined | null, fallback: string, maxLen = 40): string {
  if (!input || typeof input !== 'string') return fallback;
  let cleaned = input
    // Strip null bytes and ASCII control characters
    .replace(/[\u0000-\u001f\u007f]/g, '')
    // Normalize path separators and traversal tokens
    .replace(/[\\/]+/g, '_')
    .replace(/\.\.+/g, '_')
    // Keep only filesystem-safe characters
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_.-]+|[_.-]+$/g, '');

  if (cleaned.length > maxLen) {
    cleaned = cleaned.slice(0, maxLen).replace(/[_.-]+$/g, '');
  }
  if (!cleaned || WINDOWS_RESERVED.test(cleaned)) {
    return fallback;
  }
  return cleaned;
}

export function safeExtension(extOrMime: string | undefined | null): string {
  if (!extOrMime || typeof extOrMime !== 'string') return 'jpg';
  const lower = extOrMime.toLowerCase().trim();
  const mimeMap: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/avif': 'avif',
    'image/gif': 'gif',
    'image/apng': 'png',
    'video/mp4': 'mp4',
    'video/webm': 'webm',
  };
  const mapped = mimeMap[lower.split(';')[0]?.trim() ?? ''];
  if (mapped) return mapped;
  const bare = lower.replace(/^\./, '').replace(/[^a-z0-9]/g, '');
  if (ALLOWED_EXTENSIONS.has(bare)) return bare === 'jpeg' ? 'jpg' : bare;
  return 'jpg';
}

export function buildMediaFilename(params: {
  username?: string;
  shortcode: string;
  caption?: string;
  index: number;
  total: number;
  ext: string;
  template?: NamingTemplate;
  dateIso?: string;
}): string {
  const user = sanitizeSegment(params.username, 'instagram', 32);
  const code = sanitizeSegment(params.shortcode, 'post', 32);
  const ext = safeExtension(params.ext);
  const padWidth = Math.max(2, String(Math.max(1, params.total)).length);
  const idx = String(Math.max(1, Math.floor(params.index))).padStart(padWidth, '0');
  const datePart = sanitizeSegment((params.dateIso ?? new Date().toISOString()).slice(0, 10), 'date', 10);
  const titleSlug = slugifyCaptionTitle(params.caption, 48);

  let stem: string;
  switch (params.template) {
    case 'smart_title':
      stem = titleSlug ? `${titleSlug}_${idx}` : `${user}_${code}_${idx}`;
      break;
    case 'smart_user_title':
      stem = titleSlug ? `${user}_${titleSlug}_${idx}` : `${user}_${code}_${idx}`;
      break;
    case 'smart_date_title':
      stem = titleSlug ? `${datePart}_${titleSlug}_${idx}` : `${datePart}_${user}_${code}_${idx}`;
      break;
    case 'code_index':
      stem = `${code}_${idx}`;
      break;
    case 'date_user_code_index':
      stem = `${datePart}_${user}_${code}_${idx}`;
      break;
    case 'user_code_index':
    default:
      stem = `${user}_${code}_${idx}`;
      break;
  }

  return `${stem}.${ext}`;
}

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) in exported CSV fields.
 * Any value starting with =, +, -, @, tab, or CR is prefixed with a single quote.
 */
export function sanitizeCsvCell(value: unknown): string {
  let str = value === null || value === undefined ? '' : String(value);
  // Strip null bytes
  str = str.replace(/\u0000/g, '');
  // Neutralize leading formula trigger characters (including after leading whitespace)
  if (/^[\s]*[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  const escaped = str.replace(/"/g, '""');
  return `"${escaped}"`;
}

/**
 * Verifies a relative path destined for a ZIP archive contains no traversal or absolute prefixes.
 */
export function sanitizeZipEntryName(rawName: string): string {
  const base = rawName.split(/[\\/]/).pop() ?? 'media.jpg';
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot + 1) : 'jpg';
  return `${sanitizeSegment(stem, 'media', 80)}.${safeExtension(ext)}`;
}
