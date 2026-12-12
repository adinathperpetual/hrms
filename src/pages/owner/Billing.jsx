// HRMS owner: offline billing (UPI / NEFT). No payment gateway.
// "Extend trial" adds days to a company's free trial. "Mark paid" records a payment
// you received, renews the company and makes a GST invoice (9% CGST + 9% SGST in the
// seller's state, otherwise 18% IGST). A company whose plan has run out becomes read-only.
import { useState } from 'react';
import Modal from '../../components/Modal.jsx';
import { TextInput, Select } from '../../components/ui.jsx';
import { useAsync } from '../../components/hooks.js';
import { useToast } from '../../components/Toast.jsx';
import { GST_STATES } from '../../components/BillingSection.jsx';
import { api, friendlyError } from '../../data/api.js';
import { fmtDate, todayIST } from '../../lib/dates.js';

const STATUS = { trialing: 'Free trial', active: 'Paid', expired: 'Expired' };

/** One line on a company card: billing state and the two actions. */
export function BillingLine({ c, bill, onChanged }) {
  const [open, setOpen] = useState(null); // 'trial' | 'paid'
  if (!bill) return null;
  const until = bill.subscription_status === 'trialing' ? String(bill.trial_ends_at || '').slice(0, 10) : bill.renewal_date;
  return (
    <div className="mt-3 rounded-xl bg-surface-2 px-3 py-2 text-[14px]">
      <div className={bill.locked ? 'text-absent font-medium' : ''}>
        {STATUS[bill.subscription_status] || bill.subscription_status}{until ? ` until ${fmtDate(until)}` : ''}{bill.locked ? ' · read-only now' : ''}
      </div>
      {bill.last_invoice && <div className="text-[13px] text-muted">Last invoice {bill.last_invoice}{bill.last_paid ? `, paid ${fmtDate(bill.last_paid)}` : ''}</div>}
      <div className="flex flex-wrap gap-2 mt-1">
        <button className="btn-ghost !min-h-[36px]" onClick={() => setOpen('trial')}>Extend trial</button>
        <button className="btn-ghost !min-h-[36px]" onClick={() => setOpen('paid')}>Mark paid (UPI/NEFT)</button>
      </div>
      {open === 'trial' && <ExtendTrial c={c} onClose={() => setOpen(null)} onDone={onChanged} />}
      {open === 'paid' && <MarkPaid c={c} bill={bill} onClose={() => setOpen(null)} onDone={onChanged} />}
    </div>
  );
}

function ExtendTrial({ c, onClose, onDone }) {
  const toast = useToast();
  const [days, setDays] = useState(14);
  const [busy, setBusy] = useState(false);
  const go = async (e) => {
    e.preventDefault();
    if (!(Number(days) >= 1 && Number(days) <= 365)) { toast.error('Use 1 to 365 days'); return; }
    setBusy(true);
    try { await api.extendTrial(c.id, days); toast.success(`${c.name}: trial extended by ${days} days`); onClose(); onDone(); }
    catch (x) { toast.error('Couldn’t extend the trial', { detail: friendlyError(x) }); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`Extend ${c.name}'s trial`}
      footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button form="trial-form" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Extend trial'}</button></>}>
      <form id="trial-form" onSubmit={go}><TextInput label="Extra days" name="trial_days" type="number" value={days} onChange={(e) => setDays(e.target.value)} /></form>
    </Modal>
  );
}

function MarkPaid({ c, bill, onClose, onDone }) {
  const toast = useToast();
  const [f, setF] = useState({ subtotal: c.price || '', months: c.billing === 'yearly' ? 12 : 1, ref: '', paid: todayIST() });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const go = async (e) => {
    e.preventDefault();
    if (!bill.billing_state_code) { toast.error('Add the company’s state first', { detail: 'Their HR can add it under Settings → Billing.' }); return; }
    if (!(Number(f.subtotal) > 0)) { toast.error('Enter the amount before GST'); return; }
    if (f.ref.trim().length < 4) { toast.error('Enter the UPI or NEFT reference'); return; }
    setBusy(true);
    try { const inv = await api.markPaid({ companyId: c.id, subtotal: f.subtotal, months: f.months, paymentRef: f.ref.trim(), paidAt: f.paid }); toast.success(`Invoice ${inv.invoice_no} made`, { detail: `Rs. ${Number(inv.total).toLocaleString('en-IN')} including GST` }); onClose(); onDone(); }
    catch (x) { toast.error('Couldn’t record the payment', { detail: friendlyError(x) }); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`Mark ${c.name} paid`} subtitle="Renews the plan and makes a GST invoice they can download."
      footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button form="paid-form" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Mark paid'}</button></>}>
      <form id="paid-form" onSubmit={go} className="grid sm:grid-cols-2 gap-3">
        <TextInput label="Amount before GST (Rs.)" name="paid_amount" type="number" step="0.01" value={f.subtotal} onChange={set('subtotal')} />
        <TextInput label="Months paid for" name="paid_months" type="number" value={f.months} onChange={set('months')} />
        <TextInput label="UPI / NEFT reference" name="paid_ref" value={f.ref} onChange={set('ref')} />
        <TextInput label="Received on" name="paid_on" type="date" value={f.paid} onChange={set('paid')} />
      </form>
    </Modal>
  );
}

/** Owner tab: the seller details printed on every invoice. */
export function SellerDetails() {
  const toast = useToast();
  const cur = useAsync(() => api.invoiceSeller(), []);
  const [f, setF] = useState(null);
  const [busy, setBusy] = useState(false);
  const v = f || (cur.data ? { name: cur.data.name || '', address: cur.data.address || '', gstin: cur.data.gstin || '', state_code: cur.data.state_code || '27' } : null);
  const set = (k) => (e) => setF({ ...v, [k]: e.target.value });
  const go = async (e) => {
    e.preventDefault(); setBusy(true);
    try { await api.saveSellerDetails({ ...v, gstin: v.gstin.trim().toUpperCase() }); toast.success('Seller details saved'); setF(null); cur.reload(); }
    catch (x) { toast.error('Couldn’t save', { detail: friendlyError(x) }); } finally { setBusy(false); }
  };
  if (!v) return null;
  return (
    <form onSubmit={go} className="card p-5 grid sm:grid-cols-2 gap-3 max-w-2xl">
      <TextInput label="Business name on invoices" name="seller_name" value={v.name} onChange={set('name')} />
      <TextInput label="GSTIN" name="seller_gstin" value={v.gstin} onChange={set('gstin')} />
      <TextInput label="Address" name="seller_address" value={v.address} onChange={set('address')} className="sm:col-span-2" />
      <Select label="State" name="seller_state" value={v.state_code} onChange={set('state_code')}>
        {GST_STATES.map(([code, n]) => <option key={code} value={code}>{code} · {n}</option>)}
      </Select>
      <button className="btn-primary sm:col-span-2 sm:w-auto" disabled={busy}>{busy ? 'Saving…' : 'Save seller details'}</button>
    </form>
  );
}
