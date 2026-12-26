// Invite-only & Admin authentication using scrypt password hashes + HMAC-SHA256 signed HttpOnly cookies
// Supports:
//   - scrypt password auth (mandatory for Admin accounts!)
//   - opt-in env-var email allowlist login (ALLOW_EMAIL_ONLY_LOGIN=true, non-admin members only)
//   - Google & Microsoft OAuth 2.0 + PKCE (auto-enables when client ID/secret env vars are configured)

import crypto from 'node:crypto';
import type { VercelRequest } from '@vercel/node';

export const SESSION_COOKIE_NAME = 'suprasuta_session';
export const OAUTH_STATE_COOKIE_NAME = 'suprasuta_oauth_state';
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 90; // 90 days ("Keep me signed in")
export const EXTENSION_TOKEN_TTL_SECONDS = 60 * 60 * 24; // 24 hours
export const DEFAULT_ADMIN_EMAIL = 'naraforapps@gmail.com';

export type UserRole = 'admin' | 'member';
export type AuthProvider = 'password' | 'email' | 'google' | 'microsoft';

export interface InviteUser {
  email: string;
  name: string;
  hash: string;
  role?: UserRole;
}

export interface SessionPayload {
  sub: string;
  name: string;
  role: UserRole;
  provider: AuthProvider;
  scope: 'web' | 'ext';
  iat: number;
  exp: number;
}

const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;

// Temporary in-process runtime additions from Admin UI (Vercel serverless resets on cold start;
// Admin UI also outputs the exact copy-paste ALLOWED_EMAILS string for permanent Vercel env config).
const runtimeAllowedEmails = new Set<string>();
const runtimeBlockedEmails = new Set<string>();

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidEmail(raw: string): boolean {
  const email = normalizeEmail(raw);
  return email.length >= 5 && email.length <= 160 && EMAIL_RE.test(email);
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('base64url');
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString('base64url');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = parts[1] ?? '';
  const expectedB64 = parts[2] ?? '';
  if (!salt || !expectedB64) return false;

  try {
    const expected = Buffer.from(expectedB64, 'base64url');
    const actual = crypto.scryptSync(password, salt, expected.length, { N: 16384, r: 8, p: 1 });
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function signToken<T extends object>(payload: T, secret: string): string {
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(encodedPayload).digest('base64url');
  return `${encodedPayload}.${sig}`;
}

export function verifyToken<T extends { exp?: number }>(
  token: string,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): T | null {
  if (typeof token !== 'string' || typeof secret !== 'string' || secret.length < 16) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return null;

  const encodedPayload = token.slice(0, dot);
  const sigB64 = token.slice(dot + 1);
  if (!encodedPayload || !sigB64) return null;

  try {
    const expectedSig = crypto.createHmac('sha256', secret).update(encodedPayload).digest();
    const actualSig = Buffer.from(sigB64, 'base64url');
    if (expectedSig.length !== actualSig.length) return null;
    if (!crypto.timingSafeEqual(expectedSig, actualSig)) return null;

    const decoded = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as T;
    if (!decoded || typeof decoded !== 'object') return null;
    if (typeof decoded.exp === 'number' && decoded.exp < nowSec) return null;
    return decoded;
  } catch {
    return null;
  }
}

export function getSessionSecret(): string | null {
  const secret = (process.env.SESSION_SECRET ?? '').trim();
  if (secret.length < 24) return null;
  return secret;
}

export function getAdminEmails(): string[] {
  const raw = process.env.ADMIN_EMAILS ?? '';
  const list = raw
    .split(/[\s,;]+/)
    .map(normalizeEmail)
    .filter(isValidEmail);
  if (list.length === 0) return [DEFAULT_ADMIN_EMAIL];
  return Array.from(new Set(list));
}

export function isAdminEmail(email: string): boolean {
  return getAdminEmails().includes(normalizeEmail(email));
}

export function getEnvAllowedEmails(): string[] {
  const raw = process.env.ALLOWED_EMAILS ?? '';
  return Array.from(
    new Set(
      raw
        .split(/[\s,;]+/)
        .map(normalizeEmail)
        .filter(isValidEmail),
    ),
  );
}

export function getEffectiveAllowedEmails(): {
  envEmails: string[];
  runtimeAdded: string[];
  runtimeBlocked: string[];
  combined: string[];
} {
  const envEmails = getEnvAllowedEmails();
  const runtimeAdded = Array.from(runtimeAllowedEmails);
  const runtimeBlocked = Array.from(runtimeBlockedEmails);
  const combinedSet = new Set([...envEmails, ...runtimeAdded]);
  for (const blocked of runtimeBlocked) {
    combinedSet.delete(blocked);
  }
  return {
    envEmails,
    runtimeAdded,
    runtimeBlocked,
    combined: Array.from(combinedSet).sort(),
  };
}

export function addRuntimeAllowedEmail(email: string): string[] {
  const norm = normalizeEmail(email);
  if (!isValidEmail(norm)) return getEffectiveAllowedEmails().combined;
  runtimeBlockedEmails.delete(norm);
  runtimeAllowedEmails.add(norm);
  return getEffectiveAllowedEmails().combined;
}

export function removeRuntimeAllowedEmail(email: string): string[] {
  const norm = normalizeEmail(email);
  if (!isValidEmail(norm)) return getEffectiveAllowedEmails().combined;
  runtimeAllowedEmails.delete(norm);
  if (getEnvAllowedEmails().includes(norm)) {
    runtimeBlockedEmails.add(norm);
  }
  return getEffectiveAllowedEmails().combined;
}

export function isAllowedMemberEmail(email: string): boolean {
  const norm = normalizeEmail(email);
  if (!isValidEmail(norm)) return false;
  if (isAdminEmail(norm)) return true;
  if (runtimeBlockedEmails.has(norm)) return false;
  return getEffectiveAllowedEmails().combined.includes(norm);
}

export function isEmailOnlyLoginEnabled(): boolean {
  return (process.env.ALLOW_EMAIL_ONLY_LOGIN ?? '').trim().toLowerCase() === 'true';
}

export function getGoogleOAuthConfig(): { clientId: string; clientSecret: string } | null {
  const clientId = (process.env.GOOGLE_CLIENT_ID ?? '').trim();
  const clientSecret = (process.env.GOOGLE_CLIENT_SECRET ?? '').trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

export function getMicrosoftOAuthConfig(): { clientId: string; clientSecret: string; tenant: string } | null {
  const clientId = (process.env.MICROSOFT_CLIENT_ID ?? '').trim();
  const clientSecret = (process.env.MICROSOFT_CLIENT_SECRET ?? '').trim();
  const tenant = (process.env.MICROSOFT_TENANT_ID ?? 'common').trim() || 'common';
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret, tenant };
}

export function parseConfiguredUsers(): InviteUser[] {
  const users: InviteUser[] = [];
  const raw = (process.env.APP_USERS_JSON ?? '').trim();
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const u of parsed) {
          if (
            u &&
            typeof u === 'object' &&
            typeof (u as InviteUser).email === 'string' &&
            typeof (u as InviteUser).hash === 'string' &&
            (u as InviteUser).hash.startsWith('scrypt$')
          ) {
            const email = normalizeEmail((u as InviteUser).email);
            if (!isValidEmail(email)) continue;
            const explicitRole = (u as InviteUser).role === 'admin' ? 'admin' : 'member';
            users.push({
              email,
              name:
                typeof (u as InviteUser).name === 'string' && (u as InviteUser).name.trim()
                  ? (u as InviteUser).name.trim().slice(0, 60)
                  : 'Member',
              hash: (u as InviteUser).hash,
              role: isAdminEmail(email) ? 'admin' : explicitRole,
            });
          }
        }
      }
    } catch {
      // Malformed APP_USERS_JSON fails closed
    }
  }

  // Optional standalone ADMIN_PASSWORD_HASH fallback for convenience
  const adminHash = (process.env.ADMIN_PASSWORD_HASH ?? '').trim();
  if (adminHash.startsWith('scrypt$')) {
    for (const adminEmail of getAdminEmails()) {
      if (!users.some((u) => u.email === adminEmail)) {
        users.push({
          email: adminEmail,
          name: 'Admin',
          hash: adminHash,
          role: 'admin',
        });
      }
    }
  }

  return users;
}

export function getAuthCapabilities() {
  const secretOk = Boolean(getSessionSecret());
  const users = parseConfiguredUsers();
  const hasPasswordUsers = users.length > 0;
  const emailOnlyLogin = isEmailOnlyLoginEnabled();
  const googleOAuth = Boolean(getGoogleOAuthConfig());
  const microsoftOAuth = Boolean(getMicrosoftOAuthConfig());
  const hasAllowedEmails = getEffectiveAllowedEmails().combined.length > 0;

  return {
    configured: secretOk && (hasPasswordUsers || (emailOnlyLogin && hasAllowedEmails) || googleOAuth || microsoftOAuth),
    passwordLogin: secretOk && hasPasswordUsers,
    emailOnlyLogin: secretOk && emailOnlyLogin,
    googleOAuth: secretOk && googleOAuth,
    microsoftOAuth: secretOk && microsoftOAuth,
    defaultAdminEmail: getAdminEmails()[0] ?? DEFAULT_ADMIN_EMAIL,
  };
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(value);
      } catch {
        out[key] = value;
      }
    }
  }
  return out;
}

export function createCookie(
  name: string,
  value: string,
  isSecure: boolean,
  maxAge: number,
  sameSite: 'Strict' | 'Lax' = 'Strict',
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    `SameSite=${sameSite}`,
    `Max-Age=${Math.max(0, Math.floor(maxAge))}`,
  ];
  if (isSecure) parts.push('Secure');
  return parts.join('; ');
}

export function createSessionCookie(token: string, isSecure: boolean, maxAge = SESSION_TTL_SECONDS): string {
  // Lax allows top-level navigation redirect back from Google/Microsoft OAuth while blocking cross-site POST CSRF
  return createCookie(SESSION_COOKIE_NAME, token, isSecure, maxAge, 'Lax');
}

export function clearSessionCookie(isSecure: boolean): string {
  return createCookie(SESSION_COOKIE_NAME, '', isSecure, 0, 'Lax');
}

export function authenticateRequest(req: VercelRequest): SessionPayload | null {
  const secret = getSessionSecret();
  if (!secret) return null;

  // Check Bearer token first (browser extension)
  const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
  if (authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice('Bearer '.length).trim();
    const payload = verifyToken<SessionPayload>(bearer, secret);
    if (payload && payload.sub && payload.scope === 'ext') {
      const role: UserRole = payload.role === 'admin' || isAdminEmail(payload.sub) ? 'admin' : 'member';
      if (role !== 'admin' && runtimeBlockedEmails.has(normalizeEmail(payload.sub))) {
        return null;
      }
      return {
        ...payload,
        role,
        provider: payload.provider ?? 'password',
      };
    }
    return null;
  }

  // Otherwise check HttpOnly session cookie
  const cookies = parseCookies(req.headers.cookie);
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken) return null;
  const payload = verifyToken<SessionPayload>(rawToken, secret);
  if (payload && payload.sub && payload.scope === 'web') {
    // Re-check revocation on every request for email/oauth members
    const role: UserRole = isAdminEmail(payload.sub) || payload.role === 'admin' ? 'admin' : 'member';
    if (role !== 'admin' && runtimeBlockedEmails.has(normalizeEmail(payload.sub))) {
      return null;
    }
    return {
      ...payload,
      role,
      provider: payload.provider ?? 'password',
    };
  }
  return null;
}
