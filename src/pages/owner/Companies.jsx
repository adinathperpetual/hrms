// HRMS owner screen: customer companies, and the packages they are on.
//
// Only logins listed as HRMS owners (the platform_admins table) can open this.
// The database checks that too: the company and package functions refuse
// anyone else. The owner sees each company's name, package, price, feature
// switches, staff count and admin emails, but never its staff records, pay or
// attendance.
//
// How a company's features are decided:
//   1. its package says which features are included (Packages tab);
//   2. the owner can switch a single feature on or off for one company here
//      ("set for this company only"); that wins over the package.
// "Follow the package" clears those one-off settings.
import { useState } from 'react';
import { Building2, Plus, Copy, PauseCircle, PlayCircle } from 'lucide-react';
import Modal from '../../components/Modal.jsx';
import { PageHeader, TextInput, Select, Toggle, Segmented, SkeletonRows, ErrorNote, EmptyState } from '../../components/ui.jsx';
import { useAsync } from '../../components/hooks.js';
import { useToast } from '../../components/Toast.jsx';
import { api, friendlyError } from '../../data/api.js';
import { FEATURES, ALL_ON } from '../../lib/features.js';
import Packages, { priceText } from './Packages.jsx';
import ProductName from './ProductName.jsx';
import { BillingLine, SellerDetails } from './Billing.jsx';

// The link a company's staff use to sign in. "?c=code" shows that company's name and logo.
export const loginLink = (code) => `${window.location.origin}${window.location.pathname}?c=${code}`;

// Short code rules match the database: lower-case letters, numbers and dashes, 2–31 characters.
const CODE_RE = /^[a-z0-9][a-z0-9-]{1,30}$/;
const toCode = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 31);

// The owner screen: Companies, Packages, and the product's own name.
const TITLES = {
  companies: ['Companies', 'Every company using the HRMS. You see counts and settings here, not their staff records.'],
  packages: ['Packages', 'What you sell: the price and the features each package includes.'],
  product: ['Product name', 'The name and logo of the HRMS itself, as you and new visitors see it.'],
  seller: ['Invoice details', 'Your business details printed on every GST invoice.'],
};

export default function Companies() {
  const [tab, setTab] = useState('companies');
  const list = useAsync(() => api.listCompanies(), []);
  const packages = useAsync(() => api.listPackages(), []);
  return (
    <div>
      <PageHeader title={TITLES[tab][0]} subtitle={TITLES[tab][1]} />
      <Segmented id="owner-tab" className="mb-5" value={tab}
        onChange={(t) => { setTab(t); if (t === 'companies') list.reload(); if (t === 'packages') packages.reload(); }}
        options={[{ value: 'companies', label: 'Companies' }, { value: 'packages', label: 'Packages' }, { value: 'product', label: 'Product name' }, { value: 'seller', label: 'Invoices' }]} />
      {tab === 'companies' && <CompanyList list={list} packages={packages} />}
      {tab === 'packages' && <Packages list={packages} />}
      {tab === 'product' && <ProductName />}
      {tab === 'seller' && <SellerDetails />}
    </div>
  );
}

function CompanyList({ list, packages }) {
  const toast = useToast();
  const [editing, setEditing] = useState(null); // a company being changed, or 'new'
  const billing = useAsync(() => api.listBilling(), []);
  const billOf = (id) => (billing.data || []).find((b) => b.id === id);

  const copy = async (text) => {
    try { await navigator.clipboard.writeText(text); toast.success('Link copied'); } catch { toast.info(text); }
  };

  const setStatus = async (c, status) => {
    if (status === 'suspended' && !window.confirm(`Pause ${c.name}? Its staff won’t be able to sign in or see anything until you resume it.`)) return;
    try { await api.updateCompany({ id: c.id, status }); toast.success(status === 'suspended' ? `${c.name} is paused` : `${c.name} is active again`); list.reload(); }
    catch (e) { toast.error('Couldn’t change the company', { detail: friendlyError(e) }); }
  };

  return (
    <div>
      <div className="flex justify-end mb-4">
        <button className="btn-primary" onClick={() => setEditing('new')}><Plus className="w-4 h-4" />Add company</button>
      </div>
      <ErrorNote error={list.error} onRetry={list.reload} />
      {list.loading && !list.data ? <SkeletonRows rows={3} /> : list.data?.length === 0 ? (
        <EmptyState icon={Building2} title="No companies yet" />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {(list.data || []).map((c) => {
            // Usual features that are off, and extras (like the own sign-in page) that are on.
            const off = FEATURES.filter((f) => !f.startsOff && c.features?.[f.key] === false);
            const extras = FEATURES.filter((f) => f.startsOff && c.features?.[f.key] === true);
            const ownCount = Object.keys(c.overrides || {}).length;
            return (
              <section key={c.id} className="card p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="section-title truncate">{c.name}</h2>
                    <p className="text-[13px] text-muted">Short name: {c.code} · Package: {c.plan}{c.is_default ? ' · Main company' : ''}</p>
                  </div>
                  <span className={`text-xs font-semibold rounded-full px-2.5 py-1 ${c.status === 'active' ? 'bg-present/15 text-present' : 'bg-absent/15 text-absent'}`}>
                    {c.status === 'active' ? 'Active' : 'Paused'}
                  </span>
                </div>
                <dl className="grid grid-cols-2 gap-3 mt-4 text-[14px]">
                  <div><dt className="text-muted">Price now</dt><dd className="font-semibold num">{Number(c.price || 0).toLocaleString('en-IN', { style: 'currency', currency: c.currency || 'INR', maximumFractionDigits: 2 })} {c.billing === 'yearly' ? 'a year' : 'a month'}</dd></div>
                  <div><dt className="text-muted">Active staff</dt><dd className="font-semibold num">{c.active_employees}{c.max_employees ? ` of ${c.max_employees}` : ''}</dd></div>
                  <div className="min-w-0"><dt className="text-muted">Admin</dt><dd className="truncate">{(c.admin_emails || []).join(', ') || 'None'}</dd></div>
                </dl>
                <p className="text-[13px] text-muted mt-3">{off.length ? `Switched off: ${off.map((f) => f.label).join(', ')}` : 'All features on'}{extras.length ? `. Extras: ${extras.map((f) => f.label).join(', ')}` : ''}</p>
                {ownCount > 0 && <p className="text-[13px] text-muted mt-1">{ownCount} feature{ownCount === 1 ? '' : 's'} set for this company only, not by its package.</p>}
                <BillingLine c={c} bill={billOf(c.id)} onChanged={billing.reload} />
                <div className="flex flex-wrap gap-2 mt-4">
                  <button className="btn-ghost" onClick={() => setEditing(c)}>Edit</button>
                  <button className="btn-ghost" onClick={() => copy(loginLink(c.code))}><Copy className="w-4 h-4" />Copy sign-in link</button>
                  {!c.is_default && (c.status === 'active'
                    ? <button className="btn-ghost" onClick={() => setStatus(c, 'suspended')}><PauseCircle className="w-4 h-4" />Pause</button>
                    : <button className="btn-ghost" onClick={() => setStatus(c, 'active')}><PlayCircle className="w-4 h-4" />Resume</button>)}
                </div>
              </section>
            );
          })}
        </div>
      )}
      {editing && <CompanyForm company={editing === 'new' ? null : editing} packages={packages} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); list.reload(); }} />}
    </div>
  );
}

/**
 * Add a company (with its first admin), or change an existing one's name,
 * package, staff limit and one-off feature switches.
 */
function CompanyForm({ company, packages, onClose, onSaved }) {
  const toast = useToast();
  const isNew = !company;
  const all = packages.data || [];
  // Packages that can be picked: those on sale, plus the one this company is already on.
  const choices = all.filter((p) => p.active || p.id === company?.package_id);
  const [f, setF] = useState(() => ({
    name: company?.name || '', code: company?.code || '',
    package_id: company?.package_id || choices[0]?.id || '',
    max_employees: company?.own_limit ?? '', admin_name: '', admin_email: '', admin_code: 'A001',
    overrides: { ...(company?.overrides || {}) }, // switches set for this company only
  }));
  const [codeTouched, setCodeTouched] = useState(false);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const pkg = all.find((p) => p.id === f.package_id);
  // What the package gives for each feature, and what this company actually gets.
  const fromPackage = (key) => (pkg ? pkg.features?.[key] !== false : ALL_ON[key]);
  const value = (key) => (key in f.overrides ? !!f.overrides[key] : fromPackage(key));
  // Flip a switch. If it ends up the same as the package, it simply follows the package again.
  const flip = (key, v) => setF((x) => {
    const o = { ...x.overrides };
    if (v === fromPackage(key)) delete o[key]; else o[key] = v;
    return { ...x, overrides: o };
  });
  const ownCount = FEATURES.filter((ft) => ft.key in f.overrides && f.overrides[ft.key] !== fromPackage(ft.key)).length;

  const save = async (e) => {
    e.preventDefault();
    const err = {};
    if (f.name.trim().length < 2) err.name = 'Enter the company name.';
    if (isNew && !CODE_RE.test(f.code)) err.code = 'Use 2–31 lower-case letters, numbers or dashes.';
    if (!f.package_id) err.package_id = 'Pick a package. Add one on the Packages tab first if there is none.';
    if (isNew && f.admin_name.trim().length < 2) err.admin_name = 'Enter the admin’s full name.';
    if (isNew && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.admin_email.trim())) err.admin_email = 'Enter a valid email.';
    if (f.max_employees !== '' && !(Number(f.max_employees) >= 1)) err.max_employees = 'Enter a number of 1 or more, or leave it empty to use the package’s limit.';
    setErrors(err);
    if (Object.keys(err).length) return;
    // Send only the switches that really differ from the package.
    const overrides = Object.fromEntries(FEATURES.filter((ft) => ft.key in f.overrides && !!f.overrides[ft.key] !== fromPackage(ft.key))
      .map((ft) => [ft.key, !!f.overrides[ft.key]]));
    const max = f.max_employees === '' ? null : Number(f.max_employees);
    setBusy(true);
    try {
      if (isNew) {
        await api.createCompany({ ...f, code: f.code.trim(), admin_email: f.admin_email.trim().toLowerCase(), overrides, max_employees: max });
        toast.success(`${f.name.trim()} added`, { detail: `Send ${f.admin_email.trim()} the sign-in link: ${loginLink(f.code.trim())}. They choose “First time” on the sign-in page to set their password.`, duration: 12000 });
      } else {
        await api.updateCompany({ id: company.id, name: f.name, package_id: f.package_id, overrides, max_employees: max });
        toast.success('Company updated');
      }
      onSaved();
    } catch (ex) {
      toast.error('Couldn’t save the company', { detail: friendlyError(ex) });
    } finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} wide title={isNew ? 'Add a company' : `Edit ${company.name}`}
      subtitle={isNew ? 'Creates the company, its settings and its first admin. The admin then adds their own staff.' : 'Changes apply the next time their staff open the app.'}
      footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button form="company-form" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : isNew ? 'Add company' : 'Save changes'}</button></>}>
      <form id="company-form" onSubmit={save} noValidate className="space-y-4 pb-2">
        <div className="grid gap-4 sm:grid-cols-2">
          <TextInput label="Company name" name="name" value={f.name} error={errors.name}
            onChange={(e) => { const name = e.target.value; setF((x) => ({ ...x, name, code: isNew && !codeTouched ? toCode(name) : x.code })); }} />
          {isNew
            ? <TextInput label="Short name for their link" name="code" value={f.code} error={errors.code} hint={f.code ? loginLink(f.code) : 'Used in their sign-in link. Can’t be changed later.'}
                onChange={(e) => { setCodeTouched(true); setF((x) => ({ ...x, code: e.target.value.toLowerCase() })); }} />
            : <TextInput label="Short name for their link" name="code" value={f.code} disabled hint={loginLink(f.code)} />}
          <Select label="Package" name="package_id" value={f.package_id} error={errors.package_id} onChange={set('package_id')}
            hint={pkg ? priceText(pkg) : packages.loading ? 'Loading packages…' : 'Add a package on the Packages tab first.'}>
            {!f.package_id && <option value="">Pick a package</option>}
            {choices.map((p) => <option key={p.id} value={p.id}>{p.name}{p.active ? '' : ' (hidden)'}</option>)}
          </Select>
          <TextInput label="Staff limit for this company" name="max_employees" type="number" min="1" value={f.max_employees} error={errors.max_employees} onChange={set('max_employees')}
            hint={`Leave empty to use the package’s limit (${pkg?.max_employees || 'no limit'}).`} />
        </div>
        {isNew && (
          <div className="grid gap-4 sm:grid-cols-3">
            <TextInput label="Admin’s full name" name="admin_name" value={f.admin_name} error={errors.admin_name} onChange={set('admin_name')} />
            <TextInput label="Admin’s email" name="admin_email" type="email" value={f.admin_email} error={errors.admin_email} onChange={set('admin_email')} hint="One email can belong to one company only." />
            <TextInput label="Admin’s employee ID" name="admin_code" value={f.admin_code} onChange={set('admin_code')} />
          </div>
        )}
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
            <h3 className="font-semibold">Features</h3>
            {ownCount > 0 && <button type="button" className="btn-ghost" onClick={() => setF((x) => ({ ...x, overrides: {} }))}>Follow the package</button>}
          </div>
          <p className="text-[13px] text-muted mb-2">These come from the package. Switch one here only if this company should differ from its package.</p>
          <div className="grid gap-x-6 sm:grid-cols-2">
            {FEATURES.map((ft) => {
              const own = ft.key in f.overrides && !!f.overrides[ft.key] !== fromPackage(ft.key);
              return (
                <Toggle key={ft.key} label={ft.label} checked={value(ft.key)} hint={own ? 'Set for this company only' : undefined}
                  onChange={(v) => flip(ft.key, v)} />
              );
            })}
          </div>
        </div>
      </form>
    </Modal>
  );
}
