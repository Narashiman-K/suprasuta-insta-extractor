import { useRef, useState } from 'react';
import { Archive, Download, ExternalLink, FileJson, Film, FolderDown, Image as ImageIcon, Repeat } from 'lucide-react';
import {
  buildSmartZipName,
  downloadPostsAsZip,
  downloadTextFile,
  slugifyCaptionTitle,
  triggerUrlDownload,
} from '../lib/export';
import { platformLabel } from '../lib/urlNormalize';
import type { ExtractedPost } from '../lib/types';
import { Mp4ToGifConverter } from './Mp4ToGifConverter';

interface PostPreviewCardProps {
  post: ExtractedPost;
  hueClass?: string;
  folderName?: string;
  onSaveToFolder?: (post: ExtractedPost) => Promise<void>;
  onWriteBlobToFolder?: (blob: Blob, filename: string) => Promise<void>;
}

export function PostPreviewCard({
  post,
  hueClass = 'hue-teal',
  folderName,
  onSaveToFolder,
  onWriteBlobToFolder,
}: PostPreviewCardProps) {
  const [zipBusy, setZipBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [customTitle, setCustomTitle] = useState(() => slugifyCaptionTitle(post.caption, 52));
  const [gifOpenIndex, setGifOpenIndex] = useState<number | null>(null);
  const zipLockRef = useRef(false);

  async function handleDownloadZip() {
    // Synchronous ref lock prevents double-clicks from spawning duplicate (1).zip downloads
    if (zipLockRef.current) return;
    zipLockRef.current = true;
    setZipBusy(true);
    setStatusMsg('Bundling ZIP…');
    try {
      const zipName = buildSmartZipName([post], customTitle);
      const res = await downloadPostsAsZip([post], {
        zipName,
        customTitle,
        includeJson: true,
        includeCsv: false,
        onWriteToFolder: onWriteBlobToFolder,
      });
      if (res.skippedDuplicate) {
        setStatusMsg('ZIP download already in progress — skipped duplicate.');
      } else if (res.savedToFolder && folderName) {
        setStatusMsg(`Saved ${zipName} straight into "${folderName}" (${res.filesAdded} files + metadata.json).`);
      } else {
        setStatusMsg(
          res.failed > 0
            ? `ZIP saved: ${zipName} (${res.filesAdded} files, ${res.failed} failed).`
            : `ZIP saved: ${zipName} (${res.filesAdded} files + metadata.json).`,
        );
      }
    } catch {
      setStatusMsg('Could not bundle ZIP. Try downloading items individually.');
    } finally {
      setZipBusy(false);
      zipLockRef.current = false;
    }
  }

  function handleDownloadMetadata() {
    const clean = {
      shortcode: post.shortcode,
      username: post.username,
      postKind: post.postKind,
      canonicalUrl: post.canonicalUrl,
      caption: post.caption,
      timestamp: post.timestamp,
      extractedAt: post.extractedAt,
      mediaCount: post.mediaCount,
      files: post.media.map((m) => ({ index: m.index, kind: m.kind, filename: m.filename })),
    };
    const titleSlug = slugifyCaptionTitle(customTitle || post.caption, 48);
    const metaName = titleSlug ? `${titleSlug}_metadata.json` : `${post.username}_${post.shortcode}_metadata.json`;
    downloadTextFile(JSON.stringify(clean, null, 2), metaName, 'application/json');
  }

  return (
    <article className={`card ${hueClass} stack`}>
      <div className="card-header">
        <div className="stack-sm">
          <span className="card-kicker">
            @{post.username} · /{post.postKind}/{post.shortcode}
          </span>
          <h3>
            {post.mediaCount === 1
              ? post.media[0]?.kind === 'video'
                ? '1 Video Extracted'
                : '1 Image Extracted'
              : `${post.mediaCount} Carousel Items Extracted`}
          </h3>
        </div>
        <div className="row">
          <span
            className={`chip ${
              post.platform === 'facebook'
                ? 'chip-info'
                : post.platform === 'x'
                  ? 'chip-violet'
                  : post.platform === 'linkedin'
                    ? 'chip-ok'
                    : 'chip-warn'
            }`}
          >
            {platformLabel(post.platform)}
          </span>
          {post.source && <span className="chip chip-info">{post.source}</span>}
          <a className="btn btn-sm" href={post.canonicalUrl} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={14} /> Open post
          </a>
        </div>
      </div>

      {post.caption && (
        <div className="field">
          <div className="field-label" id={`caption-label-${post.shortcode}`}>
            Caption (plain-text sanitized)
          </div>
          <div className="caption-box" aria-labelledby={`caption-label-${post.shortcode}`}>
            {post.caption}
          </div>
        </div>
      )}

      <div className="field">
        <label htmlFor={`zip-title-${post.shortcode}`}>
          ZIP &amp; file name title (auto-detected — edit anytime, e.g. Guardrails_in_Agentic_AI)
        </label>
        <input
          id={`zip-title-${post.shortcode}`}
          className="input mono"
          type="text"
          maxLength={64}
          placeholder="Guardrails_in_Agentic_AI"
          value={customTitle}
          onChange={(e) => setCustomTitle(e.target.value)}
        />
      </div>

      <div className="media-grid">
        {post.media.map((item) => (
          <div key={`${post.shortcode}-${item.index}`} className="media-item">
            <div className="media-frame">
              {item.kind === 'video' ? (
                <video src={item.previewUrl} poster={item.thumbnailUrl} controls playsInline preload="metadata" />
              ) : (
                <img src={item.previewUrl} alt={`Item ${item.index} from @${post.username}`} loading="lazy" />
              )}
              <span className="media-badge">
                {item.kind === 'video' ? <Film size={11} /> : <ImageIcon size={11} />} #{item.index} {item.kind}
              </span>
            </div>
            <div className="media-meta">
              <div className="media-filename">{item.filename}</div>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => triggerUrlDownload(item.downloadUrl, item.filename)}
              >
                <Download size={14} /> Download .{item.ext}
              </button>
              {item.kind === 'video' && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setGifOpenIndex((prev) => (prev === item.index ? null : item.index))}
                >
                  <Repeat size={13} /> {gifOpenIndex === item.index ? 'Hide GIF Converter' : 'Convert to GIF'}
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      {gifOpenIndex !== null && (() => {
        const videoItem = post.media.find((m) => m.kind === 'video' && m.index === gifOpenIndex);
        if (!videoItem) return null;
        return (
          <Mp4ToGifConverter
            videoUrl={videoItem.previewUrl}
            baseFilename={
              slugifyCaptionTitle(customTitle || post.caption, 48)
                ? `${slugifyCaptionTitle(customTitle || post.caption, 48)}_${String(videoItem.index).padStart(2, '0')}`
                : videoItem.filename
            }
            folderName={folderName}
            onWriteBlobToFolder={onWriteBlobToFolder}
            onClose={() => setGifOpenIndex(null)}
          />
        );
      })()}

      <div className="row-between">
        <div className="row">
          {onSaveToFolder && folderName && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={zipBusy}
              onClick={async () => {
                if (zipLockRef.current) return;
                zipLockRef.current = true;
                setZipBusy(true);
                setStatusMsg('');
                try {
                  await onSaveToFolder(post);
                  setStatusMsg(`Saved straight into "${folderName}".`);
                } catch {
                  setStatusMsg('Could not save into folder. Check folder permission in Vault.');
                } finally {
                  setZipBusy(false);
                  zipLockRef.current = false;
                }
              }}
            >
              <FolderDown size={14} /> Save to {folderName}
            </button>
          )}
          <button type="button" className="btn btn-sm btn-rose" disabled={zipBusy} onClick={() => void handleDownloadZip()}>
            {zipBusy ? <span className="spinner" aria-hidden="true" /> : <Archive size={14} />}
            {zipBusy ? 'Bundling ZIP…' : 'Download All as ZIP'}
          </button>
          <button type="button" className="btn btn-sm" onClick={handleDownloadMetadata}>
            <FileJson size={14} /> metadata.json
          </button>
        </div>
        {statusMsg && (
          <span className="hint" role="status" aria-live="polite">
            {statusMsg}
          </span>
        )}
      </div>
    </article>
  );
}
