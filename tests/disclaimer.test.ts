import { afterEach, describe, expect, it } from 'vitest';
import {
  DISCLAIMER_STORAGE_KEY,
  PERSONAL_USE_NOTICE,
  clearDisclaimerAcceptance,
  hasAcceptedDisclaimer,
  saveDisclaimerAcceptance,
} from '../src/lib/disclaimer';

describe('Personal Use & Copyright Disclaimer Helper', () => {
  const store = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };

  afterEach(() => {
    store.clear();
  });

  it('contains clear non-commercial, copyright-respect, and tool-provider liability clauses', () => {
    expect(PERSONAL_USE_NOTICE).toContain('PERSONAL, NON-COMMERCIAL USE ONLY');
    expect(PERSONAL_USE_NOTICE).toContain('Suprasūtā supplies the tool only');
    expect(PERSONAL_USE_NOTICE).toContain('solely responsible');
    expect(PERSONAL_USE_NOTICE).toContain('sole liability');
    expect(DISCLAIMER_STORAGE_KEY).toBe('suprasuta_disclaimer_accepted_v1');
  });

  it('persists acceptance in localStorage and clears cleanly', () => {
    (globalThis as unknown as { localStorage: typeof mockLocalStorage }).localStorage = mockLocalStorage;
    expect(hasAcceptedDisclaimer()).toBe(false);
    saveDisclaimerAcceptance();
    expect(hasAcceptedDisclaimer()).toBe(true);
    clearDisclaimerAcceptance();
    expect(hasAcceptedDisclaimer()).toBe(false);
  });
});
