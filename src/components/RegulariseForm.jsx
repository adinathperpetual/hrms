import { useState } from 'react';
import Modal from './Modal.jsx';
import { TextInput, Field } from './ui.jsx';
import { useToast } from './Toast.jsx';
import { api, friendlyError } from '../data/api.js';
import { todayIST, fmtDate } from '../lib/dates.js';

/** Ask HR to fix a day you forgot to punch in or out. */
export default function RegulariseForm({ open, onClose, date, onDone }) {
  const toast = useToast();
  const [f, setF] = useState({ work_date: date || todayIST(), in_time: '10:00', out_time: '19:00', reason: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try {
      await api.requestRegularisation(f);
      toast.success('Regularisation sent to HR', { detail: `${fmtDate(f.work_date)} · ${f.in_time} – ${f.out_time}` });
      onDone?.(); onClose();
    } catch (x) { setErr(friendlyError(x)); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Regularise attendance" subtitle="Forgot to punch in or out? Tell HR your actual times. Once approved, the day is updated."
      footer={<><button type="button" className="btn-ghost" onClick={onClose}>Cancel</button><button form="reg-form" className="btn-primary" disabled={busy}>{busy ? 'Sending…' : 'Send to HR'}</button></>}>
      <form id="reg-form" onSubmit={submit} className="space-y-4 pb-2">
        <TextInput label="Date" name="reg-date" type="date" max={todayIST()} value={f.work_date} onChange={set('work_date')} />
        <div className="grid grid-cols-2 gap-3">
          <TextInput label="In time" name="reg-in" type="time" value={f.in_time} onChange={set('in_time')} />
          <TextInput label="Out time" name="reg-out" type="time" value={f.out_time} onChange={set('out_time')} />
        </div>
        <Field label="Reason" htmlFor="reg-reason"><textarea id="reg-reason" className="input py-2.5 min-h-[76px]" value={f.reason} onChange={set('reason')} placeholder="e.g. Phone battery died — was in office all day" /></Field>
        {err && <p className="err" role="alert">{err}</p>}
      </form>
    </Modal>
  );
}
