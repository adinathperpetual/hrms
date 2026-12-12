import { useMemo, useState } from 'react';
import { Download, CalendarX2, ClockAlert } from 'lucide-react';
import { companyHead } from '../lib/pdfCommon.js';
import AttendanceRequestForm, { REQUEST_TYPES } from '../components/AttendanceRequestForm.jsx';
import { LeaveStatus } from '../components/ui.jsx';
import { useApp } from '../components/AppContext.jsx';
import { useAsync } from '../components/hooks.js';
import { useToast } from '../components/Toast.jsx';
import { PageHeader, MonthSwitcher, StatusPill, ErrorNote, Skeleton, EmptyState } from '../components/ui.jsx';
import AttendanceCalendar, { Legend, DayDetail } from '../components/AttendanceCalendar.jsx';
import Modal from '../components/Modal.jsx';
import { api } from '../data/api.js';
import { todayIST, monthOf, monthStart, monthEnd, fmtTime, fmtHours, dayName, fmtDate, monthLabel } from '../lib/dates.js';
import { monthDays, summarize } from '../lib/attendance.js';
import { saveBytes } from '../components/download.js';
import { useBrand } from '../components/Brand.jsx';

export default function MyAttendance() {
  const { me, settings, holidays, offices } = useApp();
  const brand = useBrand();
  const toast = useToast();
  const today = todayIST();
  const [ym, setYm] = useState(monthOf(today));
  const [pick, setPick] = useState(null);
  const [reg, setReg] = useState(null);
  // Attendance requests (missed punch-out, late arrival, WFH, …), decided as Present / Half day / Absent.
  const reqs = useAsync(() => api.listAttendanceChanges({ employeeId: me.id }), [me.id]);
  const waiting = (d) => (reqs.data || []).some((x) => x.work_date === d && x.status === 'pending');
  const regs = useAsync(() => api.listRegularisations({ employeeId: me.id }), [me.id]);
  const att = useAsync(() => api.listAttendance({ from: monthStart(ym), to: monthEnd(ym), employeeId: me.id }), [ym, me.id]);
  const leaves = useAsync(() => api.listLeaves({ employeeId: me.id }), [me.id]);

  const days = useMemo(() => (att.data && leaves.data ? monthDays({ ym, employee: me, attendance: att.data, holidays, leaves: leaves.data, settings, today }) : null), [att.data, leaves.data, ym, me, holidays, settings, today]);
  const sum = days && summarize(days, ym);
  const log = days?.filter((d) => !['upcoming', 'week_off'].includes(d.status) && d.date <= today).reverse();
  const minMonth = monthOf(me.joining_date > settings.go_live_date ? me.joining_date : settings.go_live_date);

  const download = async () => {
    const { attendancePdf } = await import('../lib/reportPdf.js');
    saveBytes(await attendancePdf({ ym, offices, settings, brand, company: settings.company_name, head: companyHead(settings, 'letter'), people: [{ employee: me, days, summary: sum }] }), `Attendance-${me.emp_code}-${ym}.pdf`);
    toast.success('Attendance report downloaded', { detail: `${monthLabel(ym)} · summary and daily log (PDF)` });
  };

  return (
    <div>
      <PageHeader title="My attendance" subtitle="Tap a day to see punch times and distance from the office."
        actions={<><MonthSwitcher value={ym} onChange={setYm} max={monthOf(today)} min={minMonth < monthOf(today) ? minMonth : undefined} /><button className="btn-outline" onClick={() => setReg({})}><ClockAlert className="w-4 h-4" />Request</button><button className="btn-outline" onClick={download} disabled={!days}><Download className="w-4 h-4" />PDF</button></>} />
      <ErrorNote error={att.error || leaves.error} onRetry={att.reload} />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        <section className="card p-4 sm:p-6">
          {!days ? <Skeleton className="h-[360px]" /> : <AttendanceCalendar days={days} today={today} onPick={setPick} />}
          <div className="mt-5"><Legend compact /></div>
        </section>
        <div className="space-y-5">
          <section className="card-flat p-5 grid grid-cols-3 gap-4">
            {sum ? [['Present', sum.present], ['Half days', sum.half_day], ['Leave', sum.paid_leave + sum.unpaid_leave], ['Absent', sum.absent], ['Hours', Math.round(sum.hours)], ['Loss of pay', sum.lop_days]].map(([k, v]) => (
              <div key={k}><div className="text-[13px] text-muted">{k}</div><div className={`font-display font-extrabold text-[22px] num ${k === 'Absent' && v ? 'text-absent' : ''}`}>{v}</div></div>
            )) : Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-12" />)}
          </section>
          <section className="card">
            <h2 className="section-title px-5 pt-5 pb-2">Daily log</h2>
            {!log ? <div className="p-5"><Skeleton className="h-40" /></div> : log.length === 0 ? (
              <EmptyState icon={CalendarX2} title="Nothing logged yet">Your punches for {monthLabel(ym)} will appear here once you punch in from the Home screen.</EmptyState>
            ) : (
              <ul className="divide-y divide-line/60 max-h-[520px] overflow-y-auto">
                {log.map((d) => (
                  <li key={d.date}>
                    <button className="w-full flex items-center gap-3 px-5 py-3 text-left hover:bg-surface-2 min-h-[56px]" onClick={() => setPick(d)}>
                      <div className="w-10 shrink-0 text-center"><div className="font-display font-bold text-lg leading-none num">{Number(d.date.slice(8))}</div><div className="text-[11px] text-muted mt-0.5">{dayName(d.date).slice(0, 3)}</div></div>
                      <div className="flex-1 min-w-0"><StatusPill status={d.status} /></div>
                      <div className="text-right text-[13px] text-muted num leading-tight">
                        {d.row?.in_time ? <>{fmtTime(d.row.in_time)} – {d.row.out_time ? fmtTime(d.row.out_time) : 'NA'}<br /><span className="text-ink font-medium">{d.hours != null ? fmtHours(d.hours) : ''}</span></> : '—'}
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
      {regs.data?.length > 0 && (
        <section className="card mt-5">
          <h2 className="section-title px-5 pt-5 pb-2">My regularisation requests</h2>
          <ul className="divide-y divide-line/60">
            {regs.data.slice(0, 8).map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-5 py-3 min-h-[56px]">
                <div className="flex-1 min-w-0"><div className="font-medium num">{fmtDate(r.work_date)} · {r.in_time.slice(0, 5)} – {r.out_time.slice(0, 5)}</div><div className="text-[13px] text-muted truncate">{r.reason}</div></div>
                <LeaveStatus status={r.status} />
                {r.status === 'pending' && <button className="btn-ghost !min-h-[36px] text-sm" onClick={async () => { await api.cancelRegularisation(r.id); regs.reload(); }}>Cancel</button>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {reqs.data?.length > 0 && (
        <section className="card mt-5">
          <h2 className="section-title px-5 pt-5 pb-2">My attendance requests</h2>
          <ul className="divide-y divide-line/60">
            {reqs.data.slice(0, 8).map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-5 py-3 min-h-[56px]">
                <div className="flex-1 min-w-0"><div className="font-medium num">{fmtDate(r.work_date)} · {REQUEST_TYPES[r.request_type]}</div><div className="text-[13px] text-muted truncate">{r.reason}{r.hr_note ? ` · ${r.hr_note}` : ''}</div></div>
                {r.status === 'decided' ? <StatusPill status={r.decided_status} /> : <LeaveStatus status={r.status} />}
                {r.status === 'pending' && <button className="btn-ghost !min-h-[36px] text-sm" onClick={async () => { await api.cancelAttendanceChange(r.id); reqs.reload(); }}>Cancel</button>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {reg && <AttendanceRequestForm open={!!reg} date={reg.date} row={reg.row} type={reg.type} onClose={() => setReg(null)} onDone={() => { reqs.reload(); att.reload(); }} />}
      <Modal open={!!pick} onClose={() => setPick(null)} title={pick ? fmtDate(pick.date) : ''} subtitle={pick ? dayName(pick.date) : ''}>
        <div className="pb-4 space-y-4"><DayDetail day={pick} offices={offices} />
          {pick && pick.date <= today && ['absent', 'incomplete', 'half_day', 'pending_today', 'late_pending'].includes(pick.status) && (waiting(pick.date)
            ? <p className="text-[14px] text-muted">Your request for this day is waiting for approval.</p>
            : <button className="btn-outline w-full" onClick={() => { setReg({ date: pick.date, row: pick.row, type: pick.status === 'incomplete' ? 'missed_punch' : pick.row?.late_minutes > 0 ? 'late_arrival' : 'work_from_office' }); setPick(null); }}><ClockAlert className="w-4 h-4" />{pick.status === 'incomplete' ? 'Request regularization (add punch-out)' : 'Send a request for this day'}</button>)}
        </div>
      </Modal>
    </div>
  );
}
