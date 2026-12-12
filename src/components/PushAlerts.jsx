import { useCallback, useEffect, useState } from 'react';
import { BellRing, X } from 'lucide-react';
import { useToast } from './Toast.jsx';
import { friendlyError } from '../data/api.js';
import { pushState, enablePush, disablePush, sendTestPush } from '../lib/push.js';

// The switch for phone and desktop alerts, shown in two places:
//   - PushPanel: inside the bell's Alerts list (always there, so anyone can turn it on or off).
//   - PushBanner: a one-time invitation on Home, until the person turns alerts on or says "Not now".
// The browser's own "Allow notifications?" question only appears after they press the button.

function usePush() {
  const [state, setState] = useState(null);
  const refresh = useCallback(() => pushState().then(setState).catch(() => setState('unsupported')), []);
  useEffect(() => { refresh(); }, [refresh]);
  return [state, refresh];
}

// What to say for each situation (see pushState in src/lib/push.js).
const HELP = {
  'ios-install': 'On iPhone or iPad, first add the HRMS to your Home Screen (Share, then Add to Home Screen), open it from there, and turn alerts on.',
  unsupported: 'This browser can’t show alerts. Chrome, Edge, Firefox or Safari can.',
  blocked: 'Notifications are blocked for this site. Allow them in your browser’s site settings, then come back here.',
};

export function PushPanel() {
  const toast = useToast();
  const [state, refresh] = usePush();
  const [busy, setBusy] = useState(false);
  if (!state || state === 'unavailable') return null;

  const run = (fn, done) => async () => {
    setBusy(true);
    try { await fn(); if (done) toast.success(done); } catch (e) { toast.error('That didn’t work', { detail: friendlyError(e) }); }
    finally { setBusy(false); refresh(); }
  };

  return (
    <div className="rounded-xl border border-line px-3.5 py-3 mb-3">
      <div className="flex items-center gap-2 font-medium"><BellRing className="w-[17px] h-[17px] text-cobalt" />Alerts on this device</div>
      {state === 'on' ? (
        <>
          <p className="text-[14px] text-muted mt-1">On. Alerts reach this device even when the HRMS is closed.</p>
          <div className="flex flex-wrap gap-2 mt-2">
            <button className="btn-ghost !min-h-[36px] text-sm" disabled={busy} onClick={run(sendTestPush, 'Test alert sent')}>Send a test alert</button>
            <button className="btn-ghost !min-h-[36px] text-sm" disabled={busy} onClick={run(disablePush, 'Alerts turned off for this device')}>Turn off</button>
          </div>
        </>
      ) : state === 'off' ? (
        <>
          <p className="text-[14px] text-muted mt-1">Get these alerts on your phone or computer, even when the HRMS is closed.</p>
          <button className="btn-primary !min-h-[38px] text-sm mt-2" disabled={busy} onClick={run(enablePush, 'Alerts turned on for this device')}>Turn on alerts</button>
        </>
      ) : (
        <p className="text-[14px] text-muted mt-1">{HELP[state]}</p>
      )}
    </div>
  );
}

const DISMISS = 'hrms-push-banner-dismissed';

export function PushBanner() {
  const toast = useToast();
  const [state, refresh] = usePush();
  const [hidden, setHidden] = useState(() => localStorage.getItem(DISMISS) === '1');
  const [busy, setBusy] = useState(false);
  if (hidden || !(state === 'off' || state === 'ios-install')) return null;
  const notNow = () => { localStorage.setItem(DISMISS, '1'); setHidden(true); };

  return (
    <section className="card p-4 sm:p-5 mb-4 border-cobalt/30 flex items-start gap-3">
      <BellRing className="w-5 h-5 text-cobalt shrink-0 mt-0.5" />
      <div className="flex-1">
        <div className="font-medium">Get alerts on this device</div>
        <p className="text-[14px] text-muted mt-0.5">
          {state === 'ios-install' ? HELP['ios-install']
            : 'Missed punches, requests and approvals show up on your phone or computer, even when the HRMS is closed. Your browser will ask you to allow notifications.'}
        </p>
        {state === 'off' && (
          <div className="flex flex-wrap gap-2 mt-2">
            <button className="btn-primary !min-h-[38px] text-sm" disabled={busy} onClick={async () => {
              setBusy(true);
              try { await enablePush(); toast.success('Alerts turned on for this device'); } catch (e) { toast.error('Alerts weren’t turned on', { detail: friendlyError(e) }); }
              finally { setBusy(false); refresh(); }
            }}>Turn on alerts</button>
            <button className="btn-ghost !min-h-[38px] text-sm" onClick={notNow}>Not now</button>
          </div>
        )}
      </div>
      <button className="btn-icon !min-h-[32px] !min-w-[32px]" aria-label="Hide" onClick={notNow}><X className="w-4 h-4" /></button>
    </section>
  );
}
