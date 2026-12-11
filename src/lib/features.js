// Feature switches for each company (part of the multi-company / SaaS set-up).
//
// The HRMS owner can switch parts of the app on or off for each company, so
// different packages can be sold. The database keeps the switches in
// companies.features and also enforces them (for example, punching in is
// refused when attendance is off). This file only decides what the app SHOWS.
//
// Rule: a switch that has never been set counts as ON, so existing companies
// keep everything they had.

// Every switch, in the order the owner screen lists them, with a plain label.
export const FEATURES = [
  { key: 'attendance', label: 'Attendance (punch in / out)', group: 'Attendance' },
  { key: 'gps_check', label: 'Must be at the office to punch in (GPS check)', group: 'Attendance' },
  { key: 'work_modes', label: 'Work from home / client visit options', group: 'Attendance' },
  { key: 'late_marks', label: 'Late marks and late reasons', group: 'Attendance' },
  { key: 'regularisation', label: 'Fix a missed punch (regularisation)', group: 'Attendance' },
  { key: 'leave', label: 'Leave', group: 'Leave' },
  { key: 'payroll', label: 'Payroll and payslips', group: 'Pay' },
  { key: 'payslip_emails', label: 'Email payslips to staff', group: 'Pay' },
  { key: 'travel_expense', label: 'Travel and expense claims', group: 'Pay' },
  { key: 'hr_letters', label: 'HR letters (offer, experience and so on)', group: 'Documents' },
  { key: 'policies', label: 'Company policies page', group: 'Documents' },
  { key: 'onboarding_email', label: 'Welcome email for new staff', group: 'Documents' },
  { key: 'managers', label: 'Managers see their team', group: 'People' },
  { key: 'birthdays', label: 'Team birthdays on the home page', group: 'People' },
];

// All switches on. Used in demo mode and while the company's switches are loading.
export const ALL_ON = Object.fromEntries(FEATURES.map((f) => [f.key, true]));

// Is this switch on? Missing switches count as on.
export const hasFeature = (features, key) => !features || features[key] !== false;

// Which switch (or switches) a page needs. A page with a list is shown when ANY
// of them is on (Approvals covers both late marks / missed punches and leave).
const PAGE_NEEDS = {
  '/attendance': ['attendance'],
  '/leave': ['leave'],
  '/payslips': ['payroll'],
  '/policies': ['policies'],
  '/hr/attendance': ['attendance'],
  '/hr/leave': ['leave', 'attendance'],
  '/hr/payroll': ['payroll'],
  '/hr/documents': ['hr_letters', 'policies'],
};

// Should the menu show this page, and may the user open it?
export function pageAllowed(features, path) {
  const needs = PAGE_NEEDS[path];
  return !needs || needs.some((k) => hasFeature(features, k));
}
