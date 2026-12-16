// Labour-law compliance checklist (India). Rows saved per item are in compliance_records.
// Based on the four Labour Codes in force from 21 Nov 2025 (Code on Wages 2019, Industrial
// Relations Code 2020, Code on Social Security 2020, OSH & Working Conditions Code 2020),
// plus the laws that still stand beside them (POSH Act, Income-tax, state Shops and
// Establishments, Professional Tax and Labour Welfare Fund).
// The list lives here, not in the database, so it can follow changes in the law: add, rename
// or retire an item by editing this file. Keys must never be reused for a different item.
// It is a checklist to help HR keep records, not legal advice; state rules differ.

export const LAW_BASIS = 'Labour Codes in force from 21 Nov 2025';

export const COMPANY_GROUPS = [
  { key: 'registrations', label: 'Registrations and licences' },
  { key: 'policies', label: 'Policies and committees' },
  { key: 'registers', label: 'Registers (may be kept electronically)' },
  { key: 'returns', label: 'Monthly, half-yearly and yearly filings' },
  { key: 'notices', label: 'Notices on display' },
];

export const EMPLOYEE_GROUPS = [
  { key: 'joining', label: 'Joining' },
  { key: 'social', label: 'PF, ESIC and gratuity' },
  { key: 'tax', label: 'Income tax' },
  { key: 'exit', label: 'Leaving' },
];

// freq: once | monthly | half_yearly | yearly | renew | as_needed
export const COMPANY_ITEMS = [
  // Registrations
  { key: 'reg_osh', group: 'registrations', name: 'Establishment registration (OSH Code)', law: 'OSH Code 2020, sec 3', freq: 'once', hint: 'One registration for the establishment under the OSH Code, on the Shram Suvidha portal or the state portal.' },
  { key: 'reg_shops', group: 'registrations', name: 'Shops and Establishments registration', law: 'State Shops & Establishments Act', freq: 'renew', hint: 'Maharashtra: intimation / registration certificate under the Maharashtra Shops & Establishments Act.' },
  { key: 'reg_epf', group: 'registrations', name: 'EPFO registration (PF code)', law: 'Code on Social Security 2020', freq: 'once', hint: 'Needed from 20 employees; can be taken voluntarily earlier.' },
  { key: 'reg_esic', group: 'registrations', name: 'ESIC registration', law: 'Code on Social Security 2020', freq: 'once', hint: 'Needed from 10 employees in notified areas.' },
  { key: 'reg_pt', group: 'registrations', name: 'Professional Tax registration (PTRC and PTEC)', law: 'State Professional Tax Act', freq: 'once' },
  { key: 'reg_lwf', group: 'registrations', name: 'Labour Welfare Fund registration', law: 'State Labour Welfare Fund Act', freq: 'once' },
  // Policies and committees
  { key: 'pol_posh_ic', group: 'policies', name: 'POSH Internal Committee formed', law: 'POSH Act 2013, sec 4', freq: 'renew', hint: 'Needed with 10 or more employees. Members serve up to 3 years.' },
  { key: 'pol_posh_policy', group: 'policies', name: 'POSH policy shared with staff', law: 'POSH Act 2013', freq: 'once' },
  { key: 'pol_posh_annual', group: 'policies', name: 'POSH annual report to the District Officer', law: 'POSH Act 2013, sec 21', freq: 'yearly' },
  { key: 'pol_grievance', group: 'policies', name: 'Grievance Redressal Committee', law: 'Industrial Relations Code 2020, sec 4', freq: 'renew', hint: 'Needed with 20 or more workers.' },
  { key: 'pol_standing_orders', group: 'policies', name: 'Standing orders', law: 'Industrial Relations Code 2020, ch. IV', freq: 'once', hint: 'Needed with 300 or more workers; mark Not needed otherwise.' },
  { key: 'pol_leave_hours', group: 'policies', name: 'Working hours, leave and holiday policy', law: 'OSH Code 2020; Shops & Establishments Act', freq: 'once' },
  // Registers
  { key: 'regs_employees', group: 'registers', name: 'Register of employees', law: 'OSH Code / Code on Wages', freq: 'as_needed', hint: 'The Employees list in this HRMS keeps it; export it from Employees when asked.' },
  { key: 'regs_wages', group: 'registers', name: 'Wage register', law: 'Code on Wages 2019', freq: 'monthly', hint: 'Kept by Payroll in this HRMS.' },
  { key: 'regs_attendance', group: 'registers', name: 'Attendance (muster roll)', law: 'OSH Code 2020', freq: 'monthly', hint: 'Kept by Team attendance in this HRMS.' },
  { key: 'regs_leave', group: 'registers', name: 'Leave register', law: 'OSH Code 2020', freq: 'yearly', hint: 'Kept by Leave in this HRMS.' },
  { key: 'regs_overtime', group: 'registers', name: 'Overtime register', law: 'Code on Wages 2019', freq: 'monthly' },
  { key: 'regs_deductions', group: 'registers', name: 'Deductions, fines and advances register', law: 'Code on Wages 2019', freq: 'monthly' },
  { key: 'regs_bonus', group: 'registers', name: 'Bonus register', law: 'Code on Wages 2019, Part IV', freq: 'yearly' },
  { key: 'regs_accidents', group: 'registers', name: 'Accident and dangerous occurrence register', law: 'OSH Code 2020', freq: 'as_needed' },
  // Filings
  { key: 'ret_pf', needs: 'pf', group: 'returns', name: 'PF contribution and ECR', law: 'Code on Social Security 2020', freq: 'monthly', hint: 'By the 15th of the next month.' },
  { key: 'ret_esic', needs: 'esic', group: 'returns', name: 'ESIC contribution', law: 'Code on Social Security 2020', freq: 'monthly', hint: 'By the 15th of the next month.' },
  { key: 'ret_pt', group: 'returns', name: 'Professional Tax payment and return', law: 'State Professional Tax Act', freq: 'monthly' },
  { key: 'ret_lwf', group: 'returns', name: 'Labour Welfare Fund contribution', law: 'State Labour Welfare Fund Act', freq: 'half_yearly', hint: 'Maharashtra: for June and December.' },
  { key: 'ret_tds', group: 'returns', name: 'TDS on salary (Form 24Q)', law: 'Income-tax Act', freq: 'yearly', hint: 'Quarterly return; keep the four acknowledgements for the year.' },
  { key: 'ret_annual', group: 'returns', name: 'Annual return under the Labour Codes', law: 'OSH Code / Code on Wages / IR Code', freq: 'yearly', hint: 'One electronic annual return on the government portal.' },
  { key: 'ret_bonus_paid', group: 'returns', name: 'Statutory bonus paid', law: 'Code on Wages 2019, Part IV', freq: 'yearly', hint: 'Within 8 months of the end of the financial year.' },
  // Notices
  { key: 'not_abstract', group: 'notices', name: 'Abstract of the Labour Codes and rules', law: 'Labour Codes', freq: 'once' },
  { key: 'not_wage_period', group: 'notices', name: 'Wage period, pay day and minimum wage notice', law: 'Code on Wages 2019', freq: 'once' },
  { key: 'not_holidays', group: 'notices', name: 'Holiday list and working hours', law: 'OSH Code / Shops & Establishments Act', freq: 'yearly' },
  { key: 'not_posh', group: 'notices', name: 'POSH notice with Internal Committee members', law: 'POSH Act 2013', freq: 'once' },
];

export const EMPLOYEE_ITEMS = [
  // Joining
  { key: 'emp_appointment', group: 'joining', name: 'Appointment letter given', law: 'OSH Code 2020, sec 6', freq: 'once', hint: 'Every employee must get an appointment letter. Create it in Documents.' },
  { key: 'emp_kyc', group: 'joining', name: 'ID and address proof (PAN, Aadhaar)', law: 'Code on Social Security / Income-tax', freq: 'once' },
  { key: 'emp_bank', group: 'joining', name: 'Bank account details (cancelled cheque)', law: 'Code on Wages 2019 (wages paid to bank)', freq: 'once' },
  { key: 'emp_nda', group: 'joining', name: 'Confidentiality agreement signed', law: 'Company policy', freq: 'once' },
  { key: 'emp_posh_ack', group: 'joining', name: 'POSH and company policies acknowledged', law: 'POSH Act 2013', freq: 'once' },
  // PF, ESIC, gratuity
  { key: 'emp_pf_form11', needs: 'pf', group: 'social', name: 'PF declaration (Form 11) and UAN', law: 'Code on Social Security 2020', freq: 'once' },
  { key: 'emp_pf_nomination', needs: 'pf', group: 'social', name: 'PF nomination (Form 2 / e-nomination)', law: 'Code on Social Security 2020', freq: 'once' },
  { key: 'emp_esic', needs: 'esic', group: 'social', name: 'ESIC declaration and e-Pehchan card', law: 'Code on Social Security 2020', freq: 'once', hint: 'For employees within the ESIC wage limit; mark Not needed for others.' },
  { key: 'emp_gratuity_nomination', group: 'social', name: 'Gratuity nomination (Form F)', law: 'Code on Social Security 2020, ch. V', freq: 'once', hint: 'Fixed-term employees qualify for gratuity after 1 year.' },
  // Tax
  { key: 'emp_tax_regime', group: 'tax', name: 'Tax regime choice and investment proofs (Form 12BB)', law: 'Income-tax Act', freq: 'yearly' },
  { key: 'emp_form16', group: 'tax', name: 'Form 16 issued', law: 'Income-tax Act', freq: 'yearly', hint: 'By 15 June each year.' },
  // Exit
  { key: 'exit_resignation', group: 'exit', name: 'Resignation or termination letter', law: 'Industrial Relations Code 2020', freq: 'once', exit: true },
  { key: 'exit_fnf', group: 'exit', name: 'Full and final settlement paid', law: 'Code on Wages 2019, sec 17(2)', freq: 'once', exit: true, hint: 'Within 2 working days of leaving.' },
  { key: 'exit_relieving', group: 'exit', name: 'Relieving and experience letters given', law: 'Company practice', freq: 'once', exit: true },
  { key: 'exit_gratuity', group: 'exit', name: 'Gratuity paid (if due)', law: 'Code on Social Security 2020, ch. V', freq: 'once', exit: true, hint: 'Within 30 days of becoming payable.' },
  { key: 'exit_pf', needs: 'pf', group: 'exit', name: 'PF exit date updated', law: 'Code on Social Security 2020', freq: 'once', exit: true },
];

export const FREQ_LABEL = { once: 'One time', monthly: 'Every month', half_yearly: 'Every 6 months', yearly: 'Every year', renew: 'Renew when due', as_needed: 'Keep up to date' };
export const STATUS = { pending: 'To do', done: 'Done', na: 'Not needed' };

// PF and ESIC can be switched off while they don't apply (e.g. a small team). The switch is
// the company's PF / ESIC registration item: "Not needed" = off. Turning it back on brings
// back the monthly filings and the employee forms; nothing saved is lost.
export const SCHEMES = [
  { key: 'pf', item: 'reg_epf', label: 'Provident Fund (PF)', hint: 'Compulsory from 20 employees. Shows PF filings and Form 11 / nomination for each employee.' },
  { key: 'esic', item: 'reg_esic', label: 'ESIC', hint: 'Compulsory from 10 employees in notified areas. Shows ESIC filings and declarations.' },
];
/** Which schemes apply, from the company's own rows (missing row = applies). */
export const activeSchemes = (companyRecords = []) => Object.fromEntries(SCHEMES.map((s) => [s.key, companyRecords.find((r) => r.item_key === s.item)?.status !== 'na']));
const applies = (item, schemes) => !item.needs || !schemes || schemes[item.needs] !== false;

/** Company items that apply now. */
export const companyItems = (schemes) => COMPANY_ITEMS.filter((i) => applies(i, schemes));
/** Items for one employee: exit items only once they have left; PF / ESIC items only while they apply. */
export const itemsFor = (employee, schemes) => EMPLOYEE_ITEMS.filter((i) => (!i.exit || employee?.active === false) && applies(i, schemes));

/** "Done" share of the items that apply (items marked Not needed don't count). */
export function progress(items, records) {
  const by = new Map(records.map((r) => [r.item_key, r]));
  const counted = items.filter((i) => by.get(i.key)?.status !== 'na');
  const done = counted.filter((i) => by.get(i.key)?.status === 'done').length;
  const today = new Date().toISOString().slice(0, 10);
  const expired = items.filter((i) => { const r = by.get(i.key); return r?.status === 'done' && r.valid_until && r.valid_until < today; }).length;
  return { done, total: counted.length, pct: counted.length ? Math.round((done / counted.length) * 100) : 100, expired };
}
