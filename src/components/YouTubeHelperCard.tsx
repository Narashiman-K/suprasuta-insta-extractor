import { useState } from 'react';
import { Check, Copy, Film, Headphones, Terminal } from 'lucide-react';
import { buildYtDlpCommands } from '../lib/ytDlp';

interface YouTubeHelperCardProps {
  videoId: string;
}

function CopyCmdRow({ label, command }: { label: string; command: string }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // User can manually select text in token-box
    }
  }

  return (
    <div className="field">
      <div className="row-between">
        <label>{label}</label>
        <button type="button" className="btn btn-sm" onClick={() => void handleCopy()}>
          {copied ? <Check size={13} /> : <Copy size={13} />}
          {copied ? 'Copied!' : 'Copy command'}
        </button>
      </div>
      <div className="token-box">{command}</div>
    </div>
  );
}

export function YouTubeHelperCard({ videoId }: YouTubeHelperCardProps) {
  const [osTab, setOsTab] = useState<'windows' | 'mac' | 'linux'>('windows');
  const cmds = buildYtDlpCommands(videoId);
  if (!cmds) return null;

  return (
    <article className="card hue-coral card-static stack">
      <div className="card-header">
        <div className="card-title-group">
          <Terminal size={18} />
          <div>
            <span className="card-kicker">YouTube · Local yt-dlp Commands</span>
            <h3>Download Video or Audio on Your Computer</h3>
          </div>
        </div>
        <span className="chip chip-warn">YT · --sleep-interval 10</span>
      </div>

      <p className="soft">
        YouTube blocks direct video/audio downloads from cloud servers like Vercel. Use these ready-to-run{' '}
        <strong>yt-dlp</strong> commands on your own machine to save straight into the folder you want:
      </p>

      <div className="stack-sm">
        <CopyCmdRow label="Simple Command (default best quality)" command={cmds.simple} />
        <CopyCmdRow
          label="Video — Best MP4 with clean title filename"
          command={cmds.videoBestMp4}
        />
        <CopyCmdRow
          label="Audio Only — Best MP3 with clean title filename"
          command={cmds.audioMp3}
        />
      </div>

      <div className="stack-sm">
        <div className="row-between">
          <strong>Quick Setup: Install yt-dlp &amp; Run in Your Folder</strong>
          <div
            className="segmented"
            role="tablist"
            aria-label="Operating system"
            onKeyDown={(e) => {
              const order: Array<'windows' | 'mac' | 'linux'> = ['windows', 'mac', 'linux'];
              const idx = order.indexOf(osTab);
              let next: 'windows' | 'mac' | 'linux' | null = null;
              if (e.key === 'ArrowRight') next = order[(idx + 1) % order.length] ?? null;
              else if (e.key === 'ArrowLeft') next = order[(idx - 1 + order.length) % order.length] ?? null;
              else if (e.key === 'Home') next = 'windows';
              else if (e.key === 'End') next = 'linux';
              if (next) {
                e.preventDefault();
                setOsTab(next);
                document.getElementById(`yt-os-tab-${next}`)?.focus();
              }
            }}
          >
            <button
              id="yt-os-tab-windows"
              type="button"
              role="tab"
              tabIndex={osTab === 'windows' ? 0 : -1}
              aria-selected={osTab === 'windows'}
              aria-controls="yt-os-panel-windows"
              className={`seg-btn ${osTab === 'windows' ? 'active' : ''}`}
              onClick={() => setOsTab('windows')}
            >
              Windows
            </button>
            <button
              id="yt-os-tab-mac"
              type="button"
              role="tab"
              tabIndex={osTab === 'mac' ? 0 : -1}
              aria-selected={osTab === 'mac'}
              aria-controls="yt-os-panel-mac"
              className={`seg-btn ${osTab === 'mac' ? 'active' : ''}`}
              onClick={() => setOsTab('mac')}
            >
              macOS
            </button>
            <button
              id="yt-os-tab-linux"
              type="button"
              role="tab"
              tabIndex={osTab === 'linux' ? 0 : -1}
              aria-selected={osTab === 'linux'}
              aria-controls="yt-os-panel-linux"
              className={`seg-btn ${osTab === 'linux' ? 'active' : ''}`}
              onClick={() => setOsTab('linux')}
            >
              Linux
            </button>
          </div>
        </div>

        {osTab === 'windows' && (
          <div id="yt-os-panel-windows" role="tabpanel" aria-labelledby="yt-os-tab-windows" className="stack-sm">
            <CopyCmdRow label="1. Install yt-dlp (PowerShell — one time only)" command="winget install yt-dlp.yt-dlp" />
            <CopyCmdRow
              label="Optional: Install ffmpeg (needed for HD MP4 merge & MP3 conversion)"
              command="winget install Gyan.FFmpeg"
            />
            <p className="hint">
              2. Open the folder where you want to save the file → right-click inside it →{' '}
              <strong>Open in Terminal</strong> (or run <span className="mono">cd &quot;D:\AI Notes&quot;</span>).
              <br />
              3. Paste any command above and press <strong>Enter</strong>.
            </p>
          </div>
        )}

        {osTab === 'mac' && (
          <div id="yt-os-panel-mac" role="tabpanel" aria-labelledby="yt-os-tab-mac" className="stack-sm">
            <CopyCmdRow label="1. Install yt-dlp & ffmpeg (Homebrew — one time only)" command="brew install yt-dlp ffmpeg" />
            <p className="hint">
              2. Open <strong>Terminal</strong> and navigate to your target folder (e.g.{' '}
              <span className="mono">cd ~/Downloads/AI-Notes</span>).
              <br />
              3. Paste any command above and press <strong>Enter</strong>.
            </p>
          </div>
        )}

        {osTab === 'linux' && (
          <div id="yt-os-panel-linux" role="tabpanel" aria-labelledby="yt-os-tab-linux" className="stack-sm">
            <CopyCmdRow
              label="1. Install yt-dlp & ffmpeg (Ubuntu/Debian — one time only)"
              command="sudo apt update && sudo apt install -y yt-dlp ffmpeg"
            />
            <p className="hint">
              2. Open Terminal in your target folder (e.g. <span className="mono">cd ~/Videos/AI-Notes</span>).
              <br />
              3. Paste any command above and press <strong>Enter</strong>.
            </p>
          </div>
        )}

        <div className="row">
          <span className="chip chip-info">
            <Film size={12} /> MP4 Video
          </span>
          <span className="chip chip-ok">
            <Headphones size={12} /> MP3 Audio
          </span>
          <span className="hint">
            Uses <span className="mono">--sleep-interval 10</span> for polite pacing and clean{' '}
            <span className="mono">%(title)s.%(ext)s</span> filenames.
          </span>
        </div>
      </div>
    </article>
  );
}
