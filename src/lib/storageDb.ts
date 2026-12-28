// IndexedDB persistent storage for:
//  1) FileSystemDirectoryHandle (chosen save folder & permission state — NEVER actual media bytes!)
//  2) Download history metadata linked to the chosen folder name
//  3) Safe non-sensitive user profile display cache (never passwords or secret auth tokens!)
// Gracefully degrades on mobile browsers (iOS Safari / Android Chrome) that lack showDirectoryPicker().

import { safeDownloadFileName } from './export';
import type { AuthUser, VaultEntry } from './types';

const DB_NAME = 'suprasuta_media_db_v1';
const DB_VERSION = 1;
const STORE_HANDLES = 'handles';
const STORE_HISTORY = 'history';
const HANDLE_KEY = 'saveFolder';
const PROFILE_CACHE_KEY = 'suprasuta_profile_cache_v1';
const VAULT_FALLBACK_KEY = 'suprasuta_media_vault_v1';

const PREVIEWABLE_IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif']);
const PREVIEWABLE_VIDEO_EXT = new Set(['mp4', 'webm']);
const LISTABLE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif', 'mp4', 'webm', 'zip', 'json', 'csv']);

export type FolderPermissionState = 'granted' | 'prompt' | 'denied' | 'unsupported';

export interface SavedFolderRecord {
  id: string;
  folderName: string;
  savedAt: string;
  permissionState: FolderPermissionState;
  handle: FileSystemDirectoryHandle;
}

export interface FolderFilePreview {
  name: string;
  size: number;
  lastModified: number;
  kind: 'image' | 'video' | 'zip' | 'meta';
  fileHandle: FileSystemFileHandle;
}

// Type augmentation for File System Access API (not in all TS lib DOM baselines)
interface DirectoryPickerWindow extends Window {
  showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite'; id?: string }) => Promise<FileSystemDirectoryHandle>;
}

interface PermissionCapableHandle {
  queryPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
}

export function supportsFileSystemAccess(): boolean {
  return typeof window !== 'undefined' && typeof (window as DirectoryPickerWindow).showDirectoryPicker === 'function';
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_HANDLES)) {
        db.createObjectStore(STORE_HANDLES, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_HISTORY)) {
        db.createObjectStore(STORE_HISTORY, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
}

export async function queryFolderPermission(handle: FileSystemDirectoryHandle): Promise<FolderPermissionState> {
  const permHandle = handle as unknown as PermissionCapableHandle;
  if (typeof permHandle.queryPermission !== 'function') return 'granted';
  try {
    return await permHandle.queryPermission({ mode: 'readwrite' });
  } catch {
    return 'prompt';
  }
}

export async function requestFolderPermission(handle: FileSystemDirectoryHandle): Promise<FolderPermissionState> {
  const permHandle = handle as unknown as PermissionCapableHandle;
  if (typeof permHandle.requestPermission !== 'function') return 'granted';
  try {
    const state = await permHandle.requestPermission({ mode: 'readwrite' });
    await persistFolderRecord(handle, state);
    return state;
  } catch {
    return 'denied';
  }
}

async function persistFolderRecord(handle: FileSystemDirectoryHandle, permissionState: FolderPermissionState): Promise<SavedFolderRecord> {
  const record: SavedFolderRecord = {
    id: HANDLE_KEY,
    folderName: handle.name || 'Saved Folder',
    savedAt: new Date().toISOString(),
    permissionState,
    handle,
  };
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_HANDLES, 'readwrite');
    tx.objectStore(STORE_HANDLES).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to save folder handle'));
  });
  db.close();
  return record;
}

export async function pickAndSaveFolder(): Promise<SavedFolderRecord | null> {
  const win = window as DirectoryPickerWindow;
  if (typeof win.showDirectoryPicker !== 'function') return null;
  const handle = await win.showDirectoryPicker({ mode: 'readwrite', id: 'suprasuta-media-folder' });
  const perm = await queryFolderPermission(handle);
  return persistFolderRecord(handle, perm);
}

export async function getSavedFolder(): Promise<SavedFolderRecord | null> {
  if (!supportsFileSystemAccess()) return null;
  try {
    const db = await openDb();
    const record = await new Promise<SavedFolderRecord | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_HANDLES, 'readonly');
      const req = tx.objectStore(STORE_HANDLES).get(HANDLE_KEY);
      req.onsuccess = () => resolve(req.result as SavedFolderRecord | undefined);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (!record || !record.handle) return null;
    const livePerm = await queryFolderPermission(record.handle);
    return { ...record, permissionState: livePerm };
  } catch {
    return null;
  }
}

export async function forgetSavedFolder(): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_HANDLES, 'readwrite');
      tx.objectStore(STORE_HANDLES).delete(HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore
  }
}

export async function saveBlobToFolder(
  handle: FileSystemDirectoryHandle,
  blob: Blob,
  filename: string,
): Promise<string> {
  const safeName = safeDownloadFileName(filename, 'jpg');
  const fileHandle = await handle.getFileHandle(safeName, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(blob);
  await writable.close();
  return safeName;
}

export async function listFolderFiles(handle: FileSystemDirectoryHandle): Promise<FolderFilePreview[]> {
  const out: FolderFilePreview[] = [];
  const dirAny = handle as unknown as { values: () => AsyncIterable<FileSystemHandle> };
  if (typeof dirAny.values !== 'function') return out;

  for await (const entry of dirAny.values()) {
    if (entry.kind !== 'file') continue;
    const ext = entry.name.split('.').pop()?.toLowerCase() ?? '';
    if (!LISTABLE_EXT.has(ext)) continue;

    try {
      const fileHandle = entry as FileSystemFileHandle;
      const file = await fileHandle.getFile();
      const kind: FolderFilePreview['kind'] = PREVIEWABLE_IMAGE_EXT.has(ext)
        ? 'image'
        : PREVIEWABLE_VIDEO_EXT.has(ext)
          ? 'video'
          : ext === 'zip'
            ? 'zip'
            : 'meta';
      out.push({
        name: entry.name,
        size: file.size,
        lastModified: file.lastModified,
        kind,
        fileHandle,
      });
    } catch {
      // Skip unreadable file safely
    }
    if (out.length >= 200) break;
  }

  return out.sort((a, b) => b.lastModified - a.lastModified);
}

export async function syncHistoryToIndexedDb(entries: VaultEntry[]): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_HISTORY, 'readwrite');
      const store = tx.objectStore(STORE_HISTORY);
      store.clear();
      for (const entry of entries.slice(0, 500)) {
        const key = `${entry.platform ?? 'instagram'}:${entry.shortcode}`;
        store.put({ key, ...entry });
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Fallback remains in localStorage
  }
}

export async function loadHistoryFromIndexedDb(): Promise<VaultEntry[]> {
  try {
    const db = await openDb();
    const rows = await new Promise<VaultEntry[]>((resolve, reject) => {
      const tx = db.transaction(STORE_HISTORY, 'readonly');
      const req = tx.objectStore(STORE_HISTORY).getAll();
      req.onsuccess = () => resolve((req.result as VaultEntry[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return rows.sort((a, b) => (b.extractedAt || '').localeCompare(a.extractedAt || ''));
  } catch {
    return [];
  }
}

// Non-sensitive profile display cache (NEVER stores passwords or auth secrets)
export function cacheUserProfile(user: AuthUser): void {
  try {
    const safe = {
      email: user.email,
      name: user.name,
      role: user.role,
      provider: user.provider,
    };
    localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(safe));
  } catch {
    // ignore
  }
}

export function loadCachedUserProfile(): AuthUser | null {
  try {
    const raw = localStorage.getItem(PROFILE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthUser;
    if (!parsed || typeof parsed.email !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearCachedUserProfile(): void {
  try {
    localStorage.removeItem(PROFILE_CACHE_KEY);
  } catch {
    // ignore
  }
}

/**
 * Clears ALL browser caches, IndexedDB handles/history, localStorage, sessionStorage,
 * and Service Worker caches. Downloaded files saved on disk are NEVER deleted.
 */
export async function clearAllBrowserData(): Promise<void> {
  try {
    localStorage.removeItem(PROFILE_CACHE_KEY);
    localStorage.removeItem(VAULT_FALLBACK_KEY);
    localStorage.removeItem('suprasuta_theme_v1');
    localStorage.removeItem('suprasuta_disclaimer_accepted_v1');
    sessionStorage.clear();
  } catch {
    // ignore
  }

  try {
    await new Promise<void>((resolve) => {
      if (typeof indexedDB === 'undefined') {
        resolve();
        return;
      }
      const req = indexedDB.deleteDatabase(DB_NAME);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
  } catch {
    // ignore
  }

  try {
    if (typeof caches !== 'undefined') {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
  } catch {
    // ignore
  }
}
