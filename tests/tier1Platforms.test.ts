import { describe, expect, it } from 'vitest';
import {
  parseBlueskyThreadJson,
  parsePinterestHtml,
  parseRedditJson,
  parseThreadsHtml,
} from '../api/_lib/tier1Platforms';
import {
  extractMediaUrlsFromText,
  isAllowedMediaCdnUrl,
  normalizeBlueskyUrl,
  normalizeMediaUrl,
  normalizePinterestUrl,
  normalizeRedditUrl,
  normalizeThreadsUrl,
} from '../api/_lib/urlSafety';

describe('Bluesky, Reddit, Pinterest & Threads Normalization + SSRF Safety', () => {
  it('normalizes valid links for all 4 platforms and strips tracking params', () => {
    const bs = normalizeBlueskyUrl('https://bsky.app/profile/karpathy.bsky.social/post/3lfdabc12345?ref=share');
    expect(bs.ok).toBe(true);
    expect(bs.data?.platform).toBe('bluesky');
    expect(bs.data?.owner).toBe('karpathy.bsky.social');
    expect(bs.data?.shortcode).toBe('3lfdabc12345');

    const rd = normalizeRedditUrl('https://old.reddit.com/r/MachineLearning/comments/1abcde2/new_paper/?utm_source=share');
    expect(rd.ok).toBe(true);
    expect(rd.data?.platform).toBe('reddit');
    expect(rd.data?.canonicalUrl).toBe('https://www.reddit.com/r/MachineLearning/comments/1abcde2/');

    const rdShort = normalizeRedditUrl('https://redd.it/1abcde2');
    expect(rdShort.ok).toBe(true);
    expect(rdShort.data?.shortcode).toBe('1abcde2');

    const pin = normalizePinterestUrl('https://in.pinterest.com/pin/ai-cheat-sheet--123456789012345/?utm_campaign=x');
    expect(pin.ok).toBe(true);
    expect(pin.data?.platform).toBe('pinterest');
    expect(pin.data?.canonicalUrl).toBe('https://www.pinterest.com/pin/123456789012345/');

    const th = normalizeThreadsUrl('https://www.threads.com/@zuck/post/DC9xyz12345?xmt=abc');
    expect(th.ok).toBe(true);
    expect(th.data?.platform).toBe('threads');
    expect(th.data?.canonicalUrl).toBe('https://www.threads.net/@zuck/post/DC9xyz12345');
  });

  it('rejects spoofed hosts and validates CDN allowlists', () => {
    expect(normalizeMediaUrl('https://bsky.app.evil.com/profile/a/post/3lfdabc12345').ok).toBe(false);
    expect(normalizeMediaUrl('https://reddit.com.evil.com/r/ai/comments/1abcde2/').ok).toBe(false);
    expect(normalizeMediaUrl('https://pinterest.com.evil.com/pin/12345678/').ok).toBe(false);
    expect(normalizeMediaUrl('https://threads.net.evil.com/@a/post/DC9xyz12345').ok).toBe(false);

    expect(isAllowedMediaCdnUrl('https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:abc/xyz@jpeg')).toBe(true);
    expect(isAllowedMediaCdnUrl('https://i.redd.it/ai_notes.png')).toBe(true);
    expect(isAllowedMediaCdnUrl('https://v.redd.it/abc/DASH_720.mp4')).toBe(true);
    expect(isAllowedMediaCdnUrl('https://i.pinimg.com/originals/ab/cd/ef.jpg')).toBe(true);
    expect(isAllowedMediaCdnUrl('https://v1.pinimg.com/videos/mc/720p/demo.mp4')).toBe(true);
    expect(isAllowedMediaCdnUrl('https://evil.com/i.redd.it.jpg')).toBe(false);
  });

  it('deduplicates a mixed paste containing all 8 platforms', () => {
    const pasted = [
      'https://www.instagram.com/p/DhNz0RCjU_K/',
      'https://www.facebook.com/watch/?v=123456789012',
      'https://x.com/openai/status/1899999999999999999',
      'https://www.linkedin.com/feed/update/urn:li:activity:7288888888888888888/',
      'https://bsky.app/profile/karpathy.bsky.social/post/3lfdabc12345',
      'https://www.reddit.com/r/LocalLLaMA/comments/1abcde2/guide/',
      'https://redd.it/1abcde2', // duplicate!
      'https://www.pinterest.com/pin/123456789012345/',
      'https://www.threads.net/@zuck/post/DC9xyz12345',
    ].join('\n');
    const res = extractMediaUrlsFromText(pasted);
    expect(res.unique).toHaveLength(8);
    expect(res.duplicatesRemoved).toBe(1);
  });
});

describe('Bluesky, Reddit, Pinterest & Threads Parsers', () => {
  it('parses Bluesky multi-image post JSON cleanly', () => {
    const parsed = parseBlueskyThreadJson(
      {
        thread: {
          post: {
            author: { handle: 'ai_notes.bsky.social' },
            record: { text: 'Visual Guide to RAG Systems', createdAt: '2026-12-26T11:00:00Z' },
            embed: {
              images: [
                { fullsize: 'https://cdn.bsky.app/img/feed_fullsize/1.jpg' },
                { fullsize: 'https://cdn.bsky.app/img/feed_fullsize/2.jpg' },
                { fullsize: 'https://evil.example.com/blocked.jpg' },
              ],
            },
          },
        },
      },
      '3lfdabc12345',
      'https://bsky.app/profile/ai_notes.bsky.social/post/3lfdabc12345',
      'smart_title',
    );
    expect(parsed?.media).toHaveLength(2);
    expect(parsed?.username).toBe('ai_notes');
    expect(parsed?.media[0]?.filename).toBe('Visual-Guide-to-RAG-Systems_01.jpg');
  });

  it('parses Reddit multi-image gallery JSON cleanly', () => {
    const payload = [
      {
        data: {
          children: [
            {
              data: {
                author: 'ml_dev',
                title: 'LLM Architecture Diagrams 2026',
                created_utc: 1735200000,
                gallery_data: { items: [{ media_id: 'm1' }, { media_id: 'm2' }] },
                media_metadata: {
                  m1: { m: 'image/png', s: { u: 'https://i.redd.it/diagram1.png' } },
                  m2: { m: 'image/jpg', s: { u: 'https://i.redd.it/diagram2.jpg' } },
                },
              },
            },
          ],
        },
      },
    ];
    const parsed = parseRedditJson(payload, '1abcde2', 'https://www.reddit.com/r/ai/comments/1abcde2/', 'smart_title');
    expect(parsed?.media).toHaveLength(2);
    expect(parsed?.media[0]?.filename).toBe('LLM-Architecture-Diagrams-2026_01.png');
    expect(parsed?.media[1]?.filename).toBe('LLM-Architecture-Diagrams-2026_02.jpg');
  });

  it('parses Pinterest video & Threads image HTML cleanly', () => {
    const pinHtml = `
      <meta property="og:title" content="Neural Networks Visual Explainer | Pinterest" />
      <meta property="og:image" content="https://i.pinimg.com/736x/thumb.jpg" />
      <script>var x = "https://v1.pinimg.com/videos/mc/720p/nn.mp4";</script>
    `;
    const pin = parsePinterestHtml(pinHtml, '123456789012345', 'https://www.pinterest.com/pin/123456789012345/', 'smart_title');
    expect(pin?.media[0]?.kind).toBe('video');
    expect(pin?.media[0]?.filename).toBe('Neural-Networks-Visual-Explainer_01.mp4');

    const thHtml = `
      <meta property="og:description" content="AI Coding Workflow Tips" />
      <meta property="og:image" content="https://scontent.cdninstagram.com/v/threads_img.jpg" />
    `;
    const th = parseThreadsHtml(thHtml, 'DC9xyz12345', 'https://www.threads.net/@zuck/post/DC9xyz12345', 'zuck', 'smart_title');
    expect(th?.media[0]?.kind).toBe('image');
    expect(th?.media[0]?.filename).toBe('AI-Coding-Workflow-Tips_01.jpg');
  });
});
