import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const rootDir = path.resolve(__dirname, '..');

describe('Browser Extension & Static Security Policy Audit', () => {
  it('uses Manifest V3 with least-privilege permissions and strict CSP', () => {
    const manifestRaw = fs.readFileSync(path.join(rootDir, 'extension', 'manifest.json'), 'utf8');
    const manifest = JSON.parse(manifestRaw) as {
      manifest_version: number;
      permissions: string[];
      host_permissions: string[];
      content_security_policy: { extension_pages: string };
    };

    expect(manifest.manifest_version).toBe(3);
    expect(manifest.host_permissions).not.toContain('<all_urls>');
    const allowedDomains = [
      'instagram.com',
      'facebook.com',
      'x.com',
      'twitter.com',
      'linkedin.com',
      'bsky.app',
      'reddit.com',
      'pinterest.com',
      'threads.net',
      'threads.com',
    ];
    expect(manifest.host_permissions.every((h) => allowedDomains.some((d) => h.includes(d)))).toBe(true);
    expect(manifest.content_security_policy.extension_pages).toContain("script-src 'self'");
    expect(manifest.content_security_policy.extension_pages).toContain("style-src 'self'");
    expect(manifest.content_security_policy.extension_pages).toContain("object-src 'none'");
  });

  it('contains no unsafe eval or innerHTML sinks in extension JS or frontend src', () => {
    const popupJs = fs.readFileSync(path.join(rootDir, 'extension', 'popup.js'), 'utf8');
    expect(popupJs).not.toMatch(/\beval\s*\(/);
    expect(popupJs).not.toMatch(/new\s+Function\s*\(/);
    expect(popupJs).not.toMatch(/\.innerHTML\s*=/);
    expect(popupJs).not.toMatch(/document\.write\s*\(/);

    const appTsx = fs.readFileSync(path.join(rootDir, 'src', 'App.tsx'), 'utf8');
    expect(appTsx).not.toContain('dangerouslySetInnerHTML');
  });

  it('locks down vercel.json with strict CSP, HSTS, X-Frame-Options, and nosniff', () => {
    const vercelRaw = fs.readFileSync(path.join(rootDir, 'vercel.json'), 'utf8');
    const vercel = JSON.parse(vercelRaw) as {
      headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
    };
    const globalHeaders = vercel.headers.find((h) => h.source === '/(.*)')?.headers ?? [];
    const byKey = new Map(globalHeaders.map((h) => [h.key, h.value]));

    expect(byKey.get('Content-Security-Policy')).toContain("script-src 'self'");
    expect(byKey.get('Content-Security-Policy')).toContain("style-src 'self'");
    expect(byKey.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
    expect(byKey.get('X-Frame-Options')).toBe('DENY');
    expect(byKey.get('X-Content-Type-Options')).toBe('nosniff');
    expect(byKey.get('Strict-Transport-Security')).toContain('max-age=');
  });
});
