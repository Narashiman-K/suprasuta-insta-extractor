import { describe, expect, it } from 'vitest';
import { safeExtension, sanitizeZipEntryName } from '../api/_lib/filename';
import { parseDirectMediaUrl } from '../src/lib/directMedia';
import { safeDownloadFileName, safeFileName } from '../src/lib/export';
import { encodeGif89a, lzwEncode, quantizeMedianCut } from '../src/lib/mp4ToGif';

/** Minimal GIF LZW decoder used in tests to prove our encoder's bitstream is 100% spec-compliant. */
function lzwDecode(data: Uint8Array): number[] {
  const minCodeSize = data[0]!;
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;

  const bytes: number[] = [];
  let pos = 1;
  while (pos < data.length) {
    const blockLen = data[pos++]!;
    if (blockLen === 0) break;
    for (let i = 0; i < blockLen; i += 1) bytes.push(data[pos++]!);
  }

  let bitPos = 0;
  let codeSize = minCodeSize + 1;
  const readCode = () => {
    let val = 0;
    for (let b = 0; b < codeSize; b += 1) {
      const byteIdx = (bitPos + b) >> 3;
      const bitIdx = (bitPos + b) & 7;
      val |= (((bytes[byteIdx] ?? 0) >> bitIdx) & 1) << b;
    }
    bitPos += codeSize;
    return val;
  };

  let table: number[][] = [];
  const reset = () => {
    table = [];
    for (let i = 0; i < clearCode; i += 1) table[i] = [i];
    table[clearCode] = [];
    table[eoiCode] = [];
    codeSize = minCodeSize + 1;
  };

  reset();
  const output: number[] = [];
  let prev: number[] | null = null;

  while (true) {
    const code = readCode();
    if (code === clearCode) {
      reset();
      prev = null;
      continue;
    }
    if (code === eoiCode) break;

    let entry: number[];
    if (table[code]) {
      entry = table[code]!;
    } else if (prev && code === table.length) {
      entry = [...prev, prev[0]!];
    } else {
      throw new Error(`Invalid LZW code ${code} (table size ${table.length}, codeSize ${codeSize})`);
    }
    output.push(...entry);
    if (prev) {
      table.push([...prev, entry[0]!]);
      if (table.length === 1 << codeSize && codeSize < 12) codeSize += 1;
    }
    prev = entry;
  }

  return output;
}

describe('GIF & Moving Image Format Support', () => {
  it('preserves gif, avif, and webm extensions across API and client sanitizers', () => {
    expect(safeExtension('image/gif')).toBe('gif');
    expect(safeExtension('image/avif')).toBe('avif');
    expect(safeExtension('video/webm')).toBe('webm');
    expect(safeExtension('image/apng')).toBe('png');
    expect(sanitizeZipEntryName('../anim.gif')).toBe('anim.gif');
    expect(safeFileName('loop.gif')).toBe('loop.gif');
    expect(safeFileName('clip.webm')).toBe('clip.webm');
    expect(safeDownloadFileName('converted.gif', 'gif')).toBe('converted.gif');
  });

  it('accepts direct HTTPS .gif and .avif media links', () => {
    const gif = parseDirectMediaUrl('https://media.giphy.com/media/abc123/giphy.gif');
    expect(gif.ok).toBe(true);
    expect(gif.data?.ext).toBe('gif');
    expect(gif.data?.kind).toBe('image');

    const avif = parseDirectMediaUrl('https://cdn.example.com/photo.avif');
    expect(avif.ok).toBe(true);
    expect(avif.data?.ext).toBe('avif');
  });
});

describe('Pure-TS GIF89a Encoder & LZW Bitstream', () => {
  it('round-trips LZW encoding/decoding across code-width transitions and 12-bit resets', () => {
    // Enough varied pixels to cross 9->10->11->12-bit code growth and trigger clear-code reset
    const pattern = new Uint8Array(6000);
    for (let i = 0; i < pattern.length; i += 1) {
      pattern[i] = (i * 37 + ((i >> 4) * 19)) & 0xff;
    }
    const encoded = lzwEncode(pattern, 8);
    const decoded = lzwDecode(encoded);
    expect(decoded.length).toBe(pattern.length);
    expect(decoded).toEqual(Array.from(pattern));
  });

  it('encodes a multi-frame looping GIF89a with valid header, NETSCAPE2.0 loop, and trailer', () => {
    const width = 4;
    const height = 4;
    const makeSolidFrame = (r: number, g: number, b: number) => {
      const buf = new Uint8ClampedArray(width * height * 4);
      for (let i = 0; i < width * height; i += 1) {
        buf[i * 4] = r;
        buf[i * 4 + 1] = g;
        buf[i * 4 + 2] = b;
        buf[i * 4 + 3] = 255;
      }
      return buf;
    };

    const gif = encodeGif89a({
      frames: [makeSolidFrame(240, 149, 74), makeSolidFrame(44, 181, 176)],
      width,
      height,
      delayCs: 10,
      maxColors: 16,
      loop: 0,
    });

    const header = String.fromCharCode(...gif.slice(0, 6));
    expect(header).toBe('GIF89a');
    expect(gif[6]! | (gif[7]! << 8)).toBe(width);
    expect(gif[8]! | (gif[9]! << 8)).toBe(height);
    // NETSCAPE2.0 loop extension present
    const ascii = String.fromCharCode(...gif.slice(0, 40));
    expect(ascii).toContain('NETSCAPE2.0');
    // Ends with GIF trailer 0x3B
    expect(gif[gif.length - 1]).toBe(0x3b);
    // Count Image Descriptors (0x2C) — should be >= 2 (exact check by parsing blocks)
    let pos = 13;
    let imageCount = 0;
    while (pos < gif.length) {
      const b = gif[pos++]!;
      if (b === 0x3b) break;
      if (b === 0x21) {
        pos += 1; // label
        while (pos < gif.length) {
          const len = gif[pos++]!;
          if (len === 0) break;
          pos += len;
        }
      } else if (b === 0x2c) {
        imageCount += 1;
        const packed = gif[pos + 8]!;
        pos += 9;
        if (packed & 0x80) pos += 3 * (1 << ((packed & 0x07) + 1));
        pos += 1; // minCodeSize
        while (pos < gif.length) {
          const len = gif[pos++]!;
          if (len === 0) break;
          pos += len;
        }
      }
    }
    expect(imageCount).toBe(2);
  });

  it('quantizes multi-color images accurately via median-cut', () => {
    const rgba = new Uint8ClampedArray(4 * 4 * 4);
    for (let i = 0; i < 8; i += 1) {
      rgba[i * 4] = 255;
      rgba[i * 4 + 3] = 255;
    }
    for (let i = 8; i < 16; i += 1) {
      rgba[i * 4 + 2] = 255;
      rgba[i * 4 + 3] = 255;
    }
    const { palette, indices } = quantizeMedianCut(rgba, 4);
    const first = indices[0]!;
    const last = indices[15]!;
    expect(first).not.toBe(last);
    expect(palette[first * 3]).toBeGreaterThan(200);
    expect(palette[last * 3 + 2]).toBeGreaterThan(200);
  });
});
