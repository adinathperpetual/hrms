import { Check, X, CircleDot } from 'lucide-react';
import { Avatar } from './ui.jsx';
import { fmtDate, fmtTime, dayName } from '../lib/dates.js';

/** The one decision HR or a manager makes on a day: Present (full day), Half day or Absent. */
export function DecisionButtons({ busy, onDecide, className = 'mt-4' }) {
  return (
    <div className={`grid grid-cols-3 gap-2 ${className}`}>
      <button className="btn bg-present text-white hover:bg-present/90" disabled={busy} onClick={() => onDecide('present')}><Check className="w-4 h-4" />Present</button>
      <button className="btn bg-half text-navy hover:bg-half/90" disabled={busy} onClick={() => onDecide('half_day')}><CircleDot className="w-4 h-4" />Half day</button>
      <button className="btn-danger" disabled={busy} onClick={() => onDecide('absent')}><X className="w-4 h-4" />Absent</button>
    </div>
  );
}

/** A late arrival or WFH / client-visit day waiting for HR or the manager. monthCount = late marks this employee has this month. */
export default function LateCard({ row, employee, monthCount, allowed, busy, onDecide, compact = false, modes = [] }) {
  const mode = row.work_mode_id ? modes.find((m) => m.id === row.work_mode_id) : null;
  const over = monthCount > allowed;
  // onDecide(row, 'present' | 'half_day' | 'absent')
  const actions = <DecisionButtons busy={busy} onDecide={(status) => onDecide(row, status)} className={compact ? '' : 'mt-4'} />;
  return (
    <article className={compact ? 'py-3' : 'card p-5'}>
      <div className="flex items-start gap-3">
        <Avatar name={employee?.full_name} size={compact ? 36 : 42} />
        <div className="flex-1 min-w-0">
          <div className="font-semibold truncate">{employee?.full_name}</div>
          <div className="text-[13px] text-muted num">{dayName(row.work_date)}, {fmtDate(row.work_date, { noYear: true })} · in at {fmtTime(row.in_time)}{row.late_minutes > 0 ? ` · ${row.late_minutes} min late` : ''}{mode ? ` · ${mode.name}` : ''}</div>
        </div>
        {row.late_minutes > 0 && <span className={`pill num ${over ? 'bg-absent/10 text-absent' : 'bg-half/15 text-[#9A6A00] dark:text-half'}`}>{monthCount} late this month</span>}
      </div>
      {row.late_reason && <p className="mt-2.5 text-[15px]">Late: “{row.late_reason}”</p>}
      {row.work_note && <p className="mt-1.5 text-[15px]">{mode?.name || 'Note'}: “{row.work_note}”</p>}
      <div className={compact ? 'mt-3' : ''}>{actions}</div>
    </article>
  );
}

/** Late marks per employee for the month of `date`. */
export function lateCounts(attendance, date) {
  const m = date.slice(0, 7), out = new Map();
  for (const a of attendance) if (Number(a.late_minutes) > 0 && a.work_date.slice(0, 7) === m) out.set(a.employee_id, (out.get(a.employee_id) || 0) + 1);
  return out;
}
