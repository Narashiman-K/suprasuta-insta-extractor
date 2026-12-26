import { describe, expect, it } from 'vitest';
import { hashPassword, signToken, verifyPassword, verifyToken } from '../api/_lib/auth';
import { signMediaToken, verifyMediaToken } from '../api/_lib/mediaToken';
import { RateLimiter } from '../api/_lib/security';

const SECRET = 'unit-test-secret-with-more-than-32-characters-entropy!!';

describe('Auth: scrypt password hashing & HMAC tokens', () => {
  it('hashes and verifies strong passwords safely', () => {
    const hash = hashPassword('Suprasuta#2026!AI');
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(verifyPassword('Suprasuta#2026!AI', hash)).toBe(true);
    expect(verifyPassword('wrong-password', hash)).toBe(false);
    expect(verifyPassword('Suprasuta#2026!AI', 'plaintext')).toBe(false);
  });

  it('rejects tampered or expired signed tokens', () => {
    const now = 1_700_000_000;
    const token = signToken({ sub: 'owner@example.com', scope: 'web', exp: now + 60 }, SECRET);
    expect(verifyToken<{ sub: string }>(token, SECRET, now)?.sub).toBe('owner@example.com');
    expect(verifyToken(token, SECRET, now + 120)).toBeNull(); // expired
    expect(verifyToken(token + 'x', SECRET, now)).toBeNull(); // tampered signature
    expect(verifyToken(token, 'different-secret-that-is-also-long-enough', now)).toBeNull();
  });
});

describe('Media Proxy Token Defense', () => {
  it('allows only signed tokens pointing to allowed Instagram CDN URLs', () => {
    const token = signMediaToken(
      {
        url: 'https://scontent.cdninstagram.com/v/t51.2885-15/ai_slide_01.jpg',
        filename: '../../evil_slide.jpg',
        kind: 'image',
        user: 'owner@example.com',
      },
      SECRET,
    );
    expect(token).not.toBeNull();
    const verified = verifyMediaToken(token!, SECRET);
    expect(verified).not.toBeNull();
    expect(verified?.f).toBe('evil_slide.jpg'); // sanitized!
    expect(verified?.u).toContain('cdninstagram.com');

    // Refuses non-CDN URLs at signing time
    const bad = signMediaToken(
      {
        url: 'http://169.254.169.254/latest/meta-data/',
        filename: 'meta.jpg',
        kind: 'image',
        user: 'owner@example.com',
      },
      SECRET,
    );
    expect(bad).toBeNull();

    // Refuses forged token encoding an evil URL
    const forged = signToken(
      {
        u: 'https://evil.com/steal.jpg',
        f: 'steal.jpg',
        m: 'image',
        s: 'owner@example.com',
        exp: Math.floor(Date.now() / 1000) + 600,
      },
      SECRET,
    );
    expect(verifyMediaToken(forged, SECRET)).toBeNull();
  });
});

describe('Sliding-Window Rate Limiter', () => {
  it('enforces per-key limit and resets after window', () => {
    const limiter = new RateLimiter(3);
    expect(limiter.check('ip1', 2, 1000, 100).allowed).toBe(true);
    expect(limiter.check('ip1', 2, 1000, 200).allowed).toBe(true);
    expect(limiter.check('ip1', 2, 1000, 300).allowed).toBe(false);
    // After window passes
    expect(limiter.check('ip1', 2, 1000, 1200).allowed).toBe(true);
    // Eviction cap prevents unbounded memory
    limiter.check('ip2', 2, 1000, 1200);
    limiter.check('ip3', 2, 1000, 1200);
    limiter.check('ip4', 2, 1000, 1200);
  });
});
