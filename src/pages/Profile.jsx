import { useState } from 'react';
import { useRef } from 'react';
import { Monitor, Moon, Sun, KeyRound, LogOut, RotateCcw, Wallet, CalendarDays, BookOpen, PencilLine, Paperclip, Link2 } from 'lucide-react';
import { useAsync } from '../components/hooks.js';
import { Field, LeaveStatus } from '../components/ui.jsx';
import { Link } from 'react-router-dom';
import { useApp } from '../components/AppContext.jsx';
import { useToast } from '../components/Toast.jsx';
import { PageHeader, Avatar, Segmented, TextInput } from '../components/ui.jsx';
import Modal from '../components/Modal.jsx';
import { api, friendlyError, IS_DEMO } from '../data/api.js';
import { fmtDate } from '../lib/dates.js';
import { maskAadhaar } from '../lib/validate.js';
import { inr } from '../lib/money.js';
import { isHrRole, roleLabel } from '../lib/roles.js';
import ComplianceList from '../components/ComplianceList.jsx';
import PanReveal from '../components/PanReveal.jsx';
import { EMPLOYEE_GROUPS, itemsFor, progress } from '../lib/compliance.js';
import { hasFeature } from '../lib/features.js';

export default function Profile() {
  const { me, theme, setTheme, signOut, features } = useApp();
  const toast = useToast();
  const [pwOpen, setPwOpen] = useState(false);
  const changes = useAsync(() => api.listProfileChanges({ employeeId: me.id }), [me.id]);
  // My joining, PF / ESIC and tax forms (read-only; HR keeps them up to date).
  const google = useAsync(() => api.googleIdentity().catch(() => null), []);
  const myForms = useAsync(() => api.listCompliance({ employeeId: me.id }), [me.id]);
  // PF / ESIC forms show once HR has started them for this person (while they don't apply, they stay hidden).
  const myItems = itemsFor(me).filter((i) => !i.needs || (myForms.data || []).some((r) => r.item_key === i.key && r.status !== 'na'));
  const pending = (changes.data || []).find((c) => c.status === 'pending');
  const [chg, setChg] = useState(null);
  const [proof, setProof] = useState(null);
  const [chgErr, setChgErr] = useState('');
  const proofRef = useRef(null);
  const sendChange = async (e) => {
    e.preventDefault();
    const c = Object.fromEntries(Object.entries(chg).map(([k, v]) => [k, String(v || '').trim()]).filter(([k, v]) => v && v !== String(me[k] || '')));
    if (!Object.keys(c).length) return setChgErr('Change at least one field.');
    if (c.address && !proof) return setChgErr('Attach a proof of address, e.g. an electricity bill.');
    setBusy(true); setChgErr('');
    try { await api.requestProfileChange(c, proof, me.id); toast.success('Change request sent to HR', { detail: 'You’ll see a notification on Home once HR has updated your profile.' }); setChg(null); setProof(null); changes.reload(); }
    catch (x) { setChgErr(friendlyError(x)); } finally { setBusy(false); }
  };
  const [pw, setPw] = useState(''); const [pw2, setPw2] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);

  const changePw = async (e) => {
    e.preventDefault();
    if (pw.length < 8) return setErr('Use at least 8 characters.');
    if (pw !== pw2) return setErr('The two passwords don’t match.');
    setBusy(true); setErr('');
    try { await api.updatePassword(pw); toast.success('Password changed'); setPwOpen(false); setPw(''); setPw2(''); }
    catch (x) { setErr(friendlyError(x)); } finally { setBusy(false); }
  };

  const rows = [
    ['Employee ID', me.emp_code], ['Work email', me.email], ['Mobile', me.mobile || '—'], ['Date of birth', fmtDate(me.dob)],
    ['Joining date', fmtDate(me.joining_date)], ['Department', me.department || '—'], ['Designation', me.designation || '—'],
    ['PAN', <PanReveal key="pan" employeeId={me.id} pan={me.pan} canReveal />], ['Aadhaar', maskAadhaar(me.aadhaar)], ['Bank account', me.bank_account ? `•••• ${String(me.bank_account).slice(-4)}` : '—'], ['IFSC', me.ifsc || '—'], ['UAN (PF)', me.uan || '—'], ['ESIC number', me.esic_no || '—'], ['Address', me.address || '—'], ['Monthly salary', inr(me.monthly_salary)],
  ];

  return (
    <div className="max-w-3xl">
      <PageHeader title="My profile" />
      <section className="card p-5 sm:p-6 flex items-center gap-4 mb-5">
        <Avatar name={me.full_name} size={64} />
        <div className="min-w-0">
          <div className="font-display font-extrabold text-xl">{me.full_name}</div>
          <div className="text-muted">{me.designation}{isHrRole(me.role) && ` · ${roleLabel(me.role)}`}</div>
        </div>
      </section>

      <div className="grid gap-5 md:grid-cols-[1.3fr_1fr]">
        <section className="card overflow-hidden">
          <h2 className="section-title px-5 pt-5 pb-1">Details</h2>
          <div className="px-5 pb-3 flex flex-wrap items-center gap-2 justify-between">
            <p className="text-[13px] text-muted">{pending ? 'Your change request is waiting for HR.' : 'You can update your email, mobile and address. Other changes: ask HR.'}</p>
            {pending ? <LeaveStatus status="pending" /> : <button className="btn-outline !min-h-[38px] text-sm" onClick={() => { setChg({ email: me.email, mobile: me.mobile || '', address: me.address || '' }); setChgErr(''); }}><PencilLine className="w-4 h-4" />Request a change</button>}
          </div>
          <dl className="divide-y divide-line/60">
            {rows.map(([k, v]) => <div key={k} className="flex justify-between gap-4 px-5 py-3 text-[15px]"><dt className="text-muted shrink-0">{k}</dt><dd className="font-medium text-right break-all num">{v}</dd></div>)}
          </dl>
        </section>

        <div className="space-y-5">
          <section className="card-flat p-5">
            <h2 className="section-title mb-3">Appearance</h2>
            <Segmented id="theme" className="w-full" value={theme} onChange={setTheme} options={[
              { value: 'system', label: <><Monitor className="w-4 h-4" />Auto</> },
              { value: 'light', label: <><Sun className="w-4 h-4" />Light</> },
              { value: 'dark', label: <><Moon className="w-4 h-4" />Dark</> },
            ]} />
            <p className="hint">Dark is the default. Auto follows your phone or computer setting.</p>
          </section>
          <section className="card p-2">
            <Link to="/payslips" className="flex items-center gap-3 px-3 min-h-[48px] rounded-xl hover:bg-surface-2"><Wallet className="w-5 h-5 text-muted" />Payslips</Link>
            <Link to="/attendance" className="flex items-center gap-3 px-3 min-h-[48px] rounded-xl hover:bg-surface-2"><CalendarDays className="w-5 h-5 text-muted" />My attendance</Link>
            <Link to="/policies" className="flex items-center gap-3 px-3 min-h-[48px] rounded-xl hover:bg-surface-2"><BookOpen className="w-5 h-5 text-muted" />Policies</Link>
            <button onClick={() => setPwOpen(true)} className="w-full flex items-center gap-3 px-3 min-h-[48px] rounded-xl hover:bg-surface-2 text-left"><KeyRound className="w-5 h-5 text-muted" />Change password</button>
            {/* Google: sign in with a Gmail too (Google doesn't allow this inside the Android app) */}
            {!IS_DEMO && !/PerpetualHRMSApp/.test(navigator.userAgent) && (google.data
              ? <div className="flex items-center gap-3 px-3 min-h-[48px] text-[15px]"><Link2 className="w-5 h-5 text-present" /><span className="min-w-0 truncate">Google linked: {google.data.identity_data?.email || 'Gmail'}</span></div>
              : <button onClick={async () => { try { await api.linkGoogle(); } catch (x) { toast.error('Couldn’t link Google', { detail: friendlyError(x) }); } }} className="w-full flex items-center gap-3 px-3 min-h-[48px] rounded-xl hover:bg-surface-2 text-left"><Link2 className="w-5 h-5 text-muted" />Link Google account (Gmail)</button>)}
            {IS_DEMO && <button onClick={() => { api.resetDemo(); window.location.reload(); }} className="w-full flex items-center gap-3 px-3 min-h-[48px] rounded-xl hover:bg-surface-2 text-left"><RotateCcw className="w-5 h-5 text-muted" />Reset demo data</button>}
            <button onClick={signOut} className="w-full flex items-center gap-3 px-3 min-h-[48px] rounded-xl hover:bg-absent/[0.06] text-absent text-left"><LogOut className="w-5 h-5" />Sign out</button>
          </section>
        </div>
      </div>

      {hasFeature(features, 'compliance') && myForms.data && (
        <div className="mt-5">
          <div className="flex items-center justify-between gap-3 mb-3"><h2 className="section-title">My forms and documents</h2><span className="text-[13px] text-muted num">{progress(myItems, myForms.data).pct}% complete</span></div>
          <p className="hint !mt-0 mb-3">Forms the law needs from you (PF, ESIC, gratuity nomination, tax). If something is still “To do”, give it to HR.</p>
          <ComplianceList items={myItems} groups={EMPLOYEE_GROUPS} records={myForms.data} readOnly />
        </div>
      )}

      <Modal open={!!chg} onClose={() => setChg(null)} title="Request a profile change" subtitle="HR checks and approves the change. You’ll be notified when it’s done."
        footer={<><button className="btn-ghost" onClick={() => setChg(null)}>Cancel</button><button form="chg-form" className="btn-primary" disabled={busy}>{busy ? 'Sending…' : 'Send to HR'}</button></>}>
        {chg && (
          <form id="chg-form" onSubmit={sendChange} className="space-y-4 pb-2">
            <TextInput label="Email" name="chg-email" type="email" value={chg.email} onChange={(e) => setChg((x) => ({ ...x, email: e.target.value }))} hint="Changing this changes the email you sign in with." />
            <TextInput label="Mobile" name="chg-mobile" inputMode="numeric" maxLength={10} value={chg.mobile} onChange={(e) => setChg((x) => ({ ...x, mobile: e.target.value.replace(/\D/g, '') }))} />
            <Field label="Address" htmlFor="chg-address"><textarea id="chg-address" className="input py-2.5 min-h-[76px]" value={chg.address} onChange={(e) => setChg((x) => ({ ...x, address: e.target.value }))} /></Field>
            <div>
              <input ref={proofRef} type="file" accept=".pdf,.png,.jpg,.jpeg" className="hidden" onChange={(e) => setProof(e.target.files?.[0] || null)} />
              <button type="button" className="btn-outline w-full" onClick={() => proofRef.current?.click()}><Paperclip className="w-4 h-4" />{proof ? proof.name : 'Attach proof of address'}</button>
              <p className="hint">Needed for an address change — e.g. an electricity bill. PDF or photo.</p>
            </div>
            {chgErr && <p className="err" role="alert">{chgErr}</p>}
          </form>
        )}
      </Modal>
      <Modal open={pwOpen} onClose={() => setPwOpen(false)} title="Change password">
        <form onSubmit={changePw} className="space-y-4 pb-4">
          <TextInput label="New password" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} hint="At least 8 characters." />
          <TextInput label="Type it again" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} error={err} />
          <button className="btn-primary w-full" disabled={busy}>{busy ? 'Saving…' : 'Save new password'}</button>
        </form>
      </Modal>
    </div>
  );
}
