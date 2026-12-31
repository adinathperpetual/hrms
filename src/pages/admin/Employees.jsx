import { useMemo, useState } from 'react';
import { Search, Plus, Download, Users, ChevronRight, FileSpreadsheet } from 'lucide-react';
import ImportDialog from '../../components/ImportDialog.jsx';
import OnboardingEmail from '../../components/OnboardingEmail.jsx';
import * as importers from '../../lib/importers.js';
import { useApp } from '../../components/AppContext.jsx';
import { hasFeature } from '../../lib/features.js';
import { useAsync } from '../../components/hooks.js';
import { useToast } from '../../components/Toast.jsx';
import { PageHeader, Avatar, ErrorNote, SkeletonRows, EmptyState, TextInput, Select, Toggle, Segmented } from '../../components/ui.jsx';
import Modal from '../../components/Modal.jsx';
import { api, friendlyError } from '../../data/api.js';
import { validateEmployee, maskAadhaar, isMaskedPan } from '../../lib/validate.js';
import { saveWorkbook } from '../../components/download.js';
import { inr } from '../../lib/money.js';
import { fmtDate, todayIST } from '../../lib/dates.js';
import { isAdminRole, roleLabel, ROLE_LABELS, ROLE_HINTS, canSeeFullPan } from '../../lib/roles.js';

const BLANK = { emp_code: '', full_name: '', email: '', mobile: '', dob: '', joining_date: todayIST(), aadhaar: '', pan: '', bank_account: '', ifsc: '', uan: '', esic_no: '', reports_to: '', address: '', department: '', designation: '', monthly_salary: '', opening_leave: 0, role: 'employee', active: true, payroll_access: false };

function EmployeeForm({ open, initial, onClose, onSaved, existing, onWelcome }) {
  const toast = useToast();
  const { me, reloadBase, features } = useApp();
  const canWelcome = hasFeature(features, 'onboarding_email'); // the company's package may not include the welcome email
  const [f, setF] = useState(initial);
  const [err, setErr] = useState({});
  const [busy, setBusy] = useState(false);
  const [welcome, setWelcome] = useState(!initial.id && canWelcome);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e?.target ? e.target.value : e }));
  const depts = [...new Set(existing.map((e) => e.department).filter(Boolean))];

  // PAN arrives masked (ABC****34F). HR Admin and Payroll can fetch the full one (logged);
  // typing a new PAN replaces it, leaving the masked value keeps the stored one.
  const [panBusy, setPanBusy] = useState(false);
  const showFullPan = async () => {
    setPanBusy(true);
    try { const v = await api.revealPan(f.id); if (v) setF((x) => ({ ...x, pan: v })); }
    catch (x) { toast.error('Couldn’t show the full PAN', { detail: friendlyError(x) }); } finally { setPanBusy(false); }
  };
  const panMasked = isMaskedPan(f.pan);

  const submit = async (e) => {
    e.preventDefault();
    const v = validateEmployee(f);
    if (panMasked && f.pan !== initial.pan) v.pan = 'Type the full PAN, or leave it as it was.';
    if (existing.some((x) => x.id !== f.id && x.emp_code.toLowerCase() === f.emp_code.trim().toLowerCase())) v.emp_code = 'Another employee already has this ID.';
    if (existing.some((x) => x.id !== f.id && x.email.toLowerCase() === f.email.trim().toLowerCase())) v.email = 'Another employee already uses this email.';
    const pe = (f.personal_email || '').trim().toLowerCase();
    if (pe && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(pe)) v.personal_email = 'Enter a valid email, e.g. name@gmail.com';
    else if (pe && pe === f.email.trim().toLowerCase()) v.personal_email = 'This is the same as the sign-in email.';
    else if (pe && existing.some((x) => x.id !== f.id && [x.email, x.personal_email].some((m) => (m || '').toLowerCase() === pe))) v.personal_email = 'Another employee already uses this email.';
    setErr(v);
    if (Object.keys(v).length) { toast.error('Please fix the highlighted fields'); return; }
    setBusy(true);
    try {
      await api.saveEmployee({ ...f, emp_code: f.emp_code.trim(), full_name: f.full_name.trim(), monthly_salary: Number(f.monthly_salary), opening_leave: Number(f.opening_leave || 0) });
      toast.success(f.id ? 'Employee updated' : 'Employee added', { detail: f.id ? f.full_name : `${f.full_name} can now create a login with ${f.email.trim().toLowerCase()} (“First time” on the sign-in screen).` });
      if (f.id === me.id) reloadBase();
      onSaved(); onClose();
      if (welcome) onWelcome?.({ ...f, email: f.email.trim().toLowerCase() });
    } catch (x) { toast.error('Couldn’t save', { detail: friendlyError(x) }); } finally { setBusy(false); }
  };

  return (
    <Modal open={open} onClose={onClose} wide title={f.id ? `Edit ${initial.full_name}` : 'Add employee'} subtitle={f.id ? `Employee ID ${initial.emp_code}` : 'They’ll be able to create a login with the sign-in email below.'}
      footer={<><button type="button" className="btn-ghost" onClick={onClose}>Cancel</button><button form="emp-form" className="btn-primary min-w-[140px]" disabled={busy}>{busy ? 'Saving…' : f.id ? 'Save changes' : 'Add employee'}</button></>}>
      <form id="emp-form" onSubmit={submit} noValidate className="grid sm:grid-cols-2 gap-4">
        <TextInput label="Employee ID" name="emp_code" value={f.emp_code} onChange={set('emp_code')} error={err.emp_code} placeholder="E014" />
        <TextInput label="Full name" name="full_name" value={f.full_name} onChange={set('full_name')} error={err.full_name} autoComplete="off" />
        <TextInput label="Email (used to sign in)" name="email" type="email" inputMode="email" autoCapitalize="none" value={f.email} onChange={set('email')} error={err.email} hint="Work email or Gmail, whichever the employee uses." className="sm:col-span-2" />
        <TextInput label="Second email (optional)" name="personal_email" type="email" inputMode="email" autoCapitalize="none" value={f.personal_email || ''} onChange={set('personal_email')} error={err.personal_email} hint="Can also be used to sign in, with the same password." className="sm:col-span-2" />
        <TextInput label="Mobile" name="mobile" inputMode="numeric" maxLength={10} value={f.mobile || ''} onChange={(e) => set('mobile')(e.target.value.replace(/\D/g, ''))} error={err.mobile} placeholder="10 digits" />
        <TextInput label="Date of birth" name="dob" type="date" value={f.dob || ''} onChange={set('dob')} />
        <TextInput label="Joining date" name="joining_date" type="date" value={f.joining_date || ''} onChange={set('joining_date')} error={err.joining_date} />
        <TextInput label="Monthly salary (₹)" name="monthly_salary" type="number" inputMode="decimal" min="0" value={f.monthly_salary} onChange={set('monthly_salary')} error={err.monthly_salary} />
        <TextInput label="Aadhaar" name="aadhaar" inputMode="numeric" maxLength={14} value={f.aadhaar || ''} onChange={(e) => set('aadhaar')(e.target.value.replace(/[^\d ]/g, ''))} error={err.aadhaar} placeholder="12 digits" />
        <TextInput label="PAN" name="pan" maxLength={10} autoCapitalize="characters" value={f.pan || ''} onChange={(e) => set('pan')(e.target.value.toUpperCase())} onFocus={(e) => panMasked && e.target.select()} error={err.pan} placeholder="ABCDE1234F"
          hint={panMasked ? (canSeeFullPan(me) ? <>Shown masked. <button type="button" className="underline font-medium" onClick={showFullPan} disabled={panBusy}>{panBusy ? 'Loading…' : 'View full PAN'}</button> (logged). Type a new PAN to replace it.</> : 'Shown masked. Type a new PAN to replace it.') : undefined} />
        <TextInput label="Bank account number" name="bank_account" inputMode="numeric" maxLength={18} value={f.bank_account || ''} onChange={(e) => set('bank_account')(e.target.value.replace(/\D/g, ''))} error={err.bank_account} />
        <TextInput label="IFSC" name="ifsc" maxLength={11} autoCapitalize="characters" value={f.ifsc || ''} onChange={(e) => set('ifsc')(e.target.value.toUpperCase())} error={err.ifsc} placeholder="HDFC0001234" />
        <TextInput label="UAN (PF)" name="uan" inputMode="numeric" maxLength={12} value={f.uan || ''} onChange={(e) => set('uan')(e.target.value.replace(/\D/g, ''))} error={err.uan} placeholder="12 digits" />
        <TextInput label="ESIC number" name="esic_no" inputMode="numeric" maxLength={17} value={f.esic_no || ''} onChange={(e) => set('esic_no')(e.target.value.replace(/\D/g, ''))} error={err.esic_no} />
        <div>
          <TextInput label="Department" name="department" list="depts" value={f.department || ''} onChange={set('department')} />
          <datalist id="depts">{depts.map((d) => <option key={d} value={d} />)}</datalist>
        </div>
        <TextInput label="Designation" name="designation" value={f.designation || ''} onChange={set('designation')} />
        <TextInput label="Address" name="address" value={f.address || ''} onChange={set('address')} className="sm:col-span-2" />
        <TextInput label="Opening paid leave balance" name="opening_leave" type="number" step="0.5" min="0" value={f.opening_leave} onChange={set('opening_leave')} hint="Days carried over from before go-live." />
        {/* Only the admin can change roles; for HR the box is shown but locked (the database blocks it too). */}
        <Select label="Reports to" name="reports_to" value={f.reports_to || ''} onChange={set('reports_to')} hint="A manager can approve leave and attendance for the people who report to them. They never see salary.">
          <option value="">Nobody</option>
          {existing.filter((x) => x.id !== f.id && x.role === 'manager').map((x) => <option key={x.id} value={x.id}>{x.full_name}</option>)}
        </Select>
        <Select label="Role" name="role" value={f.role} onChange={set('role')} disabled={!isAdminRole(me?.role)} hint={isAdminRole(me?.role) ? ROLE_HINTS[f.role] : `${ROLE_HINTS[f.role] || ''} Only an admin can change roles.`}>
          {Object.entries(ROLE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Select>
        {f.role === 'hr' && (
          <div className="sm:col-span-2 rounded-2xl bg-surface-2 px-4 py-1">
            {isAdminRole(me?.role)
              ? <Toggle checked={!!f.payroll_access} onChange={set('payroll_access')} label="Payroll access" hint="Can view full PAN and use “Export unmasked for compliance” on Payroll. Every view and export is logged." />
              : <p className="py-3 text-[15px]"><span className="font-medium">Payroll access: {f.payroll_access ? 'on' : 'off'}</span><span className="block text-[13px] text-muted">Full PAN and the compliance export. Only an admin can change this.</span></p>}
          </div>
        )}
        <div className="sm:col-span-2 rounded-2xl bg-surface-2 px-4 py-1">
          <Toggle checked={f.active} onChange={set('active')} label="Active" hint="Inactive employees can’t sign in and get no payslip." />
        </div>
        <div className="sm:col-span-2 rounded-2xl bg-surface-2 px-4 py-1">
          {canWelcome && <Toggle checked={welcome} onChange={setWelcome} label={f.id ? 'Send the on-boarding email again' : 'Send on-boarding email'} hint="Welcome message with sign-in steps and your on-boarding documents. You can edit it before it goes." />}
        </div>
      </form>
    </Modal>
  );
}

export default function Employees() {
  const toast = useToast();
  const emps = useAsync(() => api.listEmployees(), []);
  const [q, setQ] = useState('');
  const [show, setShow] = useState('active');
  const [edit, setEdit] = useState(null);
  const [imp, setImp] = useState(false);
  const [welcome, setWelcome] = useState(null);

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (emps.data || []).filter((e) => (show === 'all' || (show === 'active') === e.active) && (!s || [e.full_name, e.emp_code, e.email, e.department, e.designation, e.mobile].some((x) => x?.toLowerCase().includes(s))));
  }, [emps.data, q, show]);

  const exportX = async () => { await saveWorkbook((await import('../../lib/report.js')).employeesWorkbook(list), `Employees-${todayIST()}.xlsx`); toast.success('Employee list exported', { detail: `${list.length} people` }); };

  return (
    <div>
      <PageHeader title="Employees" subtitle={emps.data ? `${emps.data.filter((e) => e.active).length} active · only these emails can create a login` : ' '}
        actions={<><button className="btn-outline" onClick={() => setImp(true)}><FileSpreadsheet className="w-4 h-4" />Import</button><button className="btn-outline" onClick={exportX} disabled={!list.length}><Download className="w-4 h-4" />Excel</button><button className="btn-primary" onClick={() => setEdit(BLANK)}><Plus className="w-4 h-4" />Add employee</button></>} />
      <div className="flex flex-wrap gap-3 mb-4">
        <label className="relative flex-1 min-w-[220px]">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-[18px] h-[18px] text-muted" />
          <input className="input !pl-10" type="search" placeholder="Search name, ID, email, department…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search employees" />
        </label>
        <Segmented id="emp-show" value={show} onChange={setShow} options={[{ value: 'active', label: 'Active' }, { value: 'inactive', label: 'Inactive' }, { value: 'all', label: 'All' }]} />
      </div>
      <ErrorNote error={emps.error} onRetry={emps.reload} />
      <section className="card overflow-hidden">
        {!emps.data ? <div className="p-5"><SkeletonRows rows={6} /></div> : list.length === 0 ? (
          <EmptyState icon={Users} title={q ? 'No one matches your search' : 'No employees yet'} action={!q && <button className="btn-primary" onClick={() => setEdit(BLANK)}><Plus className="w-4 h-4" />Add the first employee</button>}>
            {q ? 'Try a different name, ID or department.' : 'Add people here first — only emails in this list can create a login.'}
          </EmptyState>
        ) : (
          <>
            <table className="hidden md:table w-full text-[15px]">
              <thead><tr className="text-left text-[13px] text-muted bg-surface-2 border-b border-line/70"><th className="font-medium px-5 py-3">Employee</th><th className="font-medium px-3">Department</th><th className="font-medium px-3">Joined</th><th className="font-medium px-3">Aadhaar</th><th className="font-medium px-3 text-right">Salary</th><th className="px-3" /></tr></thead>
              <tbody className="divide-y divide-line/60">
                {list.map((e) => (
                  <tr key={e.id} className="hover:bg-surface-2 cursor-pointer" onClick={() => setEdit(e)}>
                    <td className="px-5 py-3"><div className="flex items-center gap-3"><Avatar name={e.full_name} size={36} /><div className="min-w-0"><div className="font-medium flex items-center gap-2">{e.full_name}{e.role !== 'employee' && <span className="pill bg-cobalt-50 text-cobalt dark:bg-cobalt/15 dark:text-cobalt-300 !py-0.5">{roleLabel(e.role)}</span>}{!e.active && <span className="pill bg-ink/5 text-muted !py-0.5">Inactive</span>}</div><div className="text-[13px] text-muted">{e.emp_code} · {e.email}</div></div></div></td>
                    <td className="px-3"><div>{e.department || '—'}</div><div className="text-[13px] text-muted">{e.designation}</div></td>
                    <td className="px-3 num whitespace-nowrap">{fmtDate(e.joining_date)}</td>
                    <td className="px-3 num text-muted whitespace-nowrap">{maskAadhaar(e.aadhaar)}</td>
                    <td className="px-3 text-right num font-medium">{inr(e.monthly_salary)}</td>
                    <td className="px-3 text-right"><button className="btn-ghost !min-h-[36px] text-sm text-cobalt dark:text-cobalt-300" onClick={(ev) => { ev.stopPropagation(); setEdit(e); }}>Edit</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <ul className="md:hidden divide-y divide-line/60">
              {list.map((e) => (
                <li key={e.id}><button className="w-full flex items-center gap-3 px-4 py-3 text-left min-h-[64px]" onClick={() => setEdit(e)}>
                  <Avatar name={e.full_name} size={40} />
                  <div className="flex-1 min-w-0"><div className="font-medium truncate">{e.full_name}{e.role !== 'employee' && <span className="text-cobalt text-[13px] ml-1.5">{roleLabel(e.role)}</span>}</div><div className="text-[13px] text-muted truncate">{e.emp_code} · {e.designation || e.department}</div></div>
                  <ChevronRight className="w-5 h-5 text-muted" />
                </button></li>
              ))}
            </ul>
          </>
        )}
      </section>
      <ImportDialog open={imp} onClose={() => setImp(false)} title="Import employees" subtitle="Add many employees at once from an Excel file. Each can then create a login with their email (work or Gmail)." noun="employee"
        templateName="Employee-import-template.xlsx" makeTemplate={async () => importers.employeeTemplate()}
        parse={(rows) => importers.parseEmployees(rows, emps.data || [])}
        columns={[{ label: 'ID', get: (d) => d.emp_code }, { label: 'Name', get: (d) => d.full_name }, { label: 'Email', get: (d) => d.email }, { label: 'Joined', get: (d) => d.joining_date && fmtDate(d.joining_date) }, { label: 'Salary', get: (d) => d.monthly_salary !== '' && inr(d.monthly_salary) }, { label: 'Role', get: (d) => roleLabel(d.role) }]}
        importRows={async (list) => { let n = 0; try { for (const e of list) { await api.saveEmployee(e); n++; } } finally { emps.reload(); } return n; }} />
      {edit && <EmployeeForm open={!!edit} initial={edit} existing={emps.data || []} onClose={() => setEdit(null)} onSaved={emps.reload} onWelcome={setWelcome} />}
      {welcome && <OnboardingEmail employee={welcome} onClose={() => setWelcome(null)} />}
    </div>
  );
}
