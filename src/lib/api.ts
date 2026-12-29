// Safe API client — same-origin requests with credentials, strict typed errors

import type { ExtensionImportPayload } from './extensionImport';
import type { AdminSnapshot, AuthCapabilities, AuthUser, ExtractedPost, NamingTemplate } from './types';

export interface AuthState {
  authenticated: boolean;
  configured: boolean;
  capabilities?: AuthCapabilities;
  user?: AuthUser;
  expiresAt?: number;
}

export async function apiFetchMe(): Promise<AuthState> {
  const res = await fetch('/api/auth/me', { method: 'GET', credentials: 'include' });
  if (!res.ok) return { authenticated: false, configured: false };
  return (await res.json()) as AuthState;
}

export async function apiLogin(
  email: string,
  password: string,
): Promise<{ ok: boolean; user?: AuthUser; error?: string }> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'password', email, password }),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; user?: AuthUser; error?: string };
  if (!res.ok || !data.ok) {
    return { ok: false, error: data.error ?? 'Sign-in failed.' };
  }
  return { ok: true, user: data.user };
}

export async function apiEmailLogin(email: string): Promise<{ ok: boolean; user?: AuthUser; error?: string }> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'email', email }),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; user?: AuthUser; error?: string };
  if (!res.ok || !data.ok) {
    return { ok: false, error: data.error ?? 'Sign-in failed.' };
  }
  return { ok: true, user: data.user };
}

export async function apiLogout(): Promise<void> {
  await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' }).catch(() => undefined);
}

export async function apiMintExtensionToken(): Promise<{ ok: boolean; token?: string; expiresAt?: number; error?: string }> {
  const res = await fetch('/api/auth/extension-token', {
    method: 'POST',
    credentials: 'include',
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; token?: string; expiresAt?: number; error?: string };
  if (!res.ok || !data.ok) {
    return { ok: false, error: data.error ?? 'Could not mint extension token.' };
  }
  return { ok: true, token: data.token, expiresAt: data.expiresAt };
}

export async function apiExtractPost(
  url: string,
  namingTemplate: NamingTemplate,
): Promise<{ ok: true; data: ExtractedPost } | { ok: false; error: string; status?: string }> {
  const res = await fetch('/api/extract', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, namingTemplate }),
  });
  const data = (await res.json().catch(() => ({}))) as ExtractedPost & { ok?: boolean; error?: string; status?: string };
  if (!res.ok || !data.ok) {
    return { ok: false, error: data.error ?? `Extraction failed (HTTP ${res.status}).`, status: data.status };
  }
  return { ok: true, data };
}

export async function apiImportMedia(
  payload: ExtensionImportPayload,
  namingTemplate: NamingTemplate,
): Promise<{ ok: true; data: ExtractedPost } | { ok: false; error: string }> {
  const res = await fetch('/api/import-media', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, namingTemplate }),
  });
  const data = (await res.json().catch(() => ({}))) as ExtractedPost & { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) {
    return { ok: false, error: data.error ?? `Import failed (HTTP ${res.status}).` };
  }
  return { ok: true, data };
}

export async function apiAdminFetchUsers(): Promise<{ ok: true; data: AdminSnapshot } | { ok: false; error: string }> {
  const res = await fetch('/api/admin/users', { method: 'GET', credentials: 'include' });
  const data = (await res.json().catch(() => ({}))) as AdminSnapshot & { error?: string };
  if (!res.ok || !data.ok) {
    return { ok: false, error: data.error ?? 'Could not load admin dashboard.' };
  }
  return { ok: true, data };
}

export async function apiAdminUpdateEmail(
  action: 'add' | 'remove',
  email: string,
): Promise<{ ok: true; data: AdminSnapshot } | { ok: false; error: string }> {
  const res = await fetch('/api/admin/users', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, email }),
  });
  const data = (await res.json().catch(() => ({}))) as AdminSnapshot & { error?: string };
  if (!res.ok || !data.ok) {
    return { ok: false, error: data.error ?? 'Update failed.' };
  }
  return { ok: true, data };
}
