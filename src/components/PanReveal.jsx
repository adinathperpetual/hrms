// PAN shown masked (ABC****34F) with an eye button for people allowed to see it in full.
// Each press of the eye asks the database (reveal_pan), which checks the role and writes the
// view to the audit trail. The full PAN hides itself again after 30 seconds.
import { useEffect, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { api, friendlyError } from '../data/api.js';
import { useToast } from './Toast.jsx';
import { maskPan } from '../lib/validate.js';

const SHOW_FOR_MS = 30000;

export default function PanReveal({ employeeId, pan, canReveal, onRevealed }) {
  const toast = useToast();
  const [full, setFull] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!full) return undefined; const t = setTimeout(() => setFull(null), SHOW_FOR_MS); return () => clearTimeout(t); }, [full]);
  useEffect(() => { setFull(null); }, [employeeId]);

  const masked = maskPan(pan);
  if (!masked) return <span>—</span>;

  const toggle = async () => {
    if (full) { setFull(null); return; }
    setBusy(true);
    try { const v = await api.revealPan(employeeId); setFull(v || null); if (v) onRevealed?.(v); }
    catch (e) { toast.error('Couldn’t show the full PAN', { detail: friendlyError(e) }); }
    finally { setBusy(false); }
  };

  return (
    <span className="inline-flex items-center gap-1.5 num">
      <span>{full || masked}</span>
      {canReveal && (
        <button type="button" className="btn-icon !min-h-[32px] !min-w-[32px]" onClick={toggle} disabled={busy}
          aria-label={full ? 'Hide full PAN' : 'View full PAN'} title={full ? 'Hide full PAN' : 'View full PAN (this is logged)'}>
          {full ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
        </button>
      )}
    </span>
  );
}
