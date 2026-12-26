import type { VercelRequest, VercelResponse } from '@vercel/node';
import { applySecurityHeaders } from './_lib/security.js';

export default function handler(_req: VercelRequest, res: VercelResponse): void {
  applySecurityHeaders(res);
  res.status(200).json({ ok: true, service: 'suprasuta-media-extractor', version: '20261226.3.0' });
}
