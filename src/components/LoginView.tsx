import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, Crown, Lock, Mail, ShieldCheck } from 'lucide-react';
import { apiEmailLogin, apiLogin } from '../lib/api';
import type { AuthCapabilities, AuthUser } from '../lib/types';

interface LoginViewProps {
  configured: boolean;
  capabilities?: AuthCapabilities;
  onSuccess: (user: AuthUser) => void;
}

const OAUTH_ERROR_TEXT: Record<string, string> = {
  not_approved: 'Your account signed in successfully, but this email is not approved yet. Contact the Admin to get access.',
  email_unverified: 'Your provider did not verify this email address.',
  invalid_state: 'Sign-in session expired or failed CSRF validation. Please try again.',
  oauth_cancelled: 'Sign-in was cancelled.',
  oauth_failed: 'Could not complete OAuth sign-in. Verify your Vercel OAuth client ID/secret and redirect URI.',
  google_not_configured: 'Google Sign-In is not configured on Vercel yet.',
  microsoft_not_configured: 'Microsoft Sign-In is not configured on Vercel yet.',
  not_configured: 'Server authentication is not configured yet.',
};

export function LoginView({ configured, capabilities, onSuccess }: LoginViewProps) {
  const defaultTab = capabilities?.emailOnlyLogin || capabilities?.googleOAuth || capabilities?.microsoftOAuth ? 'member' : 'admin';
  const [tab, setTab] = useState<'member' | 'admin'>(defaultTab);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const errCode = params.get('auth_error');
    if (errCode) {
      setError(OAUTH_ERROR_TEXT[errCode] ?? 'Sign-in failed. Please try again.');
      params.delete('auth_error');
      const clean = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}`;
      window.history.replaceState({}, '', clean);
    }
  }, []);

  async function handleMemberEmailSubmit(event: FormEvent) {
    event.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await apiEmailLogin(email);
      if (!res.ok || !res.user) {
        setError(res.error ?? 'Email not approved.');
        return;
      }
      onSuccess(res.user);
    } catch {
      setError('Could not reach the authentication server.');
    } finally {
      setLoading(false);
    }
  }

  async function handlePasswordSubmit(event: FormEvent) {
    event.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await apiLogin(email, password);
      if (!res.ok || !res.user) {
        setError(res.error ?? 'Invalid email or password.');
        return;
      }
      onSuccess(res.user);
    } catch {
      setError('Could not reach the authentication server.');
    } finally {
      setLoading(false);
    }
  }

  const adminHint = capabilities?.defaultAdminEmail ?? 'naraforapps@gmail.com';
  const hasOAuth = Boolean(capabilities?.googleOAuth || capabilities?.microsoftOAuth);

  return (
    <div className="login-wrap">
      <div className={`card ${tab === 'admin' ? 'hue-violet' : 'hue-amber'} login-card`}>
        <div className="login-brand">
          <img src="/icons/AN_icon_128_dark.png" alt="Suprasūtā logo" className="brand-mark" />
          <h1>Suprasūtā Media Studio</h1>
          <p className="soft">Private, invite-only access for AI notes &amp; learning videos.</p>
        </div>

        <div
          className="segmented login-tabs"
          role="tablist"
          aria-label="Sign-in mode"
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Home' || e.key === 'End') {
              e.preventDefault();
              const next = e.key === 'Home' ? 'member' : e.key === 'End' ? 'admin' : tab === 'member' ? 'admin' : 'member';
              setTab(next);
              setError('');
              if (next === 'admin' && !email) setEmail(adminHint);
              document.getElementById(`login-tab-${next}`)?.focus();
            }
          }}
        >
          <button
            id="login-tab-member"
            type="button"
            role="tab"
            tabIndex={tab === 'member' ? 0 : -1}
            aria-selected={tab === 'member'}
            aria-controls="login-panel-member"
            className={`seg-btn ${tab === 'member' ? 'active' : ''}`}
            onClick={() => {
              setTab('member');
              setError('');
            }}
          >
            Member Sign-In
          </button>
          <button
            id="login-tab-admin"
            type="button"
            role="tab"
            tabIndex={tab === 'admin' ? 0 : -1}
            aria-selected={tab === 'admin'}
            aria-controls="login-panel-admin"
            className={`seg-btn ${tab === 'admin' ? 'active' : ''}`}
            onClick={() => {
              setTab('admin');
              setError('');
              if (!email) setEmail(adminHint);
            }}
          >
            <Crown size={13} /> Admin Login
          </button>
        </div>

        {!configured && (
          <div className="banner banner-warn stack-sm" role="alert">
            <AlertTriangle size={18} />
            <div>
              <strong>First-time setup needed:</strong> Set <span className="mono">SESSION_SECRET</span> and{' '}
              <span className="mono">APP_USERS_JSON</span> (or <span className="mono">ADMIN_PASSWORD_HASH</span>) in
              Vercel Environment Variables, then <strong>Redeploy</strong>.
            </div>
          </div>
        )}

        {tab === 'member' && (
          <div id="login-panel-member" role="tabpanel" aria-labelledby="login-tab-member" className="stack">
            {hasOAuth && (
              <div className="stack-sm">
                {capabilities?.googleOAuth && (
                  <a href="/api/auth/oauth/start?provider=google" className="btn oauth-btn">
                    Continue with Google
                  </a>
                )}
                {capabilities?.microsoftOAuth && (
                  <a href="/api/auth/oauth/start?provider=microsoft" className="btn oauth-btn">
                    Continue with Microsoft
                  </a>
                )}
              </div>
            )}

            {capabilities?.emailOnlyLogin ? (
              <form className="stack-sm" onSubmit={handleMemberEmailSubmit} autoComplete="on">
                <div className="field">
                  <label htmlFor="member-email">Approved Member Email</label>
                  <input
                    id="member-email"
                    className="input"
                    type="email"
                    required
                    autoComplete="email"
                    placeholder="friend@gmail.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </div>
                <button type="submit" className="btn btn-primary" disabled={loading}>
                  {loading ? <span className="spinner" aria-hidden="true" /> : <Mail size={16} />}
                  {loading ? 'Checking…' : 'Continue with Approved Email'}
                </button>
                <p className="hint">
                  Uses the <span className="mono">ALLOWED_EMAILS</span> env list. Admin accounts cannot use email-only
                  mode.
                </p>
              </form>
            ) : (
              !hasOAuth && (
                <form className="stack-sm" onSubmit={handlePasswordSubmit} autoComplete="on">
                  <div className="field">
                    <label htmlFor="member-pw-email">Invited Email</label>
                    <input
                      id="member-pw-email"
                      className="input"
                      type="email"
                      required
                      autoComplete="email"
                      placeholder="you@example.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="member-pw">Passphrase</label>
                    <input
                      id="member-pw"
                      className="input"
                      type="password"
                      required
                      autoComplete="current-password"
                      placeholder="••••••••••••"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                  </div>
                  <button type="submit" className="btn btn-primary" disabled={loading}>
                    {loading ? <span className="spinner" aria-hidden="true" /> : <Lock size={16} />}
                    {loading ? 'Verifying…' : 'Sign in securely'}
                  </button>
                </form>
              )
            )}
          </div>
        )}

        {tab === 'admin' && (
          <form
            id="login-panel-admin"
            role="tabpanel"
            aria-labelledby="login-tab-admin"
            className="stack"
            onSubmit={handlePasswordSubmit}
            autoComplete="on"
          >
            <div className="field">
              <label htmlFor="admin-email">Admin Email</label>
              <input
                id="admin-email"
                className="input"
                type="email"
                required
                autoComplete="email"
                placeholder={adminHint}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="admin-password">Admin Passphrase (scrypt protected)</label>
              <input
                id="admin-password"
                className="input"
                type="password"
                required
                autoComplete="current-password"
                placeholder="••••••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>

            <button type="submit" className="btn btn-rose" disabled={loading}>
              {loading ? <span className="spinner" aria-hidden="true" /> : <Crown size={16} />}
              {loading ? 'Verifying Admin…' : 'Sign in to Admin Console'}
            </button>
          </form>
        )}

        {error && (
          <div className="banner banner-err login-error" role="alert">
            <AlertTriangle size={18} />
            <span>{error}</span>
          </div>
        )}

        <p className="hint login-sec-note">
          <ShieldCheck size={14} />{' '}
          <span>
            Admin access always requires a scrypt passphrase or verified OAuth. Sessions use HMAC-signed HttpOnly
            cookies with CSRF &amp; rate-limit defenses.
          </span>
        </p>
      </div>
    </div>
  );
}
