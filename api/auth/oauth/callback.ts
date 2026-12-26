import crypto from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  OAUTH_STATE_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  createCookie,
  createSessionCookie,
  getGoogleOAuthConfig,
  getMicrosoftOAuthConfig,
  getSessionSecret,
  isAdminEmail,
  isAllowedMemberEmail,
  isValidEmail,
  normalizeEmail,
  parseCookies,
  signToken,
  verifyToken,
  type SessionPayload,
  type UserRole,
} from '../../_lib/auth.js';
import {
  decodeJwtPayloadUnverified,
  getRequestOrigin,
  validateIdTokenClaims,
  type OAuthStatePayload,
} from '../../_lib/oauth.js';
import { applySecurityHeaders, isHttpsRequest } from '../../_lib/security.js';

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  applySecurityHeaders(res);
  const isSecure = isHttpsRequest(req);
  const clearStateCookie = createCookie(OAUTH_STATE_COOKIE_NAME, '', isSecure, 0, 'Lax');

  const secret = getSessionSecret();
  if (!secret) {
    res.setHeader('Set-Cookie', clearStateCookie);
    res.redirect(302, '/?auth_error=not_configured');
    return;
  }

  if (req.query.error) {
    res.setHeader('Set-Cookie', clearStateCookie);
    res.redirect(302, '/?auth_error=oauth_cancelled');
    return;
  }

  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const returnedState = typeof req.query.state === 'string' ? req.query.state : '';
  const cookies = parseCookies(req.headers.cookie);
  const stateCookie = cookies[OAUTH_STATE_COOKIE_NAME] ?? '';
  const statePayload = verifyToken<OAuthStatePayload>(stateCookie, secret);

  if (!code || !returnedState || !statePayload || !safeEqual(returnedState, statePayload.st)) {
    res.setHeader('Set-Cookie', clearStateCookie);
    res.redirect(302, '/?auth_error=invalid_state');
    return;
  }

  const origin = getRequestOrigin(req);
  const redirectUri = `${origin}/api/auth/oauth/callback`;
  const provider = statePayload.p;

  try {
    let email = '';
    let name = 'Member';
    let emailVerified = false;

    if (provider === 'google') {
      const cfg = getGoogleOAuthConfig();
      if (!cfg) {
        res.setHeader('Set-Cookie', clearStateCookie);
        res.redirect(302, '/?auth_error=google_not_configured');
        return;
      }

      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
          code_verifier: statePayload.cv,
        }),
      });
      if (!tokenRes.ok) throw new Error('Google token exchange failed');
      const tokenData = (await tokenRes.json()) as { id_token?: string };
      const claims = tokenData.id_token ? decodeJwtPayloadUnverified(tokenData.id_token) : null;
      const checked = validateIdTokenClaims({ provider: 'google', claims, clientId: cfg.clientId });
      if (!checked.ok) throw new Error(`Invalid Google id_token: ${checked.reason ?? 'unknown'}`);
      email = normalizeEmail(checked.email ?? '');
      name = checked.name ?? 'Member';
      emailVerified = checked.emailVerified === true;
    } else {
      const cfg = getMicrosoftOAuthConfig();
      if (!cfg) {
        res.setHeader('Set-Cookie', clearStateCookie);
        res.redirect(302, '/?auth_error=microsoft_not_configured');
        return;
      }

      const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(cfg.tenant)}/oauth2/v2.0/token`;
      const tokenRes = await fetch(tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
          code_verifier: statePayload.cv,
          scope: 'openid email profile User.Read',
        }),
      });
      if (!tokenRes.ok) throw new Error('Microsoft token exchange failed');
      const tokenData = (await tokenRes.json()) as { id_token?: string };
      const claims = tokenData.id_token ? decodeJwtPayloadUnverified(tokenData.id_token) : null;
      const checked = validateIdTokenClaims({
        provider: 'microsoft',
        claims,
        clientId: cfg.clientId,
        microsoftTenant: cfg.tenant,
      });
      if (!checked.ok) throw new Error(`Invalid Microsoft id_token: ${checked.reason ?? 'unknown'}`);
      email = normalizeEmail(checked.email ?? '');
      name = checked.name ?? 'Member';
      emailVerified = checked.emailVerified === true && isValidEmail(email);
    }

    if (!isValidEmail(email) || !emailVerified) {
      res.setHeader('Set-Cookie', clearStateCookie);
      res.redirect(302, '/?auth_error=email_unverified');
      return;
    }

    const admin = isAdminEmail(email);
    if (!admin && !isAllowedMemberEmail(email)) {
      res.setHeader('Set-Cookie', clearStateCookie);
      res.redirect(302, '/?auth_error=not_approved');
      return;
    }

    const now = Math.floor(Date.now() / 1000);
    const role: UserRole = admin ? 'admin' : 'member';
    const sessionPayload: SessionPayload = {
      sub: email,
      name,
      role,
      provider,
      scope: 'web',
      iat: now,
      exp: now + SESSION_TTL_SECONDS,
    };
    const token = signToken(sessionPayload, secret);
    res.setHeader('Set-Cookie', [clearStateCookie, createSessionCookie(token, isSecure, SESSION_TTL_SECONDS)]);
    res.redirect(302, '/');
  } catch {
    res.setHeader('Set-Cookie', clearStateCookie);
    res.redirect(302, '/?auth_error=oauth_failed');
  }
}
