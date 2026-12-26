import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  SESSION_TTL_SECONDS,
  createSessionCookie,
  getSessionSecret,
  parseConfiguredUsers,
  signToken,
  verifyPassword,
  type SessionPayload,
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
const DUMMY_HASH = 'scrypt$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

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
  const users = parseConfiguredUsers();
  if (!secret || users.length === 0) {
    res.status(503).json({
      error: 'Server authentication is not configured yet. Set SESSION_SECRET and APP_USERS_JSON in Vercel environment variables.',
    });
    return;
  }

  const body = getJsonBody(req, 4096);
  if (!body.ok || !body.data) {
    res.status(400).json({ error: body.error ?? 'Invalid request.' });
    return;
  }

  const email = typeof body.data.email === 'string' ? body.data.email.trim().toLowerCase() : '';
  const password = typeof body.data.password === 'string' ? body.data.password : '';
  if (!email || !password || email.length > 160 || password.length > 256) {
    res.status(400).json({ error: 'Please enter a valid email and password.' });
    return;
  }

  const user = users.find((u) => u.email === email);
  const valid = user ? verifyPassword(password, user.hash) : (verifyPassword(password, DUMMY_HASH), false);
  if (!user || !valid) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }

  const now = Math.floor(Date.now() / 1000);
  const payload: SessionPayload = {
    sub: user.email,
    name: user.name,
    scope: 'web',
    iat: now,
    exp: now + SESSION_TTL_SECONDS,
  };
  const token = signToken(payload, secret);
  res.setHeader('Set-Cookie', createSessionCookie(token, isHttpsRequest(req), SESSION_TTL_SECONDS));
  res.status(200).json({
    ok: true,
    user: { email: user.email, name: user.name },
    expiresAt: payload.exp * 1000,
  });
}
