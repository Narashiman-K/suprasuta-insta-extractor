import { useState } from 'react';
import { Archive, Download, ExternalLink, FileJson, Film, Image as ImageIcon } from 'lucide-react';
import { buildSmartZipName, downloadPostsAsZip, downloadTextFile, slugifyCaptionTitle, triggerUrlDownload } from '../lib/export';
import type { ExtractedPost } from '../lib/types';

interface PostPreviewCardProps {
  post: ExtractedPost;
  hueClass?: string;
}

export function PostPreviewCard({ post, hueClass = 'hue-teal' }: PostPreviewCardProps) {
  const [zipBusy, setZipBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  async function handleDownloadZip() {
    setZipBusy(true);
    setStatusMsg('');
    try {
      const res = await downloadPostsAsZip([post], {
        zipName: buildSmartZipName([post]),
        includeJson: true,
        includeCsv: false,
      });
      setStatusMsg(
        res.failed > 0
          ? `ZIP saved (${res.filesAdded} files, ${res.failed} failed).`
          : `ZIP saved with ${res.filesAdded} file(s) + metadata.json.`,
      );
    } catch {
      setStatusMsg('Could not bundle ZIP. Try downloading items individually.');
    } finally {
      setZipBusy(false);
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
    const titleSlug = slugifyCaptionTitle(post.caption, 44);
    const metaName = titleSlug ? `${titleSlug}_${post.shortcode}_metadata.json` : `${post.username}_${post.shortcode}_metadata.json`;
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
          {post.source && <span className="chip chip-info">{post.source}</span>}
          <a className="btn btn-sm" href={post.canonicalUrl} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={14} /> Open post
          </a>
        </div>
      </div>

      {post.caption && (
        <div className="field">
          <label>Caption (plain-text sanitized)</label>
          <div className="caption-box">{post.caption}</div>
        </div>
      )}

      <div className="media-grid">
        {post.media.map((item) => (
          <div key={`${post.shortcode}-${item.index}`} className="media-item">
            <div className="media-frame">
              {item.kind === 'video' ? (
                <video
                  src={item.previewUrl}
                  poster={item.thumbnailUrl}
                  controls
                  playsInline
                  preload="metadata"
                />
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
            </div>
          </div>
        ))}
      </div>

      <div className="row-between">
        <div className="row">
          <button type="button" className="btn btn-sm btn-rose" disabled={zipBusy} onClick={handleDownloadZip}>
            {zipBusy ? <span className="spinner" aria-hidden="true" /> : <Archive size={14} />}
            {zipBusy ? 'Bundling ZIP…' : 'Download All as ZIP'}
          </button>
          <button type="button" className="btn btn-sm" onClick={handleDownloadMetadata}>
            <FileJson size={14} /> metadata.json
          </button>
        </div>
        {statusMsg && <span className="hint">{statusMsg}</span>}
      </div>
    </article>
  );
}
