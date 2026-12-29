import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const popupJsPath = path.resolve(__dirname, '..', 'extension', 'popup.js');
const popupSource = fs.readFileSync(popupJsPath, 'utf8');

function extractPageGrabMediaFn(): () => Promise<{
  items: Array<{ kind: string; url: string; ext?: string; tag?: string }>;
  rawTitle: string;
  notice?: string;
  isIgVideoRoute?: boolean;
}> {
  const start = popupSource.indexOf('async function pageGrabMedia()');
  const end = popupSource.indexOf('\n// Executed inside the active IG, FB, X, or LinkedIn tab');
  if (start === -1 || end === -1) {
    throw new Error('Could not locate pageGrabMedia() in extension/popup.js');
  }
  const fnCode = popupSource.slice(start, end);
  return vm.runInNewContext(`(${fnCode})`, {
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    atob: (s: string) => Buffer.from(s, 'base64').toString('binary'),
  });
}

function runInMockIgTab(opts: {
  pathname: string;
  scripts?: string[];
  imgs?: Array<{ src: string; width: number; height: number; alt?: string }>;
  fetchImpl?: (url: string, init?: RequestInit) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;
  perfEntries?: Array<{ name: string }>;
}) {
  const scripts = (opts.scripts ?? []).map((textContent) => ({ textContent }));
  const imgs = (opts.imgs ?? []).map((img) => ({
    currentSrc: img.src,
    src: img.src,
    naturalWidth: img.width,
    naturalHeight: img.height,
    width: img.width,
    height: img.height,
    getAttribute: (name: string) => (name === 'alt' ? img.alt ?? '' : ''),
  }));

  const mockDoc = {
    title: 'Instagram',
    querySelector: () => null,
    querySelectorAll: (sel: string) => {
      if (sel === 'script[type="application/json"]') return scripts;
      if (sel === 'img') return imgs;
      return [];
    },
  };

  const sandbox = {
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    atob: (s: string) => Buffer.from(s, 'base64').toString('binary'),
    window: {
      location: {
        hostname: 'www.instagram.com',
        pathname: opts.pathname,
        href: `https://www.instagram.com${opts.pathname}`,
      },
    },
    document: mockDoc,
    performance: {
      getEntriesByType: (t: string) => (t === 'resource' ? opts.perfEntries ?? [] : []),
    },
    fetch: opts.fetchImpl ?? vi.fn(async () => ({ ok: false, json: async () => ({}) })),
  };

  const start = popupSource.indexOf('async function pageGrabMedia()');
  const end = popupSource.indexOf('\n// Executed inside the active IG, FB, X, or LinkedIn tab');
  const fnCode = popupSource.slice(start, end);
  const fn = vm.runInNewContext(`(${fnCode})`, sandbox) as () => Promise<{
    items: Array<{ kind: string; url: string; ext?: string; tag?: string }>;
    rawTitle: string;
    notice?: string;
    isIgVideoRoute?: boolean;
  }>;
  return { fn, fetchSpy: sandbox.fetch };
}

describe('Extension Instagram Reel MP4 Extraction (v20261229.7.6)', () => {
  it('locates pageGrabMedia cleanly', () => {
    expect(typeof extractPageGrabMediaFn()).toBe('function');
  });

  it('fetches exact highest-res muxed MP4 via same-origin /api/v1/media/<id>/info/ for /reels/DhhvPZzsCEo/', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(url).toBe('https://www.instagram.com/api/v1/media/4062736105553797416/info/');
      return {
        ok: true,
        json: async () => ({
          items: [
            {
              code: 'DhhvPZzsCEo',
              caption: { text: 'AI Agents Workflow Tutorial #ai' },
              video_versions: [
                { width: 480, height: 854, url: 'https://scontent.cdninstagram.com/v/low.mp4' },
                { width: 1080, height: 1920, url: 'https://scontent.cdninstagram.com/v/hd.mp4' },
              ],
            },
          ],
        }),
      };
    });

    const { fn } = runInMockIgTab({
      pathname: '/reels/DhhvPZzsCEo/',
      fetchImpl,
      imgs: Array.from({ length: 9 }, (_, i) => ({
        src: `https://scontent.cdninstagram.com/v/thumb_${i}.jpg`,
        width: 400,
        height: 700,
      })),
    });

    const res = await fn();
    expect(res.items).toHaveLength(1);
    expect(res.items[0]?.kind).toBe('video');
    expect(res.items[0]?.ext).toBe('mp4');
    expect(res.items[0]?.tag).toBe('HD MP4');
    expect(res.items[0]?.url).toBe('https://scontent.cdninstagram.com/v/hd.mp4');
    expect(res.rawTitle).toContain('AI Agents Workflow Tutorial');
  });

  it('extracts matching shortcode from SSR script JSON while ignoring unrelated Reels', async () => {
    const ssrJson = JSON.stringify({
      data: {
        items: [
          {
            code: 'WRONG_REEL',
            video_versions: [{ width: 1080, height: 1920, url: 'https://scontent.cdninstagram.com/v/wrong.mp4' }],
          },
          {
            code: 'DhhvPZzsCEo',
            caption: { text: 'Target Reel Caption' },
            video_versions: [{ width: 720, height: 1280, url: 'https://instagram.fblr1-1.fna.fbcdn.net/v/target.mp4' }],
          },
        ],
      },
    });

    const { fn } = runInMockIgTab({
      pathname: '/reels/DhhvPZzsCEo/',
      scripts: [ssrJson],
    });

    const res = await fn();
    expect(res.items).toHaveLength(1);
    expect(res.items[0]?.url).toBe('https://instagram.fblr1-1.fna.fbcdn.net/v/target.mp4');
    expect(res.rawTitle).toBe('Target Reel Caption');
  });

  it('strips DASH bytestart/byteend params and classifies video vs audio streams from Performance entries', async () => {
    const videoEfg = Buffer.from(JSON.stringify({ vencode_tag: 'dash_baseline_1_v1_video' })).toString('base64');
    const audioEfg = Buffer.from(JSON.stringify({ vencode_tag: 'dash_ln_heaac_vbr3_audio' })).toString('base64');

    const { fn } = runInMockIgTab({
      pathname: '/reels/DhhvPZzsCEo/',
      perfEntries: [
        { name: `https://video.fblr1-1.fna.fbcdn.net/o1/v/t16/f2/m82/vid.mp4?efg=${videoEfg}&bytestart=0&byteend=99999` },
        { name: `https://video.fblr1-1.fna.fbcdn.net/o1/v/t16/f2/m82/aud.mp4?efg=${audioEfg}&bytestart=0&byteend=19999` },
      ],
    });

    const res = await fn();
    expect(res.items).toHaveLength(2);
    const kinds = res.items.map((i) => i.kind).sort();
    expect(kinds).toEqual(['audio', 'video']);
    expect(res.items.every((i) => !i.url.includes('bytestart='))).toBe(true);
    expect(res.items.find((i) => i.kind === 'audio')?.ext).toBe('m4a');
  });

  it('NEVER falls back to returning 9 random feed JPG thumbnails on /reels/ when no video is exposed', async () => {
    const { fn } = runInMockIgTab({
      pathname: '/reels/DhhvPZzsCEo/',
      imgs: Array.from({ length: 9 }, (_, i) => ({
        src: `https://scontent.cdninstagram.com/v/random_feed_${i}.jpg`,
        width: 480,
        height: 854,
      })),
    });

    const res = await fn();
    expect(res.items).toHaveLength(0);
    expect(res.isIgVideoRoute).toBe(true);
  });
});
