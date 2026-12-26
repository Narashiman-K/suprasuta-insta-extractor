// Persistent acceptance helper for the first-load Personal Use Only & Copyright Disclaimer.
// Saved in localStorage so users are asked only once (unless they click Clear Cache & Session).

export const DISCLAIMER_STORAGE_KEY = 'suprasuta_disclaimer_accepted_v1';
export const DISCLAIMER_VERSION = '20261226.7.0';

export const PERSONAL_USE_NOTICE =
  'PERSONAL, NON-COMMERCIAL USE ONLY. Media extracted or saved with this software comes from links supplied by you, for your own private, non-commercial study and archival use. It must not be copied, shared, sold, uploaded, published, or otherwise distributed to any other person without the prior written permission of the original creator and copyright holder. Suprasūtā supplies the tool only. It does not supply, host, review, or endorse any source material or any file you download, and accepts no responsibility or liability for how source material is obtained or how files are used or distributed. You are solely responsible for respecting creators\' copyrights and holding the necessary rights to the source material, and you bear sole liability for any breach of copyright, platform terms, or other law arising from accessing, copying, sharing, or distributing it or the files you save.';

export function hasAcceptedDisclaimer(): boolean {
  try {
    const raw = localStorage.getItem(DISCLAIMER_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { accepted?: boolean };
    return parsed?.accepted === true;
  } catch {
    return false;
  }
}

export function saveDisclaimerAcceptance(): void {
  try {
    localStorage.setItem(
      DISCLAIMER_STORAGE_KEY,
      JSON.stringify({
        accepted: true,
        version: DISCLAIMER_VERSION,
        acceptedAt: new Date().toISOString(),
      }),
    );
  } catch {
    // Ignore storage quota errors gracefully
  }
}

export function clearDisclaimerAcceptance(): void {
  try {
    localStorage.removeItem(DISCLAIMER_STORAGE_KEY);
  } catch {
    // ignore
  }
}
