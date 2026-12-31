// Excel templates and importers for the holiday calendar and the employee list.
import * as XLSX from 'xlsx';
import { validateEmployee } from './validate.js';
import { pad } from './dates.js';

/** Excel cell → "YYYY-MM-DD" (accepts real dates, 2026-01-26, 26-01-2026, 26/01/2026, 26 Jan 2026). */
export function toISODate(v) {
  if (v == null || v === '') return '';
  if (v instanceof Date && !Number.isNaN(v)) return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
  if (typeof v === 'number') { const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 864e5); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; } // Excel serial date
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s); if (m) return `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`;
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s); if (m) return `${m[3]}-${pad(+m[2])}-${pad(+m[1])}`;
  const t = Date.parse(s); if (!Number.isNaN(t)) { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
  return '';
}
const valid = (iso) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false; const d = new Date(iso + 'T00:00:00Z'); return !Number.isNaN(d) && d.toISOString().slice(0, 10) === iso; };

function sheetWithNotes(rows, notes, widths) {
  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = widths.map((wch) => ({ wch }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Fill this in');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(notes.map((n) => [n])), 'How to fill');
  return wb;
}

export async function readFirstSheet(file) {
  const wb = XLSX.read(await file.arrayBuffer(), { cellDates: true });
  return XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '', raw: true });
}

// ------------------------------------------------------------------ holidays
export const HOLIDAY_COLS = ['Date', 'Holiday name'];
export function holidayTemplate(year = new Date().getFullYear()) {
  return sheetWithNotes(
    [{ Date: `${year}-01-26`, 'Holiday name': 'Republic Day' }, { Date: `${year}-08-15`, 'Holiday name': 'Independence Day' }, { Date: `${year}-10-02`, 'Holiday name': 'Gandhi Jayanti' }],
    ['Holiday calendar template', '', 'One holiday per row. Keep the two column headings as they are.', 'Date: YYYY-MM-DD (e.g. 2027-01-26) or DD-MM-YYYY. Excel dates work too.', 'Holiday name: e.g. Diwali.', 'Replace the example rows with your own, save, then upload in Settings → Holidays.', 'A date that already exists is updated with the new name.'],
    [14, 32]);
}

// ------------------------------------------------------------------ wrong file check
// Before checking rows, look at the column headings: an attendance file dropped into the
// employee import (or the other way round) gets one clear message instead of an error per row.
const KINDS = {
  employees: { label: 'employee list', where: 'HR desk → Employees → Import', test: (h) => h.has('full name') || h.has('work email') || h.has('email') },
  attendance: { label: 'attendance file', where: 'HR desk → Team attendance → Import attendance', test: (h) => h.has('employee id') && h.has('date') && (h.has('status') || h.has('punch in')) },
  summary: { label: 'attendance summary report (one line per employee)', where: 'nowhere: it is a report. To import attendance, use the template under HR desk → Team attendance → Import attendance', test: (h) => h.has('employee id') && h.has('present') && !h.has('date') },
  holidays: { label: 'holiday calendar', where: 'Settings → Holidays → Upload calendar', test: (h) => (h.has('holiday name') || h.has('holiday')) && h.has('date') },
};
const an = (w) => (/^[aeiou]/i.test(w) ? 'an ' : 'a ') + w;
function expectSheet(rows, want) {
  const heads = new Set(Object.keys(rows[0] || {}).map((k) => k.trim().toLowerCase()));
  if (!rows.length || KINDS[want].test(heads)) return;
  const other = Object.entries(KINDS).find(([k, v]) => k !== want && v.test(heads));
  throw new Error(other
    ? `This looks like ${an(other[1].label)}, not ${an(KINDS[want].label)}. ${other[0] === 'summary' ? 'It can’t be imported' : 'Upload it under'} ${other[0] === 'summary' ? '— to import attendance, use the template under HR desk → Team attendance → Import attendance' : other[1].where}.`
    : `This file doesn't have the columns of ${an(KINDS[want].label)}. Download the template here, fill it in and upload that.`);
}

export function parseHolidays(rows) {
  expectSheet(rows, 'holidays');
  return rows.map((r, i) => {
    const date = toISODate(r.Date ?? r.date ?? r['Date (YYYY-MM-DD)']);
    const name = String(r['Holiday name'] ?? r.Holiday ?? r.Name ?? r.name ?? '').trim();
    const errors = [];
    if (!valid(date)) errors.push('Date is missing or not a real date');
    if (!name) errors.push('Holiday name is missing');
    return { line: i + 2, data: { date, name }, errors };
  }).filter((r) => r.data.date || r.data.name);
}

// ------------------------------------------------------------------ employees
const EMP_MAP = [
  ['Employee ID', 'emp_code'], ['Full name', 'full_name'], ['Email', 'email'], ['Work email', 'email'], ['Mobile', 'mobile'], ['Date of birth', 'dob'],
  ['Joining date', 'joining_date'], ['Aadhaar', 'aadhaar'], ['PAN', 'pan'], ['Address', 'address'], ['Department', 'department'],
  ['Designation', 'designation'], ['Monthly salary', 'monthly_salary'], ['Opening paid leave', 'opening_leave'], ['Role', 'role'], ['Active', 'active'],
];
export function employeeTemplate() {
  const ex = { 'Employee ID': 'E014', 'Full name': 'Riya Sharma', Email: 'riya.sharma@gmail.com', Mobile: '9876543210', 'Date of birth': '1996-05-14', 'Joining date': '2026-12-01', Aadhaar: '123412341234', PAN: 'ABCDE1234F', Address: 'Andheri West, Mumbai', Department: 'Research', Designation: 'Research Associate', 'Monthly salary': 45000, 'Opening paid leave': 0, Role: 'Employee', Active: 'Yes' };
  return sheetWithNotes([ex],
    ['Employee import template', '', 'One employee per row. Keep the column headings as they are.', 'Required: Employee ID, Full name, Email, Joining date, Monthly salary.',
      'Email: the email they will sign in with (work email or Gmail).', 'Dates: YYYY-MM-DD or DD-MM-YYYY. Mobile: 10 digits. Aadhaar: 12 digits. PAN: ABCDE1234F.',
      'Role: Employee or HR. Active: Yes or No (blank = Yes).', 'Replace the example row, save, then upload in HR desk → Employees → Import.', 'Rows with errors are shown before anything is saved, so you can fix them and upload again.'],
    [12, 22, 32, 13, 13, 13, 15, 13, 30, 16, 22, 15, 18, 10, 8]);
}
export function parseEmployees(rows, existing = []) {
  expectSheet(rows, 'employees');
  const codes = new Set(existing.map((e) => e.emp_code.toLowerCase()));
  const emails = new Set(existing.map((e) => e.email.toLowerCase()));
  const seenCode = new Set(), seenEmail = new Set();
  return rows.map((r, i) => {
    const d = {};
    // Several headings can fill one field (e.g. Email or Work email): the first one present wins.
    for (const [col, key] of EMP_MAP) if (d[key] === undefined || d[key] === '') d[key] = r[col] ?? '';
    for (const k of ['emp_code', 'full_name', 'email', 'mobile', 'aadhaar', 'pan', 'address', 'department', 'designation']) d[k] = String(d[k] ?? '').trim();
    d.email = d.email.toLowerCase(); d.pan = d.pan.toUpperCase(); d.aadhaar = d.aadhaar.replace(/\s/g, ''); d.mobile = d.mobile.replace(/[\s-]/g, '').replace(/^\+?91(?=\d{10}$)/, '');
    d.dob = toISODate(d.dob); d.joining_date = toISODate(d.joining_date);
    d.monthly_salary = d.monthly_salary === '' ? '' : Number(String(d.monthly_salary).replace(/[,₹\s]/g, ''));
    d.opening_leave = Number(d.opening_leave || 0);
    d.role = /^admin/i.test(String(d.role)) ? 'admin' : /^manager/i.test(String(d.role)) ? 'manager' : /^hr/i.test(String(d.role)) ? 'hr' : 'employee'; // only an admin's import can add hr/manager/admin; the database blocks it for others
    d.active = !/^(no|n|false|0|inactive)$/i.test(String(d.active).trim());
    const err = Object.values(validateEmployee(d));
    if (d.dob && !valid(d.dob)) err.push('Date of birth is not a real date.');
    if (Number.isNaN(d.monthly_salary)) err.push('Monthly salary must be a number.');
    const c = d.emp_code.toLowerCase(), e = d.email;
    if (c && (codes.has(c) || seenCode.has(c))) err.push(`Employee ID ${d.emp_code} already exists.`);
    if (e && (emails.has(e) || seenEmail.has(e))) err.push(`${d.email} is already in the list.`);
    seenCode.add(c); seenEmail.add(e);
    return { line: i + 2, data: d, errors: err };
  }).filter((r) => r.data.emp_code || r.data.full_name || r.data.email);
}

// ------------------------------------------------------------------ attendance (from other software)
const STATUS_WORDS = [
  [/^(p|present|full ?day|wfh|work from home|on duty|od)$/i, 'present'],
  [/^(hd|half ?day|half)$/i, 'half_day'],
  [/^(a|ab|absent|lwp|loss of pay)$/i, 'absent'],
  [/^(pl|cl|el|sl|paid leave|leave|casual leave|sick leave|earned leave)$/i, 'paid_leave'],
  [/^(half ?day paid leave|half pl|1\/2 ?pl|hpl)$/i, 'half_paid_leave'],
  [/^(ul|unpaid leave|unpaid)$/i, 'unpaid_leave'],
  [/^(half ?day unpaid leave|half ul|1\/2 ?ul)$/i, 'half_unpaid_leave'],
  [/^(half paid ?\+? ?half unpaid( leave)?|leave: half paid \+ half unpaid|split leave|½pl\+½ul)$/i, 'split_leave'],
  [/^(h|holiday|ph|public holiday)$/i, 'holiday'],
  [/^(wo|week ?off|weekly off|off)$/i, 'week_off'],
];
export function toTime(v) {
  if (v == null || v === '') return '';
  if (v instanceof Date && !Number.isNaN(v)) return `${pad(v.getHours())}:${pad(v.getMinutes())}`;
  if (typeof v === 'number') { const m = Math.round((v % 1) * 1440); return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`; }
  const m = /^(\d{1,2})[:.](\d{2})(?::\d{2})?\s*(am|pm)?$/i.exec(String(v).trim());
  if (!m) return '';
  let h = +m[1]; const ap = m[3]?.toLowerCase();
  if (ap === 'pm' && h < 12) h += 12; if (ap === 'am' && h === 12) h = 0;
  return h < 24 && +m[2] < 60 ? `${pad(h)}:${m[2]}` : '';
}
export function attendanceTemplate() {
  return sheetWithNotes(
    [{ 'Employee ID': 'E002', Date: '2026-11-02', Status: 'Present', 'Punch in': '10:02', 'Punch out': '19:05', Remarks: '' },
      { 'Employee ID': 'E002', Date: '2026-11-03', Status: 'Paid leave', 'Punch in': '', 'Punch out': '', Remarks: 'Family function' },
      { 'Employee ID': 'E002', Date: '2026-11-04', Status: 'Half day', 'Punch in': '10:00', 'Punch out': '14:10', Remarks: '' }],
    ['Attendance import template', '', 'One row per employee per day. Keep the column headings as they are.',
      'Employee ID: as in HR desk → Employees (e.g. E002).', 'Date: YYYY-MM-DD or DD-MM-YYYY.',
      'Status: Present, Half day, Absent, Paid leave, Half day paid leave, Unpaid leave, Half day unpaid leave, Half paid + half unpaid, Holiday or Week off.',
      'Punch in / Punch out: 24-hour (19:05) or 7:05 pm. Leave blank if not known — the Status is used.',
      'Leave rows become approved leave, so the leave tracker and balances update automatically.',
      'Importing the same employee and date again replaces that day.'],
    [12, 13, 22, 10, 10, 34]);
}
/** rows → { line, data: { attendance?, leave? , label }, errors } */
export function parseAttendance(rows, employees) {
  expectSheet(rows, 'attendance');
  const byCode = new Map(employees.map((e) => [e.emp_code.toLowerCase(), e]));
  return rows.map((r, i) => {
    const code = String(r['Employee ID'] ?? '').trim();
    const emp = byCode.get(code.toLowerCase());
    const date = toISODate(r.Date);
    const raw = String(r.Status ?? '').trim();
    const status = STATUS_WORDS.find(([re]) => re.test(raw))?.[1] || '';
    const tin = toTime(r['Punch in']), tout = toTime(r['Punch out']);
    const remarks = String(r.Remarks ?? '').trim();
    const errors = [];
    if (!emp) errors.push(code ? `No employee with ID ${code}.` : 'Employee ID is missing.');
    if (!valid(date)) errors.push('Date is missing or not a real date.');
    if (!status && !tin) errors.push(raw ? `Status “${raw}” isn’t recognised.` : 'Give a Status or punch times.');
    if (tin && tout && tout <= tin) errors.push('Punch out is before punch in.');
    // 08:41 is read as morning; a punch-out before noon is almost always 12-hour time.
    if (tout && tout < '12:00' && !(tin && tin < tout)) errors.push(`Punch out ${tout} is in the morning. Use 24-hour time, e.g. ${String(Number(tout.slice(0, 2)) + 12).padStart(2, '0')}${tout.slice(2)} for ${Number(tout.slice(0, 2))}${tout.slice(2)} pm.`);
    const data = { emp_code: code, name: emp?.full_name, date, status: status || 'present', tin, tout, remarks };
    if (!errors.length) {
      const st = data.status;
      const ts = (t) => new Date(`${date}T${t}:00+05:30`).toISOString();
      if (/leave$/.test(st) && st !== 'split_leave') {   // split leave is a day status, not a leave request
        data.leave = { employee_id: emp.id, from_date: date, to_date: date, half_day: st.startsWith('half'), paid: st.includes('paid_leave') && !st.includes('unpaid'), days: st.startsWith('half') ? 0.5 : 1, reason: remarks || 'Imported', status: 'approved' };
        if (st.startsWith('half') && (tin || tout)) data.attendance = { employee_id: emp.id, work_date: date, in_time: tin ? ts(tin) : null, out_time: tout ? ts(tout) : null };
      } else if (tin) {
        data.attendance = { employee_id: emp.id, work_date: date, in_time: ts(tin), out_time: tout ? ts(tout) : null, override_status: st === 'present' || st === 'half_day' ? (status ? st : null) : st, override_reason: status ? `Imported${remarks ? ': ' + remarks : ''}` : null, override_by: null };
      } else {
        // No punch-in: keep a punch-out time if one is given (e.g. "forgot to punch in").
        data.attendance = { employee_id: emp.id, work_date: date, in_time: null, out_time: tout ? ts(tout) : null, override_status: st, override_reason: `Imported${remarks ? ': ' + remarks : ''}`, override_by: null };
      }
    }
    return { line: i + 2, data, errors };
  }).filter((r) => r.data.emp_code || r.data.date);
}
