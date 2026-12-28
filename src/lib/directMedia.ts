// Client-side Direct Media Link validator & saver (NEVER routes arbitrary URLs through Vercel server!)
// Prevents SSRF / Open-Proxy abuse while still letting users download direct HTTPS .mp4/.mp3/.jpg/.png/.webp files.

const DIRECT_MEDIA_EXT = new Set(['mp4', 'webm', 'mp3', 'wav', 'm4a', 'ogg', 'jpg', 'jpeg', 'png', 'webp', 'avif', 'gif']);
const WIN_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export interface ParsedDirectMedia {
  url: string;
  filename: string;
  ext: string;
  kind: 'video' | 'audio' | 'image';
}

function isBlockedLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (/^(0x[0-9a-f]+|\d+)$/i.test(h)) return true;
  const parts = h.split('.');
  if (parts.length === 4 && parts.every((p) => /^\d+$/.test(p))) {
    const [a = -1, b = -1] = parts.map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  if (h === '::1' || h === '::' || h.startsWith('fe80') || h.startsWith('fc') || h.startsWith('fd')) return true;
  return false;
}

export function parseDirectMediaUrl(raw: string): { ok: boolean; data?: ParsedDirectMedia; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: 'Paste a direct HTTPS media file URL.' };
  if (trimmed.length > 2048) return { ok: false, error: 'URL is too long.' };

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid URL format.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only HTTPS direct media URLs are allowed.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'URLs with embedded credentials are blocked.' };
  }
  if (parsed.port && parsed.port !== '443') {
    return { ok: false, error: 'Custom ports are blocked.' };
  }
  if (isBlockedLocalHost(parsed.hostname)) {
    return { ok: false, error: 'Local/private hosts are blocked.' };
  }

  const lastSegment = parsed.pathname.split('/').pop() ?? '';
  const dot = lastSegment.lastIndexOf('.');
  if (dot <= 0) {
    return { ok: false, error: 'URL must end in a supported file extension (.mp4, .webm, .gif, .mp3, .wav, .m4a, .ogg, .jpg, .png, .webp, .avif).' };
  }

  const rawExt = lastSegment.slice(dot + 1).toLowerCase();
  if (!DIRECT_MEDIA_EXT.has(rawExt)) {
    return { ok: false, error: `Unsupported extension ".${rawExt}". Allowed: mp4, webm, gif, mp3, wav, m4a, ogg, jpg, png, webp, avif.` };
  }

  let stem = decodeURIComponent(lastSegment.slice(0, dot))
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (!stem || WIN_RESERVED.test(stem)) stem = 'media-file';

  const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
  const kind: ParsedDirectMedia['kind'] =
    ext === 'mp4' || ext === 'webm' ? 'video' : ext === 'mp3' || ext === 'wav' || ext === 'm4a' || ext === 'ogg' ? 'audio' : 'image';

  return {
    ok: true,
    data: {
      url: parsed.toString(),
      filename: `${stem}.${ext}`,
      ext,
      kind,
    },
  };
}
