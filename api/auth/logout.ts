import type { VercelRequest, VercelResponse } from '@vercel/node';
import { clearSessionCookie } from '../_lib/auth.js';
import { applyCors, applySecurityHeaders, isCsrfSafe, isHttpsRequest } from '../_lib/security.js';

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

  res.setHeader('Set-Cookie', clearSessionCookie(isHttpsRequest(req)));
  res.status(200).json({ ok: true });
}
