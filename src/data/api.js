// Data layer. One interface, two back ends:
//   • live — Supabase (when VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are set at build time)
//   • demo — built-in sample data kept in this browser's localStorage
import { createClient } from '@supabase/supabase-js';
import { makeDemoData, DEMO_EMPLOYEE_ID, DEMO_HR_ID } from './demoData.js';
import { todayIST, monthOf, addMonths, prevMonth, addDays } from '../lib/dates.js';
import { nearestOffice, fmtDistance } from '../lib/geo.js';
import { validateLeaveRequest, leaveSummary } from '../lib/leave.js';
import { buildPayslip } from '../lib/payroll.js';
import { lateCheck } from '../lib/late.js';
import { isHrRole } from '../lib/roles.js';
import { ALL_ON } from '../lib/features.js';

const env = import.meta.env;
// GitHub secrets (VITE_*) win when set; otherwise hrms/.env (NEXT_PUBLIC_*) is used.
const URL_ = env.VITE_SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = env.VITE_SUPABASE_ANON_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY || env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
export const IS_DEMO = !URL_ || !KEY;

/** Turn database / network errors into sentences that say what to do. */
export function friendlyError(err) {
  const msg = err?.message || String(err || 'Something went wrong');
  if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) return 'Could not reach the server. Check your internet connection and try again.';
  if (/Invalid login credentials/i.test(msg)) return 'That email and password don’t match. Check both, or use “Forgot password”.';
  if (/Email not confirmed/i.test(msg)) return 'Please confirm your email first — open the link we sent you, then sign in.';
  if (/EMAIL_NOT_REGISTERED|Database error saving new user/i.test(msg)) return 'This email isn’t in the employee list yet. Ask HR to add your work email, then try again.';
  if (/User already registered/i.test(msg)) return 'You already have a password. Use “Sign in”, or “Forgot password” if you can’t remember it.';
  if (/Password should be at least/i.test(msg)) return 'Use a password of at least 8 characters.';
  if (/rate limit/i.test(msg)) return 'Too many emails sent in a short time. Wait a few minutes and try again.';
  if (/JWT expired|session.*missing/i.test(msg)) return 'Your session has expired. Sign in again.';
  if (/^LATE_REASON_REQUIRED:/.test(msg)) return msg.replace(/^LATE_REASON_REQUIRED:\s*/, '');
  if (/Token has expired|otp.*(expired|invalid)|invalid.*(otp|token)/i.test(msg)) return 'That code is wrong or has expired. Check the latest email, or send a new code.';
  if (/same.*password|different from the old/i.test(msg)) return 'Choose a password you haven’t used before.';
  if (/settings_brand_chk/i.test(msg)) return 'The app name must be 2–60 characters, and the logo must be a smaller image.';
  if (/employees_user_id_key/i.test(msg)) return 'This email already has a login with another company. One email can belong to one company only.';
  if (/duplicate key.*emp_code/i.test(msg)) return 'Another employee already has this employee ID.';
  if (/duplicate key.*email/i.test(msg)) return 'Another employee already uses this email.';
  if (/row-level security|permission denied/i.test(msg)) return 'You don’t have permission to do that. Only HR can make this change.';
  return msg.replace(/^ERROR:\s*/, '');
}

// Which company's login page to show. A company's own link carries its short code,
// e.g. https://…/hrms/?c=acme. The code is remembered on this device, so the next
// visit without it still shows that company's name and logo.
const COMPANY_KEY = 'pc-hrms-company';
// Remember which company this device signs in to (after a sign-in), or forget it (the HRMS owner).
export function rememberCompany(code) {
  try { if (code) localStorage.setItem(COMPANY_KEY, code); else localStorage.removeItem(COMPANY_KEY); } catch { /* storage blocked */ }
}

export function companyCode() {
  try {
    const fromLink = new URLSearchParams(window.location.search).get('c');
    if (fromLink && /^[a-z0-9][a-z0-9-]{1,30}$/.test(fromLink)) { localStorage.setItem(COMPANY_KEY, fromLink); return fromLink; }
    return localStorage.getItem(COMPANY_KEY) || null;
  } catch { return null; }
}

const blankToNull = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === '' ? null : v]));
const EMP_FIELDS = ['emp_code', 'full_name', 'email', 'mobile', 'dob', 'joining_date', 'aadhaar', 'pan', 'address', 'department', 'designation', 'monthly_salary', 'opening_leave', 'role', 'active'];

// ---------------------------------------------------------------- live
function liveApi() {
  const sb = createClient(URL_, KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'implicit' } });
  const unwrap = ({ data, error }) => { if (error) throw error; return data; };
  async function all(build) {
    const out = []; const size = 1000;
    for (let from = 0; ; from += size) {
      const rows = unwrap(await build().range(from, from + size - 1));
      out.push(...rows);
      if (rows.length < size) return out;
    }
  }
  const redirect = () => window.location.origin + window.location.pathname;
  // The signed-in person's company. Files they upload are saved in a folder named
  // after it, because the database only lets each company read its own folder.
  let companyId = null;
  const folder = () => (companyId ? `${companyId}/` : '');
  return {
    mode: 'live',
    client: sb,
    async init() { await sb.auth.getSession(); },
    async getSession() { return (await sb.auth.getSession()).data.session; },
    onAuth(cb) { const { data } = sb.auth.onAuthStateChange((event, session) => cb(event, session)); return () => data.subscription.unsubscribe(); },
    async signIn(email, password) { unwrap(await sb.auth.signInWithPassword({ email: email.trim(), password })); },
    async signUp(email, password) {
      const data = unwrap(await sb.auth.signUp({ email: email.trim(), password, options: { emailRedirectTo: redirect() } }));
      return { needsConfirmation: !data.session };
    },
    async sendReset(email) { unwrap(await sb.auth.resetPasswordForEmail(email.trim(), { redirectTo: redirect() })); },
    async verifyRecovery(email, code) { unwrap(await sb.auth.verifyOtp({ email: email.trim(), token: code.trim(), type: 'recovery' })); },
    async verifyTokenHash(token_hash) { unwrap(await sb.auth.verifyOtp({ token_hash, type: 'recovery' })); },
    async updatePassword(password) { unwrap(await sb.auth.updateUser({ password })); },
    async signOut() { await sb.auth.signOut(); },
    async me() {
      const { data: { user } } = await sb.auth.getUser();
      if (!user) return null;
      const row = unwrap(await sb.from('employees').select('*').eq('user_id', user.id).maybeSingle());
      companyId = row?.company_id || null;
      return row;
    },
    // What this login may use: is it the HRMS owner, and which company and feature
    // switches it has. If the database is older than the multi-company change,
    // treat it as one company with everything switched on.
    async myAccess() {
      const { data, error } = await sb.rpc('my_access');
      if (error) return { is_platform_admin: false, company: null, features: ALL_ON };
      return { ...data, features: { ...ALL_ON, ...(data?.company?.features || {}) } };
    },
    // HRMS owner screen: every company, with staff counts (no staff details).
    // Each row has its package, its switches as worked out (features), the
    // switches set only for that company (overrides) and this month's price.
    async listCompanies() { return unwrap(await sb.rpc('list_companies')); },
    // A new company starts on a package. "overrides" are switches that differ
    // from the package for this one company (usually none).
    async createCompany(c) {
      return unwrap(await sb.rpc('create_company', {
        p_name: c.name, p_code: c.code, p_admin_name: c.admin_name, p_admin_email: c.admin_email,
        p_admin_code: c.admin_code || 'A001', p_package_id: c.package_id, p_features: c.overrides || {},
        p_max_employees: c.max_employees || null,
      }));
    },
    // Change a company. Leave a field out to keep it. "overrides", when sent,
    // REPLACES the company's own switches ({} means: follow the package exactly).
    // max_employees: a number sets this company's own limit, null goes back to the package's limit.
    async updateCompany(c) {
      return unwrap(await sb.rpc('update_company', {
        p_id: c.id, p_name: c.name ?? null, p_status: c.status ?? null, p_package_id: c.package_id ?? null,
        p_features: c.overrides ?? null, p_max_employees: c.max_employees || null, p_clear_limit: c.max_employees === null,
      }));
    },
    // Packages: what the owner sells. Each lists its price and which features it includes.
    // Changing a package reaches every company on it straight away.
    async listPackages() { return unwrap(await sb.rpc('list_packages')); },
    async savePackage(p) {
      return unwrap(await sb.rpc('save_package', {
        p_id: p.id || null, p_name: p.name, p_description: p.description || null, p_price: Number(p.price) || 0,
        p_currency: p.currency || 'INR', p_pricing: p.pricing, p_billing: p.billing,
        p_max_employees: p.max_employees || null, p_features: p.features, p_active: p.active !== false,
        p_sort_order: Number(p.sort_order) || 0,
      }));
    },
    // Refused by the database while any company is on the package.
    async deletePackage(id) { return unwrap(await sb.rpc('delete_package', { p_id: id })); },
    // The SaaS product's own name and logo (what the owner and the plain sign-in page show).
    async platformBranding() { return unwrap(await sb.rpc('platform_branding')); },
    async savePlatformBranding(b) { return unwrap(await sb.rpc('save_platform_branding', { p_name: b.name, p_logo: b.logo || null })); },
    async getSettings() { return unwrap(await sb.from('settings').select('*').eq('id', 1).single()); },
    // Name and logo for the login page: the company in the link (?c=code), else the main company.
    async getBranding() { const code = companyCode(); return unwrap(await sb.rpc('public_branding', code ? { p_code: code } : {})); },
    async saveSettings(s) { const { id: _i, updated_at: _u, ...rest } = s; return unwrap(await sb.from('settings').update({ ...rest, updated_at: new Date().toISOString() }).eq('id', 1).select().single()); },
    async listOffices() { return unwrap(await sb.from('office_locations').select('*').order('id')); },
    async saveOffice(o) {
      const row = { name: o.name, lat: Number(o.lat), lng: Number(o.lng), radius_m: Number(o.radius_m), active: o.active !== false };
      return unwrap(o.id ? await sb.from('office_locations').update(row).eq('id', o.id).select().single() : await sb.from('office_locations').insert(row).select().single());
    },
    async deleteOffice(id) { unwrap(await sb.from('office_locations').delete().eq('id', id)); },
    async listHolidays() { return unwrap(await sb.from('holidays').select('*').order('date')); },
    async saveHoliday(h) { return unwrap(await sb.from('holidays').upsert({ date: h.date, name: h.name }).select().single()); },
    async deleteHoliday(date) { unwrap(await sb.from('holidays').delete().eq('date', date)); },
    async saveHolidays(list) { return unwrap(await sb.from('holidays').upsert(list.map((h) => ({ date: h.date, name: h.name }))).select()); },
    async listEmployees() { return all(() => sb.from('employees').select('*').order('emp_code')); },
    async saveEmployee(e) {
      const row = blankToNull(Object.fromEntries(EMP_FIELDS.map((k) => [k, e[k]])));
      row.pan = row.pan ? row.pan.toUpperCase() : null;
      row.aadhaar = row.aadhaar ? String(row.aadhaar).replace(/\s/g, '') : null;
      row.email = row.email.trim().toLowerCase();
      return unwrap(e.id ? await sb.from('employees').update(row).eq('id', e.id).select().single() : await sb.from('employees').insert(row).select().single());
    },
    async listAttendance({ from, to, employeeId } = {}) {
      return all(() => { let q = sb.from('attendance').select('*').order('work_date'); if (from) q = q.gte('work_date', from); if (to) q = q.lte('work_date', to); if (employeeId) q = q.eq('employee_id', employeeId); return q; });
    },
    async punch({ lat, lng, accuracy, lateReason, modeId, note }) { return unwrap(await sb.rpc('punch', { p_lat: lat ?? null, p_lng: lng ?? null, p_accuracy: accuracy ?? 0, p_late_reason: lateReason || null, p_mode_id: modeId || null, p_note: note || null })); },
    async decideMode(id, approve) { return unwrap(await sb.rpc('decide_mode', { p_id: id, p_approve: approve })); },
    async listWorkModes() { return unwrap(await sb.from('work_modes').select('*').order('id')); },
    async saveWorkMode(m) { const row = { name: m.name.trim(), needs_approval: !!m.needs_approval, active: m.active !== false }; return unwrap(m.id ? await sb.from('work_modes').update(row).eq('id', m.id).select().single() : await sb.from('work_modes').insert(row).select().single()); },
    async deleteWorkMode(id) { unwrap(await sb.from('work_modes').delete().eq('id', id)); },
    async listRegularisations({ employeeId } = {}) { let q = sb.from('regularisations').select('*').order('work_date', { ascending: false }); if (employeeId) q = q.eq('employee_id', employeeId); return unwrap(await q); },
    async requestRegularisation(r) { return unwrap(await sb.rpc('request_regularisation', { p_date: r.work_date, p_in: r.in_time, p_out: r.out_time, p_reason: r.reason })); },
    async cancelRegularisation(id) { unwrap(await sb.from('regularisations').update({ status: 'cancelled' }).eq('id', id).eq('status', 'pending')); },
    async decideRegularisation(id, approve) { return unwrap(await sb.rpc('decide_regularisation', { p_id: id, p_approve: approve })); },
    async listProfileChanges({ employeeId } = {}) { let q = sb.from('profile_change_requests').select('*').order('created_at', { ascending: false }); if (employeeId) q = q.eq('employee_id', employeeId); return unwrap(await q); },
    async requestProfileChange(changes, proof, employeeId) {
      let path = null;
      if (proof) { path = `${employeeId}/${Date.now()}-${proof.name.replace(/[^\w.-]+/g, '_')}`; unwrap(await sb.storage.from('proofs').upload(path, proof, { contentType: proof.type || undefined })); }
      return unwrap(await sb.rpc('request_profile_change', { p_changes: changes, p_proof: path }));
    },
    async decideProfileChange(id, approve, note) { return unwrap(await sb.rpc('decide_profile_change', { p_id: id, p_approve: approve, p_note: note || null })); },
    async fileUrl(bucket, path) { return unwrap(await sb.storage.from(bucket).createSignedUrl(path, 300, { download: true })).signedUrl; },
    // The file itself (for showing it inside the app instead of downloading it).
    async fileBytes(bucket, path) { const blob = unwrap(await sb.storage.from(bucket).download(path)); return new Uint8Array(await blob.arrayBuffer()); },
    // Company letterhead: one row, read by everyone, changed only by HR or the admin (the database enforces this).
    async getLetterhead() { return unwrap(await sb.from('letterheads').select('template, file_name, file_path, updated_at').eq('id', 1).maybeSingle()); },
    async saveLetterhead({ template, file }) {
      const old = unwrap(await sb.from('letterheads').select('file_path').eq('id', 1).maybeSingle());
      let file_path = old?.file_path || null;
      if (file) { // keep the original Word or PDF file so HR can download it again
        file_path = `${folder()}letterhead/${Date.now()}-${file.name.replace(/[^\w.-]+/g, '_')}`;
        unwrap(await sb.storage.from('company-docs').upload(file_path, file, { contentType: file.type || undefined }));
      }
      const row = unwrap(await sb.from('letterheads').upsert({ id: 1, template, file_name: template.file_name || file?.name || '', file_path, updated_at: new Date().toISOString() }).select('template, file_name, file_path, updated_at').single());
      if (file && old?.file_path && old.file_path !== file_path) await sb.storage.from('company-docs').remove([old.file_path]);
      return row;
    },
    async removeLetterhead() {
      const old = unwrap(await sb.from('letterheads').select('file_path').eq('id', 1).maybeSingle());
      unwrap(await sb.from('letterheads').delete().eq('id', 1));
      if (old?.file_path) await sb.storage.from('company-docs').remove([old.file_path]);
    },
    async listNotifications() { return unwrap(await sb.from('notifications').select('*').order('created_at', { ascending: false }).limit(30)); },
    async markNotificationsRead(ids) { if (ids.length) unwrap(await sb.from('notifications').update({ read_at: new Date().toISOString() }).in('id', ids)); },
    async listCompanyDocs() { return unwrap(await sb.from('company_documents').select('*').order('category').order('title')); },
    async uploadCompanyDoc({ file, title, category, onboarding }) {
      const path = `${folder()}${Date.now()}-${file.name.replace(/[^\w.-]+/g, '_')}`;
      unwrap(await sb.storage.from('company-docs').upload(path, file, { contentType: file.type || undefined }));
      return unwrap(await sb.from('company_documents').insert({ title, category, file_path: path, file_name: file.name, size_bytes: file.size, onboarding: !!onboarding }).select().single());
    },
    async updateCompanyDoc(d) { return unwrap(await sb.from('company_documents').update({ title: d.title, category: d.category, onboarding: !!d.onboarding }).eq('id', d.id).select().single()); },
    async deleteCompanyDoc(d) { await sb.storage.from('company-docs').remove([d.file_path]); unwrap(await sb.from('company_documents').delete().eq('id', d.id)); },
    async queueEmail(payload) { const { data: { user } } = await sb.auth.getUser(); return unwrap(await sb.from('outbox').insert({ kind: 'email', payload, created_by: user?.id }).select().single()); },
    async queuePayslips(payload) { const { data: { user } } = await sb.auth.getUser(); return unwrap(await sb.from('outbox').insert({ kind: 'payslips', payload, created_by: user?.id }).select().single()); },
    async listOutbox() { return unwrap(await sb.from('outbox').select('id, kind, payload, status, error, created_at, sent_at').order('created_at', { ascending: false }).limit(20)); },
    async importAttendance({ attendance, leaves }) {
      for (let i = 0; i < attendance.length; i += 500) unwrap(await sb.from('attendance').upsert(attendance.slice(i, i + 500), { onConflict: 'employee_id,work_date' }));
      for (let i = 0; i < leaves.length; i += 500) unwrap(await sb.from('leave_requests').insert(leaves.slice(i, i + 500)));
      return { attendance: attendance.length, leaves: leaves.length };
    },
    async decideLate(id, approve) { return unwrap(await sb.rpc('decide_late', { p_id: id, p_approve: approve })); },
    async correctAttendance({ employee_id, work_date, status, reason, by }) {
      const row = { employee_id, work_date, override_status: status || null, override_reason: status ? reason : null, override_by: status ? by : null, override_at: status ? new Date().toISOString() : null };
      return unwrap(await sb.from('attendance').upsert(row, { onConflict: 'employee_id,work_date' }).select().single());
    },
    async listLeaves({ employeeId } = {}) { return all(() => { let q = sb.from('leave_requests').select('*').order('from_date', { ascending: false }); if (employeeId) q = q.eq('employee_id', employeeId); return q; }); },
    async applyLeave(r) { return unwrap(await sb.rpc('apply_leave', { p_from: r.from_date, p_to: r.to_date, p_half_day: !!r.half_day, p_paid: !!r.paid, p_reason: r.reason || '' })); },
    async cancelLeave(id) { return unwrap(await sb.rpc('cancel_leave', { p_id: id })); },
    async decideLeave(id, approve) { return unwrap(await sb.rpc('decide_leave', { p_id: id, p_approve: approve })); },
    async leaveBalance(employeeId) { const b = unwrap(await sb.rpc('leave_balance', { p_employee: employeeId })); return { earned: +b.earned, taken: +b.taken, pending: +b.pending, available: +b.available, unpaidTaken: +b.unpaid_taken }; },
    async teamBirthdays() { return unwrap(await sb.rpc('team_birthdays')); },
    async listAdjustments(ym) { return unwrap(await sb.from('salary_adjustments').select('*').eq('month', ym + '-01')); },
    async saveAdjustment(a) { return unwrap(await sb.from('salary_adjustments').upsert({ ...a, updated_at: new Date().toISOString() }).select().single()); },
    async savePayslips(ym, slips) {
      const now = new Date().toISOString();
      return unwrap(await sb.from('payslips').upsert(slips.map((d) => ({ employee_id: d.employee.id, month: ym + '-01', data: d, net_pay: d.net_pay, updated_at: now })), { onConflict: 'employee_id,month' }).select('id'));
    },
    async listDocuments() { return all(() => sb.from('hr_documents').select('*').order('created_at', { ascending: false })); },
    async saveDocument(d) { return unwrap(await sb.from('hr_documents').insert({ employee_id: d.employee_id, doc_type: d.doc_type, title: d.title, data: d.data, issued_on: d.issued_on }).select().single()); },
    async listPayslips({ employeeId } = {}) { let q = sb.from('payslips').select('*').order('month', { ascending: false }); if (employeeId) q = q.eq('employee_id', employeeId); return unwrap(await q); },
  };
}

// ---------------------------------------------------------------- demo
const STORE = 'pc-hrms-demo-v1';
const SESSION = 'pc-hrms-demo-session';
const wait = (ms = 280) => new Promise((r) => setTimeout(r, ms));
class DemoError extends Error {}

function demoApi() {
  let db;
  const load = () => {
    try { const s = JSON.parse(localStorage.getItem(STORE)); if (s && s.createdOn === todayIST()) return s; } catch { /* ignore */ }
    const fresh = { ...makeDemoData(), createdOn: todayIST(), seq: 1000 };
    try { localStorage.setItem(STORE, JSON.stringify(fresh)); } catch { /* ignore */ }
    return fresh;
  };
  db = load();
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify(db)); } catch { /* private mode */ } };
  const listeners = new Set();
  const emit = (ev) => listeners.forEach((cb) => cb(ev, api.sessionObj()));
  const uid = () => { try { return localStorage.getItem(SESSION); } catch { return null; } };
  const me = () => db.employees.find((e) => e.id === uid());
  const isHr = () => isHrRole(me()?.role); // demo mode: admin counts as HR too
  const requireHr = () => { if (!isHr()) throw new DemoError('Only HR can make this change.'); };
  const clone = (x) => JSON.parse(JSON.stringify(x));

  const api = {
    mode: 'demo',
    sessionObj() { const id = uid(); return id ? { user: { id, email: me()?.email } } : null; },
    async init() {},
    async getSession() { return api.sessionObj(); },
    onAuth(cb) { listeners.add(cb); return () => listeners.delete(cb); },
    async quickLogin(role) { await wait(350); localStorage.setItem(SESSION, role === 'hr' ? DEMO_HR_ID : DEMO_EMPLOYEE_ID); emit('SIGNED_IN'); },
    async signIn(email) {
      await wait();
      const e = db.employees.find((x) => x.email === email.trim().toLowerCase() && x.active);
      if (!e) throw new DemoError('Invalid login credentials');
      localStorage.setItem(SESSION, e.id); emit('SIGNED_IN');
    },
    async signUp(email) { await wait(); if (!db.employees.some((x) => x.email === email.trim().toLowerCase())) throw new DemoError('EMAIL_NOT_REGISTERED'); return { needsConfirmation: true }; },
    async sendReset() { await wait(); },
    async verifyRecovery(email, code) { await wait(); if (!/^\d{6,10}$/.test(code.trim())) throw new DemoError('Token has expired or is invalid'); },
    async verifyTokenHash() { await wait(); },
    async updatePassword() { await wait(); },
    async signOut() { localStorage.removeItem(SESSION); emit('SIGNED_OUT'); },
    resetDemo() { localStorage.removeItem(STORE); db = load(); },
    async me() { await wait(120); return me() ? clone(me()) : null; },
    async getSettings() { await wait(120); return clone(db.settings); },
    async getBranding() { return { app_name: db.settings.app_name, logo_data: db.settings.logo_data }; },
    // Demo mode is one sample company with every feature switched on, and no owner screen.
    async myAccess() { return { is_platform_admin: false, company: { name: db.settings.company_name || 'Demo company', code: 'demo', status: 'active', plan: 'demo' }, features: ALL_ON }; },
    async listCompanies() { throw new DemoError('The owner screen needs the live database.'); },
    async createCompany() { throw new DemoError('The owner screen needs the live database.'); },
    async updateCompany() { throw new DemoError('The owner screen needs the live database.'); },
    async listPackages() { throw new DemoError('The owner screen needs the live database.'); },
    async savePackage() { throw new DemoError('The owner screen needs the live database.'); },
    async deletePackage() { throw new DemoError('The owner screen needs the live database.'); },
    async platformBranding() { return { app_name: db.settings.app_name, logo_data: db.settings.logo_data, is_product: true }; },
    async savePlatformBranding() { throw new DemoError('The owner screen needs the live database.'); },
    async saveSettings(s) { requireHr(); await wait(); db.settings = { ...db.settings, ...s }; save(); return clone(db.settings); },
    async listOffices() { await wait(100); return clone(db.offices); },
    async saveOffice(o) {
      requireHr(); await wait();
      const row = { ...o, lat: Number(o.lat), lng: Number(o.lng), radius_m: Number(o.radius_m), active: o.active !== false };
      if (o.id) db.offices = db.offices.map((x) => (x.id === o.id ? row : x)); else db.offices.push({ ...row, id: ++db.seq });
      save(); return row;
    },
    async deleteOffice(id) { requireHr(); await wait(); db.offices = db.offices.filter((o) => o.id !== id); save(); },
    async listHolidays() { await wait(100); return clone(db.holidays); },
    async saveHoliday(h) { requireHr(); await wait(); db.holidays = [...db.holidays.filter((x) => x.date !== h.date), h].sort((a, b) => a.date.localeCompare(b.date)); save(); return h; },
    async deleteHoliday(date) { requireHr(); await wait(); db.holidays = db.holidays.filter((h) => h.date !== date); save(); },
    async saveHolidays(list) { requireHr(); await wait(); const m = new Map(db.holidays.map((h) => [h.date, h])); list.forEach((h) => m.set(h.date, { date: h.date, name: h.name })); db.holidays = [...m.values()].sort((a, b) => a.date.localeCompare(b.date)); save(); return list; },
    async listEmployees() { await wait(); return clone(isHr() ? db.employees : db.employees.filter((e) => e.id === uid())); },
    async saveEmployee(e) {
      requireHr(); await wait();
      const row = blankToNull(Object.fromEntries(EMP_FIELDS.map((k) => [k, e[k]])));
      row.email = row.email.trim().toLowerCase(); row.pan = row.pan ? row.pan.toUpperCase() : null;
      if (db.employees.some((x) => x.id !== e.id && x.emp_code === row.emp_code)) throw new DemoError('duplicate key emp_code');
      if (db.employees.some((x) => x.id !== e.id && x.email === row.email)) throw new DemoError('duplicate key email');
      if (e.id) db.employees = db.employees.map((x) => (x.id === e.id ? { ...x, ...row } : x));
      else db.employees.push({ ...row, id: 'emp-' + ++db.seq });
      save(); return row;
    },
    async listAttendance({ from, to, employeeId } = {}) {
      await wait();
      return clone(db.attendance.filter((a) => (isHr() || a.employee_id === uid()) && (!from || a.work_date >= from) && (!to || a.work_date <= to) && (!employeeId || a.employee_id === employeeId)));
    },
    async punch({ lat, lng, accuracy, lateReason, modeId, note }) {
      await wait(500);
      const emp = me(); const today = todayIST();
      const existing = db.attendance.find((a) => a.employee_id === emp.id && a.work_date === today);
      const mode = !existing?.in_time && modeId ? (db.workModes || []).find((m) => m.id === modeId) : null;
      let late = { late: 0, needsReason: false };
      if (!existing?.in_time) {
        late = lateCheck({ inTime: new Date().toISOString(), settings: db.settings, attendance: db.attendance, employeeId: emp.id, today });
        if (late.needsReason && (lateReason || '').trim().length < 3) throw new DemoError(`LATE_REASON_REQUIRED: You are ${late.late} min late today. Add a reason — HR will review it.`);
      }
      const lateFields = late.late ? { late_minutes: late.late, late_reason: lateReason?.trim() || null, late_status: late.needsReason ? 'pending' : null } : { late_minutes: 0 };
      const modeFields = mode ? { work_mode_id: mode.id, work_note: note || null, mode_status: mode.needs_approval ? 'pending' : null } : {};
      const usesMode = mode || existing?.work_mode_id;
      let near = lat != null ? nearestOffice(lat, lng, accuracy, db.offices) : null;
      let simulated = false;
      if (usesMode) near = { office: { id: null, name: (mode || (db.workModes || []).find((m) => m.id === existing.work_mode_id))?.name }, distance: null, inside: true };
      else if (!near?.inside) { // Demo: pretend you're at the office so every screen can be tried from anywhere.
        const o = db.offices[0]; near = { office: o, distance: 24, inside: true }; simulated = true; lat = o.lat; lng = o.lng;
      }
      let row = db.attendance.find((a) => a.employee_id === emp.id && a.work_date === today);
      const now = new Date().toISOString();
      let action;
      if (!row) { row = { id: ++db.seq, employee_id: emp.id, work_date: today, in_time: now, in_lat: lat, in_lng: lng, in_accuracy_m: accuracy, in_distance_m: near.distance, in_office_id: near.office.id, out_time: null, ...lateFields, ...modeFields }; db.attendance.push(row); action = 'in'; }
      else if (!row.in_time) { Object.assign(row, { in_time: now, in_lat: lat, in_lng: lng, in_distance_m: near.distance, in_office_id: near.office.id, ...lateFields, ...modeFields }); action = 'in'; }
      else if (!row.out_time) { Object.assign(row, { out_time: now, out_lat: lat, out_lng: lng, out_distance_m: near.distance, out_office_id: near.office.id }); action = 'out'; }
      else throw new DemoError('You have already punched out today. See you tomorrow!');
      save();
      return { action, time: now, office: near.office.name, distance_m: near.distance, simulated, late_minutes: row.late_minutes, late_status: row.late_status, mode_status: row.mode_status, row: clone(row) };
    },
    async decideLate(id, approve) {
      requireHr(); await wait();
      const a = db.attendance.find((x) => x.id === id && x.late_status === 'pending');
      if (!a) throw new DemoError('That late arrival has already been decided.');
      a.late_status = approve ? 'approved' : 'rejected'; save(); return clone(a);
    },
    async decideMode(id, approve) {
      requireHr(); await wait();
      const a = db.attendance.find((x) => x.id === id && x.mode_status === 'pending');
      if (!a) throw new DemoError('That day has already been decided.');
      a.mode_status = approve ? 'approved' : 'rejected'; save(); return clone(a);
    },
    async listWorkModes() { await wait(80); return clone(db.workModes || []); },
    async saveWorkMode(m) { requireHr(); await wait(); db.workModes = db.workModes || []; if (m.id) db.workModes = db.workModes.map((x) => (x.id === m.id ? { ...x, ...m } : x)); else db.workModes.push({ ...m, id: ++db.seq, active: m.active !== false }); save(); return m; },
    async deleteWorkMode(id) { requireHr(); await wait(); db.workModes = (db.workModes || []).filter((m) => m.id !== id); save(); },
    async listRegularisations({ employeeId } = {}) { await wait(); return clone((db.regs || []).filter((x) => (isHr() || x.employee_id === uid()) && (!employeeId || x.employee_id === employeeId)).sort((a, b) => b.work_date.localeCompare(a.work_date))); },
    async requestRegularisation(r) {
      await wait();
      if (r.work_date > todayIST()) throw new DemoError('You can only regularise today or earlier days.');
      if (!(r.out_time > r.in_time)) throw new DemoError('The out time must be after the in time.');
      if ((r.reason || '').trim().length < 3) throw new DemoError('Add a reason so HR can approve it.');
      db.regs = db.regs || [];
      if (db.regs.some((x) => x.employee_id === uid() && x.work_date === r.work_date && x.status === 'pending')) throw new DemoError('You already have a request waiting for this date.');
      const row = { ...r, id: ++db.seq, employee_id: uid(), status: 'pending', created_at: new Date().toISOString() }; db.regs.push(row); save(); return clone(row);
    },
    async cancelRegularisation(id) { await wait(); const x = (db.regs || []).find((y) => y.id === id && y.employee_id === uid() && y.status === 'pending'); if (x) x.status = 'cancelled'; save(); },
    async decideRegularisation(id, approve) {
      requireHr(); await wait();
      const x = (db.regs || []).find((y) => y.id === id && y.status === 'pending');
      if (!x) throw new DemoError('That request is no longer waiting.');
      x.status = approve ? 'approved' : 'rejected';
      if (approve) {
        const at = (t) => new Date(`${x.work_date}T${t}:00+05:30`).toISOString();
        let row = db.attendance.find((a) => a.employee_id === x.employee_id && a.work_date === x.work_date);
        if (!row) { row = { id: ++db.seq, employee_id: x.employee_id, work_date: x.work_date }; db.attendance.push(row); }
        Object.assign(row, { in_time: row.in_time || at(x.in_time), out_time: at(x.out_time), regularised: true });
      }
      db.notes = [...(db.notes || []), { id: ++db.seq, employee_id: x.employee_id, title: approve ? 'Attendance regularised' : 'Regularisation not approved', body: `${x.work_date} · ${x.in_time} – ${x.out_time}`, created_at: new Date().toISOString() }];
      save(); return clone(x);
    },
    async listProfileChanges({ employeeId } = {}) { await wait(); return clone((db.pcr || []).filter((x) => (isHr() || x.employee_id === uid()) && (!employeeId || x.employee_id === employeeId))); },
    async requestProfileChange(changes, proof) {
      await wait();
      const clean = Object.fromEntries(Object.entries(changes).filter(([k, v]) => ['email', 'mobile', 'address'].includes(k) && String(v || '').trim()));
      if (!Object.keys(clean).length) throw new DemoError('Enter at least one change.');
      if (clean.mobile && !/^\d{10}$/.test(clean.mobile)) throw new DemoError('Mobile must be 10 digits.');
      db.pcr = db.pcr || [];
      if (db.pcr.some((x) => x.employee_id === uid() && x.status === 'pending')) throw new DemoError('You already have a change waiting for HR.');
      const row = { id: ++db.seq, employee_id: uid(), changes: clean, proof_path: proof ? `demo/${proof.name}` : null, status: 'pending', created_at: new Date().toISOString() };
      db.pcr.push(row); save(); return clone(row);
    },
    async decideProfileChange(id, approve, note) {
      requireHr(); await wait();
      const x = (db.pcr || []).find((y) => y.id === id && y.status === 'pending');
      if (!x) throw new DemoError('That request is no longer waiting.');
      x.status = approve ? 'approved' : 'rejected'; x.hr_note = note || null;
      if (approve) { const e = db.employees.find((y) => y.id === x.employee_id); Object.assign(e, { ...(x.changes.email ? { email: x.changes.email.toLowerCase() } : {}), ...(x.changes.mobile ? { mobile: x.changes.mobile } : {}), ...(x.changes.address ? { address: x.changes.address } : {}) }); }
      db.notes = [...(db.notes || []), { id: ++db.seq, employee_id: x.employee_id, title: approve ? 'Your profile has been updated' : 'Profile change not approved', body: note || (approve ? 'HR approved your change.' : 'Contact HR for details.'), created_at: new Date().toISOString() }];
      save(); return clone(x);
    },
    async fileUrl(bucket, path) { const d = (db.companyDocs || []).find((x) => x.file_path === path); return d?.data_url || 'data:text/plain,Demo%20file'; },
    async fileBytes(bucket, path) { const d = (db.companyDocs || []).find((x) => x.file_path === path); const url = d?.data_url || 'data:text/plain,Demo%20file'; return new Uint8Array(await (await fetch(url)).arrayBuffer()); },
    async getLetterhead() { await wait(80); return db.letterhead ? clone(db.letterhead) : null; },
    async saveLetterhead({ template, file }) {
      requireHr(); await wait();
      db.letterhead = { template, file_name: template.file_name || file?.name || '', file_path: null, updated_at: new Date().toISOString() };
      save(); // if the browser's storage is full it stays only until the page reloads
      return clone(db.letterhead);
    },
    async removeLetterhead() { requireHr(); await wait(); db.letterhead = null; save(); },
    async listNotifications() { await wait(80); return clone((db.notes || []).filter((n) => n.employee_id === uid()).sort((a, b) => b.created_at.localeCompare(a.created_at))); },
    async markNotificationsRead(ids) { (db.notes || []).forEach((n) => { if (ids.includes(n.id)) n.read_at = new Date().toISOString(); }); save(); },
    async listCompanyDocs() { await wait(); return clone((db.companyDocs || []).map(({ data_url: _d, ...d }) => d)); },
    async uploadCompanyDoc({ file, title, category, onboarding }) {
      requireHr(); await wait();
      const data_url = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(file); });
      const row = { id: ++db.seq, title, category, onboarding: !!onboarding, file_path: `demo-${db.seq}-${file.name}`, file_name: file.name, size_bytes: file.size, data_url, created_at: new Date().toISOString() };
      db.companyDocs = [...(db.companyDocs || []), row]; save(); return row;
    },
    async updateCompanyDoc(d) { requireHr(); await wait(); db.companyDocs = (db.companyDocs || []).map((x) => (x.id === d.id ? { ...x, title: d.title, category: d.category, onboarding: !!d.onboarding } : x)); save(); },
    async deleteCompanyDoc(d) { requireHr(); await wait(); db.companyDocs = (db.companyDocs || []).filter((x) => x.id !== d.id); save(); },
    async queueEmail(payload) { requireHr(); await wait(); const row = { id: ++db.seq, kind: 'email', payload, status: 'queued', created_at: new Date().toISOString() }; db.outbox = [row, ...(db.outbox || [])]; save(); return row; },
    async queuePayslips(payload) { requireHr(); await wait(); const row = { id: ++db.seq, kind: 'payslips', payload, status: 'queued', created_at: new Date().toISOString() }; db.outbox = [row, ...(db.outbox || [])]; save(); return row; },
    async listOutbox() { await wait(80); return clone(db.outbox || []); },
    async importAttendance({ attendance, leaves }) {
      requireHr(); await wait(400);
      for (const a of attendance) { const i = db.attendance.findIndex((x) => x.employee_id === a.employee_id && x.work_date === a.work_date); if (i >= 0) db.attendance[i] = { ...db.attendance[i], ...a }; else db.attendance.push({ ...a, id: ++db.seq }); }
      for (const l of leaves) db.leaves.push({ ...l, id: ++db.seq, created_at: new Date().toISOString() });
      save(); return { attendance: attendance.length, leaves: leaves.length };
    },
    async correctAttendance({ employee_id, work_date, status, reason }) {
      requireHr(); await wait();
      if (status && (!reason || reason.trim().length < 3)) throw new DemoError('Add a reason (at least 3 characters) so the change is on record.');
      let row = db.attendance.find((a) => a.employee_id === employee_id && a.work_date === work_date);
      if (!row) { row = { id: ++db.seq, employee_id, work_date, in_time: null, out_time: null }; db.attendance.push(row); }
      Object.assign(row, { override_status: status || null, override_reason: status ? reason : null, override_at: new Date().toISOString() });
      save(); return clone(row);
    },
    async listLeaves({ employeeId } = {}) {
      await wait();
      return clone(db.leaves.filter((l) => (isHr() || l.employee_id === uid()) && (!employeeId || l.employee_id === employeeId)).sort((a, b) => b.from_date.localeCompare(a.from_date)));
    },
    async applyLeave(req) {
      await wait(400);
      const emp = me();
      const v = validateLeaveRequest({ req: { ...req, employee_id: emp.id }, employee: emp, leaves: db.leaves, settings: db.settings, holidays: db.holidays, attendance: db.attendance });
      if (!v.ok) throw new DemoError(v.error);
      const mk = (from, to, paid, days, reason) => db.leaves.push({ id: ++db.seq, employee_id: emp.id, from_date: from, to_date: to, half_day: !!req.half_day, paid, days, reason, status: 'pending', created_at: new Date().toISOString() });
      if (v.paidDays > 0) mk(req.from_date, v.paidTo, true, v.paidDays, req.reason || '');
      if (v.unpaidDays > 0) mk(v.paidTo ? addDays(v.paidTo, 1) : req.from_date, req.to_date, false, v.unpaidDays, (req.reason || '') + (req.paid ? ' (no paid leave left — unpaid)' : ''));
      save(); return { paid_days: v.paidDays, unpaid_days: v.unpaidDays };
    },
    async cancelLeave(id) {
      await wait();
      const l = db.leaves.find((x) => x.id === id && x.employee_id === uid() && x.status === 'pending');
      if (!l) throw new DemoError('Only your own requests that are still waiting for HR can be cancelled.');
      l.status = 'cancelled'; save(); return clone(l);
    },
    async decideLeave(id, approve) {
      requireHr(); await wait();
      const l = db.leaves.find((x) => x.id === id && x.status === 'pending');
      if (!l) throw new DemoError('That request is no longer waiting — it may have been cancelled.');
      l.status = approve ? 'approved' : 'rejected'; l.decided_at = new Date().toISOString(); save(); return clone(l);
    },
    async leaveBalance(employeeId) {
      await wait(150);
      const emp = db.employees.find((e) => e.id === (employeeId || uid()));
      return leaveSummary({ employee: emp, leaves: db.leaves, settings: db.settings, holidays: db.holidays, attendance: db.attendance });
    },
    async teamBirthdays() { await wait(100); return db.employees.filter((e) => e.active && e.dob).map((e) => ({ employee_id: e.id, full_name: e.full_name, designation: e.designation, department: e.department, birthday: e.dob.slice(5) })); },
    async listAdjustments(ym) { await wait(100); return clone(db.adjustments.filter((a) => a.month === ym + '-01' && (isHr() || a.employee_id === uid()))); },
    async saveAdjustment(a) {
      requireHr(); await wait(150);
      db.adjustments = [...db.adjustments.filter((x) => !(x.employee_id === a.employee_id && x.month === a.month)), a]; save(); return a;
    },
    async savePayslips(ym, slips) { requireHr(); await wait(400); db.published = { ...(db.published || {}), [ym]: true }; save(); return slips; },
    async listDocuments() { requireHr(); await wait(); return clone(db.documents || []); },
    async saveDocument(d) { requireHr(); await wait(); const row = { ...d, id: ++db.seq, created_at: new Date().toISOString() }; db.documents = [row, ...(db.documents || [])]; save(); return row; },
    async listPayslips({ employeeId } = {}) {
      await wait();
      // Demo: slips for every finished month since go-live, as the monthly job would have made.
      const today = todayIST(); const last = prevMonth(monthOf(today));
      const out = [];
      for (const e of db.employees.filter((x) => x.active && (isHr() || x.id === uid()) && (!employeeId || x.id === employeeId))) {
        for (let m = last, i = 0; i < 6; m = addMonths(m, -1), i++) {
          if (m < monthOf(db.settings.go_live_date) || m < monthOf(e.joining_date)) break;
          const data = buildPayslip({ employee: e, ym: m, attendance: db.attendance, leaves: db.leaves, holidays: db.holidays, settings: db.settings, adjustment: db.adjustments.find((a) => a.employee_id === e.id && a.month === m + '-01'), today });
          out.push({ id: `${e.id}-${m}`, employee_id: e.id, month: m + '-01', data, net_pay: data.net_pay, emailed_at: addDays(addMonths(m, 1) + '-05', 0) + 'T03:30:00Z' });
        }
      }
      return out;
    },
  };
  return api;
}

export const api = IS_DEMO ? demoApi() : liveApi();
export { fmtDistance };
