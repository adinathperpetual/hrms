import { useMemo, useState } from 'react';
import { Download, PencilLine, FileSpreadsheet } from 'lucide-react';
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip } from 'recharts';
import { companyHead } from '../../lib/pdfCommon.js';
import ImportDialog from '../../components/ImportDialog.jsx';
import * as importers from '../../lib/importers.js';
import { useApp } from '../../components/AppContext.jsx';
import { useAsync } from '../../components/hooks.js';
import { useToast } from '../../components/Toast.jsx';
import { PageHeader, MonthSwitcher, ErrorNote, Skeleton, Field } from '../../components/ui.jsx';
import { Legend, DayDetail } from '../../components/AttendanceCalendar.jsx';
import { DecisionButtons } from '../../components/LateCard.jsx';
import Modal from '../../components/Modal.jsx';
import { api, friendlyError } from '../../data/api.js';
import { todayIST, monthOf, monthStart, monthEnd, eachDay, dow, DAY_SHORT, fmtDate, dayName, monthLabel } from '../../lib/dates.js';
import { monthDays, summarize, STATUS } from '../../lib/attendance.js';
import { saveWorkbook, saveBytes } from '../../components/download.js';
import { useBrand } from '../../components/Brand.jsx';

function Correct({ cell, onClose, onSaved }) {
  const { offices, me } = useApp();
  const toast = useToast();
  const [status, setStatus] = useState(cell?.day.corrected ? cell.day.status : '');
  const [reason, setReason] = useState(cell?.day.corrected ? cell.day.reason || '' : '');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const decideLate = async (status) => {
    setBusy(true);
    try { await api.decideDay(cell.day.row.id, status); toast.success(`Marked ${STATUS[status].label}`, { detail: `${cell.emp.full_name} · ${fmtDate(cell.day.date)}` }); onSaved(); onClose(); }
    catch (e) { setErr(friendlyError(e)); } finally { setBusy(false); }
  };
  const save = async (clear) => {
    if (!clear && !status) return setErr('Pick the status this day should have.');
    if (!clear && reason.trim().length < 3) return setErr('Add a reason — it’s kept on record and shown to the employee.');
    setBusy(true); setErr('');
    try {
      await api.correctAttendance({ employee_id: cell.emp.id, work_date: cell.day.date, status: clear ? null : status, reason: reason.trim(), by: me.user_id });
      toast.success(clear ? 'Correction removed' : 'Attendance corrected', { detail: `${cell.emp.full_name} · ${fmtDate(cell.day.date)}${clear ? '' : ` → ${STATUS[status].label}`}` });
      onSaved(); onClose();
    } catch (e) { setErr(friendlyError(e)); } finally { setBusy(false); }
  };
  return (
    <Modal open={!!cell} onClose={onClose} title={cell?.emp.full_name} subtitle={cell ? `${dayName(cell.day.date)}, ${fmtDate(cell.day.date)}` : ''}
      footer={<>{cell?.day.corrected && <button className="btn-danger mr-auto" disabled={busy} onClick={() => save(true)}>Remove correction</button>}<button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy} onClick={() => save(false)}>{busy ? 'Saving…' : 'Save correction'}</button></>}>
      {cell && (
        <div className="space-y-5 pb-2">
          <DayDetail day={cell.day} offices={offices} />
          {cell.day.row && !cell.day.corrected && (cell.day.row.late_status === 'pending' || cell.day.row.mode_status === 'pending' || cell.day.flagged) && (
            <div className="rounded-2xl bg-[#C2410C]/[0.07] p-4">
              <p className="font-medium">Waiting for your decision{cell.day.offDayWork ? ' (worked on a day off)' : cell.day.ipFlag ? ' (punched outside the office network)' : ''}</p>
              <DecisionButtons busy={busy} onDecide={decideLate} className="mt-3" />
            </div>
          )}
          <div className="rounded-2xl border border-line/70 p-4 space-y-4">
            <div className="flex items-center gap-2 font-medium"><PencilLine className="w-4 h-4 text-cobalt" />Correct this day</div>
            <StatusPicker value={status} onChange={setStatus} />
            <Field label="Reason (required)" htmlFor="corr-reason" error={err}>
              <textarea id="corr-reason" className="input py-2.5 min-h-[76px]" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Client visit, confirmed by manager" />
            </Field>
          </div>
        </div>
      )}
    </Modal>
  );
}

// The day status as a few buttons instead of a long list:
// Present · Half day · Leave (→ Paid / Unpaid, Full / Half day) · Absent · Off (→ Holiday / Week off).
const MAIN = [['present', 'Present'], ['half_day', 'Half day'], ['leave', 'Leave'], ['absent', 'Absent'], ['off', 'Off']];
const groupOf = (s) => (/leave$/.test(s || '') ? 'leave' : s === 'holiday' || s === 'week_off' ? 'off' : s || '');
function StatusPicker({ value, onChange }) {
  const group = groupOf(value);
  const split = value === 'split_leave';   // one full day: half paid, half unpaid
  const paid = !split && !/unpaid/.test(value || '');
  const half = /^half_(paid|unpaid)/.test(value || '');
  const leave = (p, h) => onChange(`${h ? 'half_' : ''}${p ? 'paid' : 'unpaid'}_leave`);
  const chip = (on, label, click) => (
    <button key={label} type="button" aria-pressed={on} onClick={click}
      className={`h-11 px-3.5 rounded-xl text-[14px] font-medium border transition-colors ${on ? 'bg-navy text-white border-navy dark:bg-cobalt dark:border-cobalt' : 'bg-surface border-line text-muted hover:text-ink'}`}>{label}</button>
  );
  return (
    <div className="space-y-3">
      <div className="label">Set this day to</div>
      <div className="flex flex-wrap gap-1.5">
        {MAIN.map(([k, label]) => chip(group === k, label, () => onChange(k === 'leave' ? (group === 'leave' ? value : 'paid_leave') : k === 'off' ? (group === 'off' ? value : 'holiday') : k)))}
      </div>
      {group === 'leave' && (
        <div className="flex flex-wrap gap-1.5 pl-1">
          {chip(paid, 'Paid', () => leave(true, half))}{chip(!paid && !split, 'Unpaid', () => leave(false, half))}{chip(split, 'Half paid + half unpaid', () => onChange('split_leave'))}
          {!split && <><span className="w-px bg-line mx-1" />
          {chip(!half, 'Full day', () => leave(paid, false))}{chip(half, 'Half day', () => leave(paid, true))}</>}
        </div>
      )}
      {group === 'off' && (
        <div className="flex flex-wrap gap-1.5 pl-1">{chip(value === 'holiday', 'Holiday', () => onChange('holiday'))}{chip(value === 'week_off', 'Week off', () => onChange('week_off'))}</div>
      )}
      {value && <p className="hint !mt-1">Will be saved as: <b className="text-ink">{STATUS[value]?.label}</b></p>}
    </div>
  );
}

export default function TeamAttendance() {
  const { settings, holidays, offices } = useApp();
  const brand = useBrand();
  const toast = useToast();
  const today = todayIST();
  const [ym, setYm] = useState(monthOf(today));
  const [cell, setCell] = useState(null);
  const [person, setPerson] = useState(null);
  const [imp, setImp] = useState(false);
  const emps = useAsync(() => api.listEmployees(), []);
  const att = useAsync(() => api.listAttendance({ from: monthStart(ym), to: monthEnd(ym) }), [ym]);
  const leaves = useAsync(() => api.listLeaves(), []);

  const rows = useMemo(() => {
    if (!emps.data || !att.data || !leaves.data) return null;
    return emps.data.filter((e) => e.active && e.joining_date <= monthEnd(ym)).map((e) => {
      const days = monthDays({ ym, employee: e, attendance: att.data, holidays, leaves: leaves.data, settings, today });
      return { employee: e, days, summary: summarize(days, ym) };
    });
  }, [emps.data, att.data, leaves.data, ym, holidays, settings, today]);
  const dates = eachDay(monthStart(ym), monthEnd(ym));
  const flagged = rows?.reduce((a, r) => a + r.summary.incomplete, 0) || 0;

  const download = async () => {
    await saveWorkbook((await import('../../lib/report.js')).attendanceWorkbook({ ym, offices, settings, people: rows }), `Attendance-all-${ym}.xlsx`);
    toast.success('Team attendance report downloaded', { detail: `${monthLabel(ym)} · ${rows.length} people · Excel` });
  };
  const downloadPdf = async () => {
    const { attendancePdf } = await import('../../lib/reportPdf.js');
    saveBytes(await attendancePdf({ ym, offices, settings, brand, company: settings.company_name, head: companyHead(settings, 'letter'), people: rows }), `Attendance-all-${ym}.pdf`);
    toast.success('Team attendance report downloaded', { detail: `${monthLabel(ym)} · ${rows.length} people · PDF` });
  };

  return (
    <div>
      <PageHeader title="Team attendance" subtitle={`Tap any cell to see punches or correct the day.${flagged ? ` ${flagged} incomplete day${flagged > 1 ? "s" : ""} (no punch-out) to review (red outline).` : ''}`}
        actions={<><MonthSwitcher value={ym} onChange={setYm} max={monthOf(today)} /><button className="btn-outline" onClick={() => setImp(true)}><FileSpreadsheet className="w-4 h-4" />Import</button><button className="btn-outline" onClick={download} disabled={!rows}><Download className="w-4 h-4" />Excel</button><button className="btn-outline" onClick={downloadPdf} disabled={!rows}><Download className="w-4 h-4" />PDF</button></>} />
      <ErrorNote error={emps.error || att.error || leaves.error} onRetry={att.reload} />
      <section className="card overflow-hidden">
        {!rows ? <div className="p-5"><Skeleton className="h-80" /></div> : (
          <div className="overflow-x-auto overscroll-x-contain">
            <table className="border-separate border-spacing-0 text-[12px] num">
              <thead>
                <tr>
                  <th className="sticky left-0 z-10 bg-surface text-left font-medium text-muted px-4 py-2 min-w-[150px] sm:min-w-[200px] border-b border-line/70">Employee</th>
                  {dates.map((d) => (
                    <th key={d} className={`font-medium px-0.5 py-2 border-b border-line/70 ${d === today ? 'text-cobalt' : 'text-muted'}`}>
                      <div className="text-[10px]">{DAY_SHORT[dow(d)][0]}</div><div className="text-[12px] text-ink">{Number(d.slice(8))}</div>
                    </th>
                  ))}
                  <th className="font-medium text-muted px-3 border-b border-line/70 text-right">LOP</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.employee.id} className="group">
                    <td className="sticky left-0 z-10 bg-surface group-hover:bg-surface-2 px-4 py-1.5 border-b border-line/50">
                      <button className="font-medium text-[14px] truncate max-w-[140px] sm:max-w-[190px] text-left hover:text-cobalt dark:hover:text-cobalt-300 underline-offset-2 hover:underline" onClick={() => setPerson(r)}>{r.employee.full_name}</button>
                      <div className="text-muted text-[11px]">{r.employee.emp_code}</div>
                    </td>
                    {r.days.map((d) => {
                      const s = STATUS[d.status];
                      const empty = ['upcoming', 'pending_today', 'not_joined'].includes(d.status);
                      return (
                        <td key={d.date} className="px-[2px] py-1.5 border-b border-line/50 group-hover:bg-surface-2">
                          <button onClick={() => setCell({ emp: r.employee, day: d })} disabled={d.status === 'upcoming'}
                            className={`relative w-[30px] h-[34px] rounded-[7px] text-[10px] font-bold flex items-center justify-center transition-transform hover:scale-110 disabled:hover:scale-100 ${d.flagged ? 'ring-2 ring-absent ring-inset' : ''}`}
                            style={empty ? { background: 'rgb(var(--surface-2))', color: 'rgb(var(--muted))' } : d.status === 'week_off' ? { background: 'rgb(var(--line) / 0.6)', color: 'rgb(var(--muted))' } : { background: s.color, color: '#fff' }}
                            aria-label={`${r.employee.full_name}, ${fmtDate(d.date)}: ${s.label || 'no record'}`} title={`${fmtDate(d.date)} · ${s.label || '—'}`}>
                            {d.status === 'not_joined' ? '' : s.short}
                            {d.corrected && !d.imported && <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-cobalt ring-2 ring-surface" />}
                          </button>
                        </td>
                      );
                    })}
                    <td className={`px-3 text-right border-b border-line/50 font-semibold text-[13px] ${r.summary.lop_days ? 'text-absent' : 'text-muted'}`}>{r.summary.lop_days}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="px-5 py-4 border-t border-line/70 flex flex-wrap gap-x-6 gap-y-2 items-center"><Legend compact /><span className="text-[12px] text-muted inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-cobalt" />Corrected by HR</span></div>
      </section>
      <ImportDialog open={imp} onClose={() => setImp(false)} title="Import attendance" subtitle="Bring in attendance from your previous software. Leave rows update the leave tracker." noun="day"
        templateName="Attendance-import-template.xlsx" makeTemplate={async () => importers.attendanceTemplate()}
        parse={(rws) => importers.parseAttendance(rws, emps.data || [])}
        columns={[{ label: 'ID', get: (d) => d.emp_code }, { label: 'Name', get: (d) => d.name }, { label: 'Date', get: (d) => d.date && fmtDate(d.date) }, { label: 'Status', get: (d) => STATUS[d.status]?.label }, { label: 'In', get: (d) => d.tin }, { label: 'Out', get: (d) => d.tout }]}
        importRows={async (list) => { const r = await api.importAttendance({ attendance: list.filter((d) => d.attendance).map((d) => d.attendance), leaves: list.filter((d) => d.leave).map((d) => d.leave) }); att.reload(); leaves.reload(); return r.attendance + r.leaves; }} />
      {person && <PersonModal r={person} ym={ym} onClose={() => setPerson(null)} />}
      {cell && <Correct cell={cell} onClose={() => setCell(null)} onSaved={att.reload} />}
    </div>
  );
}

function PersonModal({ r, ym, onClose }) {
  const s = r.summary;
  const parts = [['Present', s.present, '#1F9D6B'], ['Half day', s.half_day, '#E0A526'], ['Paid leave', s.paid_leave, '#6D5EF0'], ['Unpaid leave', s.unpaid_leave, '#B4532A'], ['Absent', s.absent, '#E1574C'], ['Holiday', s.holiday, '#4FB3D9'], ['Week off', s.week_off, '#8B93A1']].filter(([, v]) => v > 0);
  const notable = r.days.filter((d) => ['absent', 'half_day', 'paid_leave', 'half_paid_leave', 'unpaid_leave', 'half_unpaid_leave', 'split_leave', 'incomplete', 'late_pending'].includes(d.status) || d.late || d.workedOnLeave);
  return (
    <Modal open onClose={onClose} wide title={r.employee.full_name} subtitle={`${r.employee.emp_code} · ${monthLabel(ym)}`}>
      <div className="grid sm:grid-cols-[220px_1fr] gap-5 items-center pb-2">
        <div className="h-[220px]">
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie data={parts.map(([name, value, color]) => ({ name, value, color }))} dataKey="value" nameKey="name" innerRadius={58} outerRadius={96} paddingAngle={2} stroke="none" animationDuration={700}>
                {parts.map(([n, , c]) => <Cell key={n} fill={c} />)}
              </Pie>
              <Tooltip contentStyle={{ background: '#15233F', border: 'none', borderRadius: 12, color: '#fff' }} itemStyle={{ color: '#fff' }} formatter={(v, n) => [`${v} day${v === 1 ? '' : 's'}`, n]} />
            </PieChart>
          </ResponsiveContainer>
        </div>
        <dl className="grid grid-cols-2 gap-x-5 gap-y-3 text-[14px]">
          {parts.map(([k, v, c]) => <div key={k}><dt className="text-muted flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full" style={{ background: c }} />{k}</dt><dd className="font-display font-bold text-xl num">{v}</dd></div>)}
          <div><dt className="text-muted">Late marks</dt><dd className={`font-display font-bold text-xl num ${s.late_marks > 3 ? 'text-absent' : ''}`}>{s.late_marks}</dd></div>
          <div><dt className="text-muted">Loss of pay</dt><dd className={`font-display font-bold text-xl num ${s.lop_days ? 'text-absent' : ''}`}>{s.lop_days}</dd></div>
          {s.worked_on_leave > 0 && <div className="col-span-2 text-[13px] text-muted">Worked {s.worked_on_leave} day{s.worked_on_leave === 1 ? '' : 's'} during approved leave — not taken from the balance.</div>}
        </dl>
      </div>
      {notable.length > 0 && (
        <ul className="divide-y divide-line/60 rounded-2xl border border-line/70 mb-4">
          {notable.map((d) => <li key={d.date} className="flex items-center gap-3 px-4 py-2.5 text-[14px]"><span className="w-24 num text-muted">{fmtDate(d.date, { noYear: true })} · {dayName(d.date).slice(0, 3)}</span><span className="flex-1">{STATUS[d.status]?.label}{d.late ? ' · late' : ''}{d.workedOnLeave ? ' · worked on leave' : ''}</span></li>)}
        </ul>
      )}
    </Modal>
  );
}
