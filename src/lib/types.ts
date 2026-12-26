export type NamingTemplate = 'user_code_index' | 'code_index' | 'date_user_code_index';
export type ActionMode = 'preview' | 'immediate';
export type InstagramPostKind = 'p' | 'reel' | 'tv';
export type ActiveTab = 'single' | 'multi' | 'batch' | 'vault';

export interface AuthUser {
  email: string;
  name: string;
  scope?: 'web' | 'ext';
}

export interface NormalizedUrl {
  original: string;
  canonicalUrl: string;
  shortcode: string;
  kind: InstagramPostKind;
  strippedParams: string[];
}

export interface ExtractedMediaItem {
  index: number;
  kind: 'image' | 'video';
  ext: string;
  width?: number;
  height?: number;
  filename: string;
  previewUrl: string;
  downloadUrl: string;
  thumbnailUrl?: string;
}

export interface ExtractedPost {
  ok: true;
  status: 'ok';
  canonicalUrl: string;
  shortcode: string;
  postKind: InstagramPostKind;
  username: string;
  caption: string;
  timestamp?: string;
  source?: 'embed' | 'og';
  mediaCount: number;
  extractedAt: string;
  media: ExtractedMediaItem[];
}

export interface VaultEntry {
  shortcode: string;
  canonicalUrl: string;
  postKind: InstagramPostKind;
  username: string;
  caption: string;
  mediaCount: number;
  mediaKinds: Array<'image' | 'video'>;
  filenames: string[];
  extractedAt: string;
  timestamp?: string;
}

export interface BatchOptions {
  actionMode: ActionMode;
  namingTemplate: NamingTemplate;
  skipDuplicates: boolean;
  includeMetadataJson: boolean;
  includeMetadataCsv: boolean;
  delayMs: number;
  autoZipOnComplete: boolean;
}

export interface QueueItem {
  id: string;
  canonicalUrl: string;
  shortcode: string;
  kind: InstagramPostKind;
  strippedCount: number;
  status: 'pending' | 'running' | 'done' | 'skipped' | 'error';
  error?: string;
  result?: ExtractedPost;
}
