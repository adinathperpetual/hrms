import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { MapPin, Plus, Trash2, Crosshair, ExternalLink, CalendarPlus, Building2, ImageUp, FileSpreadsheet, Palette, Clock, CalendarDays, Mail, CreditCard } from 'lucide-react';
import ImportDialog from '../../components/ImportDialog.jsx';
import LetterheadSettings from '../../components/LetterheadSettings.jsx';
import BillingSection from '../../components/BillingSection.jsx';
import { DefaultMark, PreviewLogo } from '../../components/Logo.jsx';
import { fileToLogo, DEFAULT_APP_NAME } from '../../components/Brand.jsx';
import { useApp } from '../../components/AppContext.jsx';
import { useAsync, getFreshPosition } from '../../components/hooks.js';
import { useToast } from '../../components/Toast.jsx';
import { PageHeader, TextInput, Field, Toggle, Select, EmptyState, SkeletonRows } from '../../components/ui.jsx';
import Modal from '../../components/Modal.jsx';
import { api, friendlyError } from '../../data/api.js';
import { DAY_SHORT, fmtDate, dayName, todayIST } from '../../lib/dates.js';
import { isEmail, isIpRange } from '../../lib/validate.js';
import { SIGN_OFF_EXAMPLES } from '../../lib/signOff.js';
import { isSettingsAdminRole } from '../../lib/roles.js';
import * as importers from '../../lib/importers.js';

export const ONBOARDING_DEFAULT = `Dear {first_name},

Welcome to {company}! We are delighted to have you join us as {designation} from {joining_date}.

Your employee ID is {employee_id}. To set up your account on our HR app:
1. Open {app_link}
2. Tap “First time” and enter {email}
3. Choose a password, then confirm it from the email you receive.

You can punch in, apply for leave and download your payslips from the app. Our company policies and on-boarding documents are attached — please read them before your first day.

Warm regards,
HR Team, {company}`;

function WorkModes() {
  const toast = useToast();
  const modes = useAsync(() => api.listWorkModes(), []);
  const [f, setF] = useState({ name: '', needs_approval: true });
  const add = async (e) => {
    e.preventDefault();
    if (!f.name.trim()) return toast.error('Give the option a name, e.g. Client visit');
    try { await api.saveWorkMode({ ...f, active: true }); toast.success('Option added', { detail: `${f.name} now shows when employees punch in.` }); setF({ name: '', needs_approval: true }); modes.reload(); }
    catch (x) { toast.error('Couldn’t add it', { detail: friendlyError(x) }); }
  };
  const update = async (m, patch) => { try { await api.saveWorkMode({ ...m, ...patch }); modes.reload(); } catch (x) { toast.error('Couldn’t update', { detail: friendlyError(x) }); } };
  const remove = async (m) => { if (!window.confirm(`Remove “${m.name}”?`)) return; try { await api.deleteWorkMode(m.id); modes.reload(); } catch (x) { toast.error('Couldn’t remove', { detail: friendlyError(x) }); } };
  return (
    <section className="card overflow-hidden self-start">
      <div className="px-5 pt-5 pb-2"><h2 className="section-title">Punch-in options</h2><p className="hint !mt-0.5">Besides office locations, employees can choose these when they punch in — no location check. Tick “HR approves” to review each day.</p></div>
      <form onSubmit={add} className="px-5 pb-4 flex flex-wrap gap-2 items-end">
        <TextInput label="New option" name="mode-name" value={f.name} onChange={(e) => setF((x) => ({ ...x, name: e.target.value }))} placeholder="e.g. Client visit, Work from home" className="flex-1 min-w-[200px]" />
        <label className="flex items-center gap-2 h-11 text-[14px]"><input type="checkbox" className="w-5 h-5 accent-cobalt" checked={f.needs_approval} onChange={(e) => setF((x) => ({ ...x, needs_approval: e.target.checked }))} />HR approves</label>
        <button className="btn-primary"><Plus className="w-4 h-4" />Add</button>
      </form>
      {!modes.data ? <div className="p-5"><SkeletonRows rows={2} /></div> : modes.data.length === 0 ? <p className="px-5 pb-5 text-muted text-[15px]">No options yet — employees can only punch in at an office.</p> : (
        <ul className="divide-y divide-line/60 border-t border-line/70">
          {modes.data.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center gap-3 px-5 py-2.5 min-h-[56px]">
              <div className="flex-1 min-w-0 font-medium">{m.name}{m.active === false && <span className="text-muted font-normal"> · hidden</span>}</div>
              <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" className="w-5 h-5 accent-cobalt" checked={!!m.needs_approval} onChange={(e) => update(m, { needs_approval: e.target.checked })} />HR approves</label>
              <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" className="w-5 h-5 accent-cobalt" checked={m.active !== false} onChange={(e) => update(m, { active: e.target.checked })} />Shown</label>
              <button className="btn-icon hover:!text-absent" onClick={() => remove(m)} aria-label={`Remove ${m.name}`}><Trash2 className="w-[18px] h-[18px]" /></button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const mapsUrl = (o) => `https://www.google.com/maps?q=${o.lat},${o.lng}`;

function OfficeForm({ office, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState(office);
  const [err, setErr] = useState({});
  const [busy, setBusy] = useState(false);
  const [locating, setLocating] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e?.target ? e.target.value : e }));
  const useHere = async () => {
    setLocating(true);
    try { const p = await getFreshPosition(); setF((x) => ({ ...x, lat: p.lat.toFixed(6), lng: p.lng.toFixed(6) })); toast.info('Location filled in', { detail: `Accurate to about ${Math.round(p.accuracy)} m` }); }
    catch (e) { toast.error('Couldn’t get your location', { detail: e.message }); } finally { setLocating(false); }
  };
  const save = async (e) => {
    e.preventDefault();
    const v = {};
    if (!f.name?.trim()) v.name = 'Give the office a name, e.g. BKC Head Office.';
    if (!(Math.abs(Number(f.lat)) <= 90) || f.lat === '') v.lat = 'Latitude must be between −90 and 90.';
    if (!(Math.abs(Number(f.lng)) <= 180) || f.lng === '') v.lng = 'Longitude must be between −180 and 180.';
    if (!(Number(f.radius_m) >= 10 && Number(f.radius_m) <= 5000)) v.radius_m = 'Radius must be 10–5000 m. 100–200 m suits most offices.';
    setErr(v); if (Object.keys(v).length) return;
    setBusy(true);
    try { await api.saveOffice({ ...f, name: f.name.trim() }); toast.success(f.id ? 'Office updated' : 'Office added', { detail: f.name }); onSaved(); onClose(); }
    catch (x) { toast.error('Couldn’t save', { detail: friendlyError(x) }); } finally { setBusy(false); }
  };
  const valid = f.lat !== '' && f.lng !== '' && !Number.isNaN(Number(f.lat)) && !Number.isNaN(Number(f.lng));
  return (
    <Modal open onClose={onClose} title={f.id ? 'Edit office' : 'Add office'} subtitle="Employees can punch in within the radius (plus up to 100 m for GPS accuracy)."
      footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button form="office-form" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save office'}</button></>}>
      <form id="office-form" onSubmit={save} noValidate className="space-y-4 pb-2">
        <TextInput label="Name" name="name" value={f.name} onChange={set('name')} error={err.name} />
        <button type="button" className="btn-outline w-full" onClick={useHere} disabled={locating}><Crosshair className="w-4 h-4" />{locating ? 'Getting location…' : 'Use my current location'}</button>
        <div className="grid grid-cols-2 gap-3">
          <TextInput label="Latitude" name="lat" inputMode="decimal" value={f.lat} onChange={set('lat')} error={err.lat} placeholder="19.0654" />
          <TextInput label="Longitude" name="lng" inputMode="decimal" value={f.lng} onChange={set('lng')} error={err.lng} placeholder="72.8679" />
        </div>
        <TextInput label="Radius (metres)" name="radius_m" type="number" inputMode="numeric" value={f.radius_m} onChange={set('radius_m')} error={err.radius_m} />
        {valid && <a href={mapsUrl(f)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-cobalt dark:text-cobalt-300 font-medium min-h-[44px]"><ExternalLink className="w-4 h-4" />Check this spot on Google Maps</a>}
        <div className="rounded-2xl bg-surface-2 px-4 py-1"><Toggle checked={f.active !== false} onChange={set('active')} label="Active" hint="Inactive offices are ignored when punching." /></div>
      </form>
    </Modal>
  );
}

// The settings are split into sections so each kind of detail has its own place.
const TABS = [
  { key: 'company', label: 'Company details', icon: Building2 },
  { key: 'brand', label: 'Logo and letterhead', icon: Palette },
  { key: 'attendance', label: 'Attendance and leave', icon: Clock },
  { key: 'offices', label: 'Offices and punch-in', icon: MapPin },
  { key: 'holidays', label: 'Holidays', icon: CalendarDays },
  { key: 'docs', label: 'Documents and emails', icon: Mail },
  { key: 'billing', label: 'Plan and billing', icon: CreditCard },
];
// Which section each field with an error lives in, so Save can open it.
const ERR_TAB = { app_name: 'brand', company_name: 'company', hr_email: 'company' };
const errTab = (k) => ERR_TAB[k] || 'attendance';

function Card({ title, hint, children }) {
  return (
    <section className="card p-5 sm:p-6">
      <h2 className="section-title">{title}</h2>
      {hint && <p className="hint !mt-0.5">{hint}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

export default function Settings() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.some((t) => t.key === params.get('tab')) ? params.get('tab') : 'company';
  // On phones the section list scrolls sideways: keep the open section in view.
  useEffect(() => { document.querySelector('[data-settings-tab][aria-current="page"]')?.scrollIntoView?.({ block: 'nearest', inline: 'center' }); }, [tab]);
  const go = (key) => { setParams({ tab: key }, { replace: true }); window.scrollTo?.({ top: 0 }); };
  const { settings, reloadBase, access, me } = useApp();
  const toast = useToast();
  const [s, setS] = useState({ ...settings, short_saturdays: settings.short_saturdays || [1, 3], letterhead_fields: settings.letterhead_fields || [], payslip_fields: settings.payslip_fields || [], app_name: settings.app_name || DEFAULT_APP_NAME, logo_data: settings.logo_data || '', week_offs: settings.week_offs || [0],
    // Punch checks: office internet addresses are edited as one per line.
    saturday_rule: settings.saturday_rule || '', saturday_half_day_hours: settings.saturday_half_day_hours ?? 2, saturday_full_day_hours: settings.saturday_full_day_hours ?? 4, office_ips_text: (settings.allowed_office_ips || []).join('\n'), max_travel_kmph: settings.max_travel_kmph ?? 200 });
  const fileRef = useRef(null);
  const pickLogo = async (e) => {
    const f = e.target.files?.[0]; e.target.value = '';
    if (!f) return;
    try { const logo = await fileToLogo(f); setS((x) => ({ ...x, logo_data: logo })); toast.info('Logo ready', { detail: 'Click “Save settings” to apply it everywhere.' }); }
    catch (x) { toast.error('Couldn’t use that image', { detail: x.message }); }
  };
  const [err, setErr] = useState({});
  const errTabs = new Set(Object.keys(err).map(errTab));
  const [busy, setBusy] = useState(false);
  const [office, setOffice] = useState(null);
  const [hol, setHol] = useState({ date: '', name: '' });
  const [holImport, setHolImport] = useState(false);
  const offices = useAsync(() => api.listOffices(), []);
  const holidays = useAsync(() => api.listHolidays(), []);
  const set = (k) => (e) => setS((x) => ({ ...x, [k]: e?.target ? e.target.value : e }));
  const toggleDay = (d) => setS((x) => ({ ...x, week_offs: x.week_offs.includes(d) ? x.week_offs.filter((y) => y !== d) : [...x.week_offs, d].sort() }));

  const save = async (e) => {
    e.preventDefault();
    const v = {};
    if (!(s.app_name?.trim().length >= 2 && s.app_name.trim().length <= 60)) v.app_name = 'Use 2–60 characters, e.g. Acme HR.';
    if (!s.company_name?.trim()) v.company_name = 'Enter the company name — it’s printed on every payslip.';
    if (s.hr_email && !isEmail(s.hr_email)) v.hr_email = 'Enter a valid email, e.g. hr@yourcompany.com';
    if (!(Number(s.leave_per_month) >= 0 && Number(s.leave_per_month) <= 5)) v.leave_per_month = 'Use a number from 0 to 5.';
    if (!(Number(s.half_day_hours) > 0 && Number(s.half_day_hours) < Number(s.full_day_hours))) v.half_day_hours = 'Half-day hours must be above 0 and less than full-day hours.';
    if (!(Number(s.full_day_hours) > 0 && Number(s.full_day_hours) <= 16)) v.full_day_hours = 'Use a number from 1 to 16.';
    if (!/^\d{2}:\d{2}/.test(s.office_start || '') || !/^\d{2}:\d{2}/.test(s.office_end || '') || s.office_end <= s.office_start) v.office_end = 'Office closing time must be after opening time.';
    if (!(Number(s.late_buffer_minutes) >= 0 && Number(s.late_buffer_minutes) <= 240)) v.late_buffer_minutes = 'Use 0 to 240 minutes.';
    if (!(Number(s.late_marks_allowed) >= 0 && Number(s.late_marks_allowed) <= 31)) v.late_marks_allowed = 'Use 0 to 31.';
    if (!s.go_live_date) v.go_live_date = 'Pick the date you started using this HRMS.';
    const ips = (s.office_ips_text || '').split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
    const badIp = ips.find((x) => !isIpRange(x));
    if (badIp) v.office_ips = `“${badIp}” is not an internet address. Use one per line, like 203.0.113.10 or 203.0.113.0/24.`;
    if (s.saturday_rule && !(Number(s.saturday_half_day_hours) > 0 && Number(s.saturday_half_day_hours) < Number(s.saturday_full_day_hours) && Number(s.saturday_full_day_hours) <= 16)) v.saturday_hours = 'Saturday half-day hours must be above 0 and less than Saturday full-day hours.';
    if (!(Number(s.max_travel_kmph) >= 50 && Number(s.max_travel_kmph) <= 1200)) v.max_travel_kmph = 'Use 50 to 1200 km/h.';
    setErr(v);
    if (Object.keys(v).length) {
      const where = [...new Set(Object.keys(v).map(errTab))];
      if (!where.includes(tab)) go(where[0]);
      toast.error('Please fix the highlighted fields', { detail: `In: ${where.map((k) => TABS.find((t) => t.key === k).label).join(', ')}` });
      return;
    }
    setBusy(true);
    try {
      await api.saveSettings({ app_name: s.app_name.trim(), logo_data: s.logo_data || '', company_name: s.company_name.trim(), company_address: s.company_address || '', hr_email: s.hr_email || '', leave_per_month: Number(s.leave_per_month), go_live_date: s.go_live_date, half_day_hours: Number(s.half_day_hours), full_day_hours: Number(s.full_day_hours), week_offs: s.week_offs, office_start: s.office_start.slice(0, 5), office_end: s.office_end.slice(0, 5), late_buffer_minutes: Number(s.late_buffer_minutes), late_marks_allowed: Number(s.late_marks_allowed),
        grace_minutes: Number(s.grace_minutes ?? 15), short_saturdays: s.short_saturdays, short_day_end: (s.short_day_end || '14:00').slice(0, 5),
        legal_name: s.legal_name || '', tagline: s.tagline || '', cin: (s.cin || '').toUpperCase(), gstin: (s.gstin || '').toUpperCase(), phone: s.phone || '', company_email: s.company_email || '', website: s.website || '',
        letterhead_fields: s.letterhead_fields, payslip_fields: s.payslip_fields, onboarding_subject: s.onboarding_subject || '', onboarding_body: s.onboarding_body || '',
        sign_off_letter: (s.sign_off_letter || '').trim() || null, sign_off_email: (s.sign_off_email || '').trim() || null, sign_off_payslip: (s.sign_off_payslip || '').trim() || null,
        saturday_rule: s.saturday_rule || null, saturday_half_day_hours: Number(s.saturday_half_day_hours), saturday_full_day_hours: Number(s.saturday_full_day_hours), allowed_office_ips: ips, max_travel_kmph: Number(s.max_travel_kmph) });
      await reloadBase(); toast.success('Settings saved');
    } catch (x) { toast.error('Couldn’t save settings', { detail: friendlyError(x) }); } finally { setBusy(false); }
  };

  const addHoliday = async (e) => {
    e.preventDefault();
    if (!hol.date || !hol.name.trim()) { toast.error('Add both a date and a name for the holiday'); return; }
    try { await api.saveHoliday({ date: hol.date, name: hol.name.trim() }); toast.success('Holiday added', { detail: `${hol.name} · ${fmtDate(hol.date)}` }); setHol({ date: '', name: '' }); holidays.reload(); reloadBase(); }
    catch (x) { toast.error('Couldn’t add holiday', { detail: friendlyError(x) }); }
  };
  const delHoliday = async (h) => {
    try { await api.deleteHoliday(h.date); toast.success('Holiday removed', { detail: h.name }); holidays.reload(); reloadBase(); }
    catch (x) { toast.error('Couldn’t remove holiday', { detail: friendlyError(x) }); }
  };
  const delOffice = async (o) => {
    if (!window.confirm(`Remove ${o.name}? Past punches stay, but nobody can punch in there any more.`)) return;
    try { await api.deleteOffice(o.id); toast.success('Office removed', { detail: o.name }); offices.reload(); reloadBase(); }
    catch (x) { toast.error('Couldn’t remove office', { detail: friendlyError(x) }); }
  };

  const today = todayIST();
  const formTabs = ['company', 'brand', 'attendance', 'docs'];
  const showSave = formTabs.includes(tab);
  return (
    <div>
      <PageHeader title="Settings" subtitle="Everything about your company in one place, split into clear sections." />
      <div className="lg:grid lg:grid-cols-[230px_1fr] lg:gap-6 items-start">
        <nav aria-label="Settings sections" className="lg:sticky lg:top-4 -mx-4 px-4 lg:mx-0 lg:px-0 mb-4 lg:mb-0 overflow-x-auto">
          <ul className="flex lg:flex-col gap-1.5 min-w-max lg:min-w-0">
            {TABS.filter((t) => t.key !== 'billing' || (!access?.company?.is_default && !isSettingsAdminRole(me?.role))).map((t) => (
              <li key={t.key}>
                <button type="button" data-settings-tab onClick={() => go(t.key)} aria-current={tab === t.key ? 'page' : undefined}
                  className={`w-full flex items-center gap-2.5 min-h-[44px] px-3.5 rounded-xl text-left text-[14px] font-medium transition-colors ${tab === t.key ? 'bg-navy text-white dark:bg-cobalt' : 'text-muted hover:text-ink hover:bg-surface-2'}`}>
                  <t.icon className="w-[18px] h-[18px] shrink-0" /><span className="flex-1">{t.label}</span>
                  {errTabs.has(t.key) && <span className="w-2 h-2 rounded-full bg-absent" aria-label="has errors" />}
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <div className="min-w-0">
          <form id="settings-form" onSubmit={save} noValidate className="space-y-5">
            {tab === 'company' && <>
              <Card title="Company details" hint="Your registered details. They print on payslips, letters and reports when no letterhead is uploaded.">
            <div className="grid gap-4">
              <TextInput label="Company name" name="company_name" value={s.company_name} onChange={set('company_name')} error={err.company_name} />
              <Field label="Address" htmlFor="company_address" hint="Printed under the name on salary slips."><textarea id="company_address" className="input py-2.5 min-h-[72px]" value={s.company_address || ''} onChange={set('company_address')} /></Field>
              <TextInput label="HR reply-to email" name="hr_email" type="email" value={s.hr_email || ''} onChange={set('hr_email')} error={err.hr_email} hint="Replies to payslip emails go here." />
              <TextInput label="Legal name" name="legal_name" value={s.legal_name || ''} onChange={set('legal_name')} placeholder="ACME TRADERS PVT LTD" hint="Shown on the letterhead and payslips instead of the company name." />
              <TextInput label="Tagline" name="tagline" value={s.tagline || ''} onChange={set('tagline')} placeholder="Where Insight Meets Investment Success" />
              <div className="grid sm:grid-cols-2 gap-4">
                <TextInput label="CIN" name="cin" value={s.cin || ''} onChange={(e) => set('cin')(e.target.value.toUpperCase())} placeholder="U67190PN2022PTC213551" />
                <TextInput label="GSTIN" name="gstin" value={s.gstin || ''} onChange={(e) => set('gstin')(e.target.value.toUpperCase())} placeholder="27ABCDE1234F1Z5" />
                <TextInput label="Phone" name="phone" value={s.phone || ''} onChange={set('phone')} placeholder="+91 90219 87900" />
                <TextInput label="Company email" name="company_email" type="email" value={s.company_email || ''} onChange={set('company_email')} placeholder="support@yourcompany.com" />
                <TextInput label="Website" name="website" value={s.website || ''} onChange={set('website')} placeholder="yourcompany.com" className="sm:col-span-2" />
              </div>
            </div>
              </Card>
            </>}
            {tab === 'brand' && <>
              <Card title="Logo and app name" hint="Shown in the menu, sign-in screen, browser tab, installed app, alerts and emails.">
            <div className="mt-4 flex flex-wrap items-center gap-4">
              <div className="w-[72px] h-[72px] rounded-2xl bg-surface-2 border border-line/70 flex items-center justify-center overflow-hidden shrink-0">
                {s.logo_data ? <img src={s.logo_data} alt="Company logo" className="w-full h-full object-contain bg-white" /> : <DefaultMark size={56} />}
              </div>
              <div className="flex flex-wrap gap-2">
                <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/svg+xml,image/webp" className="hidden" onChange={pickLogo} />
                <button type="button" className="btn-outline" onClick={() => fileRef.current?.click()}><ImageUp className="w-4 h-4" />Upload logo</button>
                {/* No "Use default" button here on purpose: the SaaS owner asked that companies keep a logo
                    once one is uploaded. To change it, HR uploads a new one. */}
              </div>
            </div>
            <p className="hint">Square images look best. PNG, JPG, SVG or WebP; it’s resized to 256 × 256. The menu and browser tab update straight away. The installed app (Android and PC) and alerts use this logo and the company name.</p>
            <TextInput label="App name" name="app_name" className="mt-4" value={s.app_name} onChange={set('app_name')} error={err.app_name} hint="The last word is shown in a lighter weight, e.g. Perpetual Capital HRMS." />
            <div className="mt-3 rounded-2xl bg-navy px-4 py-3.5" aria-label="Preview">
              <PreviewLogo name={s.app_name || DEFAULT_APP_NAME} logo={s.logo_data} />
            </div>
              </Card>
              <Card title="Letterhead" hint="Upload your letterhead once; every payslip, letter and report is printed on it.">
            <LetterheadSettings />
            <p className="hint mt-4">Without an uploaded letterhead, choose what is printed at the top of letters and reports, and of salary slips. Your logo is always shown.</p>
            {[['letterhead_fields', 'Letters and reports'], ['payslip_fields', 'Salary slips']].map(([key, label]) => (
              <Field key={key} label={label} className="mt-3">
                <div className="flex flex-wrap gap-1.5">
                  {[['name', 'Company name'], ['tagline', 'Tagline'], ['cin', 'CIN'], ['gstin', 'GSTIN'], ['phone', 'Phone'], ['email', 'Email'], ['website', 'Website'], ['address', 'Address']].map(([f, l]) => {
                    const on = (s[key] || []).includes(f);
                    return <button key={f} type="button" aria-pressed={on} onClick={() => setS((x) => ({ ...x, [key]: on ? x[key].filter((y) => y !== f) : [...(x[key] || []), f] }))}
                      className={`h-10 px-3 rounded-xl text-[14px] font-medium border transition-colors ${on ? 'bg-navy text-white border-navy dark:bg-cobalt dark:border-cobalt' : 'bg-surface border-line text-muted hover:text-ink'}`}>{l}</button>;
                  })}
                </div>
              </Field>
            ))}
              </Card>
            </>}
            {tab === 'attendance' && <>
              <Card title="Office hours and late marks" hint="When the day starts and ends, and when a punch-in counts as late.">
            <div className="grid sm:grid-cols-2 gap-4 ">
              <TextInput label="Office opens" name="office_start" type="time" value={(s.office_start || '10:00').slice(0, 5)} onChange={set('office_start')} hint="Punching in after this is a late mark." />
              <TextInput label="Office closes" name="office_end" type="time" value={(s.office_end || '19:00').slice(0, 5)} onChange={set('office_end')} error={err.office_end} hint="Used for days before tracking started." />
              <TextInput label="Late buffer (minutes)" name="late_buffer_minutes" type="number" value={s.late_buffer_minutes ?? 60} onChange={set('late_buffer_minutes')} error={err.late_buffer_minutes} hint="Later than this always needs a reason." />
              <TextInput label="Late marks allowed a month" name="late_marks_allowed" type="number" value={s.late_marks_allowed ?? 3} onChange={set('late_marks_allowed')} error={err.late_marks_allowed} hint="After these, a reason and HR approval are needed." />
              <TextInput label="Grace (minutes)" name="grace_minutes" type="number" value={s.grace_minutes ?? 15} onChange={set('grace_minutes')} hint="Punching in this many minutes after opening is not a late mark." />
              <TextInput label="Short Saturday ends" name="short_day_end" type="time" value={(s.short_day_end || '14:00').slice(0, 5)} onChange={set('short_day_end')} hint="Leave on these days counts as half a day." />
            </div>
              </Card>
              <Card title="Day length and leave" hint="How many hours make a full or half day, and how much paid leave is earned.">
            <div className="grid sm:grid-cols-2 gap-4">
              <TextInput label="Paid leave per month" name="leave_per_month" type="number" step="0.25" value={s.leave_per_month} onChange={set('leave_per_month')} error={err.leave_per_month} />
              <TextInput label="Go-live date" name="go_live_date" type="date" value={s.go_live_date} onChange={set('go_live_date')} error={err.go_live_date} hint="Leave accrues from here (or joining)." />
              <TextInput label="Half-day below (hours)" name="half_day_hours" type="number" step="0.25" value={s.half_day_hours} onChange={set('half_day_hours')} error={err.half_day_hours} hint="Fewer hours than this = absent. From this up to a full day = half day." />
              <TextInput label="Full day (hours)" name="full_day_hours" type="number" step="0.25" value={s.full_day_hours} onChange={set('full_day_hours')} error={err.full_day_hours} hint="This many hours or more = present. Also fills the punch dial." />
            </div>
              </Card>
              <Card title="Working days" hint="Weekly offs and Saturday rules.">
            <Field label="Weekly offs">
              <div className="flex flex-wrap gap-1.5">
                {DAY_SHORT.map((d, i) => (
                  <button key={d} type="button" onClick={() => toggleDay(i)} aria-pressed={s.week_offs.includes(i)}
                    className={`min-w-[52px] h-11 rounded-xl text-[14px] font-medium border transition-colors ${s.week_offs.includes(i) ? 'bg-navy text-white border-navy dark:bg-cobalt dark:border-cobalt' : 'bg-surface border-line text-muted hover:text-ink'}`}>{d}</button>
                ))}
              </div>
            </Field>
            <div className="grid sm:grid-cols-3 gap-4 mt-4">
              <Select label="Saturdays" name="saturday_rule" value={s.saturday_rule} onChange={set('saturday_rule')} hint="Leave as before to keep using the short Saturdays and weekly offs below.">
                <option value="">As before</option>
                <option value="full_working">All working, full day</option>
                <option value="half_day_working">All working, half day</option>
                <option value="alternate_2_4_off">2nd and 4th off, others full day</option>
                <option value="off">All off</option>
              </Select>
              <TextInput label="Saturday half day from (hours)" name="saturday_half_day_hours" type="number" step="0.25" value={s.saturday_half_day_hours} onChange={set('saturday_half_day_hours')} error={err.saturday_hours} />
              <TextInput label="Saturday full day (hours)" name="saturday_full_day_hours" type="number" step="0.25" value={s.saturday_full_day_hours} onChange={set('saturday_full_day_hours')} hint="Hours needed for Present on a working Saturday." />
            </div>
            <Field label="Short Saturdays" className="mt-4">
              <div className="flex flex-wrap gap-1.5">
                {[1, 2, 3, 4, 5].map((n) => { const on = s.short_saturdays.includes(n); return (
                  <button key={n} type="button" aria-pressed={on} onClick={() => setS((x) => ({ ...x, short_saturdays: on ? x.short_saturdays.filter((y) => y !== n) : [...x.short_saturdays, n].sort() }))}
                    className={`h-11 px-3.5 rounded-xl text-[14px] font-medium border transition-colors ${on ? 'bg-navy text-white border-navy dark:bg-cobalt dark:border-cobalt' : 'bg-surface border-line text-muted hover:text-ink'}`}>{['1st', '2nd', '3rd', '4th', '5th'][n - 1]}</button>
                ); })}
              </div>
            </Field>
              </Card>
              <Card title="Punch checks" hint="Extra checks that stop fake punches.">
            <div className="space-y-4 mt-3">
              <Field label="Office internet addresses (optional)" htmlFor="office_ips" error={err.office_ips} hint="One per line, e.g. 203.0.113.10 or 203.0.113.0/24. Office punches from any other network (like mobile data) still go through and are flagged in Approvals for you to check. Work from home and client visits skip this. Leave empty to skip this check.">
                <textarea id="office_ips" className="input py-2.5 min-h-[76px] font-mono text-[14px]" value={s.office_ips_text} onChange={set('office_ips_text')} placeholder="203.0.113.10" />
              </Field>
              <TextInput label="Fastest believable travel (km/h)" name="max_travel_kmph" type="number" value={s.max_travel_kmph} onChange={set('max_travel_kmph')} error={err.max_travel_kmph} hint="A punch that would need faster travel from the last punch is refused as a faked location." />
            </div>
              </Card>
            </>}
            {tab === 'docs' && <>
              <Card title="Sign-off on documents">
            <p className="hint !mt-0.5">Your own closing words, for example “Yours sincerely,” or “Best regards,”. Write {'{company}'} where your company’s name should go. Nothing is printed from an empty box.</p>
            <Field label="HR letters" htmlFor="sign_off_letter" className="mt-3" hint={`Printed above the signature on offer, experience and other letters. The first line is normal, the next lines are bold. Example: ${SIGN_OFF_EXAMPLES.letter.replace('\n', ' / ')}`}>
              <textarea id="sign_off_letter" className="input py-2.5 min-h-[72px]" maxLength={300} value={s.sign_off_letter || ''} onChange={set('sign_off_letter')} />
            </Field>
            <Field label="Payslip emails" htmlFor="sign_off_email" className="mt-3" hint={`The last lines of the email that sends each payslip. Example: ${SIGN_OFF_EXAMPLES.email.replace('\n', ' / ')}`}>
              <textarea id="sign_off_email" className="input py-2.5 min-h-[72px]" maxLength={300} value={s.sign_off_email || ''} onChange={set('sign_off_email')} />
            </Field>
            <TextInput label="Note at the bottom of salary slips" name="sign_off_payslip" className="mt-3" maxLength={160} value={s.sign_off_payslip || ''} onChange={set('sign_off_payslip')} hint={`Example: ${SIGN_OFF_EXAMPLES.payslip}`} />
              </Card>
              <Card title="On-boarding email">
            <p className="hint !mt-0.5">Sent when you welcome a new employee. You can edit it each time. Placeholders: {'{first_name} {name} {employee_id} {email} {joining_date} {designation} {company} {app_link}'}</p>
            <TextInput label="Subject" name="onboarding_subject" className="mt-3" value={s.onboarding_subject || ''} onChange={set('onboarding_subject')} />
            <Field label="Message" htmlFor="onboarding_body" className="mt-3"><textarea id="onboarding_body" className="input py-2.5 min-h-[180px]" value={s.onboarding_body || ''} onChange={set('onboarding_body')} placeholder={ONBOARDING_DEFAULT} /></Field>
              </Card>
            </>}
            {showSave && (
              <div className="sticky bottom-[calc(env(safe-area-inset-bottom)+76px)] lg:bottom-3 z-10 card !rounded-2xl px-4 py-3 flex flex-wrap items-center gap-3 shadow-lg">
                <p className="hidden sm:block flex-1 min-w-[160px] text-[13px] text-muted">Changes on every section are saved together.</p>
                <button className="btn-primary w-full sm:w-auto min-w-[170px]" disabled={busy}>{busy ? 'Saving…' : 'Save settings'}</button>
              </div>
            )}
          </form>
          {tab === 'offices' && <div className="space-y-5">
        <section className="card overflow-hidden ">
          <div className="flex items-center justify-between px-5 pt-5 pb-2"><h2 className="section-title">Office locations</h2><button className="btn-outline !min-h-[40px] text-sm" onClick={() => setOffice({ name: '', lat: '', lng: '', radius_m: 150, active: true })}><Plus className="w-4 h-4" />Add</button></div>
          {!offices.data ? <div className="p-5"><SkeletonRows rows={2} /></div> : offices.data.length === 0 ? <EmptyState icon={Building2} title="No offices yet">Add at least one office so employees can punch in. Stand in the office and tap “Use my current location”.</EmptyState> : (
            <ul className="divide-y divide-line/60">
              {offices.data.map((o) => (
                <li key={o.id} className="flex items-center gap-3 px-5 py-3 min-h-[64px]">
                  <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${o.active ? 'bg-present/10 text-present' : 'bg-ink/5 text-muted'}`}><MapPin className="w-5 h-5" /></div>
                  <button className="flex-1 min-w-0 text-left" onClick={() => setOffice({ ...o })}>
                    <div className="font-medium truncate">{o.name}{!o.active && <span className="text-muted font-normal"> · inactive</span>}</div>
                    <div className="text-[13px] text-muted num truncate">{Number(o.lat).toFixed(4)}, {Number(o.lng).toFixed(4)} · {o.radius_m} m radius</div>
                  </button>
                  <a href={mapsUrl(o)} target="_blank" rel="noreferrer" className="btn-icon" aria-label={`Open ${o.name} in Google Maps`} title="Google Maps"><ExternalLink className="w-[18px] h-[18px]" /></a>
                  <button className="btn-icon hover:!text-absent" onClick={() => delOffice(o)} aria-label={`Remove ${o.name}`}><Trash2 className="w-[18px] h-[18px]" /></button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <WorkModes />
          </div>}
          {tab === 'holidays' && (
        <section className="card overflow-hidden ">
          <div className="flex items-center justify-between px-5 pt-5 pb-3"><h2 className="section-title">Holidays</h2><button className="btn-outline !min-h-[40px] text-sm" onClick={() => setHolImport(true)}><FileSpreadsheet className="w-4 h-4" />Upload calendar</button></div>
          <form onSubmit={addHoliday} className="px-5 pb-4 grid grid-cols-[1fr_auto] sm:grid-cols-[150px_1fr_auto] gap-2 items-end">
            <TextInput label="Date" name="hol-date" type="date" value={hol.date} onChange={(e) => setHol((h) => ({ ...h, date: e.target.value }))} className="col-span-2 sm:col-span-1" />
            <TextInput label="Name" name="hol-name" value={hol.name} onChange={(e) => setHol((h) => ({ ...h, name: e.target.value }))} placeholder="e.g. Diwali" />
            <button className="btn-primary" aria-label="Add holiday"><CalendarPlus className="w-4 h-4" /><span className="hidden sm:inline">Add</span></button>
          </form>
          {!holidays.data ? <div className="p-5"><SkeletonRows rows={3} /></div> : holidays.data.length === 0 ? <EmptyState title="No holidays yet">Add this year’s holidays so they aren’t counted as absences.</EmptyState> : (
            <ul className="divide-y divide-line/60 max-h-[420px] overflow-y-auto border-t border-line/70">
              {holidays.data.map((h) => (
                <li key={h.date} className={`flex items-center gap-3 px-5 py-2.5 min-h-[56px] ${h.date < today ? 'opacity-55' : ''}`}>
                  <div className="w-24 shrink-0 num text-[14px]"><div className="font-medium">{fmtDate(h.date)}</div><div className="text-[12px] text-muted">{dayName(h.date)}</div></div>
                  <div className="flex-1 min-w-0 truncate">{h.name}</div>
                  <button className="btn-icon hover:!text-absent" onClick={() => delHoliday(h)} aria-label={`Remove ${h.name}`}><Trash2 className="w-[18px] h-[18px]" /></button>
                </li>
              ))}
            </ul>
          )}
        </section>
          )}
          {tab === 'billing' && !access?.company?.is_default && !isSettingsAdminRole(me?.role) && <BillingSection />}
        </div>
      </div>
      <ImportDialog open={holImport} onClose={() => setHolImport(false)} title="Upload holiday calendar" subtitle="Add a whole year of holidays from an Excel file." noun="holiday"
        templateName="Holiday-calendar-template.xlsx" makeTemplate={async () => (await import('../../lib/importers.js')).holidayTemplate(new Date().getFullYear() + (new Date().getMonth() >= 10 ? 1 : 0))}
        parse={(rows) => importers.parseHolidays(rows)}
        columns={[{ label: 'Date', get: (d) => d.date && fmtDate(d.date) }, { label: 'Holiday', get: (d) => d.name }]}
        importRows={async (list) => { await api.saveHolidays(list); holidays.reload(); reloadBase(); return list.length; }} />
      {office && <OfficeForm office={office} onClose={() => setOffice(null)} onSaved={() => { offices.reload(); reloadBase(); }} />}
    </div>
  );
}

