import { useState } from 'react';
import { Database } from 'lucide-react';
import { useAsync } from './hooks.js';
import { useToast } from './Toast.jsx';
import { ErrorNote, SkeletonRows, EmptyState, Field } from './ui.jsx';
import Modal from './Modal.jsx';
import { api, friendlyError } from '../data/api.js';

// Data changes sent by the SQL support person (a database login, not an app login).
// Nothing in a script runs until an HR Admin of the main company (or the HRMS owner) approves it here.
// A change that touches another company's rows: only the HRMS owner.
// Each change keeps every row before and after, so an applied change can be undone.
const STATUS = {
  pending: ['Waiting for you', 'bg-cobalt/10 text-cobalt'],
  applied: ['Applied', 'bg-present/10 text-present'],
  rejected: ['Rejected', 'bg-absent/10 text-absent'],
  failed: ['Failed, nothing changed', 'bg-absent/10 text-absent'],
  undone: ['Undone', 'bg-surface-2 text-muted'],
  invalid: ['Not accepted', 'bg-surface-2 text-muted'],
};
const stamp = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const OP = { insert: 'added', update: 'changed', delete: 'deleted', INSERT: 'Add', UPDATE: 'Change', DELETE: 'Delete' };
const counts = (c) => Object.entries(c || {}).map(([k, n]) => { const [t, op] = k.split(' '); return `${n} ${t.replace(/_/g, ' ')} row${n === 1 ? '' : 's'} ${OP[op] || op}`; }).join(', ');
const show = (o) => Object.entries(o || {}).map(([k, v]) => `${k}: ${v === null ? '—' : typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ');

export default function SupportChanges({ onCount }) {
  const toast = useToast();
  const list = useAsync(async () => { const rows = await api.listSupportChanges(); onCount?.(rows.filter((r) => r.status === 'pending').length); return rows; }, []);
  const [busy, setBusy] = useState(null);
  const [reject, setReject] = useState(null);

  const act = async (r, kind, note) => {
    setBusy(`${kind}${r.id}`);
    try {
      if (kind === 'undo') {
        const res = await api.undoSupportChange(r.id);
        toast.success('Change undone', { detail: `${res.rows_put_back} row${res.rows_put_back === 1 ? '' : 's'} put back` });
      } else {
        const res = await api.decideSupportChange(r.id, kind === 'approve', note);
        if (res.status === 'applied') toast.success('Approved and applied', { detail: counts(res.rows) });
        else if (res.status === 'rejected') toast.success('Rejected', { detail: 'Nothing was changed' });
        else toast.error('The script failed, nothing was changed', { detail: res.error });
      }
      setReject(null); list.reload();
    } catch (e) { toast.error('Couldn’t do that', { detail: friendlyError(e) }); } finally { setBusy(null); }
  };

  return (
    <section className="card overflow-hidden">
      <div className="p-4 border-b border-line/70 text-[14px] text-muted">Data changes sent by the SQL support person. Nothing runs until you approve it. Each applied change can be undone if the rows haven’t been edited since.</div>
      <ErrorNote error={list.error} onRetry={list.reload} />
      {!list.data && !list.error ? <div className="p-5"><SkeletonRows rows={3} /></div> : (list.data || []).length === 0 ? (
        !list.error && <EmptyState icon={Database} title="No data changes yet">When the SQL support person sends one, it waits here for your approval.</EmptyState>
      ) : (
        <ul className="divide-y divide-line/60">
          {list.data.map((r) => {
            const [word, tone] = STATUS[r.status] || [r.status, 'bg-surface-2 text-muted'];
            const sample = r.preview?.sample || [];
            return (
              <li key={r.id} className="px-5 py-4 grid gap-2">
                <div className="flex items-start gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="font-medium">{r.reason}</div>
                    <div className="text-[13px] text-muted num">#{r.id} · from {r.requested_by} · {stamp(r.requested_at)}</div>
                  </div>
                  <span className={`pill ${tone}`}>{word}</span>
                </div>
                <pre className="text-[12.5px] bg-surface-2 rounded-lg p-3 overflow-x-auto whitespace-pre-wrap break-words">{r.sql_text}</pre>
                {r.status === 'pending' && r.preview?.counts && <div className="text-[14px]"><span className="font-medium">It will change:</span> {counts(r.preview.counts)}</div>}
                {r.status === 'pending' && (r.preview?.companies || []).length > 0 && <div className="text-[14px]"><span className="font-medium">Company:</span> {r.preview.companies.join(', ')}</div>}
                {r.status === 'pending' && sample.length > 0 && (
                  <details className="text-[13px]">
                    <summary className="cursor-pointer text-cobalt">See the rows ({sample.length}{sample.length === 20 ? '+' : ''})</summary>
                    <ul className="mt-2 grid gap-1.5">
                      {sample.map((s, i) => (
                        <li key={i} className="bg-surface-2 rounded-md p-2 break-words">
                          <span className="font-medium">{OP[s.op]} in {s.table.replace(/_/g, ' ')}</span>
                          {s.before && <div className="text-muted">Before: {show(s.before)}</div>}
                          {s.after && <div>After: {show(s.after)}</div>}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {r.status === 'applied' && <div className="text-[14px]">Changed {counts(r.result)} · approved by {r.decided_by_name}, {stamp(r.applied_at)}</div>}
                {r.status === 'rejected' && <div className="text-[14px]">Rejected by {r.decided_by_name}, {stamp(r.decided_at)}{r.decision_note ? `: ${r.decision_note}` : ''}</div>}
                {r.status === 'failed' && <div className="text-[14px] text-absent">Approved by {r.decided_by_name} but failed, so nothing changed: {r.apply_error}</div>}
                {r.status === 'undone' && <div className="text-[14px]">Undone by {r.undone_by_name}, {stamp(r.undone_at)}</div>}
                {r.status === 'invalid' && <div className="text-[14px] text-muted">Not accepted: {r.check_error}</div>}
                {r.status === 'pending' && (
                  <div className="flex gap-2 flex-wrap">
                    <button type="button" className="btn-primary" disabled={!!busy} onClick={() => act(r, 'approve')}>{busy === `approve${r.id}` ? 'Applying…' : 'Approve and run'}</button>
                    <button type="button" className="btn-ghost" disabled={!!busy} onClick={() => setReject({ r, note: '' })}>Reject</button>
                  </div>
                )}
                {r.status === 'applied' && (
                  <div><button type="button" className="btn-ghost" disabled={!!busy} onClick={() => act(r, 'undo')}>{busy === `undo${r.id}` ? 'Undoing…' : 'Undo this change'}</button></div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <Modal open={!!reject} onClose={() => setReject(null)} title="Reject this data change" subtitle={reject?.r.reason}
        footer={<><button type="button" className="btn-ghost" onClick={() => setReject(null)}>Cancel</button><button type="button" className="btn-primary" disabled={!reject?.note.trim() || !!busy} onClick={() => act(reject.r, 'reject', reject.note)}>Reject</button></>}>
        {reject && (
          <Field label="Reason (the support person sees it)" htmlFor="sc-note">
            <textarea id="sc-note" className="input py-2.5 min-h-[76px]" maxLength={1000} value={reject.note} onChange={(e) => setReject((x) => ({ ...x, note: e.target.value }))} />
          </Field>
        )}
      </Modal>
    </section>
  );
}
