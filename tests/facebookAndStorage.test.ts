import { describe, expect, it } from 'vitest';
import { SESSION_TTL_SECONDS } from '../api/_lib/auth';
import { parseFacebookHtml } from '../api/_lib/facebook';
import { extractMediaUrlsFromText, normalizeFacebookUrl, normalizeMediaUrl } from '../api/_lib/urlSafety';

describe('Facebook Video & Reel Normalization + SSRF Safety', () => {
  it('normalizes watch, reel, videos, share, and fb.watch URLs and strips tracking params', () => {
    const watch = normalizeFacebookUrl('https://www.facebook.com/watch/?v=123456789012&ref=sharing&mibextid=xyz');
    expect(watch.ok).toBe(true);
    expect(watch.data?.platform).toBe('facebook');
    expect(watch.data?.canonicalUrl).toBe('https://www.facebook.com/watch/?v=123456789012');
    expect(watch.data?.strippedParams).toContain('mibextid');

    const reel = normalizeFacebookUrl('https://m.facebook.com/reel/9876543210123/?s=single_unit');
    expect(reel.ok).toBe(true);
    expect(reel.data?.canonicalUrl).toBe('https://www.facebook.com/reel/9876543210123/');

    const video = normalizeFacebookUrl('https://www.facebook.com/ai.academy/videos/555666777888/?rdid=abc');
    expect(video.ok).toBe(true);
    expect(video.data?.canonicalUrl).toBe('https://www.facebook.com/watch/?v=555666777888');

    const share = normalizeFacebookUrl('https://www.facebook.com/share/r/1AbCdEfGhI/?mibextid=zzz');
    expect(share.ok).toBe(true);
    expect(share.data?.canonicalUrl).toBe('https://www.facebook.com/share/r/1AbCdEfGhI/');

    const short = normalizeFacebookUrl('https://fb.watch/abc123XYZ/?mibextid=111');
    expect(short.ok).toBe(true);
    expect(short.data?.canonicalUrl).toBe('https://fb.watch/abc123XYZ/');
  });

  it('rejects spoofed or malicious Facebook URLs', () => {
    expect(normalizeMediaUrl('https://facebook.com.evil.com/reel/123456789/').ok).toBe(false);
    expect(normalizeMediaUrl('https://user:pass@www.facebook.com/watch/?v=123456789').ok).toBe(false);
    expect(normalizeMediaUrl('https://www.facebook.com/watch/?v=not-a-number').ok).toBe(false);
    expect(normalizeMediaUrl('http://169.254.169.254/latest/meta-data/').ok).toBe(false);
  });

  it('deduplicates mixed Instagram + Facebook pastes cleanly', () => {
    const text = [
      'https://www.instagram.com/p/DhNz0RCjU_K/?utm_source=ig_web_copy_link',
      'https://instagram.com/p/DhNz0RCjU_K/',
      'https://www.facebook.com/watch/?v=123456789012&mibextid=abc',
      'https://www.facebook.com/somepage/videos/123456789012/',
    ].join('\n');
    const res = extractMediaUrlsFromText(text);
    expect(res.unique).toHaveLength(2);
    expect(res.duplicatesRemoved).toBe(2);
  });
});

describe('Facebook HTML Video Parser', () => {
  it('extracts HD native video URL, smart content filename, and blocks non-CDN URLs', () => {
    const html = `
      <html>
        <head>
          <meta property="og:title" content="How Transformers Work in 60 Seconds | Facebook" />
          <meta property="og:image" content="https://scontent.xx.fbcdn.net/v/thumb.jpg" />
        </head>
        <script>
          {"browser_native_hd_url":"https:\\/\\/video.xx.fbcdn.net\\/v\\/t42.1790-2\\/ai_hd.mp4"}
          {"playable_url":"https:\\/\\/evil.example.com\\/fake.mp4"}
        </script>
      </html>
    `;
    const parsed = parseFacebookHtml(html, '123456789012', 'watch', 'https://www.facebook.com/watch/?v=123456789012', 'smart_title');
    expect(parsed).not.toBeNull();
    expect(parsed?.media).toHaveLength(1);
    expect(parsed?.media[0]?.kind).toBe('video');
    expect(parsed?.media[0]?.url).toContain('fbcdn.net');
    expect(parsed?.media[0]?.filename).toBe('How_Transformers_Work_in_60_Seconds_01.mp4');
  });

  it('keeps static.cdninstagram.com rejected by CDN check inside Facebook parser', () => {
    const html = `<meta property="og:image" content="https://static.cdninstagram.com/rsrc.php/app.png" />`;
    expect(parseFacebookHtml(html, '123456', 'watch', 'https://www.facebook.com/watch/?v=123456')).toBeNull();
  });
});

describe('90-Day Session Policy', () => {
  it('sets persistent session TTL to 90 days', () => {
    expect(SESSION_TTL_SECONDS).toBe(60 * 60 * 24 * 90);
  });
});
