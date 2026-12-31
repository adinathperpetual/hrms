// Daily attendance status engine. Shared by the app (calendar, reports, payroll screen)
// and by scripts/payslips.mjs, so the same rules decide what an employee is paid for.
import { eachDay, dow, hoursBetween, todayIST, monthStart, monthEnd, parseMonth, daysInMonth, dateOfTs, parseISO } from './dates.js';

export const STATUS = {
  present: { label: 'Present', short: 'P', color: '#1F9D6B' },
  half_day: { label: 'Half day', short: 'HD', color: '#E0A526' },
  paid_leave: { label: 'Paid leave', short: 'PL', color: '#6D5EF0' },
  half_paid_leave: { label: 'Half-day paid leave', short: '½PL', color: '#6D5EF0' },
  unpaid_leave: { label: 'Unpaid leave', short: 'UL', color: '#B4532A' },
  half_unpaid_leave: { label: 'Half-day unpaid leave', short: '½UL', color: '#B4532A' },
  split_leave: { label: 'Leave: half paid + half unpaid', short: '½PL+½UL', color: '#8A4FB0' },
  absent: { label: 'Absent', short: 'A', color: '#E1574C' },
  holiday: { label: 'Holiday', short: 'H', color: '#4FB3D9' },
  week_off: { label: 'Week off', short: 'WO', color: '#8B93A1' },
  // Punched in but never punched out. Not paid until HR approves the employee's punch-out request.
  incomplete: { label: 'Incomplete (no punch-out)', short: 'IN', color: '#C2410C' },
  late_pending: { label: 'Waiting for HR', short: 'L?', color: '#C2410C' },
  in_progress: { label: 'Working', short: '•', color: '#1D4ED8' },
  not_joined: { label: 'Before joining', short: '–', color: '#B8BEC9' },
  upcoming: { label: '', short: '', color: 'transparent' },
  pending_today: { label: 'Not punched in yet', short: '', color: '#B8BEC9' },
};

/** Statuses HR may set by hand when correcting a day. */
export const CORRECTABLE = ['present', 'half_day', 'paid_leave', 'half_paid_leave', 'unpaid_leave', 'half_unpaid_leave', 'split_leave', 'absent', 'holiday', 'week_off'];

/** Loss-of-pay weight per status. */
// "incomplete" (missed punch-out) costs a full day until it is regularised.
export const LOP = { absent: 1, half_day: 0.5, unpaid_leave: 1, half_unpaid_leave: 0.5, split_leave: 0.5, not_joined: 1, incomplete: 1 };

export const DEFAULT_SETTINGS = {
  // Neutral defaults only. Each company's real name and logo come from its own settings row.
  app_name: 'HRMS',
  logo_data: '',
  company_name: '',
  company_address: '',
  hr_email: '',
  leave_per_month: 1,
  go_live_date: '2026-04-01',
  half_day_hours: 4.5,
  full_day_hours: 9,
  week_offs: [0],
  office_start: '10:00',
  office_end: '19:00',
  late_buffer_minutes: 60,
  late_marks_allowed: 3,
  grace_minutes: 15,
  short_saturdays: [1, 3],
  short_day_end: '14:00',
  legal_name: '', tagline: '', cin: '', gstin: '', phone: '', company_email: '', website: '',
  letterhead_fields: ['name', 'tagline', 'cin', 'gstin', 'phone', 'email', 'website', 'address'],
  payslip_fields: ['name', 'cin', 'gstin'],
  onboarding_subject: 'Welcome aboard',
  // Saturday rule: null = the older setup above (short_saturdays / week_offs);
  // or 'full_working' | 'half_day_working' | 'off' | 'alternate_2_4_off'.
  saturday_rule: null,
  saturday_half_day_hours: 2,
  saturday_full_day_hours: 4,
  allowed_office_ips: [],
  max_travel_kmph: 200,
  onboarding_body: '',
};

/** "10:00:00" → 600 (minutes after midnight). */
export const toMinutes = (t) => { const [h, m] = String(t || '10:00').split(':').map(Number); return h * 60 + (m || 0); };
/**
 * What a Saturday is under the company's Saturday rule: 'full', 'half' or 'off'.
 * null when it isn't a Saturday or no rule is set (then the older settings apply).
 * Mirrors saturday_kind() in SQL.
 */
export function saturdayKind(iso, settings) {
  if (!iso || dow(iso) !== 6) return null;
  switch (settings.saturday_rule) {
    case 'full_working': return 'full';
    case 'half_day_working': return 'half';
    case 'off': return 'off';
    case 'alternate_2_4_off': return [2, 4].includes(Math.ceil(parseISO(iso).d / 7)) ? 'off' : 'full';
    default: return null;
  }
}
/** Short (half) Saturday. Without a Saturday rule: 1st and 3rd Saturdays (by default), 10 am – 2 pm. */
export function isShortSaturday(iso, settings) {
  const kind = saturdayKind(iso, settings);
  if (kind) return kind === 'half';
  return dow(iso) === 6 && (settings.short_saturdays ?? [1, 3]).includes(Math.ceil(parseISO(iso).d / 7));
}
/** Office start and end (minutes after midnight) for a date. */
export function officeDay(iso, settings) {
  const start = toMinutes(settings.office_start || '10:00');
  const end = toMinutes(iso && isShortSaturday(iso, settings) ? (settings.short_day_end || '14:00') : (settings.office_end || '19:00'));
  return { start, end, hours: Math.max(0, (end - start) / 60) };
}
export const officeHours = (settings, iso) => officeDay(iso, settings).hours;

/**
 * Hours needed on a date for a half day and a full day.
 * Normally settings.half_day_hours (4.5) and settings.full_day_hours (9).
 * On a short Saturday both shrink in the same proportion as the office day
 * (e.g. 10 am – 2 pm is 4 of the usual 9 hours, so 2 h for a half day, 4 h for a full day).
 */
export function dayThresholds(iso, settings) {
  // With a Saturday rule, Saturdays use their own hours (set in Settings).
  if (dow(iso || '2000-01-03') === 6 && settings.saturday_rule) {
    return { half: Number(settings.saturday_half_day_hours ?? 2), full: Number(settings.saturday_full_day_hours ?? 4) };
  }
  const half = Number(settings.half_day_hours ?? 4.5);
  const full = Number(settings.full_day_hours ?? 9);
  if (!iso || !isShortSaturday(iso, settings)) return { half, full };
  const normal = officeDay(null, settings).hours;
  const ratio = normal > 0 ? officeDay(iso, settings).hours / normal : 0.5;
  const round = (h) => Math.round(h * 100) / 100;
  return { half: round(half * ratio), full: round(full * ratio) };
}

/**
 * The 3-tier rule for a day with both punches:
 *   fewer hours than the half-day mark → absent
 *   at least the half-day mark but under a full day → half day
 *   at least a full day → present
 */
export function statusForHours(hours, iso, settings) {
  const { half, full } = dayThresholds(iso, settings);
  if (hours >= full) return 'present';
  if (hours >= half) return 'half_day';
  return 'absent';
}

/**
 * Attendance is tracked from the later of the go-live date and the day the employee was added.
 * Working days before that count as present for normal office hours (10 am – 7 pm by default)
 * unless HR records leave or corrects the day.
 */
export function trackingFrom(employee, settings) {
  const added = employee.created_at ? dateOfTs(employee.created_at) : null;
  const goLive = settings.go_live_date || null;
  return [added, goLive].filter(Boolean).sort().at(-1) || null;
}

export function isWeekOff(iso, settings) {
  const kind = saturdayKind(iso, settings);
  if (kind) return kind === 'off';
  return (settings.week_offs ?? [0]).includes(dow(iso));
}

/** 0 = week off or holiday, 0.5 = short Saturday, 1 = full working day. Mirrors day_weight() in SQL. */
export function dayWeight(iso, settings, holidays) {
  const has = holidays?.has ? holidays.has(iso) : (holidays || []).some((h) => (h.date ?? h) === iso);
  if (isWeekOff(iso, settings) || has) return 0;
  return isShortSaturday(iso, settings) ? 0.5 : 1;
}

/**
 * Leave covering a date → { paid, half }.
 * Only approved requests count; working-day filtering is done by the caller.
 */
export function leaveOn(iso, leaves) {
  for (const l of leaves) {
    if (l.status === 'approved' && l.from_date <= iso && iso <= l.to_date) return l;
  }
  return null;
}

/**
 * Compute one day.
 * @param {object} p
 * @param {string} p.date ISO date
 * @param {object} p.employee { joining_date }
 * @param {object|null} p.row attendance row { in_time, out_time, override_status, ... }
 * @param {Set<string>|Map<string,string>} p.holidays dates (Map → name)
 * @param {Array} p.leaves leave requests of this employee
 * @param {object} p.settings
 * @param {string} p.today ISO date in IST
 */
export function dayStatus({ date, employee, row, holidays, leaves, settings, today }) {
  const hours = row?.in_time && row?.out_time ? hoursBetween(row.in_time, row.out_time) : null;
  const short = isShortSaturday(date, settings);
  const weight = short ? 0.5 : 1;
  const base = { date, row: row || null, hours, flagged: false, weight, short };
  // imported: set by an Excel import (no person recorded), so no 'edited' dot is shown for it.
  if (row?.override_status) return { ...base, status: row.override_status, corrected: true, imported: !row.override_by, reason: row.override_reason };
  if (employee.joining_date && date < employee.joining_date) return { ...base, status: date > today ? 'upcoming' : 'not_joined', weight: 1 };
  // Worked on a holiday or week off: the day stays paid as usual, and is flagged so HR or the
  // manager can decide Present / Half day / Absent. offDayStatus is what the hours alone would give.
  const offDay = row?.in_time ? { offDayWork: true, flagged: true, offDayStatus: hours == null ? 'incomplete' : statusForHours(hours, date, settings) } : {};
  if (holidays.has(date)) return { ...base, ...offDay, status: 'holiday', holiday: holidays.get?.(date), weight: 0 };
  if (isWeekOff(date, settings)) return { ...base, ...offDay, status: 'week_off', weight: 0 };
  const leave = leaveOn(date, leaves);
  // Full-day leave on a day the employee actually worked: the leave is not used.
  const workedOnLeave = leave && !leave.half_day && row?.in_time;
  if (leave && !workedOnLeave) {
    const status = leave.paid ? (leave.half_day ? 'half_paid_leave' : 'paid_leave') : (leave.half_day ? 'half_unpaid_leave' : 'unpaid_leave');
    return { ...base, status, leave };
  }
  const extra = workedOnLeave ? { workedOnLeave: true, leave } : {};
  if (row?.late_status === 'rejected') return { ...base, ...extra, status: 'absent', late: true, reason: 'Late arrival not approved by HR' };
  if (row?.mode_status === 'rejected') return { ...base, ...extra, status: 'absent', reason: 'Not approved by HR' };
  if (row?.in_time) {
    const late = Number(row.late_minutes) > 0;
    const info = { ...extra, late, mode: row.work_mode_id || null };
    if (row.late_status === 'pending' || row.mode_status === 'pending') return { ...base, ...info, status: 'late_pending', flagged: true };
    // An office punch from outside the office network waits for HR (the hours still count meanwhile).
    if (row.ip_mismatch) info.ipFlag = true;
    if (!row.out_time) {
      if (date === today) return { ...base, ...info, status: 'in_progress' };
      // Missed punch-out: not paid until the employee's punch-out request is approved.
      return { ...base, ...info, status: 'incomplete', flagged: true };
    }
    // Both punches: Absent / Half day / Present by hours worked (see statusForHours).
    return { ...base, ...info, status: statusForHours(hours, date, settings), flagged: !!info.ipFlag };
  }
  const from = trackingFrom(employee, settings);
  if (from && date < from) return { ...base, status: 'present', assumed: true, hours: officeHours(settings, date) };
  if (date > today) return { ...base, status: 'upcoming' };
  if (date === today) return { ...base, status: 'pending_today' };
  return { ...base, status: 'absent' };
}

export function holidayMap(holidays) { return new Map(holidays.map((h) => [h.date, h.name])); }

/** All days of a month for one employee. */
export function monthDays({ ym, employee, attendance, holidays, leaves, settings, today = todayIST() }) {
  const byDate = new Map(attendance.filter((a) => a.employee_id === employee.id).map((a) => [a.work_date, a]));
  const hol = holidays instanceof Map ? holidays : holidayMap(holidays);
  const myLeaves = leaves.filter((l) => l.employee_id === employee.id);
  return eachDay(monthStart(ym), monthEnd(ym)).map((date) =>
    dayStatus({ date, employee, row: byDate.get(date), holidays: hol, leaves: myLeaves, settings, today }));
}

/** Counts used by the dashboard, Excel summary and payslip. */
export function summarize(days, ym) {
  const { y, m } = parseMonth(ym);
  const s = { worked_on_leave: 0, late_marks: 0, late_pending: 0, present: 0, half_day: 0, paid_leave: 0, unpaid_leave: 0, absent: 0, holiday: 0, week_off: 0, incomplete: 0, not_joined: 0, hours: 0, lop_days: 0, days_in_month: daysInMonth(y, m) };
  for (const d of days) {
    switch (d.status) {
      case 'present': s.present++; break;
      case 'incomplete': s.incomplete++; break;          // unpaid until regularised (see LOP)
      case 'in_progress': s.present++; break;
      case 'late_pending': s.present++; s.late_pending++; break;
      case 'half_day': s.half_day++; break;
      case 'paid_leave': s.paid_leave += d.weight ?? 1; break;
      case 'half_paid_leave': s.paid_leave += 0.5; s.present += 0.5; break;
      case 'unpaid_leave': s.unpaid_leave += d.weight ?? 1; break;
      case 'half_unpaid_leave': s.unpaid_leave += 0.5; s.present += 0.5; break;
      case 'split_leave': s.paid_leave += 0.5; s.unpaid_leave += 0.5; break;   // a full day off: half paid, half unpaid
      case 'absent': s.absent++; break;
      case 'holiday': s.holiday++; break;
      case 'week_off': s.week_off++; break;
      case 'not_joined': s.not_joined++; break;
      default: break;
    }
    if (d.late) s.late_marks++;
    if (d.workedOnLeave) s.worked_on_leave++;
    s.lop_days += (LOP[d.status] ?? 0) * (d.status === 'not_joined' ? 1 : (d.weight ?? 1));
    if (d.hours) s.hours += d.hours;
  }
  s.paid_days = s.days_in_month - s.lop_days;
  s.hours = Math.round(s.hours * 100) / 100;
  return s;
}

/** Attendance % = days attended ÷ working days elapsed (holidays, week offs, future excluded). */
export function attendancePercent(days) {
  let worked = 0, total = 0;
  for (const d of days) {
    if (['holiday', 'week_off', 'upcoming', 'pending_today', 'not_joined', 'in_progress'].includes(d.status)) continue;
    total++;
    if (['present', 'paid_leave', 'late_pending'].includes(d.status)) worked += 1;
    else if (d.status === 'half_day' || d.status === 'half_paid_leave' || d.status === 'half_unpaid_leave') worked += 0.5;
  }
  return total ? Math.round((worked / total) * 100) : null;
}
