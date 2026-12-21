// Worked examples for the pay and leave rules, run with: npm run test:calc
// Uses the same src/lib modules as the app and the monthly payslip job.
import assert from 'node:assert/strict';
import { buildPayslip, computePay } from '../src/lib/payroll.js';
import { monthDays, summarize, DEFAULT_SETTINGS, dayThresholds, statusForHours, dayWeight, isWeekOff, saturdayKind } from '../src/lib/attendance.js';
import { leaveSummary, leaveLedger, validateLeaveRequest, workingDays, accrualStartMonth } from '../src/lib/leave.js';
import { amountInWords, numberToWordsIndian } from '../src/lib/money.js';
import { eachDay, dow } from '../src/lib/dates.js';
import { nearestOffice, gpsReadingProblem, travel, isImpossibleTravel } from '../src/lib/geo.js';
import { lateCheck } from '../src/lib/late.js';
import { isPAN, isAadhaar, isMobile, maskAadhaar, isIpRange, ipInRanges, maskPan, isMaskedPan, validateEmployee } from '../src/lib/validate.js';
import { canSeeFullPan } from '../src/lib/roles.js';
import { signOffText } from '../src/lib/signOff.js';
import { companyHead } from '../src/lib/pdfCommon.js';

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('  ✓ ' + name); };
const settings = { ...DEFAULT_SETTINGS, go_live_date: '2026-04-01', week_offs: [0], half_day_hours: 4.5, leave_per_month: 1.5, short_saturdays: [1, 3] };
const ts = (date, hhmm) => new Date(`${date}T${hhmm}:00+05:30`).toISOString();

/** Full attendance for every working day of a month, with per-date overrides. */
function fixture(empId, ym, special = {}) {
  const days = eachDay(`${ym}-01`, `${ym}-30`).filter((d) => dow(d) !== 0);
  const rows = [];
  for (const d of days) {
    const s = special[d];
    if (s === 'absent' || s === 'leave') continue;
    if (s === 'half') rows.push({ employee_id: empId, work_date: d, in_time: ts(d, '10:00'), out_time: ts(d, '15:00') });   // 5 h = half day
    else if (s === 'nopunchout') rows.push({ employee_id: empId, work_date: d, in_time: ts(d, '10:00'), out_time: null });
    else rows.push({ employee_id: empId, work_date: d, in_time: ts(d, '10:00'), out_time: ts(d, '19:00') });
  }
  return rows;
}

console.log('\nPay — worked examples (November 2026: 30 days, Sundays off)');

ok('Example 1: ₹60,000, 2 absent + 1 half day + 1 unpaid leave + 1 missed punch-out (incomplete, unpaid)', () => {
  const emp = { id: 'e1', emp_code: 'E002', full_name: 'Arjun Mehta', joining_date: '2025-01-01', monthly_salary: 60000, aadhaar: '123412349876' };
  const attendance = fixture('e1', '2026-11', { '2026-11-03': 'absent', '2026-11-04': 'absent', '2026-11-10': 'half', '2026-11-17': 'leave', '2026-11-20': 'nopunchout' });
  const leaves = [{ employee_id: 'e1', from_date: '2026-11-17', to_date: '2026-11-17', paid: false, half_day: false, status: 'approved', days: 1 }];
  const slip = buildPayslip({ employee: emp, ym: '2026-11', attendance, leaves, holidays: [], settings, adjustment: { bonus: 5000, incentive: 2000, other_deduction: 1500 }, today: '2026-12-05' });
  // LOP = 1 + 1 + 0.5 + 1 + 1 (incomplete) = 4.5 → paid days 25.5 → 60,000 × 25.5 ÷ 30 = 51,000
  assert.equal(slip.lop_days, 4.5);
  assert.equal(slip.paid_days, 25.5);
  assert.equal(slip.summary.incomplete, 1);             // missed punch-out: not paid until regularised
  assert.equal(slip.earnings[0].amount - slip.deductions[0].amount, 51000);
  assert.equal(slip.net_pay, 51000 + 5000 + 2000 - 1500); // 56,500
  assert.equal(slip.employee.aadhaar_last4, '9876');
  assert.equal(amountInWords(slip.net_pay), 'Rupees Fifty Six Thousand Five Hundred Only');
});

ok('Example 1c: once HR approves the punch-out (7 pm), the same day is paid in full', () => {
  const emp = { id: 'e1', joining_date: '2025-01-01', monthly_salary: 60000 };
  const attendance = fixture('e1', '2026-11', { '2026-11-20': 'nopunchout' });
  const before = buildPayslip({ employee: emp, ym: '2026-11', attendance, leaves: [], holidays: [], settings, today: '2026-12-05' });
  const fixed = attendance.map((r) => r.work_date === '2026-11-20' ? { ...r, out_time: ts('2026-11-20', '19:00'), regularised: true } : r);
  const after = buildPayslip({ employee: emp, ym: '2026-11', attendance: fixed, leaves: [], holidays: [], settings, today: '2026-12-05' });
  assert.equal(before.lop_days, 1);
  assert.equal(after.lop_days, 0);
  assert.equal(after.summary.incomplete, 0);
  assert.equal(after.net_pay, 60000);
});

ok('Example 1b: travel expense ₹2,400 is added in full, even with loss-of-pay days', () => {
  const emp = { id: 'e1', emp_code: 'E002', full_name: 'Arjun Mehta', joining_date: '2025-01-01', monthly_salary: 60000 };
  const attendance = fixture('e1', '2026-11', { '2026-11-03': 'absent' });
  const slip = buildPayslip({ employee: emp, ym: '2026-11', attendance, leaves: [], holidays: [], settings, adjustment: { bonus: 0, incentive: 0, travel_expense: 2400, other_deduction: 0 }, today: '2026-12-05' });
  // LOP 1 day → 60,000 × 29 ÷ 30 = 58,000; plus travel 2,400 = 60,400
  assert.equal(slip.earnings[3].label, 'Travel expense');
  assert.equal(slip.earnings[3].amount, 2400);
  assert.equal(slip.net_pay, 60400);
  assert.equal(slip.total_earnings, 62400);
});

ok('Example 2: joined 18 Nov on ₹45,000 — 17 days before joining are loss of pay', () => {
  const emp = { id: 'e2', emp_code: 'E009', full_name: 'New Joiner', joining_date: '2026-11-18', monthly_salary: 45000 };
  const attendance = fixture('e2', '2026-11').filter((r) => r.work_date >= '2026-11-18');
  const slip = buildPayslip({ employee: emp, ym: '2026-11', attendance, leaves: [], holidays: [], settings, today: '2026-12-05' });
  assert.equal(slip.lop_days, 17);
  assert.equal(slip.paid_days, 13);
  assert.equal(slip.net_pay, 19500);                     // 45,000 × 13 ÷ 30
});

ok('Example 3: holiday + paid leave + half-day paid leave cost nothing', () => {
  const emp = { id: 'e3', emp_code: 'E003', full_name: 'Bina', joining_date: '2024-01-01', monthly_salary: 31000 };
  const attendance = fixture('e3', '2026-11', { '2026-11-09': 'leave', '2026-11-12': 'absent', '2026-11-24': 'half' });
  const leaves = [
    { employee_id: 'e3', from_date: '2026-11-09', to_date: '2026-11-09', paid: true, half_day: false, status: 'approved', days: 1 },
    { employee_id: 'e3', from_date: '2026-11-24', to_date: '2026-11-24', paid: true, half_day: true, status: 'approved', days: 0.5 },
  ];
  const holidays = [{ date: '2026-11-12', name: 'Diwali' }];
  const slip = buildPayslip({ employee: emp, ym: '2026-11', attendance, leaves, holidays, settings, today: '2026-12-05' });
  assert.equal(slip.lop_days, 0);
  assert.equal(slip.net_pay, 31000);
  assert.equal(slip.summary.holiday, 1);
  assert.equal(slip.summary.paid_leave, 1.5);
});

ok('Example 4: 3 tiers by hours — under 4.5 h absent, 4.5 h to under 9 h half day, 9 h or more present', () => {
  const emp = { id: 'e4', joining_date: '2024-01-01' };
  const row = (d, i, o) => ({ employee_id: 'e4', work_date: d, in_time: ts(d, i), out_time: ts(d, o) });
  const att = [
    row('2026-11-02', '10:15', '18:45'),   // 8.5 h
    row('2026-11-03', '10:00', '19:00'),   // 9 h exactly
    row('2026-11-04', '10:00', '14:00'),   // 4 h
    row('2026-11-05', '10:00', '14:30'),   // 4.5 h exactly
    row('2026-11-06', '11:30', '20:45'),   // 9.25 h, came late but stayed late
    row('2026-11-07', '10:05', '14:00'),   // 1st Saturday (short day): 3.9 h
    row('2026-11-14', '10:00', '14:00'),   // 2nd Saturday (normal day): 4 h
    row('2026-11-21', '10:00', '14:00'),   // 3rd Saturday (short day): 4 h
  ];
  const days = monthDays({ ym: '2026-11', employee: emp, attendance: att, holidays: [], leaves: [], settings, today: '2026-12-01' });
  assert.equal(days[1].status, 'half_day');   // 8.5 h is under a full day
  assert.equal(days[2].status, 'present');    // 9 h
  assert.equal(days[3].status, 'absent');     // 4 h is under the half-day mark
  assert.equal(days[4].status, 'half_day');   // 4.5 h is exactly the half-day mark
  assert.equal(days[5].status, 'present');    // hours count, not the clock
  assert.equal(days[6].status, 'half_day');   // short Saturday: half-day mark 2 h, full day 4 h
  assert.equal(days[13].status, 'absent');    // 2nd Saturday uses the normal marks
  assert.equal(days[20].status, 'present');   // short Saturday, 4 h = full day
  assert.equal(days[0].status, 'week_off');
  assert.equal(days[8].status, 'absent');     // no punch at all
});

ok('Example 4a: day marks follow Settings and shrink on short Saturdays', () => {
  assert.deepEqual(dayThresholds('2026-11-02', settings), { half: 4.5, full: 9 });
  assert.deepEqual(dayThresholds('2026-11-07', settings), { half: 2, full: 4 });   // 10–2 is 4 of 9 office hours
  const s8 = { ...settings, half_day_hours: 4, full_day_hours: 8 };
  assert.equal(statusForHours(3.99, '2026-11-02', s8), 'absent');
  assert.equal(statusForHours(4, '2026-11-02', s8), 'half_day');
  assert.equal(statusForHours(7.99, '2026-11-02', s8), 'half_day');
  assert.equal(statusForHours(8, '2026-11-02', s8), 'present');
});

ok('Example 4c: missed punch-out shows as Incomplete (flagged), today it is still "working"', () => {
  const emp = { id: 'e8', joining_date: '2024-01-01' };
  const att = [{ employee_id: 'e8', work_date: '2026-11-02', in_time: ts('2026-11-02', '10:00') },
    { employee_id: 'e8', work_date: '2026-11-03', in_time: ts('2026-11-03', '10:00') },
    { employee_id: 'e8', work_date: '2026-11-04', in_time: ts('2026-11-04', '10:00'), out_time: ts('2026-11-04', '19:00'), ip_mismatch: true }];
  const days = monthDays({ ym: '2026-11', employee: emp, attendance: att.slice(0, 2), holidays: [], leaves: [], settings, today: '2026-11-03' });
  assert.equal(days[1].status, 'incomplete');
  assert.equal(days[1].flagged, true);
  assert.equal(days[2].status, 'in_progress');
  const s = summarize(days, '2026-11');
  assert.equal(s.incomplete, 1);
  assert.equal(s.present, 1);                 // the working day today counts as present so far
  const flaggedIp = monthDays({ ym: '2026-11', employee: emp, attendance: att, holidays: [], leaves: [], settings, today: '2026-11-30' })[3];
  assert.equal(flaggedIp.status, 'present');  // hours still count while HR checks the office network
  assert.equal(flaggedIp.ipFlag, true);
  assert.equal(flaggedIp.flagged, true);
});

ok('Office punch on mobile data: flagged for HR; once HR decides, the flag goes and the decision counts', () => {
  const emp = { id: 'e9', joining_date: '2024-01-01' };
  const row = { employee_id: 'e9', work_date: '2026-11-04', in_time: ts('2026-11-04', '10:00'), out_time: ts('2026-11-04', '19:00'), ip_mismatch: true };
  const flagged = monthDays({ ym: '2026-11', employee: emp, attendance: [row], holidays: [], leaves: [], settings, today: '2026-11-30' })[3];
  assert.equal(flagged.ipFlag, true);
  const decided = monthDays({ ym: '2026-11', employee: emp, attendance: [{ ...row, override_status: 'half_day', override_reason: 'Punch outside the office network reviewed' }],
    holidays: [], leaves: [], settings, today: '2026-11-30' })[3];
  assert.equal(decided.status, 'half_day');
  assert.equal(decided.flagged, false);
});

ok('3-option decision: HR / manager choice overrides hours, WFH and late marks (Present / Half day / Absent)', () => {
  const emp = { id: 'e10', joining_date: '2024-01-01', monthly_salary: 30000 };
  const base = { employee_id: 'e10', in_time: ts('2026-11-02', '10:00'), out_time: ts('2026-11-02', '19:00') };
  const att = [
    { ...base, work_date: '2026-11-02', work_mode: 'wfh', mode_status: 'pending' },                                  // waits
    { ...base, work_date: '2026-11-03', work_mode: 'wfh', mode_status: 'approved', override_status: 'half_day', override_reason: 'Work from home reviewed' },
    { ...base, work_date: '2026-11-04', late_minutes: 70, late_status: 'rejected', override_status: 'absent', override_reason: 'Late arrival reviewed' },
    { employee_id: 'e10', work_date: '2026-11-05', in_time: ts('2026-11-05', '10:00'), override_status: 'present', override_reason: 'Missed punch-out: forgot' }];
  const days = monthDays({ ym: '2026-11', employee: emp, attendance: att, holidays: [], leaves: [], settings, today: '2026-11-30' });
  assert.equal(days[1].status, 'late_pending');
  assert.equal(days[1].flagged, true);
  assert.deepEqual([days[2].status, days[3].status, days[4].status], ['half_day', 'absent', 'present']);
});

ok('Saturday rules: off, half day, all working and 2nd/4th off (Dec 2026: 5th, 12th, 19th, 26th)', () => {
  const s = (rule) => ({ ...settings, saturday_rule: rule, saturday_half_day_hours: 2, saturday_full_day_hours: 4 });
  assert.equal(saturdayKind('2026-12-12', settings), null);                 // no rule: older setup applies
  assert.equal(dayWeight('2026-12-05', s('off'), []), 0);
  assert.equal(isWeekOff('2026-12-05', s('off')), true);
  assert.equal(dayWeight('2026-12-05', s('half_day_working'), []), 0.5);
  assert.equal(dayWeight('2026-12-12', s('full_working'), []), 1);
  assert.deepEqual(['2026-12-05', '2026-12-12', '2026-12-19', '2026-12-26'].map((d) => dayWeight(d, s('alternate_2_4_off'), [])), [1, 0, 1, 0]);
  assert.equal(dayWeight('2026-12-13', s('full_working'), []), 0);          // Sunday stays off
  // Working Saturdays use the Saturday hours: under 2 h absent, 2–4 h half day, 4 h+ present.
  assert.deepEqual(dayThresholds('2026-12-05', s('full_working')), { half: 2, full: 4 });
  assert.equal(statusForHours(1.5, '2026-12-05', s('half_day_working')), 'absent');
  assert.equal(statusForHours(3, '2026-12-05', s('half_day_working')), 'half_day');
  assert.equal(statusForHours(4, '2026-12-05', s('half_day_working')), 'present');
  assert.deepEqual(dayThresholds('2026-12-07', s('full_working')), { half: 4.5, full: 9 });   // weekdays unchanged
});

ok('Work on a week off or holiday stays paid and is flagged for a Present / Half day / Absent decision', () => {
  const emp = { id: 'e11', joining_date: '2024-01-01' };
  const s2 = { ...settings, saturday_rule: 'off', saturday_half_day_hours: 2, saturday_full_day_hours: 4 };
  const att = [{ employee_id: 'e11', work_date: '2026-12-05', in_time: ts('2026-12-05', '10:00'), out_time: ts('2026-12-05', '13:00') },
    { employee_id: 'e11', work_date: '2026-12-06', in_time: ts('2026-12-06', '10:00'), out_time: ts('2026-12-06', '19:30') },
    { employee_id: 'e11', work_date: '2026-12-08', in_time: ts('2026-12-08', '10:00'), out_time: ts('2026-12-08', '12:00') }];
  const days = monthDays({ ym: '2026-12', employee: emp, attendance: att, holidays: [{ date: '2026-12-08', name: 'Test holiday' }], leaves: [], settings: s2, today: '2026-12-31' });
  assert.deepEqual([days[4].status, days[4].offDayWork, days[4].flagged, days[4].offDayStatus], ['week_off', true, true, 'half_day']);   // Sat, 3 h
  assert.deepEqual([days[5].status, days[5].offDayStatus], ['week_off', 'present']);                                                    // Sun, 9.5 h
  assert.deepEqual([days[7].status, days[7].offDayStatus], ['holiday', 'absent']);                                                       // holiday, 2 h
  const decided = monthDays({ ym: '2026-12', employee: emp, attendance: [{ ...att[0], override_status: 'present', override_reason: 'Day reviewed' }],
    holidays: [], leaves: [], settings: s2, today: '2026-12-31' })[4];
  assert.equal(decided.status, 'present');
});

ok('Example 4b: leave on the 1st/3rd Saturday counts half a day; full-day leave on a day worked is not used', () => {
  const emp = { id: 'e9', joining_date: '2024-01-01', monthly_salary: 30000 };
  const leaves = [{ employee_id: 'e9', from_date: '2026-11-21', to_date: '2026-11-21', paid: false, half_day: false, status: 'approved', days: 0.5 },
    { employee_id: 'e9', from_date: '2026-11-09', to_date: '2026-11-13', paid: true, half_day: false, status: 'approved', days: 5 }];
  const att = fixture('e9', '2026-11', { '2026-11-21': 'leave' }).filter((r) => !(r.work_date >= '2026-11-09' && r.work_date <= '2026-11-13' && r.work_date !== '2026-11-10'));
  const slip = buildPayslip({ employee: emp, ym: '2026-11', attendance: att, leaves, holidays: [], settings, today: '2026-12-01' });
  assert.equal(slip.lop_days, 0.5);                       // unpaid leave on a short Saturday
  assert.equal(slip.summary.worked_on_leave, 1);          // came in on 10 Nov during leave
  assert.equal(leaveSummary({ employee: { ...emp, opening_leave: 10 }, leaves, settings, holidays: [], attendance: att, today: '2026-11-30' }).taken, 4);
});

ok('Example 5: HR correction overrides the computed status', () => {
  const emp = { id: 'e5', joining_date: '2024-01-01' };
  const att = [{ employee_id: 'e5', work_date: '2026-11-02', override_status: 'present', override_reason: 'Client visit' }];
  const days = monthDays({ ym: '2026-11', employee: emp, attendance: att, holidays: [], leaves: [], settings, today: '2026-12-01' });
  assert.equal(days[1].status, 'present');
  assert.equal(days[1].corrected, true);
});

ok('computePay rounds to whole rupees and keeps the table balanced', () => {
  const p = computePay({ salary: 50000, daysInMonth: 31, lopDays: 1 });
  assert.equal(p.earned, 48387);                          // 50,000 × 30 ÷ 31 = 48,387.10
  assert.equal(p.totalEarnings - p.totalDeductions, p.net);
});

ok('Example 6: added to the system on 20 Nov — earlier working days count as present (10 am–7 pm)', () => {
  const emp = { id: 'e6', joining_date: '2024-01-01', created_at: '2026-11-20T06:00:00Z', monthly_salary: 30000 };
  const st = { ...settings, go_live_date: '2026-11-01' };
  const att = fixture('e6', '2026-11').filter((r) => r.work_date >= '2026-11-20');
  const days = monthDays({ ym: '2026-11', employee: emp, attendance: att, holidays: [], leaves: [], settings: st, today: '2026-12-01' });
  assert.equal(days[1].status, 'present'); assert.equal(days[1].assumed, true); assert.equal(days[1].hours, 9);
  const slip = buildPayslip({ employee: emp, ym: '2026-11', attendance: att, leaves: [], holidays: [], settings: st, today: '2026-12-01' });
  assert.equal(slip.lop_days, 0); assert.equal(slip.net_pay, 30000);
});

ok('Example 7: late arrivals — waiting for HR counts present; rejected counts absent', () => {
  const emp = { id: 'e7', joining_date: '2024-01-01', monthly_salary: 30000 };
  const att = fixture('e7', '2026-11').map((r) => (
    r.work_date === '2026-11-02' ? { ...r, late_minutes: 20 } :
    r.work_date === '2026-11-03' ? { ...r, late_minutes: 75, late_status: 'pending' } :
    r.work_date === '2026-11-04' ? { ...r, late_minutes: 15, late_status: 'rejected' } :
    r.work_date === '2026-11-05' ? { ...r, late_minutes: 30, late_status: 'approved' } : r));
  const days = monthDays({ ym: '2026-11', employee: emp, attendance: att, holidays: [], leaves: [], settings, today: '2026-12-01' });
  assert.equal(days[1].status, 'present'); assert.equal(days[2].status, 'late_pending'); assert.equal(days[3].status, 'absent'); assert.equal(days[4].status, 'present');
  const sum = summarize(days, '2026-11');
  assert.equal(sum.late_marks, 4); assert.equal(sum.late_pending, 1); assert.equal(sum.lop_days, 1);
  const slip = buildPayslip({ employee: emp, ym: '2026-11', attendance: att, leaves: [], holidays: [], settings, today: '2026-12-01' });
  assert.equal(slip.net_pay, 29000);                    // 30,000 × 29 ÷ 30
});

ok('Example 8: a half day costs half a day\'s salary', () => {
  const p = computePay({ salary: 30000, daysInMonth: 30, lopDays: 0.5 });
  assert.equal(p.lopAmount, 500); assert.equal(p.net, 29500);   // one day = 1,000; half day = 500
});

ok('late rule: 3 late marks a month within 1 hour are fine; the 4th, or over an hour, needs a reason', () => {
  const at = (hhmm) => ts('2026-11-10', hhmm);
  const prior = (n) => Array.from({ length: n }, (_, i) => ({ employee_id: 'e', work_date: `2026-11-0${i + 2}`, late_minutes: 10 }));
  assert.deepEqual(lateCheck({ inTime: at('09:58'), settings, attendance: [], employeeId: 'e', today: '2026-11-10' }), { late: 0, needsReason: false, prior: 0 });
  assert.equal(lateCheck({ inTime: at('10:40'), settings, attendance: prior(2), employeeId: 'e', today: '2026-11-10' }).needsReason, false);
  assert.equal(lateCheck({ inTime: at('10:40'), settings, attendance: prior(3), employeeId: 'e', today: '2026-11-10' }).needsReason, true);
  assert.equal(lateCheck({ inTime: at('11:05'), settings, attendance: [], employeeId: 'e', today: '2026-11-10' }).needsReason, true);
});

console.log('\nAmount in words (Indian system)');
ok('lakh and crore', () => {
  assert.equal(numberToWordsIndian(1234567), 'Twelve Lakh Thirty Four Thousand Five Hundred Sixty Seven');
  assert.equal(numberToWordsIndian(100000000), 'Ten Crore');
  assert.equal(numberToWordsIndian(250005), 'Two Lakh Fifty Thousand Five');
  assert.equal(amountInWords(1050.5), 'Rupees One Thousand Fifty and Fifty Paise Only');
});

console.log('\nLeave — same scenario as supabase/tests/10_tests.sql (today = 3 Dec 2026)');
const hol = [{ date: '2026-12-25', name: 'Christmas' }];
const HR = { id: 'h', joining_date: '2025-01-10', opening_leave: 2 };
const A = { id: 'a', joining_date: '2026-06-10', opening_leave: 0 };
const B = { id: 'b', joining_date: '2026-06-20', opening_leave: 0 };
const today = '2026-12-03';

ok('accrual start: later of joining and go-live; joining month counts only on/before the 15th', () => {
  assert.equal(accrualStartMonth(HR, settings), '2026-04');
  assert.equal(accrualStartMonth(A, settings), '2026-06');
  assert.equal(accrualStartMonth(B, settings), '2026-07');
  assert.equal(leaveSummary({ employee: HR, leaves: [], settings, holidays: hol, today }).earned, 15.5);
  assert.equal(leaveSummary({ employee: A, leaves: [], settings, holidays: hol, today }).earned, 10.5);
  assert.equal(leaveSummary({ employee: B, leaves: [], settings, holidays: hol, today }).earned, 9);
});

ok('working days skip Sundays and holidays', () => {
  assert.equal(workingDays('2026-12-01', '2026-12-31', settings, hol), 25);   // 1st and 3rd Saturdays count half
  assert.equal(workingDays('2026-12-21', '2026-12-27', settings, hol), 5);
});

ok('apply / overlap / balance checks match the server', () => {
  const leaves = [];
  const apply = (req) => {
    const r = validateLeaveRequest({ req, employee: A, leaves, settings, holidays: hol, today });
    if (r.ok) leaves.push({ ...req, id: leaves.length + 1, employee_id: 'a', status: 'pending', days: r.days });
    return r;
  };
  assert.equal(apply({ from_date: '2026-12-07', to_date: '2026-12-11', paid: true }).days, 5);
  assert.equal(apply({ from_date: '2026-12-21', to_date: '2026-12-27', paid: true }).days, 5);
  const split = validateLeaveRequest({ req: { from_date: '2026-12-14', to_date: '2026-12-18', paid: true }, employee: A, leaves, settings, holidays: hol, today });
  assert.deepEqual([split.paidDays, split.unpaidDays], [0, 5]);   // only 0.5 left: a full day can't be paid
  assert.equal(apply({ from_date: '2026-12-15', to_date: '2026-12-15', paid: true, half_day: true }).days, 0.5);
  assert.match(apply({ from_date: '2026-12-10', to_date: '2026-12-15', paid: false }).error, /already have a pending/);
  assert.match(apply({ from_date: '2026-12-13', to_date: '2026-12-13', paid: false }).error, /holidays or week offs/);
  assert.equal(apply({ from_date: '2026-12-16', to_date: '2026-12-17', paid: false }).days, 2);
  leaves[0].status = 'approved';   // HR approves the first
  leaves[1].status = 'cancelled';  // employee cancels the second
  const s = leaveSummary({ employee: A, leaves, settings, holidays: hol, today });
  assert.deepEqual(s, { earned: 10.5, taken: 5, pending: 0.5, available: 5, unpaidTaken: 0 });
  const ledger = leaveLedger({ employee: A, leaves, settings, holidays: hol, today });
  assert.equal(ledger.length, 7);                                    // Jun → Dec
  assert.deepEqual(ledger[0], { month: '2026-12', opening: 9, added: 1.5, used: 5, closing: 5.5 });
  assert.equal(ledger.at(-1).opening, 0);
});

console.log('\nLocation check');
ok('radius + GPS accuracy, tolerance capped at 100 m', () => {
  const offices = [{ id: 1, name: 'Head Office', lat: 19.076, lng: 72.8777, radius_m: 150 }, { id: 2, name: 'Pune', lat: 18.5204, lng: 73.8567, radius_m: 200 }];
  const near = nearestOffice(19.077, 72.8777, 20, offices);
  assert.equal(near.office.name, 'Head Office'); assert.equal(near.inside, true);
  assert.equal(nearestOffice(19.079, 72.8777, 500, offices).inside, false);   // 334 m > 150 + 100
  assert.equal(nearestOffice(19.07807, 72.8777, 90, offices).inside, true);  // 230 m ≤ 150 + 90
});

ok('GPS: no accuracy or 0 is refused; impossible travel between punches is caught', () => {
  assert.match(gpsReadingProblem({ lat: 19.07, lng: 72.87, accuracy: 0 }), /accurate/);
  assert.match(gpsReadingProblem({ lat: 19.07, lng: 72.87, accuracy: undefined }), /accurate/);
  assert.equal(gpsReadingProblem({ lat: 19.07, lng: 72.87, accuracy: 12 }), null);
  assert.equal(gpsReadingProblem({ lat: null, lng: null, accuracy: 0 }), null);   // work mode without location
  const mumbai = { lat: 19.076, lng: 72.8777, accuracy: 10, at: '2026-11-02T10:00:00+05:30' };
  const delhi5min = { lat: 28.6139, lng: 77.209, accuracy: 15, at: '2026-11-02T10:05:00+05:30' };
  const delhiNextDay = { ...delhi5min, at: '2026-11-03T10:00:00+05:30' };
  const wobble = { lat: 19.0768, lng: 72.8777, accuracy: 60, at: '2026-11-02T10:00:20+05:30' };   // 89 m in 20 s
  assert.ok(isImpossibleTravel(mumbai, delhi5min));             // ~1,150 km in 5 min
  assert.ok(!isImpossibleTravel(mumbai, delhiNextDay));         // a flight overnight is possible
  assert.ok(!isImpossibleTravel(mumbai, wobble));               // GPS wobble is not travel
  assert.ok(isImpossibleTravel(mumbai, { lat: 19.2, lng: 72.8777, accuracy: 10, at: '2026-11-02T10:01:00+05:30' })); // 13.8 km in 1 min
  assert.ok(!isImpossibleTravel(mumbai, { lat: 19.2, lng: 72.8777, accuracy: 10, at: '2026-11-02T10:01:00+05:30' }, 1200)); // a higher company limit
  assert.equal(Math.round(travel(mumbai, delhiNextDay).km), 1148);   // straight-line km, minus 25 m of accuracy
});

ok('Office network: IP ranges are written correctly and checked like the database does', () => {
  assert.ok(isIpRange('203.0.113.7')); assert.ok(isIpRange('203.0.113.0/24')); assert.ok(isIpRange('10.0.0.0/8'));
  assert.ok(!isIpRange('203.0.113.5/24'));      // bits after the mask: the database refuses this
  assert.ok(!isIpRange('300.1.1.1')); assert.ok(!isIpRange('10.0.0.0/33')); assert.ok(!isIpRange('office wifi'));
  assert.ok(ipInRanges('8.8.8.8', []));          // no list = every address is fine
  assert.ok(ipInRanges('10.4.5.6', ['10.0.0.0/8']));
  assert.ok(ipInRanges('203.0.113.7', ['203.0.113.7']));
  assert.ok(!ipInRanges('8.8.8.8', ['10.0.0.0/8', '192.168.1.0/24']));
  assert.ok(!ipInRanges(null, ['10.0.0.0/8']));
});

console.log('\nValidation');
ok('Aadhaar, PAN, mobile', () => {
  assert.ok(isAadhaar('1234 5678 9012')); assert.ok(!isAadhaar('12345678901'));
  assert.ok(isPAN('ABCDE1234F')); assert.ok(!isPAN('ABCD1234F5'));
  assert.ok(isMobile('9876543210')); assert.ok(!isMobile('+919876543210'));
  assert.equal(maskAadhaar('123456789012'), 'XXXX XXXX 9012');
});


console.log('\nSign-off on documents');
ok('Own words with {company}; an empty box prints nothing (no default words)', () => {
  assert.equal(signOffText({ sign_off_letter: 'Best regards,\nFor {company}' }, 'letter', 'Acme'), 'Best regards,\nFor Acme');
  assert.equal(signOffText({ sign_off_letter: '   ' }, 'letter', 'Acme'), '');
  assert.equal(signOffText({}, 'email', 'Acme'), '');
  assert.equal(signOffText({}, 'payslip', 'Acme'), '');
  assert.equal(signOffText({ sign_off_payslip: 'Signed digitally.' }, 'payslip', 'Acme'), 'Signed digitally.');
  assert.equal(companyHead({ sign_off_letter: 'Thanks,' }, 'letter').signOff.letter, 'Thanks,');
  assert.ok(!Object.keys(companyHead({ sign_off_letter: 'Thanks,' }, 'letter')).includes('signOff')); // not printed as a letterhead field
});

ok('PAN masked by role (21 Dec)', () => {
  assert.equal(maskPan('abcde1234f'), 'ABC****34F');
  assert.equal(maskPan('ABC****34F'), 'ABC****34F');
  assert.equal(maskPan(''), '');
  assert.ok(isMaskedPan('ABC****34F') && !isMaskedPan('ABCDE1234F'));
  const base = { emp_code: 'E1', full_name: 'A', email: 'a@b.co', joining_date: '2026-01-01', monthly_salary: 1 };
  assert.equal(validateEmployee({ ...base, pan: 'ABC****34F' }).pan, undefined); // masked = unchanged, allowed
  assert.ok(validateEmployee({ ...base, pan: 'ABC12' }).pan);
  // who may see full PAN: admin (HR Admin), HR with payroll access (Payroll); nobody else
  assert.ok(canSeeFullPan({ active: true, role: 'admin' }));
  assert.ok(canSeeFullPan({ active: true, role: 'hr', payroll_access: true }));
  assert.ok(!canSeeFullPan({ active: true, role: 'hr' }));
  assert.ok(!canSeeFullPan({ active: true, role: 'manager', payroll_access: true }));
  assert.ok(!canSeeFullPan({ active: false, role: 'admin' }));
  // payslips keep only the masked PAN
  const slip = buildPayslip({ employee: { id: 'p1', emp_code: 'E9', full_name: 'P', joining_date: '2025-01-01', monthly_salary: 30000, pan: 'ABCDE1234F' }, ym: '2026-11', attendance: [], leaves: [], holidays: [], settings, adjustment: {}, today: '2026-12-05' });
  assert.equal(slip.employee.pan, 'ABC****34F');
});

console.log(`\nAll ${n} calculation checks passed.\n`);
