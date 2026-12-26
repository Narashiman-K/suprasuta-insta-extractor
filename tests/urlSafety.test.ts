import { describe, expect, it } from 'vitest';
import {
  extractInstagramUrlsFromText,
  isAllowedInstagramCdnUrl,
  isBlockedIpOrHost,
  normalizeInstagramUrl,
} from '../api/_lib/urlSafety';

describe('URL Normalization (User Sample Links)', () => {
  const sampleLinks = [
    {
      raw: 'https://www.instagram.com/p/DhNz0RCjU_K/?utm_source=ig_web_copy_link&dmpr=MzRlODBiNWFlZA==&avpt=MzRlODBiNWFlZA==',
      kind: 'p',
      code: 'DhNz0RCjU_K',
    },
    {
      raw: 'https://www.instagram.com/reel/DhVBmrnII_h/?utm_source=ig_web_copy_link&evlk=MzRlODBiNWFlZA==&avpt=MzRlODBiNWFlZA==',
      kind: 'reel',
      code: 'DhVBmrnII_h',
    },
    {
      raw: 'https://www.instagram.com/p/DhI8ZjzDGvz/?utm_source=ig_web_copy_link&bqrl=MzRlODBiNWFlZA==&avpt=MzRlODBiNWFlZA==',
      kind: 'p',
      code: 'DhI8ZjzDGvz',
    },
    {
      raw: 'https://www.instagram.com/reel/DgvZPFmT4V6/?utm_source=ig_web_copy_link&fqnt=MzRlODBiNWFlZA==&avpt=MzRlODBiNWFlZA==',
      kind: 'reel',
      code: 'DgvZPFmT4V6',
    },
  ];

  for (const sample of sampleLinks) {
    it(`normalizes and strips tracking params for ${sample.code}`, () => {
      const res = normalizeInstagramUrl(sample.raw);
      expect(res.ok).toBe(true);
      expect(res.data?.shortcode).toBe(sample.code);
      expect(res.data?.kind).toBe(sample.kind);
      expect(res.data?.canonicalUrl).toBe(`https://www.instagram.com/${sample.kind}/${sample.code}/`);
      expect(res.data?.strippedParams.length).toBeGreaterThanOrEqual(3);
      expect(res.data?.canonicalUrl).not.toContain('utm_source');
      expect(res.data?.canonicalUrl).not.toContain('avpt');
    });
  }

  it('deduplicates same shortcode pasted with different tracking parameters', () => {
    const pasted = [
      'https://www.instagram.com/p/DhNz0RCjU_K/?utm_source=ig_web_copy_link&dmpr=aaa',
      'https://www.instagram.com/p/DhNz0RCjU_K/?utm_source=ig_web_copy_link&dmpr=bbb',
      'https://instagram.com/p/DhNz0RCjU_K/',
      'https://www.instagram.com/reel/DhVBmrnII_h/?evlk=ccc',
    ].join('\n');

    const res = extractInstagramUrlsFromText(pasted);
    expect(res.unique).toHaveLength(2);
    expect(res.duplicatesRemoved).toBe(2);
    expect(res.rejected).toHaveLength(0);
  });
});

describe('SSRF & Malicious URL Defenses', () => {
  const blockedHosts = [
    'localhost',
    'sub.localhost',
    '127.0.0.1',
    '127.12.34.56',
    '0.0.0.0',
    '10.0.0.5',
    '172.16.0.1',
    '172.31.255.254',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '2130706433', // decimal 127.0.0.1
    '0x7f000001', // hex 127.0.0.1
    '0177.0.0.1', // octal 127.0.0.1
    '::1',
    '[::1]',
    '::ffff:127.0.0.1',
    'fe80::1',
    'fc00::1',
    'metadata.google.internal',
    'printer.local',
  ];

  for (const host of blockedHosts) {
    it(`blocks private/metadata/obfuscated host: ${host}`, () => {
      expect(isBlockedIpOrHost(host)).toBe(true);
    });
  }

  const maliciousUrls = [
    'http://127.0.0.1:8080/p/DhNz0RCjU_K/',
    'http://169.254.169.254/latest/meta-data/',
    'https://instagram.com.evil.com/p/DhNz0RCjU_K/',
    'https://evil-instagram.com/p/DhNz0RCjU_K/',
    'https://user:pass@www.instagram.com/p/DhNz0RCjU_K/',
    'https://www.instagram.com:8443/p/DhNz0RCjU_K/',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'data:text/html,<script>alert(1)</script>',
    'https://www.instagram.com/p/../../etc/passwd',
    'https://www.instagram.com/accounts/login/',
  ];

  for (const url of maliciousUrls) {
    it(`rejects malicious/unsupported URL: ${url}`, () => {
      expect(normalizeInstagramUrl(url).ok).toBe(false);
    });
  }

  it('strictly validates Instagram/Meta CDN URLs only', () => {
    expect(isAllowedInstagramCdnUrl('https://scontent-bom2-1.cdninstagram.com/v/t51.2885-15/note.jpg')).toBe(true);
    expect(isAllowedInstagramCdnUrl('https://video.xx.fbcdn.net/v/t50.2886-16/reel.mp4')).toBe(true);
    expect(isAllowedInstagramCdnUrl('http://scontent.cdninstagram.com/insecure.jpg')).toBe(false);
    expect(isAllowedInstagramCdnUrl('https://cdninstagram.com.evil.net/x.jpg')).toBe(false);
    expect(isAllowedInstagramCdnUrl('https://169.254.169.254/latest/meta-data/')).toBe(false);
    expect(isAllowedInstagramCdnUrl('https://user:pass@scontent.cdninstagram.com/x.jpg')).toBe(false);
  });
});
