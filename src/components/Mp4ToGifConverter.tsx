import { useEffect, useRef, useState } from 'react';
import { Download, Repeat, Sparkles, X } from 'lucide-react';
import { safeDownloadFileName, triggerBlobDownload } from '../lib/export';
import { convertVideoUrlToGif, formatBytes, type GifConvertResult } from '../lib/mp4ToGif';

interface Mp4ToGifConverterProps {
  videoUrl: string;
  baseFilename: string;
  folderName?: string;
  onWriteBlobToFolder?: (blob: Blob, filename: string) => Promise<void>;
  onClose: () => void;
}

export function Mp4ToGifConverter({
  videoUrl,
  baseFilename,
  folderName,
  onWriteBlobToFolder,
  onClose,
}: Mp4ToGifConverterProps) {
  const [startSec, setStartSec] = useState(0);
  const [durationSec, setDurationSec] = useState(5);
  const [width, setWidth] = useState(360);
  const [fps, setFps] = useState(10);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<GifConvertResult | null>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const gifFilename = safeDownloadFileName(
    `${baseFilename.replace(/\.[a-z0-9]+$/i, '')}.gif`,
    'gif',
  );

  async function handleConvert() {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setBusy(true);
    setError('');
    setStatus('Loading video stream…');
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      setPreviewUrl('');
    }
    setResult(null);

    try {
      const converted = await convertVideoUrlToGif(videoUrl, {
        startSec,
        durationSec,
        width,
        fps,
        maxColors: 192,
        signal: controller.signal,
        onProgress: ({ stage, current, total }) => {
          if (stage === 'loading') setStatus('Loading video into browser…');
          else if (stage === 'capturing') setStatus(`Capturing frame ${current} / ${total}…`);
          else setStatus(`Encoding GIF frame ${current} / ${total}…`);
        },
      });
      const url = URL.createObjectURL(converted.blob);
      setPreviewUrl(url);
      setResult(converted);
      setStatus(`GIF ready: ${converted.width}×${converted.height}, ${converted.frameCount} frames, ${formatBytes(converted.sizeBytes)}.`);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setStatus('Conversion cancelled.');
      } else {
        setError(err instanceof Error ? err.message : 'Could not convert this video to GIF.');
        setStatus('');
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleDownloadGif() {
    if (!result) return;
    if (onWriteBlobToFolder) {
      try {
        await onWriteBlobToFolder(result.blob, gifFilename);
        setStatus(`Saved ${gifFilename} straight into "${folderName ?? 'Save Folder'}".`);
        return;
      } catch {
        // Fallback to standard browser download
      }
    }
    triggerBlobDownload(result.blob, gifFilename, 'gif');
    setStatus(`Downloaded ${gifFilename}.`);
  }

  return (
    <div className="gif-panel stack-sm">
      <div className="row-between">
        <div className="row">
          <Repeat size={14} />
          <strong>MP4 → GIF Converter (100% in-browser)</strong>
        </div>
        <button type="button" className="btn btn-sm" onClick={onClose} aria-label="Close GIF converter">
          <X size={13} />
        </button>
      </div>

      <div className="gif-controls">
        <div className="field">
          <label htmlFor={`gif-start-${gifFilename}`}>Start (sec)</label>
          <input
            id={`gif-start-${gifFilename}`}
            className="input mono"
            type="number"
            min={0}
            max={600}
            step={0.5}
            value={startSec}
            disabled={busy}
            onChange={(e) => setStartSec(Math.max(0, Number(e.target.value) || 0))}
          />
        </div>

        <div className="field">
          <label htmlFor={`gif-dur-${gifFilename}`}>Length (sec, max 15)</label>
          <input
            id={`gif-dur-${gifFilename}`}
            className="input mono"
            type="number"
            min={0.5}
            max={15}
            step={0.5}
            value={durationSec}
            disabled={busy}
            onChange={(e) => setDurationSec(Math.min(15, Math.max(0.5, Number(e.target.value) || 5)))}
          />
        </div>

        <div className="field">
          <label htmlFor={`gif-width-${gifFilename}`}>Width</label>
          <select
            id={`gif-width-${gifFilename}`}
            className="select"
            value={width}
            disabled={busy}
            onChange={(e) => setWidth(Number(e.target.value))}
          >
            <option value={240}>240 px (tiny)</option>
            <option value={360}>360 px (balanced)</option>
            <option value={480}>480 px (crisp)</option>
            <option value={640}>640 px (HD)</option>
          </select>
        </div>

        <div className="field">
          <label htmlFor={`gif-fps-${gifFilename}`}>Speed (FPS)</label>
          <select
            id={`gif-fps-${gifFilename}`}
            className="select"
            value={fps}
            disabled={busy}
            onChange={(e) => setFps(Number(e.target.value))}
          >
            <option value={8}>8 fps (smaller)</option>
            <option value={10}>10 fps (smooth)</option>
            <option value={12}>12 fps (fluid)</option>
            <option value={15}>15 fps (max)</option>
          </select>
        </div>
      </div>

      <div className="row">
        <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void handleConvert()}>
          {busy ? <span className="spinner" aria-hidden="true" /> : <Sparkles size={13} />}
          {busy ? 'Converting…' : result ? 'Re-convert GIF' : 'Convert & Preview GIF'}
        </button>
        {busy && (
          <button type="button" className="btn btn-sm btn-danger" onClick={() => abortRef.current?.abort()}>
            Cancel
          </button>
        )}
        {result && !busy && (
          <button type="button" className="btn btn-sm btn-rose" onClick={() => void handleDownloadGif()}>
            <Download size={13} /> Download .gif ({formatBytes(result.sizeBytes)})
          </button>
        )}
      </div>

      {status && (
        <div className="hint" role="status" aria-live="polite">
          {status}
        </div>
      )}
      {error && (
        <div className="banner banner-err" role="alert">
          {error}
        </div>
      )}

      {previewUrl && result && (
        <div className="gif-preview-wrap">
          <img src={previewUrl} alt={`Converted GIF preview for ${gifFilename}`} className="gif-preview-img" />
          <div className="media-filename">{gifFilename}</div>
        </div>
      )}
    </div>
  );
}
