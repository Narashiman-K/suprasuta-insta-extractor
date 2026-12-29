import { describe, expect, it } from 'vitest';
import { parseImportHash } from '../src/lib/extensionImport';

function encodePayload(obj: unknown): string {
  return '#import=' + Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}

describe('Extension -> Web App #import= Handoff Parser', () => {
  it('parses valid extension handoff payload safely', () => {
    const hash = encodePayload({
      v: 1,
      platform: 'instagram',
      canonicalUrl: 'https://www.instagram.com/reel/DhhvPZzsCEo/',
      shortcode: 'DhhvPZzsCEo',
      caption: 'AI Workflow Demo',
      items: [
        { kind: 'video', url: 'https://scontent.cdninstagram.com/v/hd.mp4?oh=123', ext: 'mp4' },
        { kind: 'image', url: 'https://scontent.cdninstagram.com/v/slide.jpg', ext: 'jpg' },
      ],
    });
    const parsed = parseImportHash(hash);
    expect(parsed).not.toBeNull();
    expect(parsed?.platform).toBe('instagram');
    expect(parsed?.shortcode).toBe('DhhvPZzsCEo');
    expect(parsed?.items).toHaveLength(2);
    expect(parsed?.items[0]?.kind).toBe('video');
    expect(parsed?.items[0]?.ext).toBe('mp4');
  });

  it('rejects malformed hashes, non-HTTPS items, and unsupported schema versions', () => {
    expect(parseImportHash('')).toBeNull();
    expect(parseImportHash('#other=abc')).toBeNull();
    expect(parseImportHash('#import=not_valid_json!!!')).toBeNull();
    expect(parseImportHash(encodePayload({ v: 2, items: [{ kind: 'video', url: 'https://a.com/x.mp4' }] }))).toBeNull();
    expect(
      parseImportHash(
        encodePayload({
          v: 1,
          items: [
            { kind: 'video', url: 'http://insecure.example.com/v.mp4' },
            { kind: 'image', url: 'javascript:alert(1)' },
            { kind: 'image', url: 'https://user:pass@cdn.example.com/a.jpg' },
          ],
        }),
      ),
    ).toBeNull();
  });

  it('rejects oversized hash payloads', () => {
    const huge = '#import=' + 'a'.repeat(40_000);
    expect(parseImportHash(huge)).toBeNull();
  });
});
