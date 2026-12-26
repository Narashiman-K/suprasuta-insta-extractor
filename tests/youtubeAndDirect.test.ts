import { describe, expect, it } from 'vitest';
import {
  extractMediaUrlsFromText,
  isAllowedMediaCdnUrl,
  normalizeMediaUrl,
  normalizeYouTubeUrl,
} from '../api/_lib/urlSafety';
import { parseYouTubeOEmbedJson } from '../api/_lib/youtube';
import { parseDirectMediaUrl } from '../src/lib/directMedia';
import { buildYtDlpBatchCommands, buildYtDlpCommands, buildYtDlpForCanonicalUrl } from '../src/lib/ytDlp';

describe('YouTube Metadata & Thumbnail Support', () => {
  it('normalizes watch, youtu.be, shorts, and embed URLs and strips tracking params', () => {
    const w = normalizeYouTubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=abc123&t=42');
    expect(w.ok).toBe(true);
    expect(w.data?.platform).toBe('youtube');
    expect(w.data?.canonicalUrl).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(w.data?.strippedParams).toContain('si');

    expect(normalizeYouTubeUrl('https://youtu.be/dQw4w9WgXcQ?si=xyz').data?.shortcode).toBe('dQw4w9WgXcQ');
    expect(normalizeYouTubeUrl('https://www.youtube.com/shorts/dQw4w9WgXcQ').data?.kind).toBe('reel');
    expect(normalizeYouTubeUrl('https://www.youtube.com/embed/dQw4w9WgXcQ').data?.shortcode).toBe('dQw4w9WgXcQ');
  });

  it('rejects spoofed YouTube URLs and validates ytimg CDN allowlist', () => {
    expect(normalizeMediaUrl('https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ').ok).toBe(false);
    expect(normalizeYouTubeUrl('https://www.youtube.com/watch?v=short').ok).toBe(false);
    expect(isAllowedMediaCdnUrl('https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg')).toBe(true);
    expect(isAllowedMediaCdnUrl('https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg')).toBe(true);
  });

  it('parses YouTube oEmbed payload into smart-named HD thumbnail and blocks spoofed thumbnail', () => {
    const parsed = parseYouTubeOEmbedJson(
      {
        title: 'Transformers Explained Visually in 15 Minutes',
        author_name: 'AI Academy',
        thumbnail_url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg',
      },
      'dQw4w9WgXcQ',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      'smart_title',
    );
    expect(parsed?.media[0]?.kind).toBe('image');
    expect(parsed?.media[0]?.filename).toBe('Transformers_Explained_Visually_in_15_Minutes_01.jpg');

    const spoofed = parseYouTubeOEmbedJson(
      {
        title: 'Test',
        thumbnail_url: 'https://evil.example.com/steal.jpg',
      },
      'dQw4w9WgXcQ',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    );
    expect(spoofed?.media[0]?.url).toContain('i.ytimg.com');
  });

  it('deduplicates mixed paste across all 9 platforms', () => {
    const text = [
      'https://www.instagram.com/p/DhNz0RCjU_K/',
      'https://www.facebook.com/watch/?v=123456789012',
      'https://x.com/openai/status/1899999999999999999',
      'https://www.linkedin.com/feed/update/urn:li:activity:7288888888888888888/',
      'https://bsky.app/profile/karpathy.bsky.social/post/3lfdabc12345',
      'https://www.reddit.com/r/LocalLLaMA/comments/1abcde2/guide/',
      'https://www.pinterest.com/pin/123456789012345/',
      'https://www.threads.net/@zuck/post/DC9xyz12345',
      'https://youtu.be/dQw4w9WgXcQ',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ', // duplicate!
    ].join('\n');
    const res = extractMediaUrlsFromText(text);
    expect(res.unique).toHaveLength(9);
    expect(res.duplicatesRemoved).toBe(1);
  });
});

describe('Client-Side Direct Media Link Validator', () => {
  it('accepts safe HTTPS video, audio, and image direct links', () => {
    expect(parseDirectMediaUrl('https://cdn.example.org/lectures/ai_basics.mp4').data?.kind).toBe('video');
    expect(parseDirectMediaUrl('https://cdn.example.org/podcasts/deep-learning.mp3').data?.kind).toBe('audio');
    expect(parseDirectMediaUrl('https://cdn.example.org/slides/chart_01.webp').data?.kind).toBe('image');
  });

  it('blocks HTTP, private IPs, credentials, custom ports, and dangerous extensions', () => {
    expect(parseDirectMediaUrl('http://example.com/video.mp4').ok).toBe(false);
    expect(parseDirectMediaUrl('https://127.0.0.1/video.mp4').ok).toBe(false);
    expect(parseDirectMediaUrl('https://169.254.169.254/latest.jpg').ok).toBe(false);
    expect(parseDirectMediaUrl('https://user:pass@example.com/video.mp4').ok).toBe(false);
    expect(parseDirectMediaUrl('https://example.com:8443/video.mp4').ok).toBe(false);
    expect(parseDirectMediaUrl('https://example.com/payload.exe').ok).toBe(false);
    expect(parseDirectMediaUrl('https://example.com/page.html').ok).toBe(false);
    expect(parseDirectMediaUrl('https://example.com/xss.svg').ok).toBe(false);
    expect(parseDirectMediaUrl('javascript:alert(1)').ok).toBe(false);
  });
});

describe('YouTube yt-dlp Command Builder (Shell-Injection Proof)', () => {
  it('builds exact simple, MP4 video, and MP3 audio commands with --sleep-interval 10', () => {
    const cmds = buildYtDlpCommands('dQw4w9WgXcQ');
    expect(cmds).not.toBeNull();
    expect(cmds?.simple).toBe('yt-dlp --sleep-interval 10 "https://www.youtube.com/watch?v=dQw4w9WgXcQ"');
    expect(cmds?.videoBestMp4).toContain('--merge-output-format mp4');
    expect(cmds?.audioMp3).toContain('-x --audio-format mp3');
  });

  it('rejects command-injection payloads and builds deduplicated batch commands', () => {
    expect(buildYtDlpCommands('abc"; rm -rf / #')).toBeNull();
    expect(buildYtDlpCommands('$(whoami)')).toBeNull();
    expect(buildYtDlpCommands('short')).toBeNull();
    const batch = buildYtDlpBatchCommands(['dQw4w9WgXcQ', 'dQw4w9WgXcQ', 'abc;evil'], 'simple');
    expect(batch).toBe('yt-dlp --sleep-interval 10 "https://www.youtube.com/watch?v=dQw4w9WgXcQ"');
  });

  it('builds safe yt-dlp fallback command for canonical Instagram/Facebook URLs and blocks injection', () => {
    expect(buildYtDlpForCanonicalUrl('https://www.instagram.com/reel/DhVmIZayUKb/')).toBe(
      'yt-dlp --sleep-interval 10 -o "%(title).50s.%(ext)s" "https://www.instagram.com/reel/DhVmIZayUKb/"',
    );
    expect(buildYtDlpForCanonicalUrl('https://www.instagram.com/reel/abc";rm -rf /')).toBeNull();
    expect(buildYtDlpForCanonicalUrl('https://evil.com/reel/abc/')).toBeNull();
  });
});
