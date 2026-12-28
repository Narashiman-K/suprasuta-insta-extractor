import { describe, expect, it } from 'vitest';
import { parseLinkedInHtml } from '../api/_lib/linkedin';
import {
  extractMediaUrlsFromText,
  isAllowedMediaCdnUrl,
  normalizeLinkedInUrl,
  normalizeMediaUrl,
  normalizeXUrl,
} from '../api/_lib/urlSafety';
import { parseXSyndicationJson } from '../api/_lib/x';

describe('X (Twitter) & LinkedIn URL Normalization + SSRF Safety', () => {
  it('normalizes X/Twitter status links and strips tracking params', () => {
    const x1 = normalizeXUrl('https://x.com/openai/status/1899999999999999999?s=20&t=abc123');
    expect(x1.ok).toBe(true);
    expect(x1.data?.platform).toBe('x');
    expect(x1.data?.canonicalUrl).toBe('https://x.com/i/status/1899999999999999999');
    expect(x1.data?.strippedParams).toEqual(['s', 't']);

    const x2 = normalizeXUrl('https://mobile.twitter.com/karpathy/status/1888888888888888888');
    expect(x2.ok).toBe(true);
    expect(x2.data?.canonicalUrl).toBe('https://x.com/i/status/1888888888888888888');
  });

  it('normalizes LinkedIn post, feed URN, and lnkd.in links', () => {
    const li1 = normalizeLinkedInUrl('https://www.linkedin.com/posts/satyanadella_ai-agents-activity-7288888888888888888-AbCd?utm_source=share');
    expect(li1.ok).toBe(true);
    expect(li1.data?.platform).toBe('linkedin');
    expect(li1.data?.shortcode).toBe('7288888888888888888');

    const li2 = normalizeLinkedInUrl('https://www.linkedin.com/feed/update/urn:li:activity:7277777777777777777/?rcm=xyz');
    expect(li2.ok).toBe(true);
    expect(li2.data?.canonicalUrl).toBe('https://www.linkedin.com/feed/update/urn:li:activity:7277777777777777777/');

    const li3 = normalizeLinkedInUrl('https://lnkd.in/dXyZ1234');
    expect(li3.ok).toBe(true);
    expect(li3.data?.canonicalUrl).toBe('https://lnkd.in/dXyZ1234');

    const li4 = normalizeLinkedInUrl('https://lnkd.in/p/g_34dPtP?utm_source=share');
    expect(li4.ok).toBe(true);
    expect(li4.data?.platform).toBe('linkedin');
    expect(li4.data?.canonicalUrl).toBe('https://lnkd.in/p/g_34dPtP');
    expect(li4.data?.shortcode).toBe('g_34dPtP');
    expect(li4.data?.strippedParams).toEqual(['utm_source']);
  });

  it('rejects spoofed X/LinkedIn URLs and validates CDN allowlist', () => {
    expect(normalizeMediaUrl('https://x.com.evil.com/user/status/1234567').ok).toBe(false);
    expect(normalizeMediaUrl('https://linkedin.com.evil.com/posts/abc12345').ok).toBe(false);
    expect(isAllowedMediaCdnUrl('https://pbs.twimg.com/media/abc.jpg')).toBe(true);
    expect(isAllowedMediaCdnUrl('https://video.twimg.com/ext_tw_video/1/pu/vid/1280x720/clip.mp4')).toBe(true);
    expect(isAllowedMediaCdnUrl('https://media.licdn.com/dms/image/v2/post.jpg')).toBe(true);
    expect(isAllowedMediaCdnUrl('https://dms.licdn.com/playlist/vid/clip.mp4')).toBe(true);
    expect(isAllowedMediaCdnUrl('https://pbs.twimg.com.evil.com/fake.jpg')).toBe(false);
  });

  it('deduplicates mixed 4-platform pastes (IG + FB + X + LinkedIn)', () => {
    const pasted = [
      'https://www.instagram.com/p/DhNz0RCjU_K/',
      'https://www.facebook.com/watch/?v=123456789012',
      'https://x.com/openai/status/1899999999999999999?s=20',
      'https://twitter.com/openai/status/1899999999999999999/',
      'https://www.linkedin.com/feed/update/urn:li:activity:7288888888888888888/',
    ].join('\n');
    const res = extractMediaUrlsFromText(pasted);
    expect(res.unique).toHaveLength(4);
    expect(res.duplicatesRemoved).toBe(1);
  });
});

describe('X Syndication & LinkedIn HTML Parsers', () => {
  it('picks highest-bitrate MP4 from X syndication payload and rejects non-CDN URLs', () => {
    const parsed = parseXSyndicationJson(
      {
        text: 'Building Autonomous AI Agents in TypeScript #ai',
        user: { screen_name: 'ai_builder' },
        created_at: '2026-12-26T10:00:00Z',
        mediaDetails: [
          {
            type: 'video',
            media_url_https: 'https://pbs.twimg.com/ext_tw_video_thumb/1/img.jpg',
            video_info: {
              variants: [
                { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/clip.m3u8' },
                { content_type: 'video/mp4', bitrate: 832000, url: 'https://video.twimg.com/low.mp4' },
                { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.twimg.com/hd.mp4' },
                { content_type: 'video/mp4', bitrate: 9999999, url: 'https://evil.example.com/bad.mp4' },
              ],
            },
          },
          {
            type: 'photo',
            media_url_https: 'https://pbs.twimg.com/media/slide2.png',
          },
        ],
      },
      '1899999999999999999',
      'https://x.com/i/status/1899999999999999999',
      'smart_title',
    );
    expect(parsed).not.toBeNull();
    expect(parsed?.media).toHaveLength(2);
    expect(parsed?.media[0]?.url).toBe('https://video.twimg.com/hd.mp4');
    expect(parsed?.media[0]?.filename).toBe('Building_Autonomous_AI_Agents_in_TypeScript_01.mp4');
    expect(parsed?.media[1]?.url).toContain('name=large');
  });

  it('parses LinkedIn public post metadata and ignores generic logo placeholders', () => {
    const html = `
      <html><head>
        <meta property="og:title" content="Ada Lovelace on LinkedIn: Prompt Engineering Cheat Sheet" />
        <meta property="og:description" content="Complete Prompt Engineering Cheat Sheet for 2026" />
        <meta property="og:image" content="https://media.licdn.com/dms/image/v2/cheatsheet.jpg" />
      </head></html>
    `;
    const parsed = parseLinkedInHtml(html, '7288888888888888888', 'post', 'https://www.linkedin.com/feed/update/urn:li:activity:7288888888888888888/', 'smart_title');
    expect(parsed).not.toBeNull();
    expect(parsed?.username).toBe('Ada_Lovelace');
    expect(parsed?.media[0]?.filename).toBe('Complete_Prompt_Engineering_Cheat_Sheet_for_2026_01.jpg');

    const placeholder = `<meta property="og:image" content="https://static.licdn.com/aero-v1/linkedin-bug.png" />`;
    expect(parseLinkedInHtml(placeholder, '12345', 'post', 'https://www.linkedin.com/posts/test')).toBeNull();

    const pipeFormat = `
      <meta property="og:title" content="What is the heaviest thing a leader can carry? | Leadership First | 36 comments" />
      <meta property="og:description" content="What is the heaviest thing a leader can carry? The illusion of control. | 36 comments on LinkedIn" />
      <meta property="og:image" content="https://media.licdn.com/dms/image/v2/feedshare-image-high-res/post.jpg" />
    `;
    const parsedPipe = parseLinkedInHtml(pipeFormat, '7543017417749323776', 'share', 'https://lnkd.in/p/g_34dPtP', 'smart_title');
    expect(parsedPipe).not.toBeNull();
    expect(parsedPipe?.username).toBe('Leadership_First');
    expect(parsedPipe?.caption).not.toContain('36 comments on LinkedIn');
    expect(parsedPipe?.media[0]?.filename).toBe('What_is_the_heaviest_thing_a_leader_can_carry_01.jpg');
  });
});
