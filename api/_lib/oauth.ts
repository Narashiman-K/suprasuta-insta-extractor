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

const MICROSOFT_CONSUMER_TENANT_ID = '9188040d-6c67-4c5b-b112-36a304b66dad';
const MULTI_TENANT_ALIASES = new Set(['common', 'organizations', 'consumers']);

export function getRequestOrigin(req: VercelRequest): string {
  const configured = (process.env.APP_ORIGIN ?? '').trim();
  if (configured) {
    try {
      const u = new URL(configured);
      if (u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === 'localhost')) {
        return u.origin;
      }
    } catch {
      // Fall through to strict host validation
    }
  }

  const protoHeader = req.headers['x-forwarded-proto'];
  const proto = protoHeader === 'https' || process.env.VERCEL ? 'https' : 'http';
  const rawHost = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
  const validHost = /^[a-zA-Z0-9.-]+(?::\d{1,5})?$/.test(rawHost) && !rawHost.includes('..') ? rawHost : 'localhost:3000';
  return `${proto}://${validHost}`;
}

export interface IdTokenValidationResult {
  ok: boolean;
  email?: string;
  name?: string;
  emailVerified?: boolean;
  reason?: string;
}

/**
 * Validates OIDC id_token claims received over the direct HTTPS back-channel token exchange
 * (client_secret + PKCE S256). Checks issuer, audience, expiry, and email verification.
 */
export function validateIdTokenClaims(params: {
  provider: OAuthProvider;
  claims: Record<string, unknown> | null;
  clientId: string;
  microsoftTenant?: string;
  nowSec?: number;
}): IdTokenValidationResult {
  const { provider, claims, clientId, microsoftTenant = 'common', nowSec = Math.floor(Date.now() / 1000) } = params;
  if (!claims || typeof claims !== 'object') {
    return { ok: false, reason: 'missing_claims' };
  }

  const aud = claims.aud;
  const audMatches =
    (typeof aud === 'string' && aud === clientId) || (Array.isArray(aud) && aud.includes(clientId));
  if (!audMatches) {
    return { ok: false, reason: 'invalid_audience' };
  }

  const exp = typeof claims.exp === 'number' ? claims.exp : Number.NaN;
  if (!Number.isFinite(exp) || exp < nowSec - 60) {
    return { ok: false, reason: 'token_expired' };
  }

  const iss = typeof claims.iss === 'string' ? claims.iss.trim() : '';
  if (provider === 'google') {
    if (iss !== 'https://accounts.google.com' && iss !== 'accounts.google.com') {
      return { ok: false, reason: 'invalid_issuer' };
    }
    const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
    const name = typeof claims.name === 'string' ? claims.name.slice(0, 60) : email.split('@')[0] || 'Member';
    return { ok: true, email, name, emailVerified: claims.email_verified === true };
  }

  // Microsoft Entra ID v2.0 issuer check
  const tid = typeof claims.tid === 'string' ? claims.tid.trim().toLowerCase() : '';
  if (!tid || !/^[0-9a-f-]{36}$/.test(tid)) {
    return { ok: false, reason: 'invalid_tenant' };
  }
  const expectedIss = `https://login.microsoftonline.com/${tid}/v2.0`;
  if (iss.toLowerCase() !== expectedIss) {
    return { ok: false, reason: 'invalid_issuer' };
  }

  const pinnedTenant = microsoftTenant.trim().toLowerCase();
  const isPinnedSingleTenant = Boolean(pinnedTenant) && !MULTI_TENANT_ALIASES.has(pinnedTenant);
  if (isPinnedSingleTenant && tid !== pinnedTenant) {
    return { ok: false, reason: 'tenant_mismatch' };
  }

  const rawEmail =
    typeof claims.email === 'string'
      ? claims.email
      : typeof claims.preferred_username === 'string'
        ? claims.preferred_username
        : '';
  const email = rawEmail.trim().toLowerCase();
  const name = typeof claims.name === 'string' ? claims.name.slice(0, 60) : email.split('@')[0] || 'Member';

  // Require explicit verified signal on multi-tenant Entra ID logins;
  // allow pinned single-tenant directories or Microsoft's personal MSA tenant.
  const hasVerifiedClaim =
    claims.email_verified === true ||
    claims.xms_edov === true ||
    claims.xms_edov === '1' ||
    claims.xms_edov === 1;
  const emailVerified = Boolean(email) && (hasVerifiedClaim || isPinnedSingleTenant || tid === MICROSOFT_CONSUMER_TENANT_ID);

  return { ok: true, email, name, emailVerified };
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
