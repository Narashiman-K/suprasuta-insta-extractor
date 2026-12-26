import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  OAUTH_STATE_COOKIE_NAME,
  createCookie,
  getGoogleOAuthConfig,
  getMicrosoftOAuthConfig,
  getSessionSecret,
  signToken,
} from '../../_lib/auth.js';
import {
  buildAuthorizationUrl,
  generatePkcePair,
  generateStateNonce,
  getRequestOrigin,
  type OAuthProvider,
  type OAuthStatePayload,
} from '../../_lib/oauth.js';
import { applySecurityHeaders, isHttpsRequest } from '../../_lib/security.js';

export default function handler(req: VercelRequest, res: VercelResponse): void {
  applySecurityHeaders(res);
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }

  const secret = getSessionSecret();
  if (!secret) {
    res.redirect(302, '/?auth_error=not_configured');
    return;
  }

  const providerRaw = typeof req.query.provider === 'string' ? req.query.provider.toLowerCase() : '';
  if (providerRaw !== 'google' && providerRaw !== 'microsoft') {
    res.redirect(302, '/?auth_error=invalid_provider');
    return;
  }
  const provider: OAuthProvider = providerRaw;
  const origin = getRequestOrigin(req);
  const redirectUri = `${origin}/api/auth/oauth/callback`;

  let clientId = '';
  let microsoftTenant: string | undefined;
  if (provider === 'google') {
    const cfg = getGoogleOAuthConfig();
    if (!cfg) {
      res.redirect(302, '/?auth_error=google_not_configured');
      return;
    }
    clientId = cfg.clientId;
  } else {
    const cfg = getMicrosoftOAuthConfig();
    if (!cfg) {
      res.redirect(302, '/?auth_error=microsoft_not_configured');
      return;
    }
    clientId = cfg.clientId;
    microsoftTenant = cfg.tenant;
  }

  const state = generateStateNonce();
  const { verifier, challenge } = generatePkcePair();
  const statePayload: OAuthStatePayload = {
    p: provider,
    st: state,
    cv: verifier,
    exp: Math.floor(Date.now() / 1000) + 600, // 10 min
  };
  const signedState = signToken(statePayload, secret);
  res.setHeader(
    'Set-Cookie',
    createCookie(OAUTH_STATE_COOKIE_NAME, signedState, isHttpsRequest(req), 600, 'Lax'),
  );

  const authUrl = buildAuthorizationUrl({
    provider,
    clientId,
    redirectUri,
    state,
    codeChallenge: challenge,
    microsoftTenant,
  });
  res.redirect(302, authUrl);
}
