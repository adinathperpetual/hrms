import { useMemo, useState } from 'react';
import { Check, X, Inbox } from 'lucide-react';
import { useAsync } from '../components/hooks.js';
import { useToast } from '../components/Toast.jsx';
import { PageHeader, Avatar, ErrorNote, SkeletonRows, EmptyState } from '../components/ui.jsx';
import LateCard, { DecisionButtons, lateCounts } from '../components/LateCard.jsx';
import { REQUEST_TYPES } from '../components/AttendanceRequestForm.jsx';
import { useApp } from '../components/AppContext.jsx';
import { api, friendlyError } from '../data/api.js';
import { todayIST, addDays, fmtDate, fmtTime } from '../lib/dates.js';

const DECISION = { present: 'Present', half_day: 'Half day', absent: 'Absent' };

/**
 * A manager's approvals for their direct reports only: leave, late arrivals,
 * WFH / client-visit days, office-network flags and attendance requests.
 * The database only shows a manager their own reports, and never salary or KYC.
 */
export default function TeamApprovals() {
  const { settings } = useApp();
  const toast = useToast();
  const [busy, setBusy] = useState(null);
  const team = useAsync(() => api.myTeam(), []);
  const leaves = useAsync(() => api.listLeaves(), []);
  const att = useAsync(() => api.listAttendance({ from: addDays(todayIST(), -62), to: todayIST() }), []);
  const reqs = useAsync(() => api.listAttendanceChanges({ status: 'pending' }), []);
  const modes = useAsync(() => api.listWorkModes(), []);
  const byId = useMemo(() => new Map((team.data || []).map((e) => [e.employee_id, e])), [team.data]);
  const mine = (x) => byId.has(x.employee_id);
  const leaveWaiting = (leaves.data || []).filter((l) => l.status === 'pending' && mine(l));
  const days = (att.data || []).filter((a) => mine(a) && !a.override_status && (a.late_status === 'pending' || a.mode_status === 'pending' || a.ip_mismatch));
  const reqWaiting = (reqs.data || []).filter(mine);
  const counts = useMemo(() => lateCounts(att.data || [], todayIST()), [att.data]);

  const run = async (key, fn, done, reload) => {
    setBusy(key);
    try { await fn(); toast.success(done); reload(); } catch (e) { toast.error('Couldn’t save that', { detail: friendlyError(e) }); } finally { setBusy(null); }
  };
  const name = (id) => byId.get(id)?.full_name || '';

  if (team.data && team.data.length === 0) {
    return <div><PageHeader title="My team" /><div className="card"><EmptyState icon={Inbox} title="Nobody reports to you yet">HR sets who reports to whom on the employee form.</EmptyState></div></div>;
  }
  const loading = !team.data || !leaves.data || !att.data || !reqs.data;
  return (
    <div>
      <PageHeader title="My team" subtitle="Leave and attendance waiting for you, for the people who report to you." />
      <ErrorNote error={team.error || leaves.error || att.error || reqs.error} onRetry={() => { team.reload(); leaves.reload(); att.reload(); reqs.reload(); }} />
      {loading ? <div className="card p-5"><SkeletonRows rows={4} /></div> : (
        <div className="space-y-6">
          {leaveWaiting.length + days.length + reqWaiting.length === 0 && <div className="card"><EmptyState icon={Inbox} title="All clear">Nothing is waiting for you.</EmptyState></div>}
          {leaveWaiting.length > 0 && (
            <section><h2 className="section-title mb-3">Leave</h2><div className="grid gap-3 md:grid-cols-2">
              {leaveWaiting.map((l) => (
                <article key={l.id} className="card p-5">
                  <div className="flex items-center gap-3"><Avatar name={name(l.employee_id)} size={40} /><div className="font-semibold truncate">{name(l.employee_id)}</div></div>
                  <div className="mt-3 font-display font-bold text-lg num">{fmtDate(l.from_date)}{l.to_date !== l.from_date ? ` – ${fmtDate(l.to_date)}` : ''}{l.half_day ? ' · half day' : ''}</div>
                  {l.reason && <p className="mt-1 text-[15px]">“{l.reason}”</p>}
                  <div className="grid grid-cols-2 gap-2 mt-4">
                    <button className="btn bg-present text-white hover:bg-present/90" disabled={busy === `l${l.id}`} onClick={() => run(`l${l.id}`, () => api.decideLeave(l.id, true), 'Leave approved', leaves.reload)}><Check className="w-4 h-4" />Approve</button>
                    <button className="btn-danger" disabled={busy === `l${l.id}`} onClick={() => run(`l${l.id}`, () => api.decideLeave(l.id, false), 'Leave rejected', leaves.reload)}><X className="w-4 h-4" />Reject</button>
                  </div>
                </article>
              ))}
            </div></section>
          )}
          {days.length > 0 && (
            <section><h2 className="section-title mb-3">Late arrivals, work from home, client visits</h2><div className="grid gap-3 md:grid-cols-2">
              {days.map((a) => (
                <div key={a.id}>
                  <LateCard row={a} employee={{ full_name: name(a.employee_id) }} monthCount={counts.get(a.employee_id) || 0} allowed={settings.late_marks_allowed ?? 3} modes={modes.data || []}
                    busy={busy === `d${a.id}`} onDecide={(row, st) => run(`d${row.id}`, () => api.decideDay(row.id, st), `Marked ${DECISION[st]}`, att.reload)} />
                  {a.ip_mismatch && <p className="text-[13px] text-muted px-1 mt-1">Punched outside the office network.</p>}
                </div>
              ))}
            </div></section>
          )}
          {reqWaiting.length > 0 && (
            <section><h2 className="section-title mb-3">Requests</h2><div className="grid gap-3 md:grid-cols-2">
              {reqWaiting.map((x) => (
                <article key={x.id} className="card p-5">
                  <div className="flex items-center gap-3"><Avatar name={name(x.employee_id)} size={40} /><div className="font-semibold truncate">{name(x.employee_id)}</div></div>
                  <div className="mt-3 font-display font-bold text-lg num">{fmtDate(x.work_date)} · {REQUEST_TYPES[x.request_type]}</div>
                  {(x.in_time || x.out_time) && <p className="text-[13px] text-muted">{x.in_time ? `In ${x.in_time.slice(0, 5)}` : ''}{x.in_time && x.out_time ? ' · ' : ''}{x.out_time ? `Left ${x.out_time.slice(0, 5)}` : ''}</p>}
                  <p className="mt-1 text-[15px]">“{x.reason}”</p>
                  <DecisionButtons busy={busy === `r${x.id}`} onDecide={(st) => run(`r${x.id}`, () => api.decideAttendanceChange(x.id, st), `Marked ${DECISION[st]}`, () => { reqs.reload(); att.reload(); })} />
                </article>
              ))}
            </div></section>
          )}
        </div>
      )}
    </div>
  );
}
