import { useMemo, useState } from 'react';
import { Check, X, Inbox, Paperclip } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useApp } from '../../components/AppContext.jsx';
import { useAsync } from '../../components/hooks.js';
import { useToast } from '../../components/Toast.jsx';
import { PageHeader, Segmented, Avatar, LeaveStatus, ErrorNote, SkeletonRows, EmptyState, Select } from '../../components/ui.jsx';
import { api, friendlyError } from '../../data/api.js';
import { leaveSummary } from '../../lib/leave.js';
import LateCard from '../../components/LateCard.jsx';
import { DecisionButtons } from '../../components/LateCard.jsx';
import { REQUEST_TYPES } from '../../components/AttendanceRequestForm.jsx';
import { fmtTime } from '../../lib/dates.js';

const DECISION = { present: 'Present', half_day: 'Half day', absent: 'Absent' };
import { todayIST, addDays } from '../../lib/dates.js';
import { fmtDate } from '../../lib/dates.js';
import SupportChanges from '../../components/SupportChanges.jsx';

// Words for the request log tab.
const KIND = { leave: 'Leave', attendance_change: 'Attendance', regularisation: 'Regularisation', profile_change: 'Profile change', late: 'Late arrival', work_mode: 'Work mode' };
const EVENT = { requested: ['Requested', 'bg-cobalt/10 text-cobalt'], approved: ['Approved', 'bg-present/10 text-present'], rejected: ['Rejected', 'bg-absent/10 text-absent'], cancelled: ['Cancelled', 'bg-surface-2 text-muted'], decided: ['Decided', 'bg-present/10 text-present'] };
const stamp = (iso) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

const range = (l) => (l.from_date === l.to_date ? fmtDate(l.from_date) : `${fmtDate(l.from_date, { noYear: true })} – ${fmtDate(l.to_date)}`);

export default function LeaveApprovals() {
  const { settings, holidays, refreshPending, me } = useApp();
  // Data changes from the SQL support person: HR Admin only (the database refuses anyone else).
  const [dataPending, setDataPending] = useState(null);
  const toast = useToast();
  const [tab, setTab] = useState('waiting');
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(null);
  const emps = useAsync(() => api.listEmployees(), []);
  const leaves = useAsync(() => api.listLeaves(), []);
  const late = useAsync(() => api.listAttendance({ from: addDays(todayIST(), -62), to: todayIST() }), []);
  const latePending = (late.data || []).filter((a) => a.late_status === 'pending' || a.mode_status === 'pending').sort((a, b) => a.work_date.localeCompare(b.work_date));
  const modes = useAsync(() => api.listWorkModes(), []);
  const regs = useAsync(() => api.listRegularisations(), []);
  const pcr = useAsync(() => api.listProfileChanges(), []);
  // The request log: every request received and what was done with it (only HR and admin can read it).
  const log = useAsync(() => (tab === 'log' ? api.listRequestLog() : Promise.resolve(null)), [tab]);
  const allAtt = useAsync(() => (tab === 'balances' ? api.listAttendance({ from: settings.go_live_date }) : Promise.resolve(null)), [tab]);
  const regPending = (regs.data || []).filter((x) => x.status === 'pending');
  // Attendance requests (missed punch-out, late arrival, WFH, …) and office punches made outside the office network.
  const fixes = useAsync(() => api.listAttendanceChanges({ status: 'pending' }), []);
  const ipFlags = useAsync(() => api.listIpFlags(), []);
  const fixPending = fixes.data || [];
  const attById = useMemo(() => new Map((late.data || []).map((a) => [a.id, a])), [late.data]);
  const decideFix = async (x, status) => {
    setBusy(`f${x.id}`);
    try { await api.decideAttendanceChange(x.id, status); toast.success(`Marked ${DECISION[status]}`, { detail: `${byId.get(x.employee_id)?.full_name} · ${fmtDate(x.work_date)}` }); fixes.reload(); late.reload(); }
    catch (e) { toast.error('Couldn’t update the request', { detail: friendlyError(e) }); } finally { setBusy(null); }
  };
  const decideIp = async (a, status) => {
    setBusy(`i${a.id}`);
    try { await api.decideDay(a.id, status); toast.success(`Marked ${DECISION[status]}`, { detail: `${byId.get(a.employee_id)?.full_name} · ${fmtDate(a.work_date)}` }); ipFlags.reload(); late.reload(); }
    catch (e) { toast.error('Couldn’t update the day', { detail: friendlyError(e) }); } finally { setBusy(null); }
  };
  const pcrPending = (pcr.data || []).filter((x) => x.status === 'pending');
  const decideReg = async (x, ok) => {
    setBusy(x.id);
    try { await api.decideRegularisation(x.id, ok); toast.success(ok ? 'Attendance regularised' : 'Regularisation rejected', { detail: `${byId.get(x.employee_id)?.full_name} · ${fmtDate(x.work_date)}` }); regs.reload(); late.reload(); }
    catch (e) { toast.error('Couldn’t update the request', { detail: friendlyError(e) }); } finally { setBusy(null); }
  };
  const decidePcr = async (x, ok) => {
    setBusy(x.id);
    try { await api.decideProfileChange(x.id, ok); toast.success(ok ? 'Profile updated' : 'Change rejected', { detail: `${byId.get(x.employee_id)?.full_name} has been notified.` }); pcr.reload(); emps.reload(); }
    catch (e) { toast.error('Couldn’t update the request', { detail: friendlyError(e) }); } finally { setBusy(null); }
  };
  const openProof = async (path) => { try { window.open(await api.fileUrl('proofs', path), '_blank', 'noopener'); } catch (e) { toast.error('Couldn’t open the proof', { detail: friendlyError(e) }); } };
  const lateCount = (a) => (late.data || []).filter((x) => x.employee_id === a.employee_id && Number(x.late_minutes) > 0 && x.work_date.slice(0, 7) === a.work_date.slice(0, 7)).length;
  // Late arrival, WFH / client visit, off-day work or office-network flag: one decision for the day.
  const decideLate = async (a, status) => {
    setBusy(a.id);
    try {
      await api.decideDay(a.id, status);
      toast.success(`Marked ${DECISION[status]}`, { detail: `${byId.get(a.employee_id)?.full_name} · ${fmtDate(a.work_date)}` });
      late.reload(); ipFlags.reload();
    } catch (e) { toast.error('Couldn’t update the day', { detail: friendlyError(e) }); } finally { setBusy(null); }
  };

  const byId = useMemo(() => new Map((emps.data || []).map((e) => [e.id, e])), [emps.data]);
  const balances = useMemo(() => {
    if (!emps.data || !leaves.data) return null;
    return new Map(emps.data.map((e) => [e.id, leaveSummary({ employee: e, leaves: leaves.data, settings, holidays, attendance: allAtt.data || undefined })]));
  }, [emps.data, leaves.data, settings, holidays, allAtt.data]);
  const waiting = leaves.data?.filter((l) => l.status === 'pending').sort((a, b) => a.from_date.localeCompare(b.from_date)) || [];

  const decide = async (l, ok) => {
    setBusy(l.id);
    try {
      await api.decideLeave(l.id, ok);
      toast.success(ok ? 'Leave approved' : 'Leave rejected', { detail: `${byId.get(l.employee_id)?.full_name} · ${range(l)}` });
      leaves.reload(); refreshPending();
    } catch (e) { toast.error('Couldn’t update the request', { detail: friendlyError(e) }); } finally { setBusy(null); }
  };

  const loading = !emps.data || !leaves.data;
  return (
    <div>
      <PageHeader title="Approvals" subtitle="Leave, late arrivals, work-from-elsewhere days, regularisation and profile changes — one tap each." />
      {/* The tabs wrap onto a second row on narrower screens, so every tab (including Balances) can be seen and tapped. */}
      <Segmented id="la-tab" value={tab} onChange={(t) => { setTab(t); setFilter(''); }} className="mb-4 max-w-full flex-wrap" options={[{ value: 'waiting', label: 'Leave', badge: waiting.length || null }, { value: 'late', label: 'Late & work mode', badge: latePending.length || null }, { value: 'reg', label: 'Regularisation', badge: regPending.length || null }, { value: 'punchout', label: 'Requests', badge: fixPending.length || null }, { value: 'network', label: 'Outside office network', badge: (ipFlags.data || []).length || null }, { value: 'profile', label: 'Profile changes', badge: pcrPending.length || null }, { value: 'all', label: 'All leave' }, { value: 'balances', label: 'Balances' }, { value: 'log', label: 'Request log' }, ...(me?.role === 'admin' ? [{ value: 'data', label: 'Data changes', badge: dataPending || null }] : [])]} />
      <ErrorNote error={emps.error || leaves.error} onRetry={leaves.reload} />

      {loading ? <div className="card p-5"><SkeletonRows rows={5} /></div> : tab === 'waiting' ? (
        waiting.length === 0 ? <div className="card"><EmptyState icon={Inbox} title="You’re all caught up">New leave requests will appear here. Employees apply from their Leave screen.</EmptyState></div> : (
          <div className="grid gap-3 md:grid-cols-2">
            <AnimatePresence initial={false}>
              {waiting.map((l) => {
                const e = byId.get(l.employee_id); const b = balances.get(l.employee_id);
                const short = l.paid && b && b.available < 0;
                return (
                  <motion.article key={l.id} layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, scale: 0.97 }} className="card p-5">
                    <div className="flex items-start gap-3">
                      <Avatar name={e?.full_name} size={42} />
                      <div className="flex-1 min-w-0"><div className="font-semibold truncate">{e?.full_name}</div><div className="text-[13px] text-muted truncate">{e?.designation}</div></div>
                      <span className={`pill ${l.paid ? 'bg-paid/10 text-paid' : 'bg-unpaid/10 text-unpaid'}`}>{l.paid ? 'Paid' : 'Unpaid'}</span>
                    </div>
                    <div className="mt-4 font-display font-bold text-lg num">{range(l)}</div>
                    <div className="text-[14px] text-muted">{l.days} working day{Number(l.days) === 1 ? '' : 's'}{l.half_day ? ' (half day)' : ''}</div>
                    {l.reason && <p className="mt-2 text-[15px]">“{l.reason}”</p>}
                    <div className={`mt-4 rounded-xl px-3.5 py-2.5 text-[14px] num ${short ? 'bg-absent/[0.07]' : 'bg-surface-2'}`}>
                      Balance: <b>{b.available + (l.paid ? Number(l.days) : 0)}</b> available before this · {b.taken} taken · {b.earned} earned
                    </div>
                    <div className="grid grid-cols-2 gap-2 mt-4">
                      <button className="btn bg-present text-white hover:bg-present/90" disabled={busy === l.id} onClick={() => decide(l, true)}><Check className="w-4 h-4" />Approve</button>
                      <button className="btn-danger" disabled={busy === l.id} onClick={() => decide(l, false)}><X className="w-4 h-4" />Reject</button>
                    </div>
                  </motion.article>
                );
              })}
            </AnimatePresence>
          </div>
        )
      ) : tab === 'late' ? (
        !late.data ? <div className="card p-5"><SkeletonRows rows={3} /></div> : latePending.length === 0 ? (
          <div className="card"><EmptyState icon={Inbox} title="No late arrivals to review">When someone is more than an hour late, or late more than {settings.late_marks_allowed ?? 3} times in a month, they give a reason and it appears here.</EmptyState></div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {latePending.map((a) => <LateCard key={a.id} row={a} modes={modes.data || []} employee={byId.get(a.employee_id)} monthCount={lateCount(a)} allowed={Number(settings.late_marks_allowed ?? 3)} busy={busy === a.id} onDecide={decideLate} />)}
          </div>
        )
      ) : tab === 'reg' ? (
        !regs.data ? <div className="card p-5"><SkeletonRows rows={3} /></div> : regPending.length === 0 ? (
          <div className="card"><EmptyState icon={Inbox} title="No regularisation requests">Employees who forgot to punch in or out ask here from My attendance → Regularise.</EmptyState></div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {regPending.map((x) => { const e = byId.get(x.employee_id); return (
              <article key={x.id} className="card p-5">
                <div className="flex items-center gap-3"><Avatar name={e?.full_name} size={40} /><div className="min-w-0"><div className="font-semibold truncate">{e?.full_name}</div><div className="text-[13px] text-muted">{e?.designation}</div></div></div>
                <div className="mt-3 font-display font-bold text-lg num">{fmtDate(x.work_date)} · {x.in_time.slice(0, 5)} – {x.out_time.slice(0, 5)}</div>
                <p className="mt-1 text-[15px]">“{x.reason}”</p>
                <div className="grid grid-cols-2 gap-2 mt-4">
                  <button className="btn bg-present text-white hover:bg-present/90" disabled={busy === x.id} onClick={() => decideReg(x, true)}><Check className="w-4 h-4" />Approve</button>
                  <button className="btn-danger" disabled={busy === x.id} onClick={() => decideReg(x, false)}><X className="w-4 h-4" />Reject</button>
                </div>
              </article>
            ); })}
          </div>
        )
      ) : tab === 'punchout' ? (
        !fixes.data ? <div className="card p-5"><SkeletonRows rows={3} /></div> : fixPending.length === 0 ? (
          <div className="card"><EmptyState icon={Inbox} title="No attendance requests waiting">Missed punch-outs, late arrivals, work from home and client visits that staff send from My attendance appear here. A missed punch-out stays Incomplete (not paid) until decided.</EmptyState></div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {fixPending.map((x) => { const e = byId.get(x.employee_id); const a = attById.get(x.attendance_id); return (
              <article key={x.id} className="card p-5">
                <div className="flex items-center gap-3"><Avatar name={e?.full_name} size={40} /><div className="min-w-0"><div className="font-semibold truncate">{e?.full_name}</div><div className="text-[13px] text-muted">{e?.designation}</div></div></div>
                <div className="mt-3 font-display font-bold text-lg num">{fmtDate(x.work_date)} · {REQUEST_TYPES[x.request_type]}</div>
                {(x.in_time || x.out_time || a?.in_time) && <p className="text-[13px] text-muted">{a?.in_time ? `Punched in at ${fmtTime(a.in_time)}` : x.in_time ? `Says they came in at ${x.in_time.slice(0, 5)}` : ''}{x.out_time ? ` · says they left at ${x.out_time.slice(0, 5)}` : ''}</p>}
                <p className="mt-1 text-[15px]">“{x.reason}”</p>
                <DecisionButtons busy={busy === `f${x.id}`} onDecide={(st) => decideFix(x, st)} />
              </article>
            ); })}
          </div>
        )
      ) : tab === 'network' ? (
        !ipFlags.data ? <div className="card p-5"><SkeletonRows rows={3} /></div> : ipFlags.data.length === 0 ? (
          <div className="card"><EmptyState icon={Inbox} title="No punches to check">If you list your office internet addresses in Settings, office punches made from any other network (for example mobile data) are allowed and appear here.</EmptyState></div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {ipFlags.data.map((a) => { const e = byId.get(a.employee_id); return (
              <article key={a.id} className="card p-5">
                <div className="flex items-center gap-3"><Avatar name={e?.full_name} size={40} /><div className="min-w-0"><div className="font-semibold truncate">{e?.full_name}</div><div className="text-[13px] text-muted">{e?.designation}</div></div></div>
                <div className="mt-3 font-display font-bold text-lg num">{fmtDate(a.work_date)} · {a.in_time ? fmtTime(a.in_time) : '—'} – {a.out_time ? fmtTime(a.out_time) : '—'}</div>
                <p className="text-[13px] text-muted">GPS said office, but the punch came from {[a.in_ip, a.out_ip].filter(Boolean).join(' / ') || 'an unknown network'}, not the office network.</p>
                <DecisionButtons busy={busy === `i${a.id}`} onDecide={(st) => decideIp(a, st)} />
              </article>
            ); })}
          </div>
        )
      ) : tab === 'profile' ? (
        !pcr.data ? <div className="card p-5"><SkeletonRows rows={3} /></div> : pcrPending.length === 0 ? (
          <div className="card"><EmptyState icon={Inbox} title="No profile changes waiting">Employees request email, mobile or address changes from My profile.</EmptyState></div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {pcrPending.map((x) => { const e = byId.get(x.employee_id); return (
              <article key={x.id} className="card p-5">
                <div className="flex items-center gap-3"><Avatar name={e?.full_name} size={40} /><div className="min-w-0"><div className="font-semibold truncate">{e?.full_name}</div><div className="text-[13px] text-muted">{e?.emp_code}</div></div></div>
                <dl className="mt-3 space-y-2 text-[14px]">
                  {Object.entries(x.changes).map(([k, v]) => (
                    <div key={k} className="rounded-xl bg-surface-2 px-3 py-2"><dt className="text-muted capitalize">{k}</dt><dd><span className="line-through text-muted mr-2">{e?.[k] || '—'}</span><b>{v}</b></dd></div>
                  ))}
                </dl>
                {x.proof_path && <button className="btn-ghost !min-h-[36px] text-sm mt-2 text-cobalt dark:text-cobalt-300" onClick={() => openProof(x.proof_path)}><Paperclip className="w-4 h-4" />View proof</button>}
                <div className="grid grid-cols-2 gap-2 mt-3">
                  <button className="btn bg-present text-white hover:bg-present/90" disabled={busy === x.id} onClick={() => decidePcr(x, true)}><Check className="w-4 h-4" />Approve</button>
                  <button className="btn-danger" disabled={busy === x.id} onClick={() => decidePcr(x, false)}><X className="w-4 h-4" />Reject</button>
                </div>
              </article>
            ); })}
          </div>
        )
      ) : tab === 'data' ? (
        <SupportChanges onCount={setDataPending} />
      ) : tab === 'log' ? (
        <section className="card overflow-hidden">
          <div className="p-4 border-b border-line/70 max-w-xs"><Select aria-label="Filter by kind of request" name="log-filter" value={filter} onChange={(e) => setFilter(e.target.value)}><option value="">All requests</option>{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></div>
          <ErrorNote error={log.error} onRetry={log.reload} />
          {!log.data ? <div className="p-5"><SkeletonRows rows={4} /></div> : log.data.filter((x) => !filter || x.kind === filter).length === 0 ? <EmptyState icon={Inbox} title="Nothing in the log yet">Every request staff raise, and every approval or rejection, is listed here from now on.</EmptyState> : (
            <ul className="divide-y divide-line/60">
              {log.data.filter((x) => !filter || x.kind === filter).map((x) => {
                const e = byId.get(x.employee_id); const by = x.actor_id && x.actor_id !== x.employee_id ? byId.get(x.actor_id)?.full_name : null;
                const [word, tone] = EVENT[x.event] || [x.event, 'bg-surface-2 text-muted'];
                return (
                  <li key={x.id} className="flex items-center gap-3 px-5 py-3 min-h-[64px]">
                    <Avatar name={e?.full_name} size={36} />
                    <div className="flex-1 min-w-0"><div className="font-medium truncate">{e?.full_name || 'Former employee'}</div><div className="text-[13px] text-muted truncate num">{x.summary}{by ? ` · by ${by}` : ''}</div><div className="text-[12px] text-muted num">{stamp(x.created_at)}</div></div>
                    <span className={`pill ${tone}`}>{word}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : tab === 'all' ? (
        <section className="card overflow-hidden">
          <div className="p-4 border-b border-line/70 max-w-xs"><Select aria-label="Filter by status" name="status-filter" value={filter} onChange={(e) => setFilter(e.target.value)}><option value="">All statuses</option><option value="pending">Waiting</option><option value="approved">Approved</option><option value="rejected">Rejected</option><option value="cancelled">Cancelled</option></Select></div>
          <ul className="divide-y divide-line/60">
            {leaves.data.filter((l) => !filter || l.status === filter).map((l) => {
              const e = byId.get(l.employee_id);
              return (
                <li key={l.id} className="flex items-center gap-3 px-5 py-3 min-h-[64px]">
                  <Avatar name={e?.full_name} size={36} />
                  <div className="flex-1 min-w-0"><div className="font-medium truncate">{e?.full_name}</div><div className="text-[13px] text-muted truncate num">{range(l)} · {l.days}d {l.paid ? 'paid' : 'unpaid'}{l.reason ? ` · ${l.reason}` : ''}</div></div>
                  <LeaveStatus status={l.status} />
                </li>
              );
            })}
          </ul>
        </section>
      ) : (
        <section className="card overflow-x-auto">
          <table className="w-full text-[15px] num">
            <thead><tr className="text-left text-[13px] text-muted bg-surface-2 border-b border-line/70"><th className="font-medium px-5 py-3">Employee</th><th className="font-medium px-3 text-right">Earned</th><th className="font-medium px-3 text-right">Taken</th><th className="font-medium px-3 text-right">Pending</th><th className="font-medium px-3 text-right">Available</th><th className="font-medium px-5 text-right">Unpaid taken</th></tr></thead>
            <tbody className="divide-y divide-line/60">
              {emps.data.filter((e) => e.active).map((e) => { const b = balances.get(e.id); return (
                <tr key={e.id}><td className="px-5 py-3"><div className="font-medium">{e.full_name}</div><div className="text-[12px] text-muted">{e.emp_code}</div></td><td className="px-3 text-right">{b.earned}</td><td className="px-3 text-right">{b.taken}</td><td className="px-3 text-right">{b.pending}</td><td className={`px-3 text-right font-semibold ${b.available < 0 ? 'text-absent' : 'text-present'}`}>{b.available}</td><td className="px-5 text-right text-muted">{b.unpaidTaken}</td></tr>
              ); })}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
