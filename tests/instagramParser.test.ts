import { describe, expect, it } from 'vitest';
import { parseEmbedHtml, parseOgMetadataHtml } from '../api/_lib/instagram';

describe('Instagram Parser (Single, Carousel, Video & XSS Safety)', () => {
  it('parses a mixed multi-item carousel from embed contextJSON', () => {
    const contextObj = {
      context: {
        media: {
          shortcode_media: {
            owner: { username: 'ai_digest' },
            taken_at_timestamp: 1735200000,
            edge_media_to_caption: {
              edges: [{ node: { text: 'Top 5 AI tools <script>alert(1)</script>' } }],
            },
            edge_sidecar_to_children: {
              edges: [
                {
                  node: {
                    is_video: false,
                    display_url: 'https://scontent.cdninstagram.com/v/slide1.jpg',
                    dimensions: { width: 1080, height: 1350 },
                  },
                },
                {
                  node: {
                    is_video: true,
                    video_url: 'https://video.fbcdn.net/v/slide2.mp4',
                    display_url: 'https://scontent.cdninstagram.com/v/slide2_thumb.jpg',
                    dimensions: { width: 1080, height: 1350 },
                  },
                },
                {
                  // Spoofed non-CDN URL must be dropped!
                  node: {
                    is_video: false,
                    display_url: 'https://evil.example.com/ssrf.jpg',
                  },
                },
              ],
            },
          },
        },
      },
    };
    const escapedContext = JSON.stringify(JSON.stringify(contextObj));
    const fakeHtml = `<html><script>window.__additionalData = {"contextJSON":${escapedContext}};</script></html>`;

    const parsed = parseEmbedHtml(fakeHtml, 'DhNz0RCjU_K', 'p');
    expect(parsed).not.toBeNull();
    expect(parsed?.username).toBe('ai_digest');
    expect(parsed?.media).toHaveLength(2); // spoofed evil URL rejected!
    expect(parsed?.media[0]?.kind).toBe('image');
    expect(parsed?.media[0]?.filename).toBe('ai_digest_DhNz0RCjU_K_01.jpg');
    expect(parsed?.media[1]?.kind).toBe('video');
    expect(parsed?.media[1]?.filename).toBe('ai_digest_DhNz0RCjU_K_02.mp4');
  });

  it('parses OpenGraph metadata fallback for a reel video', () => {
    const html = `
      <html><head>
        <meta property="og:title" content="AI Tutor (@ai_tutor) on Instagram" />
        <meta property="og:description" content="Quick neural net explainer" />
        <meta property="og:image" content="https://scontent.cdninstagram.com/v/thumb.jpg" />
        <meta property="og:video" content="https://video.cdninstagram.com/v/reel.mp4" />
      </head></html>
    `;
    const parsed = parseOgMetadataHtml(html, 'DhVBmrnII_h', 'reel');
    expect(parsed).not.toBeNull();
    expect(parsed?.username).toBe('ai_tutor');
    expect(parsed?.media).toHaveLength(1);
    expect(parsed?.media[0]?.kind).toBe('video');
    expect(parsed?.media[0]?.thumbnailUrl).toContain('cdninstagram.com');
  });

  it('rejects static.cdninstagram.com app assets from media results', () => {
    const html = `
      <html><head>
        <meta property="og:image" content="https://static.cdninstagram.com/rsrc.php/v3/fake.png" />
      </head></html>
    `;
    expect(parseOgMetadataHtml(html, 'DhI8ZjzDGvz', 'p')).toBeNull();
  });

  it('returns null when upstream HTML contains no valid media', () => {
    expect(parseEmbedHtml('<html><body>Login required</body></html>', 'DhI8ZjzDGvz', 'p')).toBeNull();
    expect(parseOgMetadataHtml('<html><head></head></html>', 'DhI8ZjzDGvz', 'p')).toBeNull();
  });
});
