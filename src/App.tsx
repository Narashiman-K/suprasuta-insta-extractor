import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  Crown,
  Download,
  Eraser,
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
import { DisclaimerGate } from './components/DisclaimerGate';
import { LoginView } from './components/LoginView';
import { PostPreviewCard } from './components/PostPreviewCard';
import { VaultSecurityView } from './components/VaultSecurityView';
import { YouTubeHelperCard } from './components/YouTubeHelperCard';
import { apiExtractPost, apiFetchMe, apiImportMedia, apiLogout } from './lib/api';
import { parseImportHash, type ExtensionImportPayload } from './lib/extensionImport';
import { PERSONAL_USE_NOTICE, hasAcceptedDisclaimer } from './lib/disclaimer';
import { parseDirectMediaUrl } from './lib/directMedia';
import { buildMetadataCsv, downloadPostsAsZip, downloadTextFile, triggerUrlDownload } from './lib/export';
import { buildYtDlpBatchCommands, buildYtDlpForCanonicalUrl } from './lib/ytDlp';
import {
  cacheUserProfile,
  clearAllBrowserData,
  clearCachedUserProfile,
  forgetSavedFolder,
  getSavedFolder,
  loadHistoryFromIndexedDb,
  pickAndSaveFolder,
  requestFolderPermission,
  saveBlobToFolder,
  type SavedFolderRecord,
} from './lib/storageDb';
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
import { normalizeUrlClient, parseMultipleUrlsClient, platformShort } from './lib/urlNormalize';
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
  const [disclaimerAccepted, setDisclaimerAccepted] = useState<boolean>(() => hasAcceptedDisclaimer());
  const [authLoading, setAuthLoading] = useState(true);
  const [authConfigured, setAuthConfigured] = useState(true);
  const [authCapabilities, setAuthCapabilities] = useState<AuthCapabilities | undefined>(undefined);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>('single');

  // Local vault (deduplicates across sessions, mirrored in IndexedDB)
  const [vault, setVault] = useState<VaultEntry[]>(() => loadVault());
  const [savedFolder, setSavedFolder] = useState<SavedFolderRecord | null>(null);
  const [showClearModal, setShowClearModal] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);
  const clearModalRef = useRef<HTMLDivElement | null>(null);
  const clearTriggerRef = useRef<HTMLButtonElement | null>(null);
  const clearCancelRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!showClearModal) return;
    clearCancelRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !clearingCache) {
        setShowClearModal(false);
        return;
      }
      if (event.key === 'Tab' && clearModalRef.current) {
        const focusable = Array.from(
          clearModalRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusable.length === 0) return;
        const first = focusable[0]!;
        const last = focusable[focusable.length - 1]!;
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      clearTriggerRef.current?.focus();
    };
  }, [showClearModal, clearingCache]);

  // Single link state
  const [singleUrl, setSingleUrl] = useState('');
  const [singleMode, setSingleMode] = useState<ActionMode>('preview');
  const [singleTemplate, setSingleTemplate] = useState<NamingTemplate>('smart_title');
  const [singleBusy, setSingleBusy] = useState(false);
  const [singleError, setSingleError] = useState('');
  const [singleResult, setSingleResult] = useState<ExtractedPost | null>(null);
  const [directUrl, setDirectUrl] = useState('');
  const [directMsg, setDirectMsg] = useState('');
  const [directError, setDirectError] = useState('');
  const [ytBatchCopied, setYtBatchCopied] = useState('');
  const [pendingImport, setPendingImport] = useState<ExtensionImportPayload | null>(() =>
    parseImportHash(window.location.hash),
  );
  const [importNotice, setImportNotice] = useState('');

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

  // Hydrate IndexedDB history + saved folder handle (no files stored inside browser)
  useEffect(() => {
    let mounted = true;
    loadHistoryFromIndexedDb()
      .then((rows) => {
        if (mounted && rows.length > 0) setVault(rows);
      })
      .catch(() => undefined);
    getSavedFolder()
      .then((rec) => {
        if (mounted) setSavedFolder(rec);
      })
      .catch(() => undefined);
    return () => {
      mounted = false;
    };
  }, []);

  // Strip #import= hash from the URL bar immediately after parsing
  useEffect(() => {
    if (window.location.hash.startsWith('#import=')) {
      window.history.replaceState({}, '', `${window.location.pathname}${window.location.search}`);
    }
  }, []);

  // Once signed in, automatically sign and preview any handoff sent from the browser extension
  useEffect(() => {
    if (!user || !pendingImport) return;
    let cancelled = false;
    const payload = pendingImport;
    setPendingImport(null);
    setActiveTab('single');
    setSingleBusy(true);
    setSingleError('');
    setImportNotice('Importing media from your browser extension…');

    apiImportMedia(payload, singleTemplate)
      .then((res) => {
        if (cancelled) return;
        if (!res.ok) {
          setSingleError(res.error);
          setImportNotice('');
          return;
        }
        setSingleResult(res.data);
        const folderLabel = savedFolder?.permissionState === 'granted' ? savedFolder.folderName : undefined;
        setVault((prev) => addPostToVault(prev, res.data, folderLabel));
        setImportNotice('Imported from your browser extension (zero cookies sent). Preview, rename, ZIP, or convert MP4 → GIF below.');
      })
      .catch(() => {
        if (!cancelled) {
          setSingleError('Could not import extension media. Please try again.');
          setImportNotice('');
        }
      })
      .finally(() => {
        if (!cancelled) setSingleBusy(false);
      });

    return () => {
      cancelled = true;
    };
  }, [user, pendingImport, singleTemplate, savedFolder]);

  // Verify auth session on load (90-day HttpOnly cookie; caches only non-sensitive profile metadata)
  useEffect(() => {
    let mounted = true;
    apiFetchMe()
      .then((state) => {
        if (!mounted) return;
        setAuthConfigured(state.configured);
        setAuthCapabilities(state.capabilities);
        if (state.authenticated && state.user) {
          setUser(state.user);
          cacheUserProfile(state.user);
        } else {
          setUser(null);
          clearCachedUserProfile();
        }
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
    clearCachedUserProfile();
    setUser(null);
    setSingleResult(null);
    setActiveTab('single');
  }

  async function handleConfirmClearCacheAndSession() {
    setClearingCache(true);
    try {
      await apiLogout();
      await clearAllBrowserData();
      setSavedFolder(null);
      setVault([]);
      setQueue([]);
      setSingleResult(null);
      setSingleUrl('');
      setMultiText('');
      setUser(null);
      setActiveTab('single');
      setTheme('dark');
      setDisclaimerAccepted(false);
      setShowClearModal(false);
    } finally {
      setClearingCache(false);
    }
  }

  async function handleChooseFolder() {
    try {
      const rec = await pickAndSaveFolder();
      if (rec) setSavedFolder(rec);
    } catch {
      // User cancelled picker
    }
  }

  async function handleReconnectFolder() {
    if (!savedFolder) return;
    const nextState = await requestFolderPermission(savedFolder.handle);
    setSavedFolder((prev) => (prev ? { ...prev, permissionState: nextState } : null));
  }

  async function handleForgetFolder() {
    await forgetSavedFolder();
    setSavedFolder(null);
  }

  async function savePostDirectlyToFolder(post: ExtractedPost): Promise<boolean> {
    if (!savedFolder || savedFolder.permissionState !== 'granted') return false;
    for (const item of post.media) {
      const res = await fetch(item.downloadUrl, { credentials: 'include' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      await saveBlobToFolder(savedFolder.handle, blob, item.filename);
    }
    return true;
  }

  async function handleSingleExtract() {
    setSingleError('');
    setSingleResult(null);
    const norm = normalizeUrlClient(singleUrl);
    if (!norm.ok || !norm.data) {
      setSingleError(norm.error ?? 'Invalid social media URL.');
      return;
    }

    // YouTube uses local yt-dlp commands only (no serverless thumbnail/metadata fetch)
    if (norm.data.platform === 'youtube') {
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
      const folderLabel = savedFolder?.permissionState === 'granted' ? savedFolder.folderName : undefined;
      setVault((prev) => addPostToVault(prev, res.data, folderLabel));

      if (singleMode === 'immediate') {
        const savedToDir = await savePostDirectlyToFolder(res.data).catch(() => false);
        if (!savedToDir) {
          if (res.data.media.length === 1 && res.data.media[0]) {
            triggerUrlDownload(res.data.media[0].downloadUrl, res.data.media[0].filename);
          } else {
            await downloadPostsAsZip([res.data], {
              includeJson: true,
              includeCsv: false,
            });
          }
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

    const existing = new Set(queue.map((q) => `${q.platform}:${q.shortcode}`));
    const additions: QueueItem[] = [];
    for (const u of multiParsed.unique) {
      if (existing.has(`${u.platform}:${u.shortcode}`)) continue;
      if (u.platform === 'youtube') {
        additions.push({
          id: `${u.platform}-${u.shortcode}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          platform: u.platform,
          canonicalUrl: u.canonicalUrl,
          shortcode: u.shortcode,
          kind: u.kind,
          strippedCount: u.strippedParams.length,
          status: 'skipped',
          error: 'YouTube link — use the copied yt-dlp command on your computer.',
        });
        continue;
      }
      const alreadySaved = batchOptions.skipDuplicates && vaultShortcodes.has(u.shortcode);
      additions.push({
        id: `${u.platform}-${u.shortcode}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        platform: u.platform,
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
        const folderLabel = savedFolder?.permissionState === 'granted' ? savedFolder.folderName : undefined;
        setVault((prev) => addPostToVault(prev, res.data, folderLabel));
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
        if (savedFolder?.permissionState === 'granted' && batchOptions.actionMode === 'immediate') {
          setBatchStatus(`Saving ${newlyExtracted.length} post(s) directly to "${savedFolder.folderName}"…`);
          for (const p of newlyExtracted) {
            await savePostDirectlyToFolder(p).catch(() => undefined);
          }
          setBatchStatus(`Saved ${newlyExtracted.length} post(s) directly to "${savedFolder.folderName}".`);
        } else {
          setZipBusy(true);
          await downloadPostsAsZip(newlyExtracted, {
            includeJson: batchOptions.includeMetadataJson,
            includeCsv: batchOptions.includeMetadataCsv,
          }).finally(() => setZipBusy(false));
        }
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

  if (!disclaimerAccepted) {
    return <DisclaimerGate onAccept={() => setDisclaimerAccepted(true)} />;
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
        <LoginView
          configured={authConfigured}
          capabilities={authCapabilities}
          onSuccess={(loggedInUser) => {
            cacheUserProfile(loggedInUser);
            setUser(loggedInUser);
          }}
        />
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
              <p className="brand-tagline">
                IG · FB · X · LinkedIn · Bluesky · Reddit · Pinterest · Threads · YouTube (yt-dlp)
              </p>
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
            <button
              ref={clearTriggerRef}
              type="button"
              className="btn btn-sm btn-danger"
              onClick={() => setShowClearModal(true)}
              aria-label="Clear cache and session"
            >
              <Eraser size={15} /> Clear Cache &amp; Session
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
                  <h2>Paste a single media URL</h2>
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
                  <label htmlFor="single-url-input">Paste a link (IG, FB, X, LinkedIn, Bluesky, Reddit, Pinterest, Threads)</label>
                  <input
                    id="single-url-input"
                    className="input mono"
                    type="url"
                    placeholder="https://bsky.app/... | reddit.com/... | pinterest.com/pin/... | threads.net/..."
                    value={singleUrl}
                    onChange={(e) => setSingleUrl(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !singleBusy) void handleSingleExtract();
                    }}
                  />
                </div>

                {singlePreviewNorm?.ok && singlePreviewNorm.data && (
                  <div className="row">
                    <span
                      className={`chip ${
                        singlePreviewNorm.data.platform === 'facebook'
                          ? 'chip-info'
                          : singlePreviewNorm.data.platform === 'x'
                            ? 'chip-violet'
                            : singlePreviewNorm.data.platform === 'linkedin'
                              ? 'chip-ok'
                              : 'chip-warn'
                      }`}
                    >
                      {platformShort(singlePreviewNorm.data.platform)}
                    </span>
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
                      : singlePreviewNorm?.ok && singlePreviewNorm.data?.platform === 'youtube'
                        ? 'Show yt-dlp Commands'
                        : singleMode === 'immediate'
                          ? 'Extract & Download'
                          : 'Extract & Preview'}
                  </button>
                </div>

                {importNotice && (
                  <div className="banner banner-ok" role="status" aria-live="polite">
                    {importNotice}
                  </div>
                )}

                {singleError && (
                  <div className="banner banner-err stack-sm" role="alert">
                    <div>
                      <strong>Could not extract:</strong> {singleError}
                      {singlePreviewNorm?.ok &&
                        singlePreviewNorm.data &&
                        singlePreviewNorm.data.platform !== 'youtube' &&
                        (() => {
                          const cmd = buildYtDlpForCanonicalUrl(singlePreviewNorm.data.canonicalUrl);
                          if (!cmd) return null;
                          return (
                            <div className="stack-sm login-error">
                              <span className="hint">Local fallback command (run inside your target folder):</span>
                              <div className="token-box">{cmd}</div>
                            </div>
                          );
                        })()}
                    </div>
                  </div>
                )}
              </div>
            </section>

            {singlePreviewNorm?.ok && singlePreviewNorm.data?.platform === 'youtube' && (
              <YouTubeHelperCard videoId={singlePreviewNorm.data.shortcode} />
            )}

            {singleResult && singlePreviewNorm?.data?.platform !== 'youtube' && (
              <PostPreviewCard
                post={singleResult}
                hueClass="hue-teal"
                folderName={savedFolder?.permissionState === 'granted' ? savedFolder.folderName : undefined}
                onSaveToFolder={
                  savedFolder?.permissionState === 'granted'
                    ? async (p) => {
                        await savePostDirectlyToFolder(p);
                      }
                    : undefined
                }
                onWriteBlobToFolder={
                  savedFolder?.permissionState === 'granted'
                    ? async (blob, filename) => {
                        await saveBlobToFolder(savedFolder.handle, blob, filename);
                      }
                    : undefined
                }
              />
            )}

            <section className="card hue-teal card-static">
              <div className="card-header">
                <div>
                  <span className="card-kicker">Client-Side Only · Zero Server SSRF Risk</span>
                  <h3>Direct Media File Link (.mp4, .webm, .gif, .mp3, .jpg, .png, .webp)</h3>
                </div>
                <span className="chip chip-ok">Direct Browser Download</span>
              </div>
              <div className="stack-sm">
                <p className="soft">
                  Paste any direct HTTPS video, audio, or image file URL. Downloads straight from your browser (never
                  bounces through your Vercel server).
                </p>
                <div className="row">
                  <input
                    className="input mono admin-email-input"
                    type="url"
                    placeholder="https://example.com/animation.gif or lecture.mp4 or .mp3"
                    value={directUrl}
                    onChange={(e) => {
                      setDirectUrl(e.target.value);
                      setDirectError('');
                      setDirectMsg('');
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={!directUrl.trim()}
                    onClick={() => {
                      setDirectError('');
                      setDirectMsg('');
                      const parsed = parseDirectMediaUrl(directUrl);
                      if (!parsed.ok || !parsed.data) {
                        setDirectError(parsed.error ?? 'Invalid direct media URL.');
                        return;
                      }
                      const a = document.createElement('a');
                      a.href = parsed.data.url;
                      a.download = parsed.data.filename;
                      a.target = '_blank';
                      a.rel = 'noopener noreferrer';
                      document.body.appendChild(a);
                      a.click();
                      a.remove();
                      setDirectMsg(`Opened direct ${parsed.data.kind} download: ${parsed.data.filename}`);
                    }}
                  >
                    <Download size={14} /> Download File
                  </button>
                </div>
                {directError && <div className="banner banner-err">{directError}</div>}
                {directMsg && <div className="banner banner-ok">{directMsg}</div>}
              </div>
            </section>
          </main>
        )}

        {/* TAB 2: MULTI LINKS */}
        {activeTab === 'multi' && (
          <main className="stack">
            <section className="card hue-rose card-static">
              <div className="card-header">
                <div>
                  <span className="card-kicker">Bulk Paste &amp; Cleanup</span>
                  <h2>Paste multiple links (all 8 platforms)</h2>
                </div>
                <span className="chip chip-warn">Auto-strips tracking params</span>
              </div>

              <div className="stack">
                <div className="field">
                  <label htmlFor="multi-url-input">
                    One per line or pasted directly from notes/WhatsApp (max 100 unique links per paste)
                  </label>
                  <textarea
                    id="multi-url-input"
                    className="textarea"
                    placeholder={`instagram.com/p/... | facebook.com/reel/... | x.com/user/status/...\nlinkedin.com/posts/... | bsky.app/profile/.../post/...\nreddit.com/r/.../comments/... | pinterest.com/pin/... | threads.net/@.../post/...`}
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

                {multiParsed.unique.some((u) => u.platform === 'youtube') && (() => {
                  const ytIds = multiParsed.unique.filter((u) => u.platform === 'youtube').map((u) => u.shortcode);
                  const copyBatch = async (mode: 'simple' | 'video' | 'audio') => {
                    const cmd = buildYtDlpBatchCommands(ytIds, mode);
                    try {
                      await navigator.clipboard.writeText(cmd);
                      setYtBatchCopied(`Copied ${mode} yt-dlp command for ${ytIds.length} YouTube link(s)!`);
                      setTimeout(() => setYtBatchCopied(''), 2500);
                    } catch {
                      // ignore
                    }
                  };
                  return (
                    <div className="banner banner-info stack-sm">
                      <div>
                        <strong>Detected {ytIds.length} YouTube link(s):</strong> Copy a single{' '}
                        <span className="mono">yt-dlp --sleep-interval 10</span> command to download them locally:
                        <div className="row">
                          <button type="button" className="btn btn-sm" onClick={() => void copyBatch('simple')}>
                            Copy Simple
                          </button>
                          <button type="button" className="btn btn-sm btn-primary" onClick={() => void copyBatch('video')}>
                            Copy Best MP4
                          </button>
                          <button type="button" className="btn btn-sm" onClick={() => void copyBatch('audio')}>
                            Copy Audio MP3
                          </button>
                          {ytBatchCopied && <span className="hint">{ytBatchCopied}</span>}
                        </div>
                      </div>
                    </div>
                  );
                })()}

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
                key={`${post.platform ?? 'instagram'}:${post.shortcode}`}
                post={post}
                hueClass={idx % 3 === 0 ? 'hue-teal' : idx % 3 === 1 ? 'hue-gold' : 'hue-coral'}
                folderName={savedFolder?.permissionState === 'granted' ? savedFolder.folderName : undefined}
                onSaveToFolder={
                  savedFolder?.permissionState === 'granted'
                    ? async (p) => {
                        await savePostDirectlyToFolder(p);
                      }
                    : undefined
                }
                onWriteBlobToFolder={
                  savedFolder?.permissionState === 'granted'
                    ? async (blob, filename) => {
                        await saveBlobToFolder(savedFolder.handle, blob, filename);
                      }
                    : undefined
                }
              />
            ))}
          </main>
        )}

        {/* TAB 4: VAULT & SECURITY */}
        {activeTab === 'vault' && (
          <VaultSecurityView
            vault={vault}
            savedFolder={savedFolder}
            onChooseFolder={handleChooseFolder}
            onReconnectFolder={handleReconnectFolder}
            onForgetFolder={handleForgetFolder}
            onRemove={(code) => setVault((prev) => removeFromVault(prev, code))}
            onClear={() => setVault(clearVault())}
          />
        )}

        {/* TAB 5: ADMIN CONSOLE (Admins only) */}
        {activeTab === 'admin' && user.role === 'admin' && <AdminPanel />}

        {showClearModal && (
          <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="clear-modal-title">
            <div ref={clearModalRef} className="card hue-rose modal-card stack">
              <div className="card-header">
                <h3 id="clear-modal-title">Clear Cache &amp; Session?</h3>
              </div>
              <p className="soft">
                This will wipe your browser&apos;s IndexedDB history, saved folder handle &amp; permission,
                localStorage/sessionStorage cache, Service Worker cache, and sign out your 90-day session cookie.
              </p>
              <div className="banner banner-ok">
                Files already downloaded to your computer/phone folder are <strong>NOT</strong> deleted.
              </div>
              <div className="row-between">
                <button
                  ref={clearCancelRef}
                  type="button"
                  className="btn btn-sm"
                  disabled={clearingCache}
                  onClick={() => setShowClearModal(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-rose"
                  disabled={clearingCache}
                  onClick={() => void handleConfirmClearCacheAndSession()}
                >
                  {clearingCache ? <span className="spinner" aria-hidden="true" /> : <Eraser size={14} />}
                  {clearingCache ? 'Clearing…' : 'Yes, Clear Everything'}
                </button>
              </div>
            </div>
          </div>
        )}

        <footer className="footer">
          <p>
            © 2026 Suprasūtā · Free for personal, non-commercial use only ·{' '}
            <span className="mono">v20261230.7.7</span>
          </p>
          <p className="footer-legal">{PERSONAL_USE_NOTICE}</p>
        </footer>
      </div>
    </div>
  );
}
