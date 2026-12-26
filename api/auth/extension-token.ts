import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  EXTENSION_TOKEN_TTL_SECONDS,
  authenticateRequest,
  getSessionSecret,
  signToken,
  type SessionPayload,
} from '../_lib/auth.js';
import { applyCors, applySecurityHeaders, isCsrfSafe } from '../_lib/security.js';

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
  if (!session || session.scope !== 'web') {
    res.status(401).json({ error: 'Sign in on the web app first to mint an extension token.' });
    return;
  }

  const secret = getSessionSecret();
  if (!secret) {
    res.status(503).json({ error: 'Server secret not configured.' });
    return;
  }

  const now = Math.floor(Date.now() / 1000);
  const extPayload: SessionPayload = {
    sub: session.sub,
    name: session.name,
    role: session.role,
    provider: session.provider,
    scope: 'ext',
    iat: now,
    exp: now + EXTENSION_TOKEN_TTL_SECONDS,
  };
  const token = signToken(extPayload, secret);
  res.status(200).json({
    ok: true,
    token,
    expiresAt: extPayload.exp * 1000,
    note: 'Valid for 24 hours. Scoped only to extension requests.',
  });
}
