// Pure, shell-injection-proof yt-dlp command builder for strictly validated YouTube video IDs.

const YT_ID_RE = /^[A-Za-z0-9_-]{11}$/;

export interface YtDlpCommands {
  canonicalUrl: string;
  videoId: string;
  simple: string;
  videoBestMp4: string;
  audioMp3: string;
}

export function buildYtDlpCommands(videoId: string): YtDlpCommands | null {
  if (typeof videoId !== 'string' || !YT_ID_RE.test(videoId)) return null;
  const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
  return {
    canonicalUrl,
    videoId,
    simple: `yt-dlp --sleep-interval 10 "${canonicalUrl}"`,
    videoBestMp4: `yt-dlp --sleep-interval 10 -f "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b" --merge-output-format mp4 -o "%(title)s.%(ext)s" "${canonicalUrl}"`,
    audioMp3: `yt-dlp --sleep-interval 10 -x --audio-format mp3 --audio-quality 0 -o "%(title)s.%(ext)s" "${canonicalUrl}"`,
  };
}

export function buildYtDlpBatchCommands(videoIds: string[], mode: 'video' | 'audio' | 'simple' = 'video'): string {
  const validUrls = Array.from(new Set(videoIds.filter((id) => YT_ID_RE.test(id)))).map(
    (id) => `"https://www.youtube.com/watch?v=${id}"`,
  );
  if (validUrls.length === 0) return '';
  if (mode === 'audio') {
    return `yt-dlp --sleep-interval 10 -x --audio-format mp3 --audio-quality 0 -o "%(title)s.%(ext)s" ${validUrls.join(' ')}`;
  }
  if (mode === 'simple') {
    return `yt-dlp --sleep-interval 10 ${validUrls.join(' ')}`;
  }
  return `yt-dlp --sleep-interval 10 -f "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b" --merge-output-format mp4 -o "%(title)s.%(ext)s" ${validUrls.join(' ')}`;
}

// Safe yt-dlp command for strictly normalized canonical Instagram/Facebook/X/LinkedIn/etc. URLs
const SAFE_CANONICAL_RE =
  /^https:\/\/(?:www\.)?(?:instagram\.com|facebook\.com|fb\.watch|x\.com|twitter\.com|linkedin\.com|bsky\.app|reddit\.com|pinterest\.com|threads\.net)\/[A-Za-z0-9._@/?=&%-]{2,180}$/;

export function buildYtDlpForCanonicalUrl(canonicalUrl: string): string | null {
  if (!SAFE_CANONICAL_RE.test(canonicalUrl)) return null;
  if (/["'`$;|&<>\\]/.test(canonicalUrl)) return null;
  return `yt-dlp --sleep-interval 10 -o "%(title).50s.%(ext)s" "${canonicalUrl}"`;
}
