import { useState } from 'react';
import { Download, Receipt } from 'lucide-react';
import { useAsync } from './hooks.js';
import { useToast } from './Toast.jsx';
import { TextInput, Select, EmptyState, SkeletonRows } from './ui.jsx';
import { saveBytes } from './download.js';
import { api, friendlyError } from '../data/api.js';
import { fmtDate } from '../lib/dates.js';

// GST state codes (first two digits of a GSTIN).
export const GST_STATES = [['01', 'Jammu and Kashmir'], ['02', 'Himachal Pradesh'], ['03', 'Punjab'], ['04', 'Chandigarh'], ['05', 'Uttarakhand'], ['06', 'Haryana'], ['07', 'Delhi'], ['08', 'Rajasthan'], ['09', 'Uttar Pradesh'], ['10', 'Bihar'], ['11', 'Sikkim'], ['12', 'Arunachal Pradesh'], ['13', 'Nagaland'], ['14', 'Manipur'], ['15', 'Mizoram'], ['16', 'Tripura'], ['17', 'Meghalaya'], ['18', 'Assam'], ['19', 'West Bengal'], ['20', 'Jharkhand'], ['21', 'Odisha'], ['22', 'Chhattisgarh'], ['23', 'Madhya Pradesh'], ['24', 'Gujarat'], ['26', 'Dadra and Nagar Haveli and Daman and Diu'], ['27', 'Maharashtra'], ['29', 'Karnataka'], ['30', 'Goa'], ['31', 'Lakshadweep'], ['32', 'Kerala'], ['33', 'Tamil Nadu'], ['34', 'Puducherry'], ['35', 'Andaman and Nicobar Islands'], ['36', 'Telangana'], ['37', 'Andhra Pradesh'], ['38', 'Ladakh']];
const STATUS = { trialing: 'Free trial', active: 'Active', expired: 'Expired' };
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** HR Settings → Billing: plan, renewal, GST details for invoices, and past invoices as PDFs. */
export default function BillingSection() {
  const toast = useToast();
  const bill = useAsync(() => api.myBilling(), []);
  const invs = useAsync(() => api.listInvoices(), []);
  const [g, setG] = useState(null);
  const [busy, setBusy] = useState(false);
  const b = bill.data;
  const form = g || (b ? { legal_name: b.legal_name || '', state: b.billing_state_code || '', gstin: b.gstin || '' } : null);
  const set = (k) => (e) => setG({ ...form, [k]: e.target.value });

  const saveGst = async (e) => {
    e.preventDefault();
    const gstin = form.gstin.trim().toUpperCase();
    if (!form.state) { toast.error('Pick your state'); return; }
    if (gstin && (!GSTIN_RE.test(gstin) || gstin.slice(0, 2) !== form.state)) { toast.error('Check the GSTIN', { detail: 'It has 15 characters and starts with your state code.' }); return; }
    setBusy(true);
    try { await api.saveBillingProfile({ legalName: form.legal_name.trim(), stateCode: form.state, gstin }); toast.success('GST details saved'); setG(null); bill.reload(); }
    catch (x) { toast.error('Couldn’t save', { detail: friendlyError(x) }); } finally { setBusy(false); }
  };
  const download = async (inv) => {
    try {
      const { invoicePdf } = await import('../lib/invoicePdf.js');
      const seller = inv.seller?.name ? inv.seller : await api.invoiceSeller(); // the seller as printed when the invoice was made
      saveBytes(await invoicePdf(inv, seller), `Invoice-${inv.invoice_no.replace(/\//g, '-')}.pdf`);
    } catch (x) { toast.error('Couldn’t make the invoice', { detail: friendlyError(x) }); }
  };

  return (
    <section className="card p-5 self-start">
      <h2 className="section-title">Billing</h2>
      {!b ? <SkeletonRows rows={2} /> : (
        <>
          <dl className="grid grid-cols-2 gap-3 mt-3 text-[15px]">
            <div><dt className="text-muted text-[13px]">Plan</dt><dd className="font-medium">{b.plan || '—'}</dd></div>
            <div><dt className="text-muted text-[13px]">Status</dt><dd className={`font-medium ${b.subscription_status === 'expired' ? 'text-absent' : ''}`}>{STATUS[b.subscription_status] || b.subscription_status}</dd></div>
            <div><dt className="text-muted text-[13px]">{b.subscription_status === 'trialing' ? 'Trial ends' : 'Renews on'}</dt>
              <dd className="font-medium num">{fmtDate(b.subscription_status === 'trialing' ? String(b.trial_ends_at || '').slice(0, 10) : b.renewal_date) || '—'}</dd></div>
          </dl>
          <p className="hint">Pay by UPI or bank transfer (NEFT). Your plan is renewed once we receive it, and the invoice appears below.</p>
          <form onSubmit={saveGst} className="mt-4 grid sm:grid-cols-2 gap-3">
            <TextInput label="Legal name for invoices" name="bill_legal" value={form.legal_name} onChange={set('legal_name')} />
            <Select label="State" name="bill_state" value={form.state} onChange={set('state')}>
              <option value="">Pick your state</option>
              {GST_STATES.map(([c, n]) => <option key={c} value={c}>{c} · {n}</option>)}
            </Select>
            <TextInput label="GSTIN (optional)" name="bill_gstin" value={form.gstin} onChange={set('gstin')} className="sm:col-span-2" hint="Add it to claim input tax credit." />
            <button className="btn-outline sm:col-span-2 sm:w-auto" disabled={busy}>{busy ? 'Saving…' : 'Save GST details'}</button>
          </form>
        </>
      )}
      <h3 className="font-semibold text-[15px] mt-5">Invoices</h3>
      {!invs.data ? <SkeletonRows rows={2} /> : invs.data.length === 0 ? <EmptyState icon={Receipt} title="No invoices yet" /> : (
        <ul className="divide-y divide-line/60 mt-2">
          {invs.data.map((i) => (
            <li key={i.id} className="flex items-center gap-3 py-2.5">
              <div className="flex-1 min-w-0"><div className="font-medium num">{i.invoice_no}</div><div className="text-[13px] text-muted num">{fmtDate(i.invoice_date)} · Rs. {Number(i.total).toLocaleString('en-IN')}</div></div>
              <button className="btn-icon" onClick={() => download(i)} aria-label={`Download invoice ${i.invoice_no}`}><Download className="w-[18px] h-[18px]" /></button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
