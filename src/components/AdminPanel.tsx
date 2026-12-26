import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, Check, Copy, Crown, RefreshCw, ShieldCheck, Trash2, UserPlus } from 'lucide-react';
import { apiAdminFetchUsers, apiAdminUpdateEmail } from '../lib/api';
import type { AdminSnapshot } from '../lib/types';

export function AdminPanel() {
  const [snapshot, setSnapshot] = useState<AdminSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [newEmail, setNewEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [copied, setCopied] = useState(false);

  async function refresh() {
    setLoading(true);
    setError('');
    try {
      const res = await apiAdminFetchUsers();
      if (!res.ok) {
        setError(res.error);
      } else {
        setSnapshot(res.data);
      }
    } catch {
      setError('Could not load admin dashboard.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    if (!newEmail.trim()) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await apiAdminUpdateEmail('add', newEmail.trim());
      if (!res.ok) {
        setError(res.error);
      } else {
        setSnapshot(res.data);
        setNewEmail('');
        setNotice(res.data.note ?? 'Added.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleRemove(email: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await apiAdminUpdateEmail('remove', email);
      if (!res.ok) {
        setError(res.error);
      } else {
        setSnapshot(res.data);
        setNotice(res.data.note ?? 'Removed.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function copyEnvValue() {
    if (!snapshot) return;
    try {
      await navigator.clipboard.writeText(snapshot.vercelEnvValue);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // User can select text manually
    }
  }

  if (loading) {
    return (
      <section className="card hue-violet">
        <div className="row">
          <span className="spinner" aria-hidden="true" /> Loading Admin Console…
        </div>
      </section>
    );
  }

  if (!snapshot) {
    return (
      <section className="card hue-rose">
        <div className="banner banner-err">{error || 'Admin access unavailable.'}</div>
      </section>
    );
  }

  return (
    <div className="stack">
      <section className="card hue-violet card-static">
        <div className="card-header">
          <div className="card-title-group">
            <Crown size={18} />
            <div>
              <span className="card-kicker">Administrator Controls</span>
              <h2>Users, Approvals &amp; Sign-In Modes</h2>
            </div>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => void refresh()}>
            <RefreshCw size={14} /> Refresh
          </button>
        </div>

        <div className="stat-row">
          <div className="stat-tile hue-violet">
            <div className="stat-val">{snapshot.admins.length}</div>
            <div className="stat-label">Admin Account(s)</div>
          </div>
          <div className="stat-tile hue-emerald">
            <div className="stat-val">{snapshot.allowedEmails.length}</div>
            <div className="stat-label">Approved Emails</div>
          </div>
          <div className="stat-tile hue-amber">
            <div className="stat-val">{snapshot.capabilities.emailOnlyLogin ? 'ON' : 'OFF'}</div>
            <div className="stat-label">Email-Only Login</div>
          </div>
          <div className="stat-tile hue-sapphire">
            <div className="stat-val">
              {snapshot.capabilities.googleOAuth ? 'G ' : ''}
              {snapshot.capabilities.microsoftOAuth ? 'MS' : ''}
              {!snapshot.capabilities.googleOAuth && !snapshot.capabilities.microsoftOAuth ? 'OFF' : ''}
            </div>
            <div className="stat-label">OAuth Providers</div>
          </div>
        </div>

        {snapshot.capabilities.emailOnlyLogin && (
          <div className="banner banner-warn">
            <AlertTriangle size={18} />
            <div>
              <strong>Security reminder:</strong> <span className="mono">ALLOW_EMAIL_ONLY_LOGIN=true</span> is enabled.
              Anyone who knows an approved member email can sign in as a member. Your Admin account (
              <span className="mono">{snapshot.admins.join(', ')}</span>) is always protected by password/OAuth. Enable
              Google or Microsoft OAuth in Vercel for verified passwordless login.
            </div>
          </div>
        )}
      </section>

      <section className="card hue-emerald card-static">
        <div className="card-header">
          <div className="card-title-group">
            <UserPlus size={18} />
            <div>
              <span className="card-kicker">Approved Member Allowlist</span>
              <h2>Add or Remove Users</h2>
            </div>
          </div>
          <span className="chip chip-ok">No database required</span>
        </div>

        <div className="stack">
          <form className="row" onSubmit={handleAdd}>
            <input
              type="email"
              className="input mono admin-email-input"
              required
              placeholder="friend@gmail.com"
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
            />
            <button type="submit" className="btn btn-primary" disabled={busy}>
              <UserPlus size={15} /> Approve Email
            </button>
          </form>

          {error && (
            <div className="banner banner-err" role="alert">
              {error}
            </div>
          )}
          {notice && (
            <div className="banner banner-info" role="status" aria-live="polite">
              {notice}
            </div>
          )}

          {snapshot.allowedEmails.length === 0 ? (
            <p className="hint">No member emails approved yet. Add one above or set ALLOWED_EMAILS in Vercel.</p>
          ) : (
            <div className="queue-list">
              {snapshot.allowedEmails.map((email) => {
                const isTemp = snapshot.runtimeAdded.includes(email);
                const isAdm = snapshot.admins.includes(email);
                return (
                  <div key={email} className="queue-row">
                    <div>
                      <div className="mono">{email}</div>
                      <div className="queue-sub">
                        {isAdm
                          ? 'Admin (password/OAuth required)'
                          : isTemp
                            ? 'Added live — copy ALLOWED_EMAILS below to save permanently'
                            : 'Saved in Vercel ALLOWED_EMAILS'}
                      </div>
                    </div>
                    <span className={`chip ${isAdm ? 'chip-violet' : isTemp ? 'chip-warn' : 'chip-ok'}`}>
                      {isAdm ? 'admin' : isTemp ? 'unsaved' : 'approved'}
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      disabled={busy || isAdm}
                      onClick={() => void handleRemove(email)}
                      aria-label={`Remove ${email}`}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          <div className="field">
            <div className="field-label" id="allowed-emails-env-label">
              Copy-paste value for Vercel Env Var: ALLOWED_EMAILS
            </div>
            <div className="token-box" aria-labelledby="allowed-emails-env-label">
              {snapshot.vercelEnvValue || '(empty)'}
            </div>
            <div className="row-between">
              <span className="hint">
                Because there is no external database, paste this into Vercel → Settings → Environment Variables →{' '}
                <span className="mono">ALLOWED_EMAILS</span> and Redeploy to persist across server restarts.
              </span>
              <button
                type="button"
                className="btn btn-sm"
                disabled={!snapshot.vercelEnvValue}
                onClick={() => void copyEnvValue()}
              >
                {copied ? <Check size={14} /> : <Copy size={14} />}
                {copied ? 'Copied!' : 'Copy value'}
              </button>
            </div>
          </div>
        </div>
      </section>

      <section className="card hue-gold card-static">
        <div className="card-header">
          <div className="card-title-group">
            <ShieldCheck size={18} />
            <div>
              <span className="card-kicker">Configured Accounts</span>
              <h2>Admins &amp; Password Users</h2>
            </div>
          </div>
        </div>
        <div className="queue-list">
          {snapshot.admins.map((adm) => (
            <div key={adm} className="queue-row">
              <div className="mono">{adm}</div>
              <span className="chip chip-violet">Default Admin</span>
              <span className="hint">via ADMIN_EMAILS</span>
            </div>
          ))}
          {snapshot.passwordUsers.map((pu) => (
            <div key={pu.email} className="queue-row">
              <div>
                <div className="mono">{pu.email}</div>
                <div className="queue-sub">{pu.name}</div>
              </div>
              <span className={`chip ${pu.role === 'admin' ? 'chip-violet' : 'chip-ok'}`}>{pu.role}</span>
              <span className="hint">scrypt password</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
