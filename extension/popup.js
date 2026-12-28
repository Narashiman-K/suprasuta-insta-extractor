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

// Executed inside the active Instagram tab (read-only DOM inspection of already-loaded media)
function pageGrabMedia() {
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

  function add(kind, url) {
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
    results.push({ kind, url });
  }

  // Scope primarily to <article> when viewing a post modal or post page
  const root = document.querySelector('article') || document;

  // Videos rendered directly in DOM
  root.querySelectorAll('video').forEach((vid) => {
    const src = vid.currentSrc || vid.getAttribute('src') || '';
    if (src && !src.startsWith('blob:') && isCdn(src)) {
      add('video', src);
    }
    vid.querySelectorAll('source').forEach((s) => {
      const ss = s.getAttribute('src') || '';
      if (ss && isCdn(ss)) add('video', ss);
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
  let rawTitle = '';
  const headingEl = root.querySelector('h1');
  if (headingEl && headingEl.textContent) {
    rawTitle = headingEl.textContent;
  } else {
    const firstImg = root.querySelector('img[alt]');
    const alt = firstImg ? firstImg.getAttribute('alt') || '' : '';
    if (alt && !alt.toLowerCase().includes('profile picture')) rawTitle = alt;
  }

  return {
    items: results.slice(0, 30),
    pageUrl: window.location.href,
    rawTitle: String(rawTitle || '').slice(0, 240),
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
      badge.textContent = item.kind === 'audio' ? 'AUD' : 'VID';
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
      showBanner('No direct HTTPS video, audio, or high-res images found yet on this tab.', true);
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
      .join('-')
      .slice(0, 44)
      .replace(/^-+|-+$/g, '');
    const baseLabel = cleanTitle.length >= 3 ? cleanTitle : currentShortcode;

    currentMedia = rawItems.map((i, idx) => {
      const extFromUrl = (() => {
        try {
          const m = /\.(mp4|webm|gif|avif|mp3|wav|m4a|ogg|jpg|jpeg|png|webp)(?:\?|$)/i.exec(new URL(i.url).pathname);
          return m ? m[1].toLowerCase() : '';
        } catch {
          return '';
        }
      })();
      const ext = extFromUrl || (i.kind === 'video' ? 'mp4' : i.kind === 'audio' ? 'mp3' : 'jpg');
      const num = String(idx + 1).padStart(2, '0');
      return {
        kind: i.kind,
        url: i.url,
        allowAnyHttps: isGenericTab,
        filename: sanitizeFile(`${baseLabel}_${num}.${ext}`, ext),
      };
    });
    renderMediaList(currentMedia);
    showBanner(`Found ${currentMedia.length} item(s)${isGenericTab ? ' via activeTab' : ''}. Ready to save!`);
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
