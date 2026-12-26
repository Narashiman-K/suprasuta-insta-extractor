// Safe filename & CSV cell sanitization (Zip-Slip, path traversal, Windows reserved names, CSV injection)

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const ALLOWED_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'mp4']);

export type NamingTemplate = 'user_code_index' | 'code_index' | 'date_user_code_index';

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
    'video/mp4': 'mp4',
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

  let stem: string;
  switch (params.template) {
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
