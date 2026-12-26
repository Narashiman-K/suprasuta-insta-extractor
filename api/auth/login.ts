import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  SESSION_TTL_SECONDS,
  createSessionCookie,
  getSessionSecret,
  isAdminEmail,
  isAllowedMemberEmail,
  isEmailOnlyLoginEnabled,
  isValidEmail,
  normalizeEmail,
  parseConfiguredUsers,
  signToken,
  verifyPassword,
  type SessionPayload,
  type UserRole,
} from '../_lib/auth.js';
import {
  applyCors,
  applySecurityHeaders,
  envInt,
  getClientIp,
  getJsonBody,
  isCsrfSafe,
  isHttpsRequest,
  loginLimiter,
} from '../_lib/security.js';

// Pre-computed dummy hash to equalize timing when email is not found (anti-enumeration)
const DUMMY_HASH =
  'scrypt$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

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

  const ip = getClientIp(req);
  const limit = envInt('RATE_LIMIT_LOGIN_PER_MIN', 8, 2, 60);
  const rl = loginLimiter.check(`login:${ip}`, limit, 60_000);
  if (!rl.allowed) {
    res.setHeader('Retry-After', String(Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000))));
    res.status(429).json({ error: 'Too many sign-in attempts. Please wait a minute and try again.' });
    return;
  }

  const secret = getSessionSecret();
  if (!secret) {
    res.status(503).json({
      error: 'Server authentication is not configured yet. Set SESSION_SECRET (24+ chars) in Vercel environment variables and redeploy.',
    });
    return;
  }

  const body = getJsonBody(req, 4096);
  if (!body.ok || !body.data) {
    res.status(400).json({ error: body.error ?? 'Invalid request.' });
    return;
  }

  const mode = body.data.mode === 'email' ? 'email' : 'password';
  const email = typeof body.data.email === 'string' ? normalizeEmail(body.data.email) : '';
  if (!isValidEmail(email)) {
    res.status(400).json({ error: 'Please enter a valid email address.' });
    return;
  }

  const now = Math.floor(Date.now() / 1000);

  // Mode 1: Opt-in passwordless allowlist login for NON-ADMIN members only
  if (mode === 'email') {
    if (!isEmailOnlyLoginEnabled()) {
      res.status(403).json({
        error: 'Email-only sign-in is disabled. Set ALLOW_EMAIL_ONLY_LOGIN=true in Vercel or use Google/Microsoft/Password sign-in.',
      });
      return;
    }

    // Security invariant: Admin accounts can NEVER authenticate with email-only mode!
    if (isAdminEmail(email)) {
      res.status(403).json({
        error: 'Admin accounts require password or verified Google/Microsoft sign-in. Switch to the Admin Login tab.',
      });
      return;
    }

    if (!isAllowedMemberEmail(email)) {
      res.status(403).json({
        error: 'This email is not approved yet. Ask the admin to add your email to ALLOWED_EMAILS.',
      });
      return;
    }

    const displayName = email.split('@')[0]?.slice(0, 40) || 'Member';
    const payload: SessionPayload = {
      sub: email,
      name: displayName,
      role: 'member',
      provider: 'email',
      scope: 'web',
      iat: now,
      exp: now + SESSION_TTL_SECONDS,
    };
    const token = signToken(payload, secret);
    res.setHeader('Set-Cookie', createSessionCookie(token, isHttpsRequest(req), SESSION_TTL_SECONDS));
    res.status(200).json({
      ok: true,
      user: { email, name: displayName, role: 'member', provider: 'email' },
      expiresAt: payload.exp * 1000,
    });
    return;
  }

  // Mode 2: Password (scrypt) login — mandatory for Admin accounts
  const users = parseConfiguredUsers();
  if (users.length === 0) {
    res.status(503).json({
      error: 'No password accounts configured. Set APP_USERS_JSON or ADMIN_PASSWORD_HASH in Vercel environment variables and redeploy.',
    });
    return;
  }

  const password = typeof body.data.password === 'string' ? body.data.password : '';
  if (!password || password.length > 256) {
    res.status(400).json({ error: 'Please enter a valid passphrase.' });
    return;
  }

  const user = users.find((u) => u.email === email);
  const valid = user ? verifyPassword(password, user.hash) : (verifyPassword(password, DUMMY_HASH), false);
  if (!user || !valid) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }

  const role: UserRole = isAdminEmail(user.email) || user.role === 'admin' ? 'admin' : 'member';
  const payload: SessionPayload = {
    sub: user.email,
    name: user.name,
    role,
    provider: 'password',
    scope: 'web',
    iat: now,
    exp: now + SESSION_TTL_SECONDS,
  };
  const token = signToken(payload, secret);
  res.setHeader('Set-Cookie', createSessionCookie(token, isHttpsRequest(req), SESSION_TTL_SECONDS));
  res.status(200).json({
    ok: true,
    user: { email: user.email, name: user.name, role, provider: 'password' },
    expiresAt: payload.exp * 1000,
  });
}
