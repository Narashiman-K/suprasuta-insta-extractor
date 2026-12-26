import type { VercelRequest, VercelResponse } from '@vercel/node';
import { authenticateRequest } from './_lib/auth.js';
import { applyCors, applySecurityHeaders, getJsonBody, isCsrfSafe } from './_lib/security.js';
import { extractInstagramUrlsFromText } from './_lib/urlSafety.js';

export default function handler(req: VercelRequest, res: VercelResponse): void {
  applySecurityHeaders(res);
  const corsOk = applyCors(req, res);
  if (req.method === 'OPTIONS') {
    res.status(corsOk ? 204 : 403).end();
    return;
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }
  if (!isCsrfSafe(req)) {
    res.status(403).json({ error: 'Blocked by CSRF origin policy.' });
    return;
  }

  const session = authenticateRequest(req);
  if (!session) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  const body = getJsonBody(req, 64 * 1024);
  if (!body.ok || !body.data) {
    res.status(400).json({ error: body.error ?? 'Invalid request body.' });
    return;
  }

  const text = typeof body.data.text === 'string' ? body.data.text : '';
  const result = extractInstagramUrlsFromText(text, 100);
  res.status(200).json({ ok: true, ...result });
}
