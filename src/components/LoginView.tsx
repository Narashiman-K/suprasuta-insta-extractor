import { useState, type FormEvent } from 'react';
import { Lock, ShieldCheck, AlertTriangle } from 'lucide-react';
import { apiLogin } from '../lib/api';
import type { AuthUser } from '../lib/types';

interface LoginViewProps {
  configured: boolean;
  onSuccess: (user: AuthUser) => void;
}

export function LoginView({ configured, onSuccess }: LoginViewProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(event: FormEvent) {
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

  return (
    <div className="login-wrap">
      <div className="card hue-amber login-card">
        <div className="login-brand">
          <img src="/icons/AN_icon_128_dark.png" alt="Suprasūtā logo" className="brand-mark" />
          <h1>Suprasūtā Media Studio</h1>
          <p className="soft">Private, invite-only access for AI notes &amp; learning videos.</p>
        </div>

        {!configured && (
          <div className="banner banner-warn stack-sm" role="alert">
            <AlertTriangle size={18} />
            <div>
              <strong>First-time setup needed:</strong> Set <span className="mono">SESSION_SECRET</span> and{' '}
              <span className="mono">APP_USERS_JSON</span> in Vercel Environment Variables (or local{' '}
              <span className="mono">.env.local</span>). Run <span className="mono">npm run hash-password</span> to
              generate your scrypt hash.
            </div>
          </div>
        )}

        <form className="stack" onSubmit={handleSubmit} autoComplete="on">
          <div className="field">
            <label htmlFor="login-email">Invited Email</label>
            <input
              id="login-email"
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
            <label htmlFor="login-password">Passphrase</label>
            <input
              id="login-password"
              className="input"
              type="password"
              required
              autoComplete="current-password"
              placeholder="••••••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          {error && (
            <div className="banner banner-err" role="alert">
              <AlertTriangle size={18} />
              <span>{error}</span>
            </div>
          )}

          <button type="submit" className="btn btn-primary" disabled={loading}>
            {loading ? <span className="spinner" aria-hidden="true" /> : <Lock size={16} />}
            {loading ? 'Verifying…' : 'Sign in securely'}
          </button>
        </form>

        <p className="hint login-sec-note">
          <ShieldCheck size={14} />{' '}
          <span>
            Protected with scrypt hashes, HttpOnly SameSite=Strict cookies, CSRF checks &amp; rate limiting.
          </span>
        </p>
      </div>
    </div>
  );
}
