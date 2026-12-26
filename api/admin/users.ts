import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  addRuntimeAllowedEmail,
  authenticateRequest,
  getAdminEmails,
  getAuthCapabilities,
  getEffectiveAllowedEmails,
  isAdminEmail,
  isValidEmail,
  normalizeEmail,
  parseConfiguredUsers,
  removeRuntimeAllowedEmail,
} from '../_lib/auth.js';
import { applyCors, applySecurityHeaders, getJsonBody, isCsrfSafe } from '../_lib/security.js';

function buildAdminSnapshot() {
  const effective = getEffectiveAllowedEmails();
  const passwordUsers = parseConfiguredUsers().map((u) => ({
    email: u.email,
    name: u.name,
    role: isAdminEmail(u.email) || u.role === 'admin' ? 'admin' : 'member',
  }));
  return {
    ok: true,
    admins: getAdminEmails(),
    passwordUsers,
    allowedEmails: effective.combined,
    envAllowedEmails: effective.envEmails,
    runtimeAdded: effective.runtimeAdded,
    runtimeBlocked: effective.runtimeBlocked,
    vercelEnvValue: effective.combined.join(','),
    capabilities: getAuthCapabilities(),
  };
}

export default function handler(req: VercelRequest, res: VercelResponse): void {
  applySecurityHeaders(res);
  const corsOk = applyCors(req, res);
  if (req.method === 'OPTIONS') {
    res.status(corsOk ? 204 : 403).end();
    return;
  }

  const session = authenticateRequest(req);
  if (!session) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (session.role !== 'admin') {
    res.status(403).json({ error: 'Admin privileges required.' });
    return;
  }

  if (req.method === 'GET') {
    res.status(200).json(buildAdminSnapshot());
    return;
  }

  if (req.method === 'POST') {
    if (!isCsrfSafe(req)) {
      res.status(403).json({ error: 'Blocked by CSRF origin policy.' });
      return;
    }

    const body = getJsonBody(req, 4096);
    if (!body.ok || !body.data) {
      res.status(400).json({ error: body.error ?? 'Invalid JSON body.' });
      return;
    }

    const action = body.data.action === 'remove' ? 'remove' : body.data.action === 'add' ? 'add' : '';
    const rawEmail = typeof body.data.email === 'string' ? body.data.email : '';
    const email = normalizeEmail(rawEmail);

    if (!action) {
      res.status(400).json({ error: 'Action must be "add" or "remove".' });
      return;
    }
    if (!isValidEmail(email)) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }
    if (action === 'remove' && isAdminEmail(email)) {
      res.status(400).json({ error: 'Admin email cannot be removed from the dashboard. Update ADMIN_EMAILS in Vercel instead.' });
      return;
    }

    if (action === 'add') {
      addRuntimeAllowedEmail(email);
    } else {
      removeRuntimeAllowedEmail(email);
    }

    res.status(200).json({
      ...buildAdminSnapshot(),
      note: 'Updated live for this session instance. Copy the updated ALLOWED_EMAILS value into Vercel Environment Variables and redeploy to persist permanently across restarts.',
    });
    return;
  }

  res.setHeader('Allow', 'GET, POST, OPTIONS');
  res.status(405).json({ error: 'Method not allowed.' });
}
