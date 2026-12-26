import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  Crown,
  Download,
  Layers,
  Link2,
  ListChecks,
  LogOut,
  Moon,
  Play,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Sun,
  Trash2,
} from 'lucide-react';
import { AdminPanel } from './components/AdminPanel';
import { LoginView } from './components/LoginView';
import { PostPreviewCard } from './components/PostPreviewCard';
import { VaultSecurityView } from './components/VaultSecurityView';
import { apiExtractPost, apiFetchMe, apiLogout } from './lib/api';
import { buildMetadataCsv, buildSmartZipName, downloadPostsAsZip, downloadTextFile, triggerUrlDownload } from './lib/export';
import type {
  ActionMode,
  ActiveTab,
  AuthCapabilities,
  AuthUser,
  BatchOptions,
  ExtractedPost,
  NamingTemplate,
  QueueItem,
  VaultEntry,
} from './lib/types';
import { normalizeUrlClient, parseMultipleUrlsClient } from './lib/urlNormalize';
import { addPostToVault, clearVault, loadTheme, loadVault, removeFromVault, saveTheme } from './lib/vault';

const DEFAULT_BATCH_OPTIONS: BatchOptions = {
  actionMode: 'preview',
  namingTemplate: 'smart_title',
  skipDuplicates: true,
  includeMetadataJson: true,
  includeMetadataCsv: true,
  delayMs: 1200,
  autoZipOnComplete: true,
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => loadTheme());
  const [authLoading, setAuthLoading] = useState(true);
  const [authConfigured, setAuthConfigured] = useState(true);
  const [authCapabilities, setAuthCapabilities] = useState<AuthCapabilities | undefined>(undefined);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>('single');

  // Local vault (deduplicates across sessions)
  const [vault, setVault] = useState<VaultEntry[]>(() => loadVault());

  // Single link state
  const [singleUrl, setSingleUrl] = useState('');
  const [singleMode, setSingleMode] = useState<ActionMode>('preview');
  const [singleTemplate, setSingleTemplate] = useState<NamingTemplate>('smart_title');
  const [singleBusy, setSingleBusy] = useState(false);
  const [singleError, setSingleError] = useState('');
  const [singleResult, setSingleResult] = useState<ExtractedPost | null>(null);

  // Multi link paste state
  const [multiText, setMultiText] = useState('');

  // Batch queue state
  const [batchOptions, setBatchOptions] = useState<BatchOptions>(DEFAULT_BATCH_OPTIONS);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchStatus, setBatchStatus] = useState('');
  const [zipBusy, setZipBusy] = useState(false);
  const cancelBatchRef = useRef(false);

  // Sync theme to document root
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    saveTheme(theme);
  }, [theme]);

  // Verify auth session on load
  useEffect(() => {
    let mounted = true;
    apiFetchMe()
      .then((state) => {
        if (!mounted) return;
        setAuthConfigured(state.configured);
        setAuthCapabilities(state.capabilities);
        setUser(state.authenticated && state.user ? state.user : null);
      })
      .finally(() => {
        if (mounted) setAuthLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  // Pre-parse multi link input for instant feedback (tracking params stripped + duplicates flagged)
  const multiParsed = useMemo(() => parseMultipleUrlsClient(multiText, 100), [multiText]);
  const vaultShortcodes = useMemo(() => new Set(vault.map((v) => v.shortcode)), [vault]);

  const completedPosts = useMemo(
    () => queue.map((q) => q.result).filter((p): p is ExtractedPost => Boolean(p)),
    [queue],
  );
  const doneCount = queue.filter((q) => q.status === 'done' || q.status === 'skipped' || q.status === 'error').length;
  const progressPct = queue.length > 0 ? Math.round((doneCount / queue.length) * 100) : 0;

  async function handleLogout() {
    await apiLogout();
    setUser(null);
    setSingleResult(null);
    setActiveTab('single');
  }

  async function handleSingleExtract() {
    setSingleError('');
    setSingleResult(null);
    const norm = normalizeUrlClient(singleUrl);
    if (!norm.ok || !norm.data) {
      setSingleError(norm.error ?? 'Invalid Instagram URL.');
      return;
    }

    setSingleBusy(true);
    try {
      const res = await apiExtractPost(norm.data.canonicalUrl, singleTemplate);
      if (!res.ok) {
        setSingleError(res.error);
        return;
      }
      setSingleResult(res.data);
      setVault((prev) => addPostToVault(prev, res.data));

      if (singleMode === 'immediate') {
        if (res.data.media.length === 1 && res.data.media[0]) {
          triggerUrlDownload(res.data.media[0].downloadUrl, res.data.media[0].filename);
        } else {
          await downloadPostsAsZip([res.data], {
            zipName: buildSmartZipName([res.data]),
            includeJson: true,
            includeCsv: false,
          });
        }
      }
    } catch {
      setSingleError('Network error while extracting this post.');
    } finally {
      setSingleBusy(false);
    }
  }

  function handleSendMultiToBatch(autoStart = false) {
    if (multiParsed.unique.length === 0) return;

    const existing = new Set(queue.map((q) => q.shortcode));
    const additions: QueueItem[] = [];
    for (const u of multiParsed.unique) {
      if (existing.has(u.shortcode)) continue;
      const alreadySaved = batchOptions.skipDuplicates && vaultShortcodes.has(u.shortcode);
      additions.push({
        id: `${u.shortcode}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        canonicalUrl: u.canonicalUrl,
        shortcode: u.shortcode,
        kind: u.kind,
        strippedCount: u.strippedParams.length,
        status: alreadySaved ? 'skipped' : 'pending',
        error: alreadySaved ? 'Already in local Vault (duplicate skipped).' : undefined,
      });
    }

    const nextQueue = [...queue, ...additions];
    setQueue(nextQueue);
    setActiveTab('batch');
    setBatchStatus(
      additions.length > 0
        ? `Queued ${additions.length} unique link(s) (${multiParsed.duplicatesRemoved} duplicate(s) removed).`
        : 'All pasted links are already in the queue.',
    );

    if (autoStart) {
      void runBatchQueue(nextQueue);
    }
  }

  async function runBatchQueue(overrideQueue?: QueueItem[]) {
    if (batchRunning) return;
    const working = [...(overrideQueue ?? queue)];
    if (!working.some((q) => q.status === 'pending')) {
      setBatchStatus('No pending links in queue. Retry failed or add new links first.');
      return;
    }

    cancelBatchRef.current = false;
    setBatchRunning(true);
    setBatchStatus('Running batch extraction…');
    const newlyExtracted: ExtractedPost[] = [];

    for (let i = 0; i < working.length; i += 1) {
      if (cancelBatchRef.current) {
        setBatchStatus('Batch paused by user.');
        break;
      }
      const item = working[i];
      if (!item || item.status !== 'pending') continue;

      if (batchOptions.skipDuplicates && vaultShortcodes.has(item.shortcode)) {
        working[i] = { ...item, status: 'skipped', error: 'Already in local Vault (duplicate skipped).' };
        setQueue([...working]);
        continue;
      }

      working[i] = { ...item, status: 'running', error: undefined };
      setQueue([...working]);

      const res = await apiExtractPost(item.canonicalUrl, batchOptions.namingTemplate);
      if (res.ok) {
        working[i] = { ...item, status: 'done', result: res.data, error: undefined };
        newlyExtracted.push(res.data);
        setVault((prev) => addPostToVault(prev, res.data));
      } else {
        working[i] = { ...item, status: 'error', error: res.error };
      }

      setQueue([...working]);

      const hasMore = working.slice(i + 1).some((q) => q.status === 'pending');
      if (hasMore && !cancelBatchRef.current && batchOptions.delayMs > 0) {
        await sleep(batchOptions.delayMs);
      }
    }

    setBatchRunning(false);
    if (!cancelBatchRef.current) {
      setBatchStatus(`Finished! ${newlyExtracted.length} post(s) extracted in this run.`);
      if ((batchOptions.autoZipOnComplete || batchOptions.actionMode === 'immediate') && newlyExtracted.length > 0) {
        setZipBusy(true);
        await downloadPostsAsZip(newlyExtracted, {
          includeJson: batchOptions.includeMetadataJson,
          includeCsv: batchOptions.includeMetadataCsv,
        }).finally(() => setZipBusy(false));
      }
    }
  }

  function handleRetryFailed() {
    setQueue((prev) => prev.map((q) => (q.status === 'error' ? { ...q, status: 'pending', error: undefined } : q)));
    setBatchStatus('Failed items reset to pending.');
  }

  async function handleDownloadBatchZip() {
    if (completedPosts.length === 0) return;
    setZipBusy(true);
    setBatchStatus('Bundling all completed posts into ZIP…');
    try {
      const res = await downloadPostsAsZip(completedPosts, {
        includeJson: batchOptions.includeMetadataJson,
        includeCsv: batchOptions.includeMetadataCsv,
        onProgress: (done, total) => setBatchStatus(`Downloading media for ZIP: ${done}/${total}…`),
      });
      setBatchStatus(`ZIP ready! ${res.filesAdded} file(s) bundled (${res.failed} failed).`);
    } catch {
      setBatchStatus('ZIP bundling failed. Try per-post downloads.');
    } finally {
      setZipBusy(false);
    }
  }

  function handleExportBatchCsv() {
    if (completedPosts.length === 0) return;
    downloadTextFile(buildMetadataCsv(completedPosts), 'suprasuta_batch_metadata.csv', 'text/csv;charset=utf-8');
  }

  if (authLoading) {
    return (
      <div className="login-wrap">
        <div className="card hue-amber row">
          <span className="spinner" aria-hidden="true" /> Checking secure session…
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <main className="shell">
        <div className="row-between">
          <span className="hint">Suprasūtā Media Studio</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          >
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
            {theme === 'dark' ? 'Light' : 'Dark'}
          </button>
        </div>
        <LoginView configured={authConfigured} capabilities={authCapabilities} onSuccess={setUser} />
      </main>
    );
  }

  const singlePreviewNorm = singleUrl.trim() ? normalizeUrlClient(singleUrl) : null;

  return (
    <div className="shell">
      <div className="studio-frame">
        <header className="masthead">
          <div className="brand-lockup">
            <img src="/icons/AN_icon_128_dark.png" alt="Suprasūtā logo" className="brand-mark" />
            <div>
              <h1 className="brand-title">Suprasūtā Media Extractor</h1>
              <p className="brand-tagline">AI notes, carousels &amp; learning reels — extracted securely.</p>
            </div>
          </div>

          <div className="header-actions">
            <span className="user-pill">
              <span className="status-dot" aria-hidden="true" /> {user.name}
              {user.role === 'admin' && <span className="chip chip-violet">Admin</span>}
            </span>
            {user.role === 'admin' && (
              <button
                type="button"
                className={`btn btn-sm ${activeTab === 'admin' ? 'btn-rose' : ''}`}
                onClick={() => setActiveTab('admin')}
              >
                <Crown size={15} /> Admin
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              aria-label="Toggle dark and light mode"
            >
              {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
              {theme === 'dark' ? 'Light' : 'Dark'}
            </button>
            <button type="button" className="btn btn-sm" onClick={handleLogout}>
              <LogOut size={15} /> Sign out
            </button>
          </div>
        </header>

        {/* 4 Backlit Suprasūtā Navigation Cards */}
        <nav className="top-menu" aria-label="Workspace modes">
          <button
            type="button"
            className={`top-menu-item hue-amber ${activeTab === 'single' ? 'on' : ''}`}
            onClick={() => setActiveTab('single')}
          >
            <span className="menu-icon">
              <Link2 size={18} />
            </span>
            <span className="menu-title">Single Link</span>
            <span className="menu-sub">Preview or download one post or reel</span>
          </button>

          <button
            type="button"
            className={`top-menu-item hue-rose ${activeTab === 'multi' ? 'on' : ''}`}
            onClick={() => setActiveTab('multi')}
          >
            <span className="menu-icon">
              <Layers size={18} />
            </span>
            <span className="menu-title">Multi Links</span>
            <span className="menu-sub">Paste many links &amp; auto-deduplicate</span>
          </button>

          <button
            type="button"
            className={`top-menu-item hue-sapphire ${activeTab === 'batch' ? 'on' : ''}`}
            onClick={() => setActiveTab('batch')}
          >
            <span className="menu-icon">
              <ListChecks size={18} />
            </span>
            <span className="menu-title">Batch Queue ({queue.length})</span>
            <span className="menu-sub">Paced queue, ZIP &amp; CSV options</span>
          </button>

          <button
            type="button"
            className={`top-menu-item hue-violet ${activeTab === 'vault' ? 'on' : ''}`}
            onClick={() => setActiveTab('vault')}
          >
            <span className="menu-icon">
              <ShieldCheck size={18} />
            </span>
            <span className="menu-title">Vault &amp; Security</span>
            <span className="menu-sub">Saved history, extension &amp; defenses</span>
          </button>
        </nav>

        {/* TAB 1: SINGLE LINK */}
        {activeTab === 'single' && (
          <main className="stack">
            <section className="card hue-amber card-static">
              <div className="card-header">
                <div>
                  <span className="card-kicker">Quick Extractor</span>
                  <h2>Paste a single Instagram URL</h2>
                </div>
                <div className="segmented" role="group" aria-label="Download behavior">
                  <button
                    type="button"
                    className={`seg-btn ${singleMode === 'preview' ? 'active' : ''}`}
                    onClick={() => setSingleMode('preview')}
                  >
                    Preview &amp; Download
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${singleMode === 'immediate' ? 'active' : ''}`}
                    onClick={() => setSingleMode('immediate')}
                  >
                    Immediate Download
                  </button>
                </div>
              </div>

              <div className="stack">
                <div className="field">
                  <label htmlFor="single-url-input">Post or Reel URL</label>
                  <input
                    id="single-url-input"
                    className="input mono"
                    type="url"
                    placeholder="https://www.instagram.com/p/... or /reel/..."
                    value={singleUrl}
                    onChange={(e) => setSingleUrl(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !singleBusy) void handleSingleExtract();
                    }}
                  />
                </div>

                {singlePreviewNorm?.ok && singlePreviewNorm.data && (
                  <div className="row">
                    <span className="chip chip-ok">
                      <CheckCircle2 size={12} /> Valid /{singlePreviewNorm.data.kind}/{singlePreviewNorm.data.shortcode}
                    </span>
                    {singlePreviewNorm.data.strippedParams.length > 0 && (
                      <span className="chip chip-warn">
                        Stripped {singlePreviewNorm.data.strippedParams.length} tracking param(s)
                      </span>
                    )}
                    {vaultShortcodes.has(singlePreviewNorm.data.shortcode) && (
                      <span className="chip chip-info">Already in local Vault</span>
                    )}
                  </div>
                )}

                <div className="row-between">
                  <div className="field">
                    <label htmlFor="single-naming">File naming format</label>
                    <select
                      id="single-naming"
                      className="select"
                      value={singleTemplate}
                      onChange={(e) => setSingleTemplate(e.target.value as NamingTemplate)}
                    >
                      <option value="smart_title">Content-Title_01.ext (Smart — recommended)</option>
                      <option value="smart_user_title">username_Content-Title_01.ext</option>
                      <option value="smart_date_title">YYYY-MM-DD_Content-Title_01.ext</option>
                      <option value="user_code_index">username_shortcode_01.ext</option>
                      <option value="code_index">shortcode_01.ext</option>
                      <option value="date_user_code_index">YYYY-MM-DD_username_shortcode_01.ext</option>
                    </select>
                  </div>

                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={singleBusy || !singleUrl.trim()}
                    onClick={handleSingleExtract}
                  >
                    {singleBusy ? <span className="spinner" aria-hidden="true" /> : <Sparkles size={16} />}
                    {singleBusy
                      ? 'Extracting…'
                      : singleMode === 'immediate'
                        ? 'Extract & Download'
                        : 'Extract & Preview'}
                  </button>
                </div>

                {singleError && (
                  <div className="banner banner-err" role="alert">
                    <div>
                      <strong>Could not extract:</strong> {singleError}
                    </div>
                  </div>
                )}
              </div>
            </section>

            {singleResult && <PostPreviewCard post={singleResult} hueClass="hue-teal" />}
          </main>
        )}

        {/* TAB 2: MULTI LINKS */}
        {activeTab === 'multi' && (
          <main className="stack">
            <section className="card hue-rose card-static">
              <div className="card-header">
                <div>
                  <span className="card-kicker">Bulk Paste &amp; Cleanup</span>
                  <h2>Paste multiple Instagram links</h2>
                </div>
                <span className="chip chip-warn">Auto-strips tracking params</span>
              </div>

              <div className="stack">
                <div className="field">
                  <label htmlFor="multi-url-input">
                    One per line or pasted directly from notes/WhatsApp (max 100 unique posts per paste)
                  </label>
                  <textarea
                    id="multi-url-input"
                    className="textarea"
                    placeholder={`https://www.instagram.com/p/...\nhttps://www.instagram.com/reel/...\n(Duplicates & tracking tags like utm_source/dmpr are cleaned automatically)`}
                    value={multiText}
                    onChange={(e) => setMultiText(e.target.value)}
                  />
                </div>

                <div className="stat-row">
                  <div className="stat-tile hue-emerald">
                    <div className="stat-val">{multiParsed.unique.length}</div>
                    <div className="stat-label">Unique Valid</div>
                  </div>
                  <div className="stat-tile hue-amber">
                    <div className="stat-val">{multiParsed.duplicatesRemoved}</div>
                    <div className="stat-label">Duplicates Removed</div>
                  </div>
                  <div className="stat-tile hue-coral">
                    <div className="stat-val">{multiParsed.rejected.length}</div>
                    <div className="stat-label">Rejected / Unsafe</div>
                  </div>
                </div>

                {multiParsed.rejected.length > 0 && (
                  <div className="banner banner-warn">
                    <div>
                      <strong>Ignored {multiParsed.rejected.length} invalid or blocked link(s):</strong>{' '}
                      {multiParsed.rejected.slice(0, 3).map((r) => r.error).join(' · ')}
                    </div>
                  </div>
                )}

                <div className="row">
                  <button
                    type="button"
                    className="btn btn-rose"
                    disabled={multiParsed.unique.length === 0}
                    onClick={() => handleSendMultiToBatch(false)}
                  >
                    <ListChecks size={16} /> Add to Batch Queue
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={multiParsed.unique.length === 0}
                    onClick={() => handleSendMultiToBatch(true)}
                  >
                    <Play size={16} /> Queue &amp; Start Now
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!multiText}
                    onClick={() => setMultiText('')}
                  >
                    Clear
                  </button>
                </div>
              </div>
            </section>
          </main>
        )}

        {/* TAB 3: BATCH QUEUE */}
        {activeTab === 'batch' && (
          <main className="stack">
            <section className="card hue-sapphire card-static">
              <div className="card-header">
                <div>
                  <span className="card-kicker">Batch Controls</span>
                  <h2>Queue Options &amp; Progress</h2>
                </div>
                <span className="chip chip-info">
                  {doneCount}/{queue.length} processed ({progressPct}%)
                </span>
              </div>

              <div className="stack">
                <progress className="progress-bar" value={progressPct} max={100} aria-label="Batch progress" />

                <div className="grid-2">
                  <label className="option-toggle">
                    <input
                      type="checkbox"
                      checked={batchOptions.skipDuplicates}
                      onChange={(e) => setBatchOptions((o) => ({ ...o, skipDuplicates: e.target.checked }))}
                    />
                    <span>
                      <span className="option-label">Skip already-saved duplicates</span>
                      <span className="option-desc">Checks shortcodes against your local Vault before fetching.</span>
                    </span>
                  </label>

                  <label className="option-toggle">
                    <input
                      type="checkbox"
                      checked={batchOptions.autoZipOnComplete}
                      onChange={(e) => setBatchOptions((o) => ({ ...o, autoZipOnComplete: e.target.checked }))}
                    />
                    <span>
                      <span className="option-label">Single ZIP download when finished</span>
                      <span className="option-desc">Bundles all files into one .zip so your browser only prompts once.</span>
                    </span>
                  </label>

                  <label className="option-toggle">
                    <input
                      type="checkbox"
                      checked={batchOptions.includeMetadataJson}
                      onChange={(e) => setBatchOptions((o) => ({ ...o, includeMetadataJson: e.target.checked }))}
                    />
                    <span>
                      <span className="option-label">Include metadata.json in ZIP</span>
                      <span className="option-desc">Captions, @usernames, canonical URLs, timestamps &amp; filenames.</span>
                    </span>
                  </label>

                  <label className="option-toggle">
                    <input
                      type="checkbox"
                      checked={batchOptions.includeMetadataCsv}
                      onChange={(e) => setBatchOptions((o) => ({ ...o, includeMetadataCsv: e.target.checked }))}
                    />
                    <span>
                      <span className="option-label">Include metadata.csv in ZIP</span>
                      <span className="option-desc">Spreadsheet-safe CSV with formula-injection protection.</span>
                    </span>
                  </label>
                </div>

                <div className="grid-3">
                  <div className="field">
                    <label htmlFor="batch-action-mode">Action mode</label>
                    <select
                      id="batch-action-mode"
                      className="select"
                      value={batchOptions.actionMode}
                      onChange={(e) => setBatchOptions((o) => ({ ...o, actionMode: e.target.value as ActionMode }))}
                    >
                      <option value="preview">Preview &amp; Download</option>
                      <option value="immediate">Immediate Download</option>
                    </select>
                  </div>

                  <div className="field">
                    <label htmlFor="batch-naming">Filename template</label>
                    <select
                      id="batch-naming"
                      className="select"
                      value={batchOptions.namingTemplate}
                      onChange={(e) =>
                        setBatchOptions((o) => ({ ...o, namingTemplate: e.target.value as NamingTemplate }))
                      }
                    >
                      <option value="smart_title">Content-Title_01.ext (Smart — recommended)</option>
                      <option value="smart_user_title">username_Content-Title_01.ext</option>
                      <option value="smart_date_title">YYYY-MM-DD_Content-Title_01.ext</option>
                      <option value="user_code_index">username_shortcode_01.ext</option>
                      <option value="code_index">shortcode_01.ext</option>
                      <option value="date_user_code_index">YYYY-MM-DD_username_shortcode_01.ext</option>
                    </select>
                  </div>

                  <div className="field">
                    <label htmlFor="batch-delay">Polite pacing delay</label>
                    <select
                      id="batch-delay"
                      className="select"
                      value={batchOptions.delayMs}
                      onChange={(e) => setBatchOptions((o) => ({ ...o, delayMs: Number(e.target.value) }))}
                    >
                      <option value={800}>0.8s between links</option>
                      <option value={1200}>1.2s between links (recommended)</option>
                      <option value={2500}>2.5s between links (gentle)</option>
                    </select>
                  </div>
                </div>

                <div className="row">
                  {!batchRunning ? (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={queue.length === 0}
                      onClick={() => void runBatchQueue()}
                    >
                      <Play size={15} /> Start Batch
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={() => {
                        cancelBatchRef.current = true;
                      }}
                    >
                      Pause Batch
                    </button>
                  )}

                  <button
                    type="button"
                    className="btn btn-rose"
                    disabled={zipBusy || completedPosts.length === 0}
                    onClick={handleDownloadBatchZip}
                  >
                    {zipBusy ? <span className="spinner" aria-hidden="true" /> : <Archive size={15} />}
                    Download ZIP ({completedPosts.length})
                  </button>

                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={completedPosts.length === 0}
                    onClick={handleExportBatchCsv}
                  >
                    <Download size={14} /> CSV
                  </button>

                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={batchRunning || !queue.some((q) => q.status === 'error')}
                    onClick={handleRetryFailed}
                  >
                    <RotateCcw size={14} /> Retry Failed
                  </button>

                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    disabled={batchRunning || queue.length === 0}
                    onClick={() => {
                      setQueue([]);
                      setBatchStatus('');
                    }}
                  >
                    <Trash2 size={14} /> Clear Queue
                  </button>
                </div>

                {batchStatus && <div className="banner banner-info">{batchStatus}</div>}

                {queue.length === 0 ? (
                  <p className="hint">Your queue is empty. Paste links in the Multi Links tab to queue them here.</p>
                ) : (
                  <div className="queue-list">
                    {queue.map((item) => (
                      <div key={item.id} className="queue-row">
                        <div>
                          <div className="queue-url">{item.canonicalUrl}</div>
                          <div className="queue-sub">
                            {item.strippedCount > 0 ? `Stripped ${item.strippedCount} tracking param(s) · ` : ''}
                            {item.status === 'done' && item.result
                              ? `@${item.result.username} · ${item.result.mediaCount} item(s)`
                              : item.error ?? 'Waiting'}
                          </div>
                        </div>
                        <span
                          className={`chip ${
                            item.status === 'done'
                              ? 'chip-ok'
                              : item.status === 'error'
                                ? 'chip-err'
                                : item.status === 'running'
                                  ? 'chip-info'
                                  : item.status === 'skipped'
                                    ? 'chip-warn'
                                    : ''
                          }`}
                        >
                          {item.status}
                        </span>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          disabled={batchRunning}
                          onClick={() => setQueue((prev) => prev.filter((q) => q.id !== item.id))}
                          aria-label={`Remove ${item.shortcode}`}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>

            {completedPosts.map((post, idx) => (
              <PostPreviewCard
                key={post.shortcode}
                post={post}
                hueClass={idx % 3 === 0 ? 'hue-teal' : idx % 3 === 1 ? 'hue-gold' : 'hue-coral'}
              />
            ))}
          </main>
        )}

        {/* TAB 4: VAULT & SECURITY */}
        {activeTab === 'vault' && (
          <VaultSecurityView
            vault={vault}
            onRemove={(code) => setVault((prev) => removeFromVault(prev, code))}
            onClear={() => setVault(clearVault())}
          />
        )}

        {/* TAB 5: ADMIN CONSOLE (Admins only) */}
        {activeTab === 'admin' && user.role === 'admin' && <AdminPanel />}

        <footer className="footer">
          <p>
            Suprasūtā Media Extractor · Personal AI-notes &amp; learning archival utility · Strict SSRF, CSP, CSRF &amp;
            Zip-Slip defenses enabled · Use responsibly and respect creator rights.
          </p>
        </footer>
      </div>
    </div>
  );
}
