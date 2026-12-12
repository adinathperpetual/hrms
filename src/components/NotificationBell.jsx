import { useCallback, useEffect, useState } from 'react';
import { Bell } from 'lucide-react';
import Modal from './Modal.jsx';
import { api } from '../data/api.js';
import { PushPanel } from './PushAlerts.jsx';

// The bell in the menu: shows how many alerts are unread and opens the list.
// Alerts come from the database: a request raised, approved or rejected, a missed
// punch-in or punch-out, and HR's own updates. The box at the top turns on the same alerts
// on this phone or computer (see PushAlerts.jsx). Each person only ever sees their own.
// The count refreshes every minute and whenever the app comes back on screen.

const when = (iso) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export default function NotificationBell({ light = false, className = '' }) {
  const [list, setList] = useState([]);
  const [open, setOpen] = useState(false);
  const load = useCallback(() => api.listNotifications().then(setList).catch(() => {}), []);
  useEffect(() => {
    load();
    const t = setInterval(load, 60000);
    const onShow = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onShow);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onShow); };
  }, [load]);
  const unread = list.filter((n) => !n.read_at);

  // Opening the list marks everything in it as read.
  const show = async () => {
    setOpen(true);
    if (unread.length) { await api.markNotificationsRead(unread.map((n) => n.id)).catch(() => {}); }
  };
  const close = () => { setOpen(false); load(); };

  return (
    <>
      <button type="button" onClick={show} className={`btn-icon relative ${light ? '!text-white/60 hover:!text-white hover:!bg-white/10' : ''} ${className}`}
        aria-label={unread.length ? `Alerts, ${unread.length} unread` : 'Alerts'} title="Alerts">
        <Bell className="w-[19px] h-[19px]" />
        {unread.length > 0 && <span className="absolute -top-0.5 -right-0.5 num text-[11px] font-semibold rounded-full bg-cobalt text-white px-1.5 min-w-[18px] text-center leading-[18px]">{unread.length > 9 ? '9+' : unread.length}</span>}
      </button>
      <Modal open={open} onClose={close} title="Alerts" subtitle="Requests, approvals, missed punches and updates from HR.">
        <PushPanel />
        {list.length === 0 ? <p className="text-muted text-[15px] py-6 text-center">No alerts yet.</p> : (
          <ul className="space-y-2">
            {list.map((n) => (
              <li key={n.id} className={`rounded-xl px-3.5 py-2.5 ${n.read_at ? 'bg-surface-2/60' : 'bg-cobalt/10'}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="font-medium">{n.title}</div>
                  <div className="text-[12px] text-muted whitespace-nowrap pt-0.5">{when(n.created_at)}</div>
                </div>
                {n.body && <div className="text-[14px] text-muted">{n.body}</div>}
              </li>
            ))}
          </ul>
        )}
      </Modal>
    </>
  );
}
