import { useEffect, useState } from 'react';
import {
  Archive,
  Check,
  Copy,
  FileJson,
  FileSpreadsheet,
  Film,
  FolderOpen,
  Image as ImageIcon,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { apiMintExtensionToken } from '../lib/api';
import { buildMetadataCsv, downloadTextFile } from '../lib/export';
import {
  listFolderFiles,
  supportsFileSystemAccess,
  type FolderFilePreview,
  type SavedFolderRecord,
} from '../lib/storageDb';
import { platformShort } from '../lib/urlNormalize';
import type { VaultEntry } from '../lib/types';

interface VaultSecurityViewProps {
  vault: VaultEntry[];
  savedFolder: SavedFolderRecord | null;
  onChooseFolder: () => Promise<void>;
  onReconnectFolder: () => Promise<void>;
  onForgetFolder: () => Promise<void>;
  onRemove: (shortcode: string) => void;
  onClear: () => void;
}

function FolderThumb({ file }: { file: FolderFilePreview }) {
  const [url, setUrl] = useState('');

  useEffect(() => {
    if (file.kind !== 'image' && file.kind !== 'video') return;
    let objectUrl = '';
    let active = true;
    file.fileHandle
      .getFile()
      .then((blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [file]);

  if (file.kind === 'image' && url) {
    return <img src={url} alt={file.name} loading="lazy" />;
  }
  if (file.kind === 'video' && url) {
    return <video src={url} controls playsInline preload="metadata" />;
  }
  if (file.kind === 'zip') {
    return (
      <div className="folder-placeholder">
        <Archive size={28} />
        <span>ZIP Archive</span>
      </div>
    );
  }
  return (
    <div className="folder-placeholder">
      <FileJson size={28} />
      <span>Metadata</span>
    </div>
  );
}

export function VaultSecurityView({
  vault,
  savedFolder,
  onChooseFolder,
  onReconnectFolder,
  onForgetFolder,
  onRemove,
  onClear,
}: VaultSecurityViewProps) {
  const [query, setQuery] = useState('');
  const [folderFiles, setFolderFiles] = useState<FolderFilePreview[]>([]);
  const [folderBusy, setFolderBusy] = useState(false);
  const [folderError, setFolderError] = useState('');
  const [extToken, setExtToken] = useState('');
  const [extExpiry, setExtExpiry] = useState('');
  const [extError, setExtError] = useState('');
  const [extBusy, setExtBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const fsSupported = supportsFileSystemAccess();

  async function refreshFolderPreview() {
    if (!savedFolder || savedFolder.permissionState !== 'granted') {
      setFolderFiles([]);
      return;
    }
    setFolderBusy(true);
    setFolderError('');
    try {
      const files = await listFolderFiles(savedFolder.handle);
      setFolderFiles(files);
    } catch {
      setFolderError('Could not read files from the folder. Try reconnecting permission.');
    } finally {
      setFolderBusy(false);
    }
  }

  useEffect(() => {
    void refreshFolderPreview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedFolder?.folderName, savedFolder?.permissionState]);

  const filtered = vault.filter((entry) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      entry.username.toLowerCase().includes(q) ||
      entry.shortcode.toLowerCase().includes(q) ||
      entry.caption.toLowerCase().includes(q) ||
      (entry.platform ?? '').toLowerCase().includes(q) ||
      (entry.folderName ?? '').toLowerCase().includes(q)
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
      // manual select fallback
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
      desc: 'Strict HTTPS allowlists for Instagram, Facebook, X, LinkedIn, Bluesky, Reddit, Pinterest, Threads & YouTube + official CDNs, blocking private/loopback/metadata IPs & unsafe redirects.',
    },
    {
      hue: 'hue-amber',
      title: 'Signed Short-Lived Media Tokens',
      desc: 'Proxy endpoint /api/media rejects arbitrary URLs. Only 15-minute HMAC-SHA256 tokens signed after server extraction are served.',
    },
    {
      hue: 'hue-rose',
      title: '90-Day HttpOnly Session & Admin Gate',
      desc: 'Sessions stay in HMAC-signed HttpOnly cookies (no passwords/tokens in localStorage!). Admin always requires scrypt passphrase or verified OAuth.',
    },
    {
      hue: 'hue-sapphire',
      title: 'Strict A+ CSP & Zero Inline Code',
      desc: 'script-src and style-src locked to self, frame-ancestors none, HSTS preload, X-Content-Type-Options nosniff, and React text-node XSS immunity.',
    },
    {
      hue: 'hue-violet',
      title: 'Zip-Slip & CSV Injection Guards',
      desc: 'Content-based filenames strip traversal tokens, scripts, emojis & reserved names; CSV cells neutralize formula triggers (=, +, -, @).',
    },
    {
      hue: 'hue-teal',
      title: 'Least-Privilege MV3 Extension',
      desc: 'Scoped strictly to 8 social platform hosts + one-click activeTab — zero <all_urls>, zero eval, zero innerHTML, and 24-hour scoped Bearer tokens.',
    },
  ];

  return (
    <div className="stack">
      <section className="card hue-teal card-static">
        <div className="card-header">
          <div className="card-title-group">
            <FolderOpen size={18} />
            <div>
              <span className="card-kicker">IndexedDB Handle &amp; Live Disk Preview</span>
              <h2>Saved Storage Folder</h2>
            </div>
          </div>
          {savedFolder ? (
            <span className={`chip ${savedFolder.permissionState === 'granted' ? 'chip-ok' : 'chip-warn'}`}>
              {savedFolder.permissionState}
            </span>
          ) : (
            <span className="chip">{fsSupported ? 'Not Selected' : 'Mobile Fallback'}</span>
          )}
        </div>

        <div className="stack-sm">
          {!fsSupported ? (
            <div className="banner banner-info">
              Mobile browsers (Android/iOS) and Firefox block persistent folder handles for security. Your extraction
              history is still saved in <strong>IndexedDB + localStorage</strong>, and downloads use clean single{' '}
              <strong>.zip</strong> files. On desktop Chrome, Edge, or Brave you can pick a permanent save folder here.
            </div>
          ) : (
            <>
              <p className="soft">
                Choose a local folder once. Only the <strong>folder handle &amp; permission state</strong> are stored in
                IndexedDB — never the actual video/image bytes. Downloads save straight into that folder with no
                repeated browser Save prompts.
              </p>
              <div className="row">
                <button type="button" className="btn btn-primary btn-sm" onClick={() => void onChooseFolder()}>
                  <FolderOpen size={15} /> {savedFolder ? 'Change Folder' : 'Choose Save Folder'}
                </button>
                {savedFolder && savedFolder.permissionState !== 'granted' && (
                  <button type="button" className="btn btn-rose btn-sm" onClick={() => void onReconnectFolder()}>
                    Grant Folder Access
                  </button>
                )}
                {savedFolder && savedFolder.permissionState === 'granted' && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={folderBusy}
                    onClick={() => void refreshFolderPreview()}
                  >
                    <RefreshCw size={14} /> Refresh Files
                  </button>
                )}
                {savedFolder && (
                  <button type="button" className="btn btn-sm btn-danger" onClick={() => void onForgetFolder()}>
                    <Trash2 size={14} /> Forget Folder
                  </button>
                )}
              </div>

              {savedFolder && (
                <div className="row">
                  <span className="chip chip-ok">Folder: {savedFolder.folderName}</span>
                  <span className="hint">
                    Saved handle: {new Date(savedFolder.savedAt).toLocaleString()} · {folderFiles.length} file(s) found
                  </span>
                </div>
              )}

              {folderError && <div className="banner banner-err">{folderError}</div>}

              {savedFolder && savedFolder.permissionState === 'granted' && folderFiles.length > 0 && (
                <div className="media-grid">
                  {folderFiles.map((file) => (
                    <div key={file.name} className="media-item">
                      <div className="media-frame">
                        <FolderThumb file={file} />
                        <span className="media-badge">
                          {file.kind === 'video' ? <Film size={11} /> : <ImageIcon size={11} />} {file.kind}
                        </span>
                      </div>
                      <div className="media-meta">
                        <div className="media-filename">{file.name}</div>
                        <div className="queue-sub">
                          {(file.size / (1024 * 1024)).toFixed(2)} MB ·{' '}
                          {new Date(file.lastModified).toLocaleDateString()}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {savedFolder && savedFolder.permissionState === 'granted' && folderFiles.length === 0 && !folderBusy && (
                <p className="hint">This folder is ready — no saved media files yet.</p>
              )}
            </>
          )}
        </div>
      </section>

      <section className="card hue-gold card-static">
        <div className="card-header">
          <div>
            <span className="card-kicker">IndexedDB + Local Duplicate Memory</span>
            <h2>Download History ({vault.length})</h2>
          </div>
          <div className="row">
            <button type="button" className="btn btn-sm" disabled={vault.length === 0} onClick={exportVaultJson}>
              <FileJson size={14} /> Export JSON
            </button>
            <button type="button" className="btn btn-sm" disabled={vault.length === 0} onClick={exportVaultCsv}>
              <FileSpreadsheet size={14} /> Export CSV
            </button>
            <button type="button" className="btn btn-sm btn-danger" disabled={vault.length === 0} onClick={onClear}>
              <Trash2 size={14} /> Clear History
            </button>
          </div>
        </div>

        <div className="stack-sm">
          <input
            type="search"
            className="input"
            placeholder="Search history by @username, platform, folder, shortcode, or caption…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />

          {filtered.length === 0 ? (
            <p className="hint">
              No saved posts yet. Extracted Instagram, Facebook, X &amp; LinkedIn posts are recorded here locally.
            </p>
          ) : (
            <div className="queue-list">
              {filtered.map((item) => (
                <div key={`${item.platform ?? 'instagram'}:${item.shortcode}`} className="queue-row">
                  <div>
                    <div className="row">
                      <span
                        className={`chip ${
                          item.platform === 'facebook'
                            ? 'chip-info'
                            : item.platform === 'x'
                              ? 'chip-violet'
                              : item.platform === 'linkedin'
                                ? 'chip-ok'
                                : 'chip-warn'
                        }`}
                      >
                        {platformShort(item.platform)}
                      </span>
                      <strong>@{item.username}</strong>
                      <span className="mono">{item.shortcode}</span>
                      <span className="chip chip-ok">{item.mediaCount} item(s)</span>
                      {item.folderName && <span className="chip">📁 {item.folderName}</span>}
                    </div>
                    <p className="queue-sub">
                      {item.filenames.slice(0, 2).join(', ')}
                      {item.filenames.length > 2 ? ` (+${item.filenames.length - 2} more)` : ''}
                    </p>
                  </div>
                  <a className="btn btn-sm" href={item.canonicalUrl} target="_blank" rel="noopener noreferrer">
                    Open
                  </a>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={() => onRemove(item.shortcode)}
                    aria-label={`Remove ${item.shortcode} from history`}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <section className="card hue-violet card-static">
        <div className="card-header">
          <div className="card-title-group">
            <KeyRound size={18} />
            <div>
              <span className="card-kicker">Companion Browser Extension</span>
              <h2>Chrome / Edge / Brave Pairing</h2>
            </div>
          </div>
          <span className="chip chip-violet">8 Platforms · MV3</span>
        </div>

        <div className="stack-sm">
          <p className="soft">
            Whenever Instagram or Facebook blocks Vercel&apos;s cloud IP, open the post or video in Chrome, Edge, or
            Brave and use the <strong>Suprasūtā Extension</strong> (<span className="mono">extension/</span>) to grab
            media directly from the active tab.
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

      <section className="card hue-emerald card-static">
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
