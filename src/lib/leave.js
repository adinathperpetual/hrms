// Paid-leave accrual, working-day counting and the month-by-month ledger.
// Mirrors leave_balance() / working_days() in supabase/schema.sql — keep them in step.
import { eachDay, parseISO, monthOf, addMonths, todayIST, monthStart, monthEnd } from './dates.js';
import { isWeekOff, dayWeight } from './attendance.js';

const r2 = (n) => Math.round(n * 100) / 100;

const holSet = (holidays) => (holidays instanceof Set || holidays instanceof Map ? holidays : new Set(holidays.map((h) => h.date ?? h)));

/** Working days between two dates (inclusive): week offs and holidays 0, short Saturdays 0.5. */
export function workingDays(from, to, settings, holidays) {
  const hol = holSet(holidays);
  return eachDay(from, to).reduce((a, d) => a + dayWeight(d, settings, hol), 0);
}

/** Days of an approved request actually used: full-day leave on a day the employee punched in is not used. */
export function usedDays(l, settings, holidays, attendance) {
  if (l.half_day || !attendance) return Number(l.days ?? requestDays(l, settings, holidays));
  const hol = holSet(holidays);
  const worked = new Set(attendance.filter((a) => a.employee_id === l.employee_id && a.in_time).map((a) => a.work_date));
  return eachDay(l.from_date, l.to_date).reduce((a, d) => a + (worked.has(d) ? 0 : dayWeight(d, settings, hol)), 0);
}

/** Days a request uses: 0.5 for a half day, else working days in the range. */
export function requestDays(req, settings, holidays) {
  if (req.half_day) return Math.min(0.5, workingDays(req.from_date, req.from_date, settings, holidays));
  return workingDays(req.from_date, req.to_date, settings, holidays);
}

/**
 * First month that earns leave, or null if none yet.
 * Accrual starts from the later of joining date and go-live date. If the person joined
 * after go-live, the joining month counts only when they joined on or before the 15th.
 * When they joined before go-live, the go-live month always counts.
 */
export function accrualStartMonth(employee, settings) {
  const join = employee.joining_date;
  const goLive = settings.go_live_date;
  if (!join && !goLive) return null;
  if (!goLive || (join && join >= goLive)) {
    const { d } = parseISO(join);
    return d <= 15 ? monthOf(join) : addMonths(monthOf(join), 1);
  }
  return monthOf(goLive);
}

/** Number of months credited up to and including `asOfMonth` (leave is credited on the 1st). */
export function monthsAccrued(employee, settings, asOfMonth) {
  const start = accrualStartMonth(employee, settings);
  if (!start || start > asOfMonth) return 0;
  const [sy, sm] = start.split('-').map(Number);
  const [ay, am] = asOfMonth.split('-').map(Number);
  return (ay * 12 + am) - (sy * 12 + sm) + 1;
}

/**
 * Leave summary for one employee.
 * earned    = opening balance + months accrued × leave per month
 * taken     = approved paid-leave days
 * pending   = paid-leave days awaiting approval (held against the balance)
 * available = earned − taken − pending
 */
export function leaveSummary({ employee, leaves, settings, holidays, attendance, today = todayIST() }) {
  const mine = leaves.filter((l) => l.employee_id === employee.id);
  const days = (l) => Number(l.days ?? requestDays(l, settings, holidays));
  const sum = (f) => r2(mine.filter(f).reduce((a, l) => a + days(l), 0));
  const accrued = monthsAccrued(employee, settings, monthOf(today)) * Number(settings.leave_per_month);
  const earned = r2(Number(employee.opening_leave || 0) + accrued);
  const used = (f) => r2(mine.filter(f).reduce((a, l) => a + usedDays(l, settings, holidays, attendance), 0));
  const taken = used((l) => l.paid && l.status === 'approved');
  const pending = sum((l) => l.paid && l.status === 'pending');
  const unpaidTaken = used((l) => !l.paid && l.status === 'approved');
  return { earned, taken, pending, available: r2(earned - taken - pending), unpaidTaken };
}

/**
 * Month-by-month ledger (opening, added, used, closing) from the accrual start to today.
 * "Used" is approved paid leave, split across months by the working days that fall in each.
 */
export function leaveLedger({ employee, leaves, settings, holidays, attendance, today = todayIST() }) {
  const start = accrualStartMonth(employee, settings);
  const end = monthOf(today);
  const hol = new Set(holidays.map((h) => h.date ?? h));
  const used = new Map();
  for (const l of leaves) {
    if (l.employee_id !== employee.id || !l.paid || l.status !== 'approved') continue;
    if (l.half_day) { used.set(monthOf(l.from_date), (used.get(monthOf(l.from_date)) || 0) + 0.5); continue; }
    const worked = new Set((attendance || []).filter((a) => a.employee_id === l.employee_id && a.in_time).map((a) => a.work_date));
    for (const d of eachDay(l.from_date, l.to_date)) {
      const w = worked.has(d) ? 0 : dayWeight(d, settings, hol);
      if (w) used.set(monthOf(d), (used.get(monthOf(d)) || 0) + w);
    }
  }
  const rows = [];
  if (!start) return rows;
  let bal = Number(employee.opening_leave || 0);
  // Leave used before accrual starts (rare) is charged to the first month.
  let carry = 0;
  for (const [m, v] of used) if (m < start) carry += v;
  for (let m = start; m <= end; m = addMonths(m, 1)) {
    const added = Number(settings.leave_per_month);
    const u = r2((used.get(m) || 0) + carry);
    carry = 0;
    const row = { month: m, opening: r2(bal), added, used: u, closing: r2(bal + added - u) };
    bal = row.closing;
    rows.push(row);
  }
  return rows.reverse();
}

/**
 * Validates a new request the same way apply_leave() does on the server.
 * Paid leave beyond the available balance is split off as unpaid leave.
 * Returns { ok: true, days, paidDays, unpaidDays, paidTo } or { ok: false, error }.
 */
export function validateLeaveRequest({ req, employee, leaves, settings, holidays, attendance, today = todayIST() }) {
  if (!req.from_date || !req.to_date) return { ok: false, error: 'Pick a start and end date.' };
  if (req.to_date < req.from_date) return { ok: false, error: 'The end date is before the start date.' };
  if (req.half_day && req.from_date !== req.to_date) return { ok: false, error: 'A half day must start and end on the same date.' };
  const days = requestDays(req, settings, holidays);
  if (days === 0) return { ok: false, error: 'Those dates are all holidays or week offs — no leave is needed.' };
  const clash = leaves.find((l) => l.employee_id === employee.id && ['pending', 'approved'].includes(l.status) && l.from_date <= req.to_date && req.from_date <= l.to_date);
  if (clash) return { ok: false, error: `You already have a ${clash.status} request for ${clash.from_date === clash.to_date ? clash.from_date : clash.from_date + ' to ' + clash.to_date}. Cancel it first or pick other dates.` };
  if (!req.paid) return { ok: true, days, paidDays: 0, unpaidDays: days, paidTo: null };
  const available = Math.max(0, leaveSummary({ employee, leaves, settings, holidays, attendance, today }).available);
  if (req.half_day) return available >= days ? { ok: true, days, paidDays: days, unpaidDays: 0, paidTo: req.from_date } : { ok: true, days, paidDays: 0, unpaidDays: days, paidTo: null };
  const hol = holSet(holidays);
  let cum = 0, paidTo = null;
  for (const d of eachDay(req.from_date, req.to_date)) {
    const w = dayWeight(d, settings, hol);
    if (cum + w > available) break;
    cum += w; paidTo = d;
  }
  return { ok: true, days, paidDays: cum, unpaidDays: r2(days - cum), paidTo: cum ? paidTo : null };
}

export { monthStart, monthEnd };
