import { useState } from 'react';
import { Check, Copy, FileJson, FileSpreadsheet, KeyRound, ShieldCheck, Trash2 } from 'lucide-react';
import { apiMintExtensionToken } from '../lib/api';
import { buildMetadataCsv, downloadTextFile } from '../lib/export';
import type { VaultEntry } from '../lib/types';

interface VaultSecurityViewProps {
  vault: VaultEntry[];
  onRemove: (shortcode: string) => void;
  onClear: () => void;
}

export function VaultSecurityView({ vault, onRemove, onClear }: VaultSecurityViewProps) {
  const [query, setQuery] = useState('');
  const [extToken, setExtToken] = useState('');
  const [extExpiry, setExtExpiry] = useState('');
  const [extError, setExtError] = useState('');
  const [extBusy, setExtBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const filtered = vault.filter((entry) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      entry.username.toLowerCase().includes(q) ||
      entry.shortcode.toLowerCase().includes(q) ||
      entry.caption.toLowerCase().includes(q)
    );
  });

  async function handleMintToken() {
    setExtBusy(true);
    setExtError('');
    setCopied(false);
    try {
      const res = await apiMintExtensionToken();
      if (!res.ok || !res.token) {
        setExtError(res.error ?? 'Failed to mint extension token.');
        return;
      }
      setExtToken(res.token);
      setExtExpiry(res.expiresAt ? new Date(res.expiresAt).toLocaleString() : '24 hours');
    } catch {
      setExtError('Network error while minting token.');
    } finally {
      setExtBusy(false);
    }
  }

  async function handleCopyToken() {
    if (!extToken) return;
    try {
      await navigator.clipboard.writeText(extToken);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // User can manually select text in token-box
    }
  }

  function exportVaultJson() {
    downloadTextFile(JSON.stringify(vault, null, 2), 'suprasuta_vault_metadata.json', 'application/json');
  }

  function exportVaultCsv() {
    downloadTextFile(buildMetadataCsv(vault), 'suprasuta_vault_metadata.csv', 'text/csv;charset=utf-8');
  }

  const securityControls = [
    {
      hue: 'hue-emerald',
      title: 'SSRF & Open-Proxy Defense',
      desc: 'Strict HTTPS Instagram & Meta CDN allowlists, private/loopback/metadata IP blocking (169.254.169.254, RFC1918, IPv6), and manual redirect re-validation.',
    },
    {
      hue: 'hue-amber',
      title: 'Signed Short-Lived Media Tokens',
      desc: 'Proxy endpoint /api/media rejects arbitrary URLs. Only 15-minute HMAC-SHA256 tokens signed after server extraction are served.',
    },
    {
      hue: 'hue-rose',
      title: 'Invite-Only Auth & Anti-Brute-Force',
      desc: 'scrypt salted hashes, timing-safe comparison, dummy-hash timing equalization, HttpOnly SameSite=Strict cookies, and per-IP rate limits.',
    },
    {
      hue: 'hue-sapphire',
      title: 'Strict A+ CSP & Zero Inline Code',
      desc: 'script-src and style-src locked to self, frame-ancestors none, HSTS preload, X-Content-Type-Options nosniff, and React text-node XSS immunity.',
    },
    {
      hue: 'hue-violet',
      title: 'Zip-Slip & CSV Injection Guards',
      desc: 'Sanitized filenames strip traversal tokens and Windows reserved names; CSV cells prefix formula triggers (=, +, -, @) with a single quote.',
    },
    {
      hue: 'hue-teal',
      title: 'Least-Privilege MV3 Extension',
      desc: 'Scoped strictly to instagram.com tabs, zero eval, zero innerHTML, validates sender IDs, and uses 24-hour scoped Bearer tokens instead of passwords.',
    },
  ];

  return (
    <div className="stack">
      <section className="card hue-violet">
        <div className="card-header">
          <div className="card-title-group">
            <KeyRound size={18} />
            <div>
              <span className="card-kicker">Companion Browser Extension</span>
              <h2>Chrome / Edge / Brave Pairing</h2>
            </div>
          </div>
          <span className="chip chip-violet">Manifest V3</span>
        </div>

        <div className="stack-sm">
          <p className="soft">
            When Instagram blocks cloud datacenter IPs from Vercel, open the post or reel in Chrome, Edge, or Brave and
            use the <strong>Suprasūtā Extension</strong> (folder <span className="mono">extension/</span>) to grab media
            straight from the page you are already viewing.
          </p>
          <div className="row">
            <button type="button" className="btn btn-primary btn-sm" disabled={extBusy} onClick={handleMintToken}>
              {extBusy ? <span className="spinner" aria-hidden="true" /> : <KeyRound size={14} />}
              {extBusy ? 'Generating…' : 'Mint 24h Extension Token'}
            </button>
            <span className="hint">Scoped Bearer token — never exposes your password.</span>
          </div>

          {extError && <div className="banner banner-err">{extError}</div>}
          {extToken && (
            <div className="stack-sm">
              <div className="token-box">{extToken}</div>
              <div className="row-between">
                <span className="hint">Expires: {extExpiry}</span>
                <button type="button" className="btn btn-sm" onClick={handleCopyToken}>
                  {copied ? <Check size={14} /> : <Copy size={14} />}
                  {copied ? 'Copied!' : 'Copy token'}
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      <section className="card hue-gold">
        <div className="card-header">
          <div>
            <span className="card-kicker">Local Duplicate Memory</span>
            <h2>Saved Vault ({vault.length})</h2>
          </div>
          <div className="row">
            <button type="button" className="btn btn-sm" disabled={vault.length === 0} onClick={exportVaultJson}>
              <FileJson size={14} /> Export JSON
            </button>
            <button type="button" className="btn btn-sm" disabled={vault.length === 0} onClick={exportVaultCsv}>
              <FileSpreadsheet size={14} /> Export CSV
            </button>
            <button type="button" className="btn btn-sm btn-danger" disabled={vault.length === 0} onClick={onClear}>
              <Trash2 size={14} /> Clear Vault
            </button>
          </div>
        </div>

        <div className="stack-sm">
          <input
            type="search"
            className="input"
            placeholder="Search saved AI notes by @username, shortcode, or caption…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />

          {filtered.length === 0 ? (
            <p className="hint">No saved posts yet. Extracted posts are tracked locally here to skip duplicates.</p>
          ) : (
            <div className="queue-list">
              {filtered.map((item) => (
                <div key={item.shortcode} className="queue-row">
                  <div>
                    <div className="row">
                      <strong>@{item.username}</strong>
                      <span className="mono">/{item.postKind}/{item.shortcode}</span>
                      <span className="chip chip-ok">{item.mediaCount} item(s)</span>
                    </div>
                    <p className="queue-sub">{item.caption ? item.caption.slice(0, 140) : item.canonicalUrl}</p>
                  </div>
                  <a className="btn btn-sm" href={item.canonicalUrl} target="_blank" rel="noopener noreferrer">
                    Open
                  </a>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={() => onRemove(item.shortcode)}
                    aria-label={`Remove ${item.shortcode} from vault`}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <section className="card hue-emerald">
        <div className="card-header">
          <div className="card-title-group">
            <ShieldCheck size={18} />
            <div>
              <span className="card-kicker">Ethical Hacking &amp; Defense</span>
              <h2>Active Security Safeguards</h2>
            </div>
          </div>
          <span className="chip chip-ok">Hardened</span>
        </div>

        <div className="sec-grid">
          {securityControls.map((ctrl) => (
            <div key={ctrl.title} className={`sec-item ${ctrl.hue}`}>
              <h4>{ctrl.title}</h4>
              <p>{ctrl.desc}</p>
            </div>
          ))}
        </div>
        <p className="hint">
          Full attack-vector analysis &amp; verification guide is included in <span className="mono">SECURITY.md</span>.
        </p>
      </section>
    </div>
  );
}
