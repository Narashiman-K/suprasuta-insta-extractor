import { describe, expect, it } from 'vitest';
import {
  buildMediaFilename,
  safeExtension,
  sanitizeCsvCell,
  sanitizeSegment,
  sanitizeZipEntryName,
  slugifyCaptionTitle,
} from '../api/_lib/filename';
import { safeDownloadFileName, safeFileName, slugifyCaptionTitle as clientSlugify } from '../src/lib/export';

describe('Filename Sanitization & Zip-Slip Defense', () => {
  it('strips path traversal, separators, and null bytes', () => {
    expect(sanitizeSegment('../../etc/passwd\u0000', 'fallback')).toBe('etc_passwd');
    expect(sanitizeZipEntryName('../../evil.exe')).toBe('evil.jpg');
    expect(sanitizeZipEntryName('C:\\Windows\\System32\\cmd.php')).toBe('cmd.jpg');
  });

  it('neutralizes Windows reserved device names', () => {
    expect(sanitizeSegment('CON', 'safe')).toBe('safe');
    expect(sanitizeSegment('nul', 'safe')).toBe('safe');
    expect(sanitizeSegment('COM1', 'safe')).toBe('safe');
    expect(sanitizeSegment('LPT9', 'safe')).toBe('safe');
  });

  it('enforces strict extension allowlist', () => {
    expect(safeExtension('image/jpeg')).toBe('jpg');
    expect(safeExtension('image/png')).toBe('png');
    expect(safeExtension('video/mp4')).toBe('mp4');
    expect(safeExtension('svg')).toBe('jpg'); // blocks SVG XSS
    expect(safeExtension('html')).toBe('jpg');
    expect(safeExtension('exe')).toBe('jpg');
  });

  it('preserves .zip, .json, and .csv download extensions while blocking unsafe types', () => {
    expect(safeDownloadFileName('suprasuta_media_2026-12-26.zip')).toBe('suprasuta_media_2026-12-26.zip');
    expect(safeDownloadFileName('../../evil_bundle.zip')).toBe('evil_bundle.zip');
    expect(safeDownloadFileName('metadata.json', 'json')).toBe('metadata.json');
    expect(safeDownloadFileName('metadata.csv', 'csv')).toBe('metadata.csv');
    expect(safeDownloadFileName('payload.exe', 'zip')).toBe('payload.zip');
    expect(safeDownloadFileName('payload.html', 'zip')).toBe('payload.zip');
    expect(safeFileName('photo.jpg')).toBe('photo.jpg');
  });

  it('generates readable underscore content-based filenames and skips CTA bait lines', () => {
    const caption = '1,234 likes, 56 comments - ai_notes on December 26, 2026: "Top 5 Free AI Agents to Build Apps in 2026 🚀 #ai #coding https://example.com"';
    expect(slugifyCaptionTitle(caption, 48)).toBe('Top_5_Free_AI_Agents_to_Build_Apps_in_2026');
    expect(clientSlugify(caption, 48)).toBe('Top_5_Free_AI_Agents_to_Build_Apps_in_2026');

    const ctaCaption = 'Want pdf? Comment "pdf" below 👇\nGuardrails in Agentic AI\n#ai #agents';
    expect(slugifyCaptionTitle(ctaCaption, 48)).toBe('Guardrails_in_Agentic_AI');
    expect(clientSlugify(ctaCaption, 48)).toBe('Guardrails_in_Agentic_AI');

    const dateCaption = 'margo_originals on December 24, 2026: "Mobility & Posture Stretch Routine"';
    expect(slugifyCaptionTitle(dateCaption, 48)).toBe('Mobility_Posture_Stretch_Routine');
    expect(clientSlugify(dateCaption, 48)).toBe('Mobility_Posture_Stretch_Routine');

    expect(
      buildMediaFilename({
        username: 'ai_notes',
        shortcode: 'DhNz0RCjU_K',
        caption,
        index: 1,
        total: 5,
        ext: 'jpg',
        template: 'smart_title',
      }),
    ).toBe('Top_5_Free_AI_Agents_to_Build_Apps_in_2026_01.jpg');

    expect(
      buildMediaFilename({
        username: 'ai_notes',
        shortcode: 'DhNz0RCjU_K',
        caption: '🚀🔥 #ai #reels', // no readable words -> falls back safely
        index: 1,
        total: 1,
        ext: 'mp4',
        template: 'smart_title',
      }),
    ).toBe('ai_notes_DhNz0RCjU_K_01.mp4');

    expect(slugifyCaptionTitle('<script>alert(1)</script> Prompt Engineering Guide')).toBe('Prompt_Engineering_Guide');
    expect(slugifyCaptionTitle('CON')).toBe('');
  });

  it('builds consistent naming templates', () => {
    expect(
      buildMediaFilename({
        username: 'ai.notes',
        shortcode: 'DhNz0RCjU_K',
        index: 2,
        total: 10,
        ext: 'jpg',
        template: 'user_code_index',
      }),
    ).toBe('ai_notes_DhNz0RCjU_K_02.jpg');

    expect(
      buildMediaFilename({
        username: 'ai_notes',
        shortcode: 'DhNz0RCjU_K',
        index: 1,
        total: 1,
        ext: 'mp4',
        template: 'date_user_code_index',
        dateIso: '2026-12-26T00:00:00Z',
      }),
    ).toBe('2026-12-26_ai_notes_DhNz0RCjU_K_01.mp4');
  });
});

describe('CSV Formula Injection Defense (CWE-1236)', () => {
  it('prefixes formula triggers with a single quote', () => {
    expect(sanitizeCsvCell("=CMD|' /C calc'!A0")).toBe(`"'=CMD|' /C calc'!A0"`);
    expect(sanitizeCsvCell('@SUM(1+1)')).toBe(`"'@SUM(1+1)"`);
    expect(sanitizeCsvCell('+1+1')).toBe(`"'+1+1"`);
    expect(sanitizeCsvCell('-2+3')).toBe(`"'-2+3"`);
    expect(sanitizeCsvCell('   =evil()')).toBe(`"'   =evil()"`);
  });

  it('escapes quotes safely for normal captions', () => {
    expect(sanitizeCsvCell('AI "notes" lesson 1')).toBe('"AI ""notes"" lesson 1"');
  });
});
