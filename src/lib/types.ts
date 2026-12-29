export type NamingTemplate =
  | 'smart_title'
  | 'smart_user_title'
  | 'smart_date_title'
  | 'user_code_index'
  | 'code_index'
  | 'date_user_code_index';
export type ActionMode = 'preview' | 'immediate';
export type MediaPlatform =
  | 'instagram'
  | 'facebook'
  | 'x'
  | 'linkedin'
  | 'bluesky'
  | 'reddit'
  | 'pinterest'
  | 'threads'
  | 'youtube';
export type InstagramPostKind = 'p' | 'reel' | 'tv' | 'video' | 'watch' | 'share' | 'status' | 'post' | 'pin';
export type ActiveTab = 'single' | 'multi' | 'batch' | 'vault' | 'admin';
export type UserRole = 'admin' | 'member';
export type AuthProvider = 'password' | 'email' | 'google' | 'microsoft';

export interface AuthUser {
  email: string;
  name: string;
  role: UserRole;
  provider?: AuthProvider;
  scope?: 'web' | 'ext';
}

export interface AuthCapabilities {
  configured: boolean;
  passwordLogin: boolean;
  emailOnlyLogin: boolean;
  googleOAuth: boolean;
  microsoftOAuth: boolean;
  defaultAdminEmail: string;
}

export interface AdminSnapshot {
  ok: true;
  admins: string[];
  passwordUsers: Array<{ email: string; name: string; role: UserRole }>;
  allowedEmails: string[];
  envAllowedEmails: string[];
  runtimeAdded: string[];
  runtimeBlocked: string[];
  vercelEnvValue: string;
  capabilities: AuthCapabilities;
  note?: string;
}

export interface NormalizedUrl {
  platform: MediaPlatform;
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
  platform?: MediaPlatform;
  canonicalUrl: string;
  shortcode: string;
  postKind: InstagramPostKind;
  username: string;
  caption: string;
  timestamp?: string;
  source?: 'embed' | 'og' | 'extension';
  mediaCount: number;
  extractedAt: string;
  media: ExtractedMediaItem[];
}

export interface VaultEntry {
  shortcode: string;
  platform?: MediaPlatform;
  canonicalUrl: string;
  postKind: InstagramPostKind;
  username: string;
  caption: string;
  mediaCount: number;
  mediaKinds: Array<'image' | 'video'>;
  filenames: string[];
  folderName?: string;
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
  platform: MediaPlatform;
  canonicalUrl: string;
  shortcode: string;
  kind: InstagramPostKind;
  strippedCount: number;
  status: 'pending' | 'running' | 'done' | 'skipped' | 'error';
  error?: string;
  result?: ExtractedPost;
}
