// One compliance checklist (company or one employee), grouped, with a dialog to update an item.
// Used by HR → Compliance, and read-only on the employee's own Profile.
import { useRef, useState } from 'react';
import { CheckCircle2, Circle, MinusCircle, Paperclip, Pencil, AlertTriangle } from 'lucide-react';
import Modal from './Modal.jsx';
import { TextInput, Field, Select } from './ui.jsx';
import { useToast } from './Toast.jsx';
import { saveBytes } from './download.js';
import { api, friendlyError } from '../data/api.js';
import { FREQ_LABEL, STATUS } from '../lib/compliance.js';
import { fmtDate, todayIST } from '../lib/dates.js';

const PILL = {
  done: 'bg-present/10 text-present',
  pending: 'bg-half/15 text-[#B45309] dark:text-[#F6CF6B]',
  na: 'bg-ink/5 text-muted',
};
const ICON = { done: CheckCircle2, pending: Circle, na: MinusCircle };

export async function openComplianceFile(r, toast) {
  try { saveBytes(await api.fileBytes('compliance', r.file_path), r.file_name || 'document'); }
  catch (e) { toast.error('Couldn’t open the file', { detail: friendlyError(e) }); }
}

function EditItem({ item, record, employeeId, onClose, onSaved }) {
  const toast = useToast();
  const input = useRef(null);
  const [f, setF] = useState({ status: record?.status || 'done', ref_no: record?.ref_no || '', done_on: record?.done_on || todayIST(), valid_until: record?.valid_until || '', note: record?.note || '' });
  const [file, setFile] = useState(null);
  const [removeFile, setRemoveFile] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const save = async (e) => {
    e.preventDefault();
    if (file && file.size > 10e6) { toast.error('The file is larger than 10 MB'); return; }
    setBusy(true);
    try {
      await api.saveCompliance({ employee_id: employeeId || null, item_key: item.key, ...f, file, removeFile });
      toast.success('Saved', { detail: item.name }); onSaved(); onClose();
    } catch (x) { toast.error('Couldn’t save', { detail: friendlyError(x) }); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={item.name} subtitle={`${item.law} · ${FREQ_LABEL[item.freq]}`}
      footer={<><button type="button" className="btn-ghost" onClick={onClose}>Cancel</button><button form="cmp-form" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button></>}>
      <form id="cmp-form" onSubmit={save} className="space-y-4 pb-2">
        {item.hint && <p className="hint !mt-0">{item.hint}</p>}
        <Select label="Status" name="cmp-status" value={f.status} onChange={set('status')}>
          {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
        {f.status === 'done' && (
          <div className="grid sm:grid-cols-2 gap-4">
            <TextInput label="Number or reference (optional)" name="cmp-ref" value={f.ref_no} onChange={set('ref_no')} placeholder="e.g. registration or challan no." className="sm:col-span-2" />
            <TextInput label="Done on" name="cmp-done" type="date" value={f.done_on} onChange={set('done_on')} />
            <TextInput label="Valid until / next due (optional)" name="cmp-valid" type="date" value={f.valid_until} onChange={set('valid_until')} />
          </div>
        )}
        <Field label="Note (optional)" htmlFor="cmp-note"><textarea id="cmp-note" className="input py-2.5 min-h-[64px]" maxLength={1000} value={f.note} onChange={set('note')} /></Field>
        <Field label="Document (PDF or picture, up to 10 MB)">
          <input ref={input} type="file" className="hidden" accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.xls,.xlsx" onChange={(e) => { setFile(e.target.files?.[0] || null); setRemoveFile(false); e.target.value = ''; }} />
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn-outline" onClick={() => input.current?.click()}><Paperclip className="w-4 h-4" />{file || (record?.file_path && !removeFile) ? 'Replace file' : 'Attach file'}</button>
            <span className="text-[14px] text-muted break-all">{file ? file.name : record?.file_path && !removeFile ? record.file_name : 'No file'}</span>
            {(file || (record?.file_path && !removeFile)) && <button type="button" className="btn-ghost !min-h-[36px] text-sm" onClick={() => { setFile(null); setRemoveFile(!!record?.file_path); }}>Remove</button>}
          </div>
        </Field>
      </form>
    </Modal>
  );
}

/** A grouped checklist. records: rows from compliance_records for this company / employee. */
export default function ComplianceList({ items, groups, records, employeeId, onSaved, readOnly }) {
  const toast = useToast();
  const [edit, setEdit] = useState(null);
  const by = new Map((records || []).map((r) => [r.item_key, r]));
  const today = todayIST();
  return (
    <div className="space-y-5">
      {groups.map((g) => {
        const list = items.filter((i) => i.group === g.key);
        if (!list.length) return null;
        const done = list.filter((i) => by.get(i.key)?.status === 'done').length;
        return (
          <section key={g.key} className="card overflow-hidden">
            <div className="px-5 pt-4 pb-2 flex items-center justify-between gap-3"><h2 className="section-title">{g.label}</h2><span className="text-[13px] text-muted num">{done}/{list.length} done</span></div>
            <ul className="divide-y divide-line/60 border-t border-line/70">
              {list.map((i) => {
                const r = by.get(i.key); const st = r?.status || 'pending'; const Icon = ICON[st];
                const expired = st === 'done' && r?.valid_until && r.valid_until < today;
                return (
                  <li key={i.key} className="flex items-start gap-3 px-5 py-3 min-h-[64px]">
                    <Icon className={`w-5 h-5 mt-0.5 shrink-0 ${st === 'done' ? 'text-present' : st === 'na' ? 'text-muted' : 'text-half'}`} />
                    <div className="flex-1 min-w-0">
                      <div className="font-medium">{i.name}</div>
                      <div className="text-[13px] text-muted">{i.law} · {FREQ_LABEL[i.freq]}</div>
                      {(r?.ref_no || r?.done_on || r?.valid_until || r?.note) && (
                        <div className="text-[13px] mt-0.5 break-words">
                          {[r.ref_no && `Ref ${r.ref_no}`, r.done_on && st === 'done' && `Done ${fmtDate(r.done_on)}`, r.valid_until && `Valid until ${fmtDate(r.valid_until)}`, r.note].filter(Boolean).join(' · ')}
                        </div>
                      )}
                      {expired && <div className="text-[13px] text-absent mt-0.5 flex items-center gap-1"><AlertTriangle className="w-3.5 h-3.5" />Expired or due again</div>}
                    </div>
                    <span className={`pill shrink-0 ${PILL[st]}`}>{STATUS[st]}</span>
                    {r?.file_path && <button className="btn-icon" onClick={() => openComplianceFile(r, toast)} aria-label={`Download the file for ${i.name}`} title={r.file_name}><Paperclip className="w-[18px] h-[18px]" /></button>}
                    {!readOnly && <button className="btn-icon" onClick={() => setEdit(i)} aria-label={`Update ${i.name}`}><Pencil className="w-[18px] h-[18px]" /></button>}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {edit && <EditItem item={edit} record={by.get(edit.key)} employeeId={employeeId} onClose={() => setEdit(null)} onSaved={onSaved} />}
    </div>
  );
}
