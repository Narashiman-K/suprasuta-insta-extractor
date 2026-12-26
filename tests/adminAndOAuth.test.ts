import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_ADMIN_EMAIL,
  addRuntimeAllowedEmail,
  authenticateRequest,
  getAdminEmails,
  getAuthCapabilities,
  getEffectiveAllowedEmails,
  isAdminEmail,
  isAllowedMemberEmail,
  isEmailOnlyLoginEnabled,
  isValidEmail,
  removeRuntimeAllowedEmail,
  signToken,
} from '../api/_lib/auth';
import {
  buildAuthorizationUrl,
  generatePkcePair,
  getRequestOrigin,
  validateIdTokenClaims,
} from '../api/_lib/oauth';

describe('Admin Allowlist & Email-Only Safety Rules', () => {
  const prevEnv = { ...process.env };

  beforeEach(() => {
    delete process.env.ADMIN_EMAILS;
    delete process.env.ALLOWED_EMAILS;
    delete process.env.ALLOW_EMAIL_ONLY_LOGIN;
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.MICROSOFT_CLIENT_ID;
    delete process.env.MICROSOFT_CLIENT_SECRET;
    process.env.SESSION_SECRET = 'test-secret-with-more-than-24-characters-entropy';
  });

  afterEach(() => {
    process.env = { ...prevEnv };
  });

  it('defaults admin email to naraforapps@gmail.com', () => {
    expect(DEFAULT_ADMIN_EMAIL).toBe('naraforapps@gmail.com');
    expect(getAdminEmails()).toEqual(['naraforapps@gmail.com']);
    expect(isAdminEmail('NaraForApps@gmail.com')).toBe(true);
    expect(isAdminEmail('random@gmail.com')).toBe(false);
  });

  it('validates and normalizes allowlisted member emails', () => {
    expect(isValidEmail('friend@gmail.com')).toBe(true);
    expect(isValidEmail('not-an-email')).toBe(false);
    process.env.ALLOWED_EMAILS = 'Alice@Example.com, bob@outlook.com; invalid';
    expect(isAllowedMemberEmail('alice@example.com')).toBe(true);
    expect(isAllowedMemberEmail('bob@outlook.com')).toBe(true);
    expect(isAllowedMemberEmail('stranger@gmail.com')).toBe(false);
  });

  it('supports runtime admin add/remove and computes copy-paste ALLOWED_EMAILS', () => {
    process.env.ALLOWED_EMAILS = 'first@example.com';
    addRuntimeAllowedEmail('second@example.com');
    expect(getEffectiveAllowedEmails().combined).toEqual(['first@example.com', 'second@example.com']);
    removeRuntimeAllowedEmail('first@example.com');
    expect(isAllowedMemberEmail('first@example.com')).toBe(false);
    expect(isAllowedMemberEmail('second@example.com')).toBe(true);
    // Clean up module state for isolation
    removeRuntimeAllowedEmail('second@example.com');
    addRuntimeAllowedEmail('first@example.com');
  });

  it('keeps email-only login disabled by default (fail-closed)', () => {
    expect(isEmailOnlyLoginEnabled()).toBe(false);
    expect(getAuthCapabilities().emailOnlyLogin).toBe(false);
    process.env.ALLOW_EMAIL_ONLY_LOGIN = 'true';
    expect(isEmailOnlyLoginEnabled()).toBe(true);
    expect(getAuthCapabilities().emailOnlyLogin).toBe(true);
  });
});

describe('OAuth 2.0 + PKCE (Google & Microsoft)', () => {
  it('generates valid S256 PKCE verifier and challenge pairs', () => {
    const { verifier, challenge } = generatePkcePair();
    expect(verifier.length).toBeGreaterThanOrEqual(40);
    expect(challenge.length).toBeGreaterThanOrEqual(40);
    expect(verifier).not.toBe(challenge);
  });

  it('builds Google & Microsoft authorization URLs with PKCE S256 and state', () => {
    const googleUrl = new URL(
      buildAuthorizationUrl({
        provider: 'google',
        clientId: 'g-client-id',
        redirectUri: 'https://example.vercel.app/api/auth/oauth/callback',
        state: 'state123',
        codeChallenge: 'chal123',
      }),
    );
    expect(googleUrl.hostname).toBe('accounts.google.com');
    expect(googleUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(googleUrl.searchParams.get('state')).toBe('state123');

    const msUrl = new URL(
      buildAuthorizationUrl({
        provider: 'microsoft',
        clientId: 'ms-client-id',
        redirectUri: 'https://example.vercel.app/api/auth/oauth/callback',
        state: 'state456',
        codeChallenge: 'chal456',
        microsoftTenant: 'common',
      }),
    );
    expect(msUrl.hostname).toBe('login.microsoftonline.com');
    expect(msUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(msUrl.searchParams.get('state')).toBe('state456');
  });

  it('revokes blocked member extension Bearer tokens immediately', () => {
    const prevSecret = process.env.SESSION_SECRET;
    const prevAllowed = process.env.ALLOWED_EMAILS;
    const secret = 'test-secret-with-more-than-24-characters-entropy';
    process.env.SESSION_SECRET = secret;
    process.env.ALLOWED_EMAILS = 'member@example.com';
    const now = Math.floor(Date.now() / 1000);
    const extToken = signToken(
      { sub: 'member@example.com', name: 'Member', role: 'member', provider: 'password', scope: 'ext', iat: now, exp: now + 3600 },
      secret,
    );
    const mockReq = { headers: { authorization: `Bearer ${extToken}` } } as unknown as Parameters<typeof authenticateRequest>[0];

    expect(authenticateRequest(mockReq)?.sub).toBe('member@example.com');
    removeRuntimeAllowedEmail('member@example.com');
    expect(authenticateRequest(mockReq)).toBeNull();
    // Restore module state & env
    addRuntimeAllowedEmail('member@example.com');
    if (prevSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = prevSecret;
    if (prevAllowed === undefined) delete process.env.ALLOWED_EMAILS;
    else process.env.ALLOWED_EMAILS = prevAllowed;
  });

  it('validates OIDC id_token iss, aud, exp, and email verification claims', () => {
    const now = 1_750_000_000;
    const validGoogle = validateIdTokenClaims({
      provider: 'google',
      clientId: 'google-client-123',
      nowSec: now,
      claims: {
        iss: 'https://accounts.google.com',
        aud: 'google-client-123',
        exp: now + 300,
        email: 'Alice@Example.com',
        name: 'Alice',
        email_verified: true,
      },
    });
    expect(validGoogle).toEqual({ ok: true, email: 'alice@example.com', name: 'Alice', emailVerified: true });

    expect(
      validateIdTokenClaims({
        provider: 'google',
        clientId: 'google-client-123',
        nowSec: now,
        claims: { iss: 'https://evil.example', aud: 'google-client-123', exp: now + 300, email: 'a@b.com', email_verified: true },
      }),
    ).toEqual({ ok: false, reason: 'invalid_issuer' });

    expect(
      validateIdTokenClaims({
        provider: 'google',
        clientId: 'google-client-123',
        nowSec: now,
        claims: { iss: 'https://accounts.google.com', aud: 'wrong-client', exp: now + 300, email: 'a@b.com', email_verified: true },
      }),
    ).toEqual({ ok: false, reason: 'invalid_audience' });

    expect(
      validateIdTokenClaims({
        provider: 'google',
        clientId: 'google-client-123',
        nowSec: now,
        claims: { iss: 'https://accounts.google.com', aud: 'google-client-123', exp: now - 120, email: 'a@b.com', email_verified: true },
      }),
    ).toEqual({ ok: false, reason: 'token_expired' });

    const workTid = '11111111-2222-3333-4444-555555555555';
    const msUnverifiedMulti = validateIdTokenClaims({
      provider: 'microsoft',
      clientId: 'ms-client-456',
      microsoftTenant: 'common',
      nowSec: now,
      claims: {
        iss: `https://login.microsoftonline.com/${workTid}/v2.0`,
        tid: workTid,
        aud: 'ms-client-456',
        exp: now + 300,
        email: 'spoof@corp.com',
      },
    });
    expect(msUnverifiedMulti.ok).toBe(true);
    expect(msUnverifiedMulti.emailVerified).toBe(false);

    const msVerifiedEdge = validateIdTokenClaims({
      provider: 'microsoft',
      clientId: 'ms-client-456',
      microsoftTenant: 'common',
      nowSec: now,
      claims: {
        iss: `https://login.microsoftonline.com/${workTid}/v2.0`,
        tid: workTid,
        aud: 'ms-client-456',
        exp: now + 300,
        email: 'real@corp.com',
        xms_edov: true,
      },
    });
    expect(msVerifiedEdge.emailVerified).toBe(true);

    const msPinned = validateIdTokenClaims({
      provider: 'microsoft',
      clientId: 'ms-client-456',
      microsoftTenant: workTid,
      nowSec: now,
      claims: {
        iss: `https://login.microsoftonline.com/${workTid}/v2.0`,
        tid: workTid,
        aud: 'ms-client-456',
        exp: now + 300,
        preferred_username: 'member@corp.com',
      },
    });
    expect(msPinned.emailVerified).toBe(true);

    const msMismatch = validateIdTokenClaims({
      provider: 'microsoft',
      clientId: 'ms-client-456',
      microsoftTenant: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      nowSec: now,
      claims: {
        iss: `https://login.microsoftonline.com/${workTid}/v2.0`,
        tid: workTid,
        aud: 'ms-client-456',
        exp: now + 300,
        email: 'member@corp.com',
      },
    });
    expect(msMismatch).toEqual({ ok: false, reason: 'tenant_mismatch' });
  });

  it('prefers APP_ORIGIN and rejects malformed Host headers', () => {
    const prevOrigin = process.env.APP_ORIGIN;
    process.env.APP_ORIGIN = 'https://extract.suprasuta.in';
    const spoofReq = { headers: { host: 'evil.com/path', 'x-forwarded-proto': 'https' } } as unknown as Parameters<typeof getRequestOrigin>[0];
    expect(getRequestOrigin(spoofReq)).toBe('https://extract.suprasuta.in');

    delete process.env.APP_ORIGIN;
    expect(getRequestOrigin(spoofReq)).toBe('https://localhost:3000');
    if (prevOrigin !== undefined) process.env.APP_ORIGIN = prevOrigin;
  });
});
