import type { VercelRequest, VercelResponse } from '@vercel/node';
import { authenticateRequest, getSessionSecret, parseConfiguredUsers } from '../_lib/auth.js';
import { applyCors, applySecurityHeaders } from '../_lib/security.js';

export default function handler(req: VercelRequest, res: VercelResponse): void {
  applySecurityHeaders(res);
  const corsOk = applyCors(req, res);
  if (req.method === 'OPTIONS') {
    res.status(corsOk ? 204 : 403).end();
    return;
  }
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET, OPTIONS');
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }

  const configured = Boolean(getSessionSecret()) && parseConfiguredUsers().length > 0;
  const session = authenticateRequest(req);
  if (!session) {
    res.status(200).json({ authenticated: false, configured });
    return;
  }

  res.status(200).json({
    authenticated: true,
    configured,
    user: {
      email: session.sub,
      name: session.name,
      scope: session.scope,
    },
    expiresAt: session.exp * 1000,
  });
}
