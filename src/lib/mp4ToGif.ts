// Pure-TypeScript GIF89a encoder & client-side MP4 -> GIF converter
// Zero external dependencies, zero server uploads, strict CSP safe (no WASM / no eval / no inline scripts).

export interface GifConvertOptions {
  startSec?: number;
  durationSec?: number;
  width?: number;
  fps?: number;
  maxColors?: number;
  signal?: AbortSignal;
  onProgress?: (progress: { stage: 'loading' | 'capturing' | 'encoding'; current: number; total: number }) => void;
}

export interface GifConvertResult {
  blob: Blob;
  width: number;
  height: number;
  frameCount: number;
  durationSec: number;
  sizeBytes: number;
}

const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_DURATION_SEC = 15;
const MAX_WIDTH = 640;
const MIN_WIDTH = 120;
const MAX_FPS = 15;
const MIN_FPS = 4;
const MAX_FRAMES = 180;

type RgbPixel = [number, number, number];

class ByteWriter {
  private chunks: Uint8Array[] = [];
  private buf = new Uint8Array(4096);
  private pos = 0;

  writeByte(b: number): void {
    if (this.pos >= this.buf.length) this.flush();
    this.buf[this.pos++] = b & 0xff;
  }

  writeBytes(bytes: ArrayLike<number>): void {
    for (let i = 0; i < bytes.length; i += 1) {
      this.writeByte(bytes[i] ?? 0);
    }
  }

  writeU16LE(v: number): void {
    this.writeByte(v & 0xff);
    this.writeByte((v >> 8) & 0xff);
  }

  writeAscii(str: string): void {
    for (let i = 0; i < str.length; i += 1) {
      this.writeByte(str.charCodeAt(i));
    }
  }

  private flush(): void {
    if (this.pos > 0) {
      this.chunks.push(this.buf.slice(0, this.pos));
      this.pos = 0;
    }
  }

  toUint8Array(): Uint8Array {
    this.flush();
    let total = 0;
    for (const c of this.chunks) total += c.length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of this.chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return out;
  }
}

interface ColorBox {
  pixels: RgbPixel[];
  rMin: number;
  rMax: number;
  gMin: number;
  gMax: number;
  bMin: number;
  bMax: number;
  range: number;
  channel: 0 | 1 | 2;
}

function makeBox(pixels: RgbPixel[]): ColorBox {
  let rMin = 255;
  let rMax = 0;
  let gMin = 255;
  let gMax = 0;
  let bMin = 255;
  let bMax = 0;

  for (let i = 0; i < pixels.length; i += 1) {
    const p = pixels[i]!;
    if (p[0] < rMin) rMin = p[0];
    if (p[0] > rMax) rMax = p[0];
    if (p[1] < gMin) gMin = p[1];
    if (p[1] > gMax) gMax = p[1];
    if (p[2] < bMin) bMin = p[2];
    if (p[2] > bMax) bMax = p[2];
  }

  const rRange = rMax - rMin;
  const gRange = gMax - gMin;
  const bRange = bMax - bMin;
  let channel: 0 | 1 | 2 = 0;
  let range = rRange;
  if (gRange >= range) {
    channel = 1;
    range = gRange;
  }
  if (bRange >= range) {
    channel = 2;
    range = bRange;
  }

  return { pixels, rMin, rMax, gMin, gMax, bMin, bMax, range, channel };
}

/**
 * Median-cut quantizer producing up to `maxColors` RGB entries (power-of-two sized table).
 */
export function quantizeMedianCut(rgba: Uint8ClampedArray, maxColors = 256): {
  palette: Uint8Array;
  colorDepth: number;
  indices: Uint8Array;
} {
  const pixelCount = Math.floor(rgba.length / 4);
  const clampedMax = Math.min(256, Math.max(2, maxColors));
  const targetSamples = 20_000;
  const stride = Math.max(1, Math.floor(pixelCount / targetSamples));

  const samples: RgbPixel[] = [];
  for (let i = 0; i < pixelCount; i += stride) {
    const off = i * 4;
    samples.push([rgba[off] ?? 0, rgba[off + 1] ?? 0, rgba[off + 2] ?? 0]);
  }
  if (samples.length === 0) samples.push([0, 0, 0]);

  const boxes: ColorBox[] = [makeBox(samples)];
  while (boxes.length < clampedMax) {
    let splitIdx = -1;
    let bestScore = 0;
    for (let i = 0; i < boxes.length; i += 1) {
      const box = boxes[i]!;
      if (box.pixels.length < 2 || box.range === 0) continue;
      const score = box.range * Math.sqrt(box.pixels.length);
      if (score > bestScore) {
        bestScore = score;
        splitIdx = i;
      }
    }
    if (splitIdx === -1) break;

    const target = boxes.splice(splitIdx, 1)[0]!;
    const ch = target.channel;
    target.pixels.sort((a, b) => a[ch] - b[ch]);
    const mid = Math.floor(target.pixels.length / 2);
    if (mid <= 0 || mid >= target.pixels.length) {
      boxes.push(target);
      break;
    }
    boxes.push(makeBox(target.pixels.slice(0, mid)));
    boxes.push(makeBox(target.pixels.slice(mid)));
  }

  let colorDepth = 1;
  while ((1 << colorDepth) < boxes.length && colorDepth < 8) colorDepth += 1;
  colorDepth = Math.max(2, colorDepth);
  const tableSize = 1 << colorDepth;

  const palette = new Uint8Array(tableSize * 3);
  const palR = new Int32Array(boxes.length);
  const palG = new Int32Array(boxes.length);
  const palB = new Int32Array(boxes.length);

  for (let i = 0; i < boxes.length; i += 1) {
    const px = boxes[i]!.pixels;
    let r = 0;
    let g = 0;
    let b = 0;
    for (let j = 0; j < px.length; j += 1) {
      r += px[j]![0];
      g += px[j]![1];
      b += px[j]![2];
    }
    const len = Math.max(1, px.length);
    const rr = Math.round(r / len);
    const gg = Math.round(g / len);
    const bb = Math.round(b / len);
    palR[i] = rr;
    palG[i] = gg;
    palB[i] = bb;
    palette[i * 3] = rr;
    palette[i * 3 + 1] = gg;
    palette[i * 3 + 2] = bb;
  }

  // RGB-555 lookup cache speeds up pixel->palette mapping significantly on mobile
  const cache = new Int16Array(32 * 32 * 32);
  cache.fill(-1);
  const indices = new Uint8Array(pixelCount);

  for (let i = 0; i < pixelCount; i += 1) {
    const off = i * 4;
    const r = rgba[off] ?? 0;
    const g = rgba[off + 1] ?? 0;
    const b = rgba[off + 2] ?? 0;
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    let best = cache[key]!;
    if (best === -1) {
      let bestDist = Infinity;
      best = 0;
      for (let p = 0; p < boxes.length; p += 1) {
        const dr = r - palR[p]!;
        const dg = g - palG[p]!;
        const db = b - palB[p]!;
        const dist = dr * dr + dg * dg + db * db;
        if (dist < bestDist) {
          bestDist = dist;
          best = p;
          if (dist === 0) break;
        }
      }
      cache[key] = best;
    }
    indices[i] = best;
  }

  return { palette, colorDepth, indices };
}

/**
 * Standard GIF89a variable-width LZW encoder returning packed sub-blocks.
 * Maintains exact encoder/decoder code-width sync across table growth and 12-bit resets.
 */
export function lzwEncode(indices: Uint8Array, minCodeSize: number): Uint8Array {
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let maxCode = (1 << codeSize) - 1;
  let nextCode = eoiCode + 1;

  const dict = new Int32Array(4096 * 256);
  dict.fill(-1);
  const clearDict = () => dict.fill(-1);

  const out = new ByteWriter();
  let bitBuf = 0;
  let bitCount = 0;
  const subBlock = new Uint8Array(255);
  let subLen = 0;

  const flushSubBlock = () => {
    if (subLen > 0) {
      out.writeByte(subLen);
      out.writeBytes(subBlock.subarray(0, subLen));
      subLen = 0;
    }
  };

  const pushByte = (b: number) => {
    subBlock[subLen++] = b & 0xff;
    if (subLen === 255) flushSubBlock();
  };

  const emitCode = (code: number) => {
    bitBuf |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      pushByte(bitBuf & 0xff);
      bitBuf >>= 8;
      bitCount -= 8;
    }
  };

  out.writeByte(minCodeSize);
  emitCode(clearCode);

  if (indices.length > 0) {
    let ent = indices[0]!;
    for (let i = 1; i < indices.length; i += 1) {
      const k = indices[i]!;
      const dictKey = (ent << 8) | k;
      const existing = dict[dictKey]!;
      if (existing !== -1) {
        ent = existing;
      } else {
        emitCode(ent);
        if (nextCode < 4096) {
          if (nextCode > maxCode && codeSize < 12) {
            codeSize += 1;
            maxCode = (1 << codeSize) - 1;
          }
          dict[dictKey] = nextCode;
          nextCode += 1;
        } else {
          emitCode(clearCode);
          clearDict();
          nextCode = eoiCode + 1;
          codeSize = minCodeSize + 1;
          maxCode = (1 << codeSize) - 1;
        }
        ent = k;
      }
    }
    emitCode(ent);
  }

  emitCode(eoiCode);
  if (bitCount > 0) {
    pushByte(bitBuf & 0xff);
  }
  flushSubBlock();
  out.writeByte(0x00); // Block terminator
  return out.toUint8Array();
}

/**
 * Encodes an array of equal-sized RGBA frames into a looping GIF89a Uint8Array.
 */
export function encodeGif89a(params: {
  frames: Uint8ClampedArray[];
  width: number;
  height: number;
  delayCs: number;
  maxColors?: number;
  loop?: number;
  onFrameEncoded?: (done: number, total: number) => void;
}): Uint8Array {
  const { frames, width, height, delayCs, maxColors = 192, loop = 0, onFrameEncoded } = params;
  if (frames.length === 0) throw new Error('At least one frame is required.');
  if (width <= 0 || height <= 0 || width > 4096 || height > 4096) {
    throw new Error('Invalid GIF dimensions.');
  }

  const writer = new ByteWriter();
  // Header
  writer.writeAscii('GIF89a');
  // Logical Screen Descriptor (no global color table; each frame carries a crisp local palette)
  writer.writeU16LE(width);
  writer.writeU16LE(height);
  writer.writeByte(0x70); // GCT flag=0, color res=7 (8-bit), sort=0, GCT size=0
  writer.writeByte(0x00); // background color index
  writer.writeByte(0x00); // pixel aspect ratio

  // NETSCAPE2.0 looping extension (0 = loop forever)
  writer.writeBytes([0x21, 0xff, 0x0b]);
  writer.writeAscii('NETSCAPE2.0');
  writer.writeBytes([0x03, 0x01]);
  writer.writeU16LE(loop);
  writer.writeByte(0x00);

  const clampedDelay = Math.max(2, Math.min(6000, Math.round(delayCs)));
  for (let i = 0; i < frames.length; i += 1) {
    const rgba = frames[i]!;
    if (rgba.length !== width * height * 4) {
      throw new Error('Frame buffer size does not match GIF dimensions.');
    }

    const { palette, colorDepth, indices } = quantizeMedianCut(rgba, maxColors);
    const lctSizeBits = colorDepth - 1;

    // Graphic Control Extension
    writer.writeBytes([0x21, 0xf9, 0x04, 0x04]); // disposal=1 (do not dispose), no transparency
    writer.writeU16LE(clampedDelay);
    writer.writeBytes([0x00, 0x00]); // transparent color idx, terminator

    // Image Descriptor
    writer.writeByte(0x2c);
    writer.writeU16LE(0); // left
    writer.writeU16LE(0); // top
    writer.writeU16LE(width);
    writer.writeU16LE(height);
    writer.writeByte(0x80 | lctSizeBits); // LCT flag=1, interlace=0, sort=0, LCT size

    // Local Color Table
    writer.writeBytes(palette);

    // LZW Image Data
    writer.writeBytes(lzwEncode(indices, colorDepth));
    onFrameEncoded?.(i + 1, frames.length);
  }

  // GIF trailer
  writer.writeByte(0x3b);
  return writer.toUint8Array();
}

function waitForVideoEvent(video: HTMLVideoElement, eventName: string, timeoutMs = 8000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error(`Video ${eventName} timed out.`));
    }, timeoutMs);
    const onOk = () => {
      cleanup();
      resolve();
    };
    const onErr = () => {
      cleanup();
      reject(new Error('Could not decode video stream in browser.'));
    };
    const cleanup = () => {
      window.clearTimeout(timer);
      video.removeEventListener(eventName, onOk);
      video.removeEventListener('error', onErr);
    };
    video.addEventListener(eventName, onOk, { once: true });
    video.addEventListener('error', onErr, { once: true });
  });
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('GIF conversion cancelled.', 'AbortError');
  }
}

/**
 * Converts a same-origin /api/media video (or blob: video) into an animated GIF directly in the browser.
 */
export async function convertVideoUrlToGif(
  videoUrl: string,
  options: GifConvertOptions = {},
): Promise<GifConvertResult> {
  if (!videoUrl.startsWith('/api/media?') && !videoUrl.startsWith('blob:')) {
    throw new Error('Only same-origin preview videos can be converted to GIF.');
  }

  const fps = Math.min(MAX_FPS, Math.max(MIN_FPS, Math.round(options.fps ?? 10)));
  const maxColors = Math.min(256, Math.max(32, Math.round(options.maxColors ?? 192)));
  const requestedWidth = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(options.width ?? 360)));
  const startSec = Math.max(0, options.startSec ?? 0);
  const requestedDuration = Math.min(MAX_DURATION_SEC, Math.max(0.5, options.durationSec ?? 5));

  options.onProgress?.({ stage: 'loading', current: 0, total: 1 });
  checkAborted(options.signal);

  const res = await fetch(videoUrl, { credentials: 'include', signal: options.signal });
  if (!res.ok) throw new Error(`Could not load video (HTTP ${res.status}).`);
  const contentLength = Number.parseInt(res.headers.get('content-length') ?? '0', 10);
  if (Number.isFinite(contentLength) && contentLength > MAX_VIDEO_BYTES) {
    throw new Error('Video exceeds 50 MB conversion limit.');
  }
  const videoBlob = await res.blob();
  if (videoBlob.size > MAX_VIDEO_BYTES) {
    throw new Error('Video exceeds 50 MB conversion limit.');
  }

  checkAborted(options.signal);

  const objectUrl = URL.createObjectURL(videoBlob);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.crossOrigin = 'anonymous';

  try {
    video.src = objectUrl;
    if (video.readyState < 1) {
      await waitForVideoEvent(video, 'loadedmetadata');
    }
    if (!Number.isFinite(video.duration) || video.duration <= 0) {
      throw new Error('Video duration could not be detected.');
    }

    const naturalW = video.videoWidth || requestedWidth;
    const naturalH = video.videoHeight || Math.round((requestedWidth * 9) / 16);
    const outW = Math.min(requestedWidth, naturalW);
    const outH = Math.max(2, Math.round((naturalH / naturalW) * outW));

    const safeStart = Math.min(startSec, Math.max(0, video.duration - 0.25));
    const safeDuration = Math.min(requestedDuration, Math.max(0.25, video.duration - safeStart));
    const frameCount = Math.min(MAX_FRAMES, Math.max(2, Math.round(safeDuration * fps)));
    const delayCs = Math.max(2, Math.round(100 / fps));

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas 2D context unavailable.');

    const frames: Uint8ClampedArray[] = [];
    for (let i = 0; i < frameCount; i += 1) {
      checkAborted(options.signal);
      const targetTime = Math.min(video.duration - 0.02, safeStart + i / fps);
      if (Math.abs(video.currentTime - targetTime) > 0.01) {
        const seekPromise = waitForVideoEvent(video, 'seeked');
        video.currentTime = targetTime;
        await seekPromise;
      }
      ctx.drawImage(video, 0, 0, outW, outH);
      const imgData = ctx.getImageData(0, 0, outW, outH);
      frames.push(new Uint8ClampedArray(imgData.data));
      options.onProgress?.({ stage: 'capturing', current: i + 1, total: frameCount });
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    }

    checkAborted(options.signal);
    const gifBytes = encodeGif89a({
      frames,
      width: outW,
      height: outH,
      delayCs,
      maxColors,
      loop: 0,
      onFrameEncoded: (done, total) => {
        options.onProgress?.({ stage: 'encoding', current: done, total });
      },
    });

    const blob = new Blob([gifBytes.buffer as ArrayBuffer], { type: 'image/gif' });
    return {
      blob,
      width: outW,
      height: outH,
      frameCount: frames.length,
      durationSec: Number(safeDuration.toFixed(2)),
      sizeBytes: blob.size,
    };
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(objectUrl);
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
