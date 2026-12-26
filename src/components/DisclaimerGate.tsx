import { useState } from 'react';
import { PERSONAL_USE_NOTICE, saveDisclaimerAcceptance } from '../lib/disclaimer';

interface DisclaimerGateProps {
  onAccept: () => void;
}

export function DisclaimerGate({ onAccept }: DisclaimerGateProps) {
  const [checked, setChecked] = useState(false);

  function handleContinue() {
    if (!checked) return;
    saveDisclaimerAcceptance();
    onAccept();
  }

  return (
    <div className="agreement-backdrop" role="dialog" aria-modal="true" aria-labelledby="agreement-title">
      <div className="card hue-amber card-static agreement-card stack">
        <div className="agreement-head">
          <img src="/icons/AN_icon_64_dark.png" alt="Suprasūtā logo" className="brand-mark agreement-mark" />
          <h1 id="agreement-title">Before you begin: personal use only</h1>
        </div>

        <p className="agreement-body">{PERSONAL_USE_NOTICE}</p>

        <p className="hint">
          This notice is also saved inside <span className="mono">metadata.json</span> for every ZIP you bundle. It is
          free for personal, non-commercial use only.
        </p>

        <label className="option-toggle agreement-check">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          <span>
            <span className="option-label">
              I have read and agree to the above. I will respect all creators&apos; copyrights, use this tool strictly
              for personal, non-commercial use with material I own or have the right to use, and I accept sole
              responsibility for any consequences.
            </span>
          </span>
        </label>

        <button
          type="button"
          className="btn btn-primary agreement-btn"
          disabled={!checked}
          onClick={handleContinue}
        >
          I agree and continue
        </button>
      </div>
    </div>
  );
}
