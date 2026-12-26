import type { VercelRequest, VercelResponse } from '@vercel/node';
import { authenticateRequest, getAuthCapabilities } from '../_lib/auth.js';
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

  const capabilities = getAuthCapabilities();
  const session = authenticateRequest(req);
  if (!session) {
    res.status(200).json({
      authenticated: false,
      configured: capabilities.configured,
      capabilities,
    });
    return;
  }

  res.status(200).json({
    authenticated: true,
    configured: capabilities.configured,
    capabilities,
    user: {
      email: session.sub,
      name: session.name,
      role: session.role,
      provider: session.provider,
      scope: session.scope,
    },
    expiresAt: session.exp * 1000,
  });
}
