// HRMS owner screen: packages (what the owner sells to companies).
//
// A package has a name, a price, how the price is worked out (a flat amount, or
// an amount for each active staff member), how often it is billed, a staff
// limit, and a tick for every feature it includes.
//
// Every company is on one package. Ticking or unticking a feature here changes
// it for every company on that package, now and for companies added later.
// The owner can still switch a single feature on or off for one company on the
// Companies tab; that company then keeps its own setting.
//
// A brand-new feature only needs adding to FEATURES in lib/features.js (and to
// feature_list() in the database). It then shows up here as one more tick, and
// each package decides whether it includes it.
//
// Only the HRMS owner can open this; the database refuses anyone else.
import { useState } from 'react';
import { Package, Plus, Trash2 } from 'lucide-react';
import Modal from '../../components/Modal.jsx';
import { TextInput, Select, Toggle, SkeletonRows, ErrorNote, EmptyState } from '../../components/ui.jsx';
import { useToast } from '../../components/Toast.jsx';
import { api, friendlyError } from '../../data/api.js';
import { FEATURES, ALL_ON } from '../../lib/features.js';

// "₹49 per staff a month", "₹4,999 a year" and so on.
export function priceText(p) {
  if (!p) return '';
  const amount = Number(p.price || 0).toLocaleString('en-IN', { style: 'currency', currency: p.currency || 'INR', maximumFractionDigits: 2 });
  return `${amount}${p.pricing === 'per_employee' ? ' per staff' : ''} ${p.billing === 'yearly' ? 'a year' : 'a month'}`;
}

/** The list of packages, with Add / Edit / Delete. `list` is the loaded packages (shared with the Companies tab). */
export default function Packages({ list }) {
  const toast = useToast();
  const [editing, setEditing] = useState(null); // a package being changed, or 'new'

  const remove = async (p) => {
    if (!window.confirm(`Delete the package “${p.name}”? This can’t be undone.`)) return;
    try { await api.deletePackage(p.id); toast.success(`${p.name} deleted`); list.reload(); }
    catch (e) { toast.error('Couldn’t delete the package', { detail: friendlyError(e) }); }
  };

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <p className="text-[14px] text-muted max-w-xl">Each company is on one package. A change here reaches every company on that package straight away.</p>
        <button className="btn-primary" onClick={() => setEditing('new')}><Plus className="w-4 h-4" />Add package</button>
      </div>
      <ErrorNote error={list.error} onRetry={list.reload} />
      {list.loading && !list.data ? <SkeletonRows rows={3} /> : list.data?.length === 0 ? (
        <EmptyState icon={Package} title="No packages yet" />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {(list.data || []).map((p) => {
            // Usual features count towards "every feature"; extras (startsOff) are listed on their own.
            const core = FEATURES.filter((f) => !f.startsOff);
            const included = core.filter((f) => p.features?.[f.key] !== false);
            const extras = FEATURES.filter((f) => f.startsOff && p.features?.[f.key] === true);
            return (
              <section key={p.id} className={`card p-5 ${p.active ? '' : 'opacity-70'}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="section-title truncate">{p.name}</h2>
                    <p className="text-[15px] font-semibold num mt-0.5">{priceText(p)}</p>
                  </div>
                  <span className={`text-xs font-semibold rounded-full px-2.5 py-1 ${p.active ? 'bg-present/15 text-present' : 'bg-ink/10 text-muted'}`}>
                    {p.active ? 'On sale' : 'Hidden'}
                  </span>
                </div>
                {p.description && <p className="text-[14px] text-muted mt-2">{p.description}</p>}
                <dl className="grid grid-cols-2 gap-3 mt-4 text-[14px]">
                  <div><dt className="text-muted">Companies on it</dt><dd className="font-semibold num">{p.companies}</dd></div>
                  <div><dt className="text-muted">Staff limit</dt><dd className="font-semibold num">{p.max_employees || 'No limit'}</dd></div>
                </dl>
                <p className="text-[13px] text-muted mt-3">
                  {included.length === core.length ? 'Includes every feature' : `Includes ${included.length} of ${core.length} features. Not included: ${core.filter((f) => p.features?.[f.key] === false).map((f) => f.label).join(', ')}`}
                  {extras.length ? `. Extras: ${extras.map((f) => f.label).join(', ')}` : ''}
                </p>
                <div className="flex flex-wrap gap-2 mt-4">
                  <button className="btn-ghost" onClick={() => setEditing(p)}>Edit</button>
                  {Number(p.companies) === 0 && <button className="btn-ghost" onClick={() => remove(p)}><Trash2 className="w-4 h-4" />Delete</button>}
                </div>
              </section>
            );
          })}
        </div>
      )}
      {editing && <PackageForm pkg={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); list.reload(); }} />}
    </div>
  );
}

/** Add a package or change one: name, price, staff limit and which features it includes. */
function PackageForm({ pkg, onClose, onSaved }) {
  const toast = useToast();
  const isNew = !pkg;
  const [f, setF] = useState(() => ({
    name: pkg?.name || '', description: pkg?.description || '', price: pkg?.price ?? 0, currency: pkg?.currency || 'INR',
    pricing: pkg?.pricing || 'per_employee', billing: pkg?.billing || 'monthly', max_employees: pkg?.max_employees ?? '',
    active: pkg ? pkg.active : true, sort_order: pkg?.sort_order ?? 0,
    // A new package starts with every feature ticked; untick what it leaves out.
    features: { ...ALL_ON, ...(pkg?.features || {}) },
  }));
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));

  const save = async (e) => {
    e.preventDefault();
    const err = {};
    if (f.name.trim().length < 2) err.name = 'Enter the package name.';
    if (f.price === '' || !(Number(f.price) >= 0)) err.price = 'Enter a price of 0 or more.';
    if (!/^[A-Z]{3}$/.test(f.currency)) err.currency = 'Use a 3-letter code such as INR or USD.';
    if (f.max_employees !== '' && !(Number(f.max_employees) >= 1)) err.max_employees = 'Enter a number of 1 or more, or leave it empty for no limit.';
    setErrors(err);
    if (Object.keys(err).length) return;
    // Send a tick (true or false) for every feature, so the package says exactly what it includes.
    const features = Object.fromEntries(FEATURES.map((ft) => [ft.key, f.features[ft.key] !== false]));
    setBusy(true);
    try {
      await api.savePackage({ ...f, id: pkg?.id, name: f.name.trim(), features, max_employees: f.max_employees === '' ? null : Number(f.max_employees) });
      toast.success(isNew ? `${f.name.trim()} added` : 'Package updated', { detail: isNew ? undefined : 'Every company on it gets the change.' });
      onSaved();
    } catch (ex) {
      toast.error('Couldn’t save the package', { detail: friendlyError(ex) });
    } finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} wide title={isNew ? 'Add a package' : `Edit ${pkg.name}`}
      subtitle={isNew ? 'Set the price and tick the features it includes.' : `Changes reach the ${pkg.companies} compan${Number(pkg.companies) === 1 ? 'y' : 'ies'} on this package straight away.`}
      footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button form="package-form" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : isNew ? 'Add package' : 'Save changes'}</button></>}>
      <form id="package-form" onSubmit={save} noValidate className="space-y-4 pb-2">
        <div className="grid gap-4 sm:grid-cols-2">
          <TextInput label="Package name" name="name" value={f.name} error={errors.name} onChange={set('name')} hint="For example Basic, Standard or Pro." />
          <TextInput label="Short description" name="description" value={f.description} onChange={set('description')} hint="Optional. Only you see it." />
        </div>
        <div className="grid gap-4 sm:grid-cols-4">
          <TextInput label="Price" name="price" type="number" min="0" step="0.01" value={f.price} error={errors.price} onChange={set('price')} />
          <TextInput label="Currency" name="currency" value={f.currency} error={errors.currency} onChange={(e) => setF((x) => ({ ...x, currency: e.target.value.toUpperCase().slice(0, 3) }))} />
          <Select label="Price is" name="pricing" value={f.pricing} onChange={set('pricing')}>
            <option value="per_employee">For each active staff</option>
            <option value="flat">One amount for the company</option>
          </Select>
          <Select label="Billed" name="billing" value={f.billing} onChange={set('billing')}>
            <option value="monthly">Every month</option>
            <option value="yearly">Every year</option>
          </Select>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextInput label="Staff limit" name="max_employees" type="number" min="1" value={f.max_employees} error={errors.max_employees} onChange={set('max_employees')} hint="Most active staff a company on this package can have. Leave empty for no limit." />
          <TextInput label="Order in lists" name="sort_order" type="number" value={f.sort_order} onChange={set('sort_order')} hint="Smaller numbers come first." />
        </div>
        <Toggle label="On sale" hint="Hidden packages stay on the companies already using them, but can’t be picked for others." checked={f.active} onChange={(v) => setF((x) => ({ ...x, active: v }))} />
        <div>
          <h3 className="font-semibold mb-1">Features in this package</h3>
          <p className="text-[13px] text-muted mb-2">Tick what this package includes. New features you add later show up here too.</p>
          <div className="grid gap-x-6 sm:grid-cols-2">
            {FEATURES.map((ft) => (
              <Toggle key={ft.key} label={ft.label} checked={f.features[ft.key] !== false}
                onChange={(v) => setF((x) => ({ ...x, features: { ...x.features, [ft.key]: v } }))} />
            ))}
          </div>
        </div>
      </form>
    </Modal>
  );
}
