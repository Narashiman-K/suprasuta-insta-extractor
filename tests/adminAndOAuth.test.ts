import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_ADMIN_EMAIL,
  addRuntimeAllowedEmail,
  getAdminEmails,
  getAuthCapabilities,
  getEffectiveAllowedEmails,
  isAdminEmail,
  isAllowedMemberEmail,
  isEmailOnlyLoginEnabled,
  isValidEmail,
  removeRuntimeAllowedEmail,
} from '../api/_lib/auth';
import { buildAuthorizationUrl, generatePkcePair } from '../api/_lib/oauth';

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
});
