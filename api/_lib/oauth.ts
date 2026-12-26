// Zero-dependency OAuth 2.0 + PKCE (S256) helpers for Google & Microsoft Entra ID
// Security: cryptographic state + PKCE code_verifier stored in HMAC-signed HttpOnly cookie.

import crypto from 'node:crypto';
import type { VercelRequest } from '@vercel/node';

export type OAuthProvider = 'google' | 'microsoft';

export interface OAuthStatePayload {
  p: OAuthProvider;
  st: string; // CSRF state nonce
  cv: string; // PKCE code verifier
  exp: number;
}

export function generatePkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function generateStateNonce(): string {
  return crypto.randomBytes(24).toString('base64url');
}

export function getRequestOrigin(req: VercelRequest): string {
  const protoHeader = req.headers['x-forwarded-proto'];
  const proto = protoHeader === 'https' || process.env.VERCEL ? 'https' : 'http';
  const host = typeof req.headers.host === 'string' ? req.headers.host : 'localhost:3000';
  // Allow only sane hostname characters
  const safeHost = host.replace(/[^a-zA-Z0-9.:-]/g, '');
  return `${proto}://${safeHost}`;
}

export function buildAuthorizationUrl(params: {
  provider: OAuthProvider;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  microsoftTenant?: string;
}): string {
  if (params.provider === 'google') {
    const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    u.searchParams.set('client_id', params.clientId);
    u.searchParams.set('redirect_uri', params.redirectUri);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', 'openid email profile');
    u.searchParams.set('state', params.state);
    u.searchParams.set('code_challenge', params.codeChallenge);
    u.searchParams.set('code_challenge_method', 'S256');
    u.searchParams.set('prompt', 'select_account');
    return u.toString();
  }

  const tenant = encodeURIComponent(params.microsoftTenant ?? 'common');
  const u = new URL(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`);
  u.searchParams.set('client_id', params.clientId);
  u.searchParams.set('redirect_uri', params.redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('response_mode', 'query');
  u.searchParams.set('scope', 'openid email profile User.Read');
  u.searchParams.set('state', params.state);
  u.searchParams.set('code_challenge', params.codeChallenge);
  u.searchParams.set('code_challenge_method', 'S256');
  u.searchParams.set('prompt', 'select_account');
  return u.toString();
}

export function decodeJwtPayloadUnverified(jwt: string): Record<string, unknown> | null {
  const parts = jwt.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}
