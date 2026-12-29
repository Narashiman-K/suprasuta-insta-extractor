// Suprasūtā Media Extractor — Manifest V3 Popup (Chrome, Edge, Brave)
// Security design:
// - Zero innerHTML, zero eval, zero inline scripts
// - Strict HTTPS Instagram & Meta CDN host allowlists
// - Filename sanitization before chrome.downloads.download()
// - Least-privilege permissions (activeTab, scripting, storage, downloads)

'use strict';

const ALLOWED_HOSTS = new Set([
  'instagram.com',
  'www.instagram.com',
  'm.instagram.com',
  'instagr.am',
  'facebook.com',
  'www.facebook.com',
  'm.facebook.com',
  'web.facebook.com',
  'x.com',
  'www.x.com',
  'twitter.com',
  'www.twitter.com',
  'mobile.twitter.com',
  'linkedin.com',
  'www.linkedin.com',
  'bsky.app',
  'www.bsky.app',
  'reddit.com',
  'www.reddit.com',
  'old.reddit.com',
  'pinterest.com',
  'www.pinterest.com',
  'in.pinterest.com',
  'threads.net',
  'www.threads.net',
  'threads.com',
  'www.threads.com',
]);
const IG_PATH_RE = /^\/(?:[A-Za-z0-9._-]{1,32}\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]{5,32})(?:\/|$)/i;
const FB_REEL_RE = /^\/reel\/([A-Za-z0-9_-]{5,40})(?:\/|$)/i;
const FB_VID_RE = /^\/(?:[A-Za-z0-9._-]{1,64}\/)?videos\/(?:[A-Za-z0-9._-]{1,64}\/)?(\d{5,32})(?:\/|$)/i;
const X_STATUS_RE = /^\/(?:i\/web|[A-Za-z0-9_]{1,15})\/status\/(\d{5,25})(?:\/|$)/i;
const LI_POST_RE = /^\/posts\/([A-Za-z0-9._%-]{6,120})(?:\/|$)/i;
const LI_FEED_RE = /^\/feed\/update\/(urn:li:(?:activity|share|ugcPost):(\d{5,30}))(?:\/|$)/i;
const BSKY_RE = /^\/profile\/([A-Za-z0-9.:_-]{3,80})\/post\/([A-Za-z0-9]{8,24})(?:\/|$)/i;
const REDDIT_RE = /^\/r\/([A-Za-z0-9_]{2,32})\/comments\/([A-Za-z0-9]{5,12})(?:\/|$)/i;
const PIN_RE = /^\/pin\/(?:[^/]*--)?(\d{6,25})(?:\/|$)/i;
const THREADS_RE = /^\/(?:@([A-Za-z0-9._]{1,32})\/)?(?:t|post)\/([A-Za-z0-9_-]{5,32})(?:\/|$)/i;
const ALLOWED_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif', 'mp4', 'webm', 'mp3', 'wav', 'm4a', 'ogg']);

let currentMedia = [];
let currentShortcode = 'post';
let currentMeta = { platform: 'instagram', canonicalUrl: '', shortcode: 'post', caption: '' };

function byId(id) {
  return document.getElementById(id);
}

function showBanner(msg, isError = false) {
  const el = byId('status-banner');
  el.textContent = msg;
  el.classList.toggle('error', isError);
  el.classList.remove('hidden');
}

function isAllowedCdn(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:' || u.username || u.password) return false;
    const h = u.hostname.toLowerCase();
    if (h === 'static.cdninstagram.com' || h.startsWith('static.')) return false;
    return (
      h === 'cdninstagram.com' ||
      h.endsWith('.cdninstagram.com') ||
      h === 'fbcdn.net' ||
      h.endsWith('.fbcdn.net') ||
      h === 'pbs.twimg.com' ||
      h === 'video.twimg.com' ||
      h === 'media.licdn.com' ||
      h === 'dms.licdn.com' ||
      h === 'cdn.bsky.app' ||
      h === 'video.bsky.app' ||
      h === 'i.redd.it' ||
      h === 'preview.redd.it' ||
      h === 'v.redd.it' ||
      h === 'i.pinimg.com' ||
      h === 'v1.pinimg.com' ||
      h === 'v.pinimg.com'
    );
  } catch {
    return false;
  }
}

function sanitizeFile(name, fallbackExt = 'jpg') {
  const cleaned = String(name || 'media')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\.\.+/g, '_')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 80);
  const dot = cleaned.lastIndexOf('.');
  const stem = (dot > 0 ? cleaned.slice(0, dot) : cleaned).replace(/^[_.-]+|[_.-]+$/g, '') || 'media';
  const extCandidate = (dot > 0 ? cleaned.slice(dot + 1) : fallbackExt).toLowerCase();
  const ext = ALLOWED_EXT.has(extCandidate) ? (extCandidate === 'jpeg' ? 'jpg' : extCandidate) : fallbackExt;
  return `suprasuta_${stem}.${ext}`;
}

function normalizeIgUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    const h = u.hostname.toLowerCase();
    if (!ALLOWED_HOSTS.has(h)) return null;
    if (h.includes('instagram.com') || h.includes('instagr.am')) {
      const m = IG_PATH_RE.exec(u.pathname);
      if (!m) return null;
      const kindRaw = m[1].toLowerCase();
      const kind = kindRaw === 'reels' || kindRaw === 'reel' ? 'reel' : kindRaw === 'tv' ? 'tv' : 'p';
      const shortcode = m[2];
      return {
        platform: 'IG',
        canonicalUrl: `https://www.instagram.com/${kind}/${shortcode}/`,
        kind,
        shortcode,
      };
    }
    if (h.includes('facebook.com')) {
      if (/^\/watch\/?$/i.test(u.pathname)) {
        const vid = u.searchParams.get('v') || '';
        if (/^\d{5,32}$/.test(vid)) {
          return {
            platform: 'FB',
            canonicalUrl: `https://www.facebook.com/watch/?v=${vid}`,
            kind: 'watch',
            shortcode: vid,
          };
        }
      }
      const rm = FB_REEL_RE.exec(u.pathname);
      if (rm) {
        return {
          platform: 'FB',
          canonicalUrl: `https://www.facebook.com/reel/${rm[1]}/`,
          kind: 'reel',
          shortcode: rm[1],
        };
      }
      const vm = FB_VID_RE.exec(u.pathname);
      if (vm) {
        return {
          platform: 'FB',
          canonicalUrl: `https://www.facebook.com/watch/?v=${vm[1]}`,
          kind: 'video',
          shortcode: vm[1],
        };
      }
    }
    if (h.includes('x.com') || h.includes('twitter.com')) {
      const xm = X_STATUS_RE.exec(u.pathname);
      if (xm) {
        return {
          platform: 'X',
          canonicalUrl: `https://x.com/i/status/${xm[1]}`,
          kind: 'status',
          shortcode: xm[1],
        };
      }
    }
    if (h.includes('linkedin.com')) {
      const fm = LI_FEED_RE.exec(u.pathname);
      if (fm) {
        return {
          platform: 'LI',
          canonicalUrl: `https://www.linkedin.com/feed/update/${fm[1]}/`,
          kind: 'post',
          shortcode: fm[2],
        };
      }
      const pm = LI_POST_RE.exec(u.pathname);
      if (pm) {
        return {
          platform: 'LI',
          canonicalUrl: `https://www.linkedin.com/posts/${pm[1]}`,
          kind: 'post',
          shortcode: pm[1].slice(-20).replace(/[^a-zA-Z0-9_-]/g, ''),
        };
      }
    }
    if (h.includes('bsky.app')) {
      const bm = BSKY_RE.exec(u.pathname);
      if (bm) return { platform: 'BS', canonicalUrl: `https://bsky.app/profile/${bm[1]}/post/${bm[2]}`, kind: 'post', shortcode: bm[2] };
    }
    if (h.includes('reddit.com')) {
      const rm = REDDIT_RE.exec(u.pathname);
      if (rm) return { platform: 'RD', canonicalUrl: `https://www.reddit.com/r/${rm[1]}/comments/${rm[2]}/`, kind: 'post', shortcode: rm[2] };
    }
    if (h.includes('pinterest.com')) {
      const pm = PIN_RE.exec(u.pathname);
      if (pm) return { platform: 'PI', canonicalUrl: `https://www.pinterest.com/pin/${pm[1]}/`, kind: 'pin', shortcode: pm[1] };
    }
    if (h.includes('threads.net') || h.includes('threads.com')) {
      const tm = THREADS_RE.exec(u.pathname);
      if (tm) return { platform: 'TH', canonicalUrl: `https://www.threads.net/${tm[1] ? `@${tm[1]}/` : ''}post/${tm[2]}`, kind: 'post', shortcode: tm[2] };
    }
    return null;
  } catch {
    return null;
  }
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] || null;
}

// Executed inside the active social tab (read-only + same-origin logged-in media lookup, never sends cookies off-device)
async function pageGrabMedia() {
  const results = [];
  const seen = new Set();

  function isCdn(url) {
    try {
      const u = new URL(url);
      if (u.protocol !== 'https:') return false;
      const h = u.hostname.toLowerCase();
      if (h === 'static.cdninstagram.com' || h.startsWith('static.')) return false;
      return (
        h === 'cdninstagram.com' ||
        h.endsWith('.cdninstagram.com') ||
        h === 'fbcdn.net' ||
        h.endsWith('.fbcdn.net') ||
        h === 'pbs.twimg.com' ||
        h === 'video.twimg.com' ||
        h === 'media.licdn.com' ||
        h === 'dms.licdn.com' ||
        h === 'cdn.bsky.app' ||
        h === 'video.bsky.app' ||
        h === 'i.redd.it' ||
        h === 'preview.redd.it' ||
        h === 'v.redd.it' ||
        h === 'i.pinimg.com' ||
        h === 'v1.pinimg.com' ||
        h === 'v.pinimg.com'
      );
    } catch {
      return false;
    }
  }

  function add(kind, url, extra = {}) {
    if (!url || !isCdn(url)) return;
    let key = url;
    try {
      const u = new URL(url);
      key = `${kind}:${u.hostname}${u.pathname}`;
    } catch {
      // keep raw
    }
    if (seen.has(key)) return;
    seen.add(key);
    results.push({ kind, url, ...extra });
  }

  function igShortcodeToMediaId(shortcode) {
    try {
      const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
      let id = 0n;
      for (const ch of String(shortcode || '')) {
        const idx = alphabet.indexOf(ch);
        if (idx === -1) return '';
        id = id * 64n + BigInt(idx);
      }
      return id > 0n ? id.toString() : '';
    } catch {
      return '';
    }
  }

  function pickBestVideoVersion(versions) {
    if (!Array.isArray(versions) || versions.length === 0) return null;
    const valid = versions
      .filter((v) => v && typeof v.url === 'string' && isCdn(v.url))
      .sort((a, b) => {
        const areaA = (Number(a.width) || 0) * (Number(a.height) || 0);
        const areaB = (Number(b.width) || 0) * (Number(b.height) || 0);
        if (areaB !== areaA) return areaB - areaA;
        return (Number(b.type) || 0) - (Number(a.type) || 0);
      });
    return valid[0] || null;
  }

  function pickBestImageCandidate(candidates) {
    if (!Array.isArray(candidates) || candidates.length === 0) return null;
    const valid = candidates
      .filter((c) => c && typeof c.url === 'string' && isCdn(c.url))
      .sort((a, b) => (Number(b.width) || 0) * (Number(b.height) || 0) - (Number(a.width) || 0) * (Number(a.height) || 0));
    return valid[0] || null;
  }

  function extractFromIgMediaObj(obj) {
    const out = [];
    if (!obj || typeof obj !== 'object') return { out, caption: '' };
    const caption =
      (obj.caption && typeof obj.caption.text === 'string' && obj.caption.text) ||
      (obj.edge_media_to_caption?.edges?.[0]?.node?.text) ||
      '';

    // Carousel / sidecar posts (mixed video + image slides in exact order)
    if (Array.isArray(obj.carousel_media) && obj.carousel_media.length > 0) {
      for (const slide of obj.carousel_media) {
        const bestVid = pickBestVideoVersion(slide.video_versions);
        if (bestVid) {
          out.push({ kind: 'video', url: bestVid.url, ext: 'mp4', tag: 'HD MP4' });
          continue;
        }
        const bestImg = pickBestImageCandidate(slide.image_versions2?.candidates);
        if (bestImg) {
          out.push({ kind: 'image', url: bestImg.url });
        }
      }
      return { out, caption };
    }

    if (Array.isArray(obj.edge_sidecar_to_children?.edges) && obj.edge_sidecar_to_children.edges.length > 0) {
      for (const edge of obj.edge_sidecar_to_children.edges) {
        const node = edge?.node;
        if (!node) continue;
        if (typeof node.video_url === 'string' && isCdn(node.video_url)) {
          out.push({ kind: 'video', url: node.video_url, ext: 'mp4', tag: 'HD MP4' });
        } else if (typeof node.display_url === 'string' && isCdn(node.display_url)) {
          out.push({ kind: 'image', url: node.display_url });
        }
      }
      return { out, caption };
    }

    // Single video / Reel
    const bestVid = pickBestVideoVersion(obj.video_versions);
    if (bestVid) {
      out.push({ kind: 'video', url: bestVid.url, ext: 'mp4', tag: 'HD MP4' });
      return { out, caption };
    }
    if (typeof obj.video_url === 'string' && isCdn(obj.video_url)) {
      out.push({ kind: 'video', url: obj.video_url, ext: 'mp4', tag: 'HD MP4' });
      return { out, caption };
    }

    // Single image (only if NOT a video object missing video_url)
    const isVideoObj = obj.media_type === 2 || obj.is_video === true || obj.product_type === 'clips';
    if (!isVideoObj) {
      const bestImg = pickBestImageCandidate(obj.image_versions2?.candidates);
      if (bestImg) out.push({ kind: 'image', url: bestImg.url });
      else if (typeof obj.display_url === 'string' && isCdn(obj.display_url)) {
        out.push({ kind: 'image', url: obj.display_url });
      }
    }

    return { out, caption };
  }

  function findIgObjectByShortcode(rootObj, shortcode, mediaId) {
    let nodesVisited = 0;
    const maxNodes = 60000;
    const stack = [{ node: rootObj, depth: 0 }];
    while (stack.length > 0 && nodesVisited < maxNodes) {
      const { node, depth } = stack.pop();
      if (!node || typeof node !== 'object' || depth > 40) continue;
      nodesVisited += 1;

      if (!Array.isArray(node)) {
        const codeMatch =
          node.code === shortcode ||
          node.shortcode === shortcode ||
          (mediaId && (String(node.pk || '') === mediaId || String(node.id || '').split('_')[0] === mediaId));
        if (
          codeMatch &&
          (Array.isArray(node.video_versions) ||
            typeof node.video_url === 'string' ||
            Array.isArray(node.carousel_media) ||
            Array.isArray(node.edge_sidecar_to_children?.edges) ||
            Array.isArray(node.image_versions2?.candidates))
        ) {
          return node;
        }
        const vals = Object.values(node);
        for (let i = vals.length - 1; i >= 0; i -= 1) {
          if (vals[i] && typeof vals[i] === 'object') stack.push({ node: vals[i], depth: depth + 1 });
        }
      } else {
        for (let i = node.length - 1; i >= 0; i -= 1) {
          if (node[i] && typeof node[i] === 'object') stack.push({ node: node[i], depth: depth + 1 });
        }
      }
    }
    return null;
  }

  function stripDashByteRange(rawUrl) {
    try {
      const u = new URL(rawUrl);
      u.searchParams.delete('bytestart');
      u.searchParams.delete('byteend');
      return u.toString();
    } catch {
      return rawUrl;
    }
  }

  function classifyDashStream(rawUrl) {
    const lower = rawUrl.toLowerCase();
    try {
      const u = new URL(rawUrl);
      const efg = u.searchParams.get('efg') || '';
      if (efg) {
        const pad = efg.replace(/-/g, '+').replace(/_/g, '/');
        const decoded = atob(pad).toLowerCase();
        if (decoded.includes('audio') || decoded.includes('mp4a')) return 'audio';
        if (decoded.includes('video') || decoded.includes('avc') || decoded.includes('vp09') || decoded.includes('av01')) return 'video';
      }
    } catch {
      // ignore malformed efg
    }
    if (lower.includes('audio') || lower.includes('mp4a')) return 'audio';
    return 'video';
  }

  function grabDashFromPerformance() {
    const dashOut = [];
    const seenDash = new Set();
    const perfEntries = typeof performance?.getEntriesByType === 'function' ? performance.getEntriesByType('resource') : [];
    for (let i = perfEntries.length - 1; i >= 0; i -= 1) {
      const name = perfEntries[i]?.name || '';
      if (!name || !isCdn(name)) continue;
      let pathname = '';
      try {
        pathname = new URL(name).pathname.toLowerCase();
      } catch {
        continue;
      }
      if (!pathname.includes('.mp4') && !pathname.includes('.m4a') && !pathname.includes('.webm')) continue;
      const clean = stripDashByteRange(name);
      const key = new URL(clean).pathname;
      if (seenDash.has(key)) continue;
      seenDash.add(key);
      const kind = classifyDashStream(clean);
      dashOut.push({
        kind,
        url: clean,
        ext: kind === 'audio' ? 'm4a' : 'mp4',
        tag: kind === 'audio' ? 'AUDIO' : 'VIDEO',
      });
      if (dashOut.length >= 4) break;
    }
    return dashOut;
  }

  const host = window.location.hostname.toLowerCase();
  const igMatch = /^\/(?:[A-Za-z0-9._-]{1,32}\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]{5,32})(?:\/|$)/i.exec(window.location.pathname);
  const isInstagram = host.endsWith('instagram.com') || host.endsWith('instagr.am');
  const igKindRaw = igMatch?.[1]?.toLowerCase() || '';
  const igKind = igKindRaw === 'reels' || igKindRaw === 'reel' ? 'reel' : igKindRaw === 'tv' ? 'tv' : igKindRaw === 'p' ? 'p' : '';
  const igShortcode = igMatch?.[2] || '';
  const isIgVideoRoute = isInstagram && (igKind === 'reel' || igKind === 'tv');

  let rawTitle = '';
  let notice = '';

  // Instagram-specific exact Reel/Post resolution (fixes blob: video + random feed JPG thumbnails!)
  if (isInstagram && igShortcode) {
    const mediaId = igShortcodeToMediaId(igShortcode);

    // Layer 1: Same-origin authenticated web endpoint inside user's own active tab (no cookies exported!)
    if (mediaId) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6000);
        try {
          const resp = await fetch(`https://www.instagram.com/api/v1/media/${mediaId}/info/`, {
            method: 'GET',
            credentials: 'same-origin',
            signal: controller.signal,
            headers: {
              'X-IG-App-ID': '936619743392459',
              Accept: 'application/json',
            },
          });
          if (resp.ok) {
            const data = await resp.json();
            const firstItem = Array.isArray(data?.items) ? data.items[0] : null;
            if (firstItem) {
              const extracted = extractFromIgMediaObj(firstItem);
              if (extracted.caption) rawTitle = extracted.caption;
              for (const it of extracted.out) add(it.kind, it.url, it);
              if (results.length > 0) {
                notice = `Matched exact /${igKind}/${igShortcode} stream directly in your logged-in tab.`;
                return { items: results.slice(0, 30), pageUrl: window.location.href, rawTitle: String(rawTitle || '').slice(0, 240), notice };
              }
            }
          }
        } finally {
          clearTimeout(timer);
        }
      } catch {
        // Fall through to embedded SSR JSON & DASH performance entries
      }
    }

    // Layer 2: Embedded <script type="application/json"> SSR data matching this exact shortcode
    const scripts = document.querySelectorAll('script[type="application/json"]');
    for (const s of scripts) {
      const txt = s.textContent || '';
      if (!txt || (!txt.includes(igShortcode) && (!mediaId || !txt.includes(mediaId)))) continue;
      try {
        const parsed = JSON.parse(txt);
        const matchObj = findIgObjectByShortcode(parsed, igShortcode, mediaId);
        if (matchObj) {
          const extracted = extractFromIgMediaObj(matchObj);
          if (extracted.caption) rawTitle = extracted.caption;
          for (const it of extracted.out) add(it.kind, it.url, it);
          if (results.length > 0) {
            notice = `Matched exact /${igKind}/${igShortcode} stream from page data.`;
            return { items: results.slice(0, 30), pageUrl: window.location.href, rawTitle: String(rawTitle || '').slice(0, 240), notice };
          }
        }
      } catch {
        // Ignore non-JSON or unrelated script blocks
      }
    }

    // Layer 3: Non-blob <video> tags or recent DASH video/audio streams from Performance Resource Timing
    document.querySelectorAll('video').forEach((vid) => {
      const src = vid.currentSrc || vid.getAttribute('src') || '';
      if (src && !src.startsWith('blob:') && isCdn(src)) {
        add('video', src, { ext: 'mp4', tag: 'MP4' });
      }
      vid.querySelectorAll('source').forEach((srcEl) => {
        const ss = srcEl.getAttribute('src') || '';
        if (ss && isCdn(ss)) add('video', ss, { ext: 'mp4', tag: 'MP4' });
      });
    });

    if (results.length === 0) {
      const dashStreams = grabDashFromPerformance();
      for (const ds of dashStreams) add(ds.kind, ds.url, ds);
      if (results.length > 0) {
        notice = 'Found Instagram MSE video/audio stream(s) from the active player. Note: video & audio may be separate tracks.';
      }
    }

    // CRITICAL: Never fall through to scraping 9 random background/feed JPG thumbnails on a Reel/TV page!
    if (isIgVideoRoute) {
      return {
        items: results.slice(0, 10),
        pageUrl: window.location.href,
        rawTitle: String(rawTitle || document.title || '').slice(0, 240),
        notice,
        isIgVideoRoute: true,
        shortcode: igShortcode,
      };
    }
  }

  // Scope primarily to <article> when viewing a post modal or post page (non-Reel routes & other platforms)
  const root = document.querySelector('article') || document;

  // Videos rendered directly in DOM
  root.querySelectorAll('video').forEach((vid) => {
    const src = vid.currentSrc || vid.getAttribute('src') || '';
    if (src && !src.startsWith('blob:') && isCdn(src)) {
      add('video', src, { ext: 'mp4', tag: 'MP4' });
    }
    vid.querySelectorAll('source').forEach((s) => {
      const ss = s.getAttribute('src') || '';
      if (ss && isCdn(ss)) add('video', ss, { ext: 'mp4', tag: 'MP4' });
    });
  });

  // High-res post images (skip tiny avatars/icons)
  root.querySelectorAll('img').forEach((img) => {
    const w = img.naturalWidth || img.width || 0;
    const h = img.naturalHeight || img.height || 0;
    if (w < 200 || h < 200) return;
    const alt = (img.getAttribute('alt') || '').toLowerCase();
    if (alt.includes('profile picture')) return;

    let bestUrl = img.currentSrc || img.src || '';
    const srcset = img.getAttribute('srcset') || '';
    if (srcset) {
      const candidates = srcset
        .split(',')
        .map((part) => {
          const [u, size] = part.trim().split(/\s+/);
          const score = Number.parseInt((size || '0').replace(/\D/g, ''), 10) || 0;
          return { u, score };
        })
        .filter((c) => c.u && isCdn(c.u))
        .sort((a, b) => b.score - a.score);
      if (candidates[0]) bestUrl = candidates[0].u;
    }
    add('image', bestUrl);
  });

  // Grab a readable content title from the active post caption or image alt text
  if (!rawTitle) {
    const headingEl = root.querySelector('h1');
    if (headingEl && headingEl.textContent) {
      rawTitle = headingEl.textContent;
    } else {
      const firstImg = root.querySelector('img[alt]');
      const alt = firstImg ? firstImg.getAttribute('alt') || '' : '';
      if (alt && !alt.toLowerCase().includes('profile picture')) rawTitle = alt;
    }
  }

  return {
    items: results.slice(0, 30),
    pageUrl: window.location.href,
    rawTitle: String(rawTitle || '').slice(0, 240),
    notice,
  };
}

// Executed inside the active IG, FB, X, or LinkedIn tab (read-only link scan)
function pageCollectLinks() {
  const found = [];
  const seen = new Set();
  const igRe = /^\/(?:[A-Za-z0-9._-]{1,32}\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]{5,32})(?:\/|$)/i;
  const fbReelRe = /^\/reel\/([A-Za-z0-9_-]{5,40})(?:\/|$)/i;
  const fbVidRe = /^\/(?:[A-Za-z0-9._-]{1,64}\/)?videos\/(?:[A-Za-z0-9._-]{1,64}\/)?(\d{5,32})(?:\/|$)/i;
  const xRe = /^\/(?:i\/web|[A-Za-z0-9_]{1,15})\/status\/(\d{5,25})(?:\/|$)/i;
  const liFeedRe = /^\/feed\/update\/(urn:li:(?:activity|share|ugcPost):(\d{5,30}))(?:\/|$)/i;
  const liPostRe = /^\/posts\/([A-Za-z0-9._%-]{6,120})(?:\/|$)/i;
  const bskyRe = /^\/profile\/([A-Za-z0-9.:_-]{3,80})\/post\/([A-Za-z0-9]{8,24})(?:\/|$)/i;
  const redditRe = /^\/r\/([A-Za-z0-9_]{2,32})\/comments\/([A-Za-z0-9]{5,12})(?:\/|$)/i;
  const pinRe = /^\/pin\/(?:[^/]*--)?(\d{6,25})(?:\/|$)/i;
  const threadsRe = /^\/(?:@([A-Za-z0-9._]{1,32})\/)?(?:t|post)\/([A-Za-z0-9_-]{5,32})(?:\/|$)/i;

  document.querySelectorAll('a[href]').forEach((a) => {
    try {
      const u = new URL(a.href, window.location.origin);
      const h = u.hostname.toLowerCase();
      if (h.endsWith('instagram.com')) {
        const m = igRe.exec(u.pathname);
        if (!m) return;
        const kindRaw = m[1].toLowerCase();
        const kind = kindRaw === 'reels' || kindRaw === 'reel' ? 'reel' : kindRaw === 'tv' ? 'tv' : 'p';
        const code = m[2];
        const key = `ig:${code}`;
        if (seen.has(key)) return;
        seen.add(key);
        found.push(`https://www.instagram.com/${kind}/${code}/`);
      } else if (h.endsWith('facebook.com')) {
        if (/^\/watch\/?$/i.test(u.pathname)) {
          const vid = u.searchParams.get('v') || '';
          if (/^\d{5,32}$/.test(vid) && !seen.has(`fb:${vid}`)) {
            seen.add(`fb:${vid}`);
            found.push(`https://www.facebook.com/watch/?v=${vid}`);
          }
          return;
        }
        const rm = fbReelRe.exec(u.pathname);
        if (rm && !seen.has(`fb:${rm[1]}`)) {
          seen.add(`fb:${rm[1]}`);
          found.push(`https://www.facebook.com/reel/${rm[1]}/`);
          return;
        }
        const vm = fbVidRe.exec(u.pathname);
        if (vm && !seen.has(`fb:${vm[1]}`)) {
          seen.add(`fb:${vm[1]}`);
          found.push(`https://www.facebook.com/watch/?v=${vm[1]}`);
        }
      } else if (h.endsWith('x.com') || h.endsWith('twitter.com')) {
        const xm = xRe.exec(u.pathname);
        if (xm && !seen.has(`x:${xm[1]}`)) {
          seen.add(`x:${xm[1]}`);
          found.push(`https://x.com/i/status/${xm[1]}`);
        }
      } else if (h.endsWith('linkedin.com')) {
        const fm = liFeedRe.exec(u.pathname);
        if (fm && !seen.has(`li:${fm[2]}`)) {
          seen.add(`li:${fm[2]}`);
          found.push(`https://www.linkedin.com/feed/update/${fm[1]}/`);
          return;
        }
        const pm = liPostRe.exec(u.pathname);
        if (pm && !seen.has(`li:${pm[1]}`)) {
          seen.add(`li:${pm[1]}`);
          found.push(`https://www.linkedin.com/posts/${pm[1]}`);
        }
      } else if (h.endsWith('bsky.app')) {
        const bm = bskyRe.exec(u.pathname);
        if (bm && !seen.has(`bs:${bm[2]}`)) {
          seen.add(`bs:${bm[2]}`);
          found.push(`https://bsky.app/profile/${bm[1]}/post/${bm[2]}`);
        }
      } else if (h.endsWith('reddit.com')) {
        const rm = redditRe.exec(u.pathname);
        if (rm && !seen.has(`rd:${rm[2]}`)) {
          seen.add(`rd:${rm[2]}`);
          found.push(`https://www.reddit.com/r/${rm[1]}/comments/${rm[2]}/`);
        }
      } else if (h.endsWith('pinterest.com')) {
        const pm = pinRe.exec(u.pathname);
        if (pm && !seen.has(`pi:${pm[1]}`)) {
          seen.add(`pi:${pm[1]}`);
          found.push(`https://www.pinterest.com/pin/${pm[1]}/`);
        }
      } else if (h.endsWith('threads.net') || h.endsWith('threads.com')) {
        const tm = threadsRe.exec(u.pathname);
        if (tm && !seen.has(`th:${tm[2]}`)) {
          seen.add(`th:${tm[2]}`);
          found.push(`https://www.threads.net/${tm[1] ? `@${tm[1]}/` : ''}post/${tm[2]}`);
        }
      }
    } catch {
      // ignore invalid href
    }
  });
  return found.slice(0, 150);
}

function renderMediaList(items) {
  const section = byId('media-section');
  const list = byId('media-list');
  const heading = byId('media-heading');
  list.replaceChildren();

  if (!items.length) {
    section.classList.add('hidden');
    return;
  }

  heading.textContent = `Found ${items.length} media item(s)`;
  items.forEach((item, idx) => {
    const row = document.createElement('div');
    row.className = 'ext-media-row';

    if (item.kind === 'image') {
      const img = document.createElement('img');
      img.className = 'ext-media-thumb';
      img.src = item.url;
      img.alt = `Item ${idx + 1}`;
      row.appendChild(img);
    } else {
      const badge = document.createElement('div');
      badge.className = 'ext-media-thumb ext-media-badge';
      badge.textContent = item.tag || (item.kind === 'audio' ? 'AUD' : 'VID');
      row.appendChild(badge);
    }

    const info = document.createElement('div');
    info.className = 'ext-media-info';
    const nameEl = document.createElement('div');
    nameEl.className = 'ext-media-name';
    nameEl.textContent = item.filename;
    info.appendChild(nameEl);
    row.appendChild(info);

    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'btn btn-sm';
    dlBtn.textContent = 'Save';
    dlBtn.addEventListener('click', () => triggerDownload(item, Boolean(item.allowAnyHttps)));
    row.appendChild(dlBtn);

    list.appendChild(row);
  });

  section.classList.remove('hidden');
}

function isBlockedHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').trim();
  if (!h) return true;
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h === 'metadata.google.internal' ||
    h === 'metadata'
  ) {
    return true;
  }
  if (/^(0x[0-9a-f]+|\d+)$/i.test(h)) return true;

  const ipv4Parts = h.split('.');
  if (ipv4Parts.length === 4 && ipv4Parts.every((p) => /^\d+$/.test(p))) {
    if (ipv4Parts.some((p) => p.length > 1 && p.startsWith('0'))) return true;
    const nums = ipv4Parts.map(Number);
    const a = nums[0];
    const b = nums[1];
    if (nums.some((n) => n < 0 || n > 255)) return true;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  if (h.includes(':')) {
    if (h === '::' || h === '::1' || h === '0:0:0:0:0:0:0:1') return true;
    if (h.startsWith('fe8') || h.startsWith('fe9') || h.startsWith('fea') || h.startsWith('feb')) return true;
    if (h.startsWith('fc') || h.startsWith('fd') || h.startsWith('ff')) return true;
    if (h.startsWith('::ffff:') && isBlockedHost(h.slice('::ffff:'.length))) return true;
  }
  return false;
}

function isSafeHttpsUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:' || u.username || u.password) return false;
    if (u.port && u.port !== '443') return false;
    return !isBlockedHost(u.hostname);
  } catch {
    return false;
  }
}

// Executed inside ANY active HTTPS tab via one-click activeTab permission (read-only DOM scan)
function pageGrabGenericMedia() {
  const results = [];
  const seen = new Set();

  function add(kind, rawUrl) {
    try {
      const u = new URL(rawUrl, window.location.href);
      if (u.protocol !== 'https:' || u.username || u.password) return;
      const key = `${kind}:${u.origin}${u.pathname}`;
      if (seen.has(key)) return;
      seen.add(key);
      results.push({ kind, url: u.toString() });
    } catch {
      // ignore invalid URL
    }
  }

  document.querySelectorAll('video').forEach((v) => {
    const src = v.currentSrc || v.getAttribute('src') || '';
    if (src && !src.startsWith('blob:')) add('video', src);
    v.querySelectorAll('source').forEach((s) => {
      const ss = s.getAttribute('src') || '';
      if (ss && !ss.startsWith('blob:')) add('video', ss);
    });
  });

  document.querySelectorAll('audio').forEach((a) => {
    const src = a.currentSrc || a.getAttribute('src') || '';
    if (src && !src.startsWith('blob:')) add('audio', src);
    a.querySelectorAll('source').forEach((s) => {
      const ss = s.getAttribute('src') || '';
      if (ss && !ss.startsWith('blob:')) add('audio', ss);
    });
  });

  document.querySelectorAll('img').forEach((img) => {
    const w = img.naturalWidth || img.width || 0;
    const h = img.naturalHeight || img.height || 0;
    if (w < 220 || h < 160) return;
    const src = img.currentSrc || img.src || '';
    if (src && !src.startsWith('data:') && !src.startsWith('blob:')) add('image', src);
  });

  return {
    items: results.slice(0, 30),
    pageUrl: window.location.href,
    rawTitle: document.title || '',
  };
}

function triggerDownload(item, allowAnyHttps = false) {
  const allowed = allowAnyHttps ? isSafeHttpsUrl(item.url) : isAllowedCdn(item.url);
  if (!allowed) {
    showBanner('Blocked unexpected media host.', true);
    return;
  }
  chrome.downloads.download(
    {
      url: item.url,
      filename: item.filename,
      saveAs: false,
    },
    () => {
      if (chrome.runtime.lastError) {
        showBanner('Download failed — try right-clicking the media on the page.', true);
      } else {
        showBanner(`Saved ${item.filename}`);
      }
    },
  );
}

async function handleGrabMedia() {
  const tab = await getActiveTab();
  if (!tab || !tab.id || !tab.url || !tab.url.startsWith('https://')) {
    showBanner('Open an HTTPS tab first (social post or webpage with media).', true);
    return;
  }

  let isGenericTab = false;
  try {
    const parsed = new URL(tab.url);
    isGenericTab = !ALLOWED_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    showBanner('Invalid tab URL.', true);
    return;
  }

  const norm = normalizeIgUrl(tab.url);
  currentShortcode = norm ? norm.shortcode : 'page_media';

  try {
    const execRes = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: isGenericTab ? pageGrabGenericMedia : pageGrabMedia,
    });
    const payload = execRes[0]?.result;
    const rawItems = (payload?.items || []).filter((i) => (isGenericTab ? isSafeHttpsUrl(i.url) : isAllowedCdn(i.url)));
    if (!rawItems.length) {
      if (payload?.isIgVideoRoute) {
        showBanner(
          'Instagram did not expose the MP4 stream for this Reel yet. Let the Reel play for 1–2 seconds, then click Grab Post Media again (no random JPG thumbnails were returned).',
          true,
        );
      } else {
        showBanner('No direct HTTPS video, audio, or high-res images found yet on this tab.', true);
      }
      currentMedia = [];
      renderMediaList([]);
      return;
    }

    const cleanTitle = String(payload?.rawTitle || '')
      .replace(/^[\d,.\s]+likes?,\s*[\d,.\s]+comments?\s*-\s*[^:]{1,80}:\s*/i, '')
      .replace(/https?:\/\/\S+/gi, ' ')
      .replace(/[#@][a-zA-Z0-9._-]+/g, ' ')
      .replace(/[^a-zA-Z0-9]+/g, ' ')
      .trim()
      .split(/\s+/)
      .slice(0, 8)
      .join('_')
      .slice(0, 44)
      .replace(/^_+|_+$/g, '');
    const baseLabel = cleanTitle.length >= 3 ? cleanTitle : currentShortcode;
    const platformMap = { IG: 'instagram', FB: 'facebook', X: 'x', LI: 'linkedin', BS: 'bluesky', RD: 'reddit', PI: 'pinterest', TH: 'threads' };
    currentMeta = {
      platform: norm ? platformMap[norm.platform] || 'instagram' : 'instagram',
      canonicalUrl: norm ? norm.canonicalUrl : tab.url,
      shortcode: currentShortcode,
      caption: String(payload?.rawTitle || '').slice(0, 600),
    };

    currentMedia = rawItems.map((i, idx) => {
      const extFromUrl = (() => {
        try {
          const m = /\.(mp4|webm|gif|avif|mp3|wav|m4a|ogg|jpg|jpeg|png|webp)(?:\?|$)/i.exec(new URL(i.url).pathname);
          return m ? m[1].toLowerCase() : '';
        } catch {
          return '';
        }
      })();
      const ext = i.ext || extFromUrl || (i.kind === 'video' ? 'mp4' : i.kind === 'audio' ? 'm4a' : 'jpg');
      const num = String(idx + 1).padStart(2, '0');
      const suffix = i.tag === 'AUDIO' ? '_audio' : i.tag === 'VIDEO' ? '_video' : '';
      return {
        kind: i.kind,
        tag: i.tag,
        url: i.url,
        allowAnyHttps: isGenericTab,
        filename: sanitizeFile(`${baseLabel}_${num}${suffix}.${ext}`, ext),
      };
    });
    renderMediaList(currentMedia);
    showBanner(
      payload?.notice || `Found ${currentMedia.length} item(s)${isGenericTab ? ' via activeTab' : ''}. Ready to save!`,
    );
  } catch {
    showBanner('Could not inspect this tab. Refresh the page and try again.', true);
  }
}

async function handleCollectLinks() {
  const tab = await getActiveTab();
  if (!tab || !tab.id || !tab.url) {
    showBanner('Open a supported social tab first.', true);
    return;
  }

  try {
    const execRes = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: pageCollectLinks,
    });
    const links = execRes[0]?.result || [];
    if (!links.length) {
      showBanner('No post/reel links found on this view.', true);
      byId('links-section').classList.add('hidden');
      return;
    }
    byId('links-heading').textContent = `Collected ${links.length} unique link(s)`;
    byId('links-output').value = links.join('\n');
    byId('links-section').classList.remove('hidden');
    showBanner(`Collected ${links.length} clean social media URL(s) (tracking params stripped).`);
  } catch {
    showBanner('Could not scan links on this tab. Refresh the page and try again.', true);
  }
}

async function init() {
  const tab = await getActiveTab();
  const statusEl = byId('tab-status');
  if (tab && tab.url) {
    const norm = normalizeIgUrl(tab.url);
    if (norm) {
      statusEl.textContent = `Detected [${norm.platform}] /${norm.kind}/${norm.shortcode}`;
    } else if (/instagram\.com|facebook\.com|x\.com|twitter\.com|linkedin\.com|bsky\.app|reddit\.com|pinterest\.com|threads\.net|threads\.com/i.test(tab.url)) {
      statusEl.textContent = 'Ready — click Collect Page Links or open a post/video.';
    } else {
      statusEl.textContent = 'Navigate to a supported platform to grab media.';
    }
  } else {
    statusEl.textContent = 'No active tab detected.';
  }

  // Load saved optional web app origin (never stores user passwords)
  chrome.storage.local.get(['suprasutaAppUrl', 'suprasutaExtToken'], (data) => {
    if (typeof data.suprasutaAppUrl === 'string') byId('app-url').value = data.suprasutaAppUrl;
    if (typeof data.suprasutaExtToken === 'string') byId('ext-token').value = data.suprasutaExtToken;
  });

  byId('btn-grab-media').addEventListener('click', handleGrabMedia);
  byId('btn-collect-links').addEventListener('click', handleCollectLinks);
  byId('btn-send-webapp').addEventListener('click', () => {
    const sendable = currentMedia
      .filter((item) => (item.kind === 'video' || item.kind === 'image') && isAllowedCdn(item.url))
      .map((item) => {
        const dot = item.filename.lastIndexOf('.');
        const ext = dot > 0 ? item.filename.slice(dot + 1).toLowerCase() : item.kind === 'video' ? 'mp4' : 'jpg';
        return { kind: item.kind, url: item.url, ext };
      });
    if (!sendable.length) {
      showBanner('No supported social CDN video/image items to send to Web App (use Save directly for this tab).', true);
      return;
    }

    const payloadObj = {
      v: 1,
      platform: currentMeta.platform,
      canonicalUrl: currentMeta.canonicalUrl,
      shortcode: currentMeta.shortcode,
      caption: currentMeta.caption.slice(0, 600),
      items: sendable.slice(0, 20),
    };
    const utf8 = new TextEncoder().encode(JSON.stringify(payloadObj));
    let bin = '';
    for (let i = 0; i < utf8.length; i += 1) bin += String.fromCharCode(utf8[i]);
    const b64url = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    if (b64url.length > 34000) {
      showBanner('Too many items for a single handoff — use Download All here instead.', true);
      return;
    }

    let origin = 'https://extract.suprasuta.in';
    const rawAppUrl = byId('app-url').value.trim();
    if (rawAppUrl) {
      try {
        const u = new URL(rawAppUrl);
        if (u.protocol === 'https:') origin = u.origin;
      } catch {
        // Fallback to default origin
      }
    }
    chrome.tabs.create({ url: `${origin}/#import=${b64url}` });
    showBanner('Sent media links (zero cookies!) to Suprasūtā Web App.');
  });
  byId('btn-download-all').addEventListener('click', () => {
    currentMedia.forEach((item, idx) => {
      setTimeout(() => triggerDownload(item, Boolean(item.allowAnyHttps)), idx * 250);
    });
  });

  byId('btn-copy-links').addEventListener('click', async () => {
    const txt = byId('links-output').value;
    if (!txt) return;
    try {
      await navigator.clipboard.writeText(txt);
      showBanner('Clean links copied! Paste into Suprasūtā Multi Links tab.');
    } catch {
      showBanner('Select and copy from the box manually.', true);
    }
  });

  byId('btn-save-settings').addEventListener('click', () => {
    const rawUrl = byId('app-url').value.trim();
    const token = byId('ext-token').value.trim();
    if (rawUrl) {
      try {
        const u = new URL(rawUrl);
        if (u.protocol !== 'https:') {
          showBanner('Web App URL must use HTTPS.', true);
          return;
        }
      } catch {
        showBanner('Invalid Web App URL.', true);
        return;
      }
    }
    chrome.storage.local.set({ suprasutaAppUrl: rawUrl, suprasutaExtToken: token }, () => {
      showBanner('Extension settings saved locally.');
    });
  });

  byId('btn-open-webapp').addEventListener('click', () => {
    const rawUrl = byId('app-url').value.trim();
    if (!rawUrl) {
      showBanner('Enter your HTTPS Vercel Web App URL first.', true);
      return;
    }
    try {
      const u = new URL(rawUrl);
      if (u.protocol === 'https:') {
        chrome.tabs.create({ url: u.origin });
      }
    } catch {
      showBanner('Invalid Web App URL.', true);
    }
  });

  byId('btn-clear-settings').addEventListener('click', () => {
    chrome.storage.local.remove(['suprasutaAppUrl', 'suprasutaExtToken'], () => {
      byId('app-url').value = '';
      byId('ext-token').value = '';
      showBanner('Cleared saved extension settings.');
    });
  });
}

document.addEventListener('DOMContentLoaded', init);
