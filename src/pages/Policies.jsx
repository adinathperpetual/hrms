import { useRef, useState } from 'react';
import { Download, Upload, FileText, Trash2, BookOpen, Pencil } from 'lucide-react';
import { useApp } from '../components/AppContext.jsx';
import { useAsync } from '../components/hooks.js';
import { useToast } from '../components/Toast.jsx';
import { PageHeader, ErrorNote, SkeletonRows, EmptyState, TextInput, Select, Toggle } from '../components/ui.jsx';
import Modal from '../components/Modal.jsx';
import DocViewer from '../components/DocViewer.jsx';
import { saveBytes } from '../components/download.js';
import { api, friendlyError } from '../data/api.js';
import { fmtDate } from '../lib/dates.js';
import { isHrRole, isSettingsAdminRole } from '../lib/roles.js';

export const POLICY_CATEGORIES = ['Company rules & regulations', 'Data confidentiality', 'Employee guidelines', 'Working policies', 'Complaint & grievance policy', 'On-boarding documents', 'Other'];
const size = (b) => (b == null ? '' : b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

function DocForm({ doc, onClose, onSaved }) {
  const toast = useToast();
  const input = useRef(null);
  const [f, setF] = useState(doc);
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async (e) => {
    e.preventDefault();
    if (!f.title?.trim()) return setErr('Give the document a title, e.g. “Leave policy 2027”.');
    if (!f.id && !file) return setErr('Choose a file to upload (PDF or Word, up to 20 MB).');
    if (file && file.size > 20 * 1048576) return setErr('That file is over 20 MB. Upload a smaller PDF.');
    setBusy(true); setErr('');
    try {
      if (f.id) await api.updateCompanyDoc({ ...f, title: f.title.trim() });
      else await api.uploadCompanyDoc({ file, title: f.title.trim(), category: f.category, onboarding: f.onboarding });
      toast.success(f.id ? 'Document updated' : 'Document uploaded', { detail: `${f.title} — everyone can download it from Policies.` });
      onSaved(); onClose();
    } catch (x) { setErr(friendlyError(x)); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={f.id ? 'Edit document' : 'Upload a document'} subtitle="Employees can download it from Policies."
      footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button form="doc-form" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : f.id ? 'Save' : 'Upload'}</button></>}>
      <form id="doc-form" onSubmit={save} className="space-y-4 pb-2">
        <TextInput label="Title" name="doc-title" value={f.title} onChange={(e) => setF((x) => ({ ...x, title: e.target.value }))} placeholder="e.g. Code of conduct" />
        <Select label="Category" name="doc-cat" value={f.category} onChange={(e) => setF((x) => ({ ...x, category: e.target.value }))}>{POLICY_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</Select>
        {!f.id && (
          <div>
            <input ref={input} type="file" accept=".pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg" className="hidden" onChange={(e) => setFile(e.target.files?.[0] || null)} />
            <button type="button" className="btn-outline w-full" onClick={() => input.current?.click()}><Upload className="w-4 h-4" />{file ? file.name : 'Choose file'}</button>
            <p className="hint">PDF works best for employees on phones. Up to 20 MB.</p>
          </div>
        )}
        <div className="rounded-2xl bg-surface-2 px-4 py-1"><Toggle checked={!!f.onboarding} onChange={(v) => setF((x) => ({ ...x, onboarding: v }))} label="Send with on-boarding emails" hint="Attached automatically when you welcome a new employee." /></div>
        {err && <p className="err" role="alert">{err}</p>}
      </form>
    </Modal>
  );
}

export default function Policies() {
  const { me } = useApp();
  const toast = useToast();
  const isHr = isHrRole(me.role) || isSettingsAdminRole(me.role); // HR, the admin and the settings admin can upload and edit documents
  const docs = useAsync(() => api.listCompanyDocs(), []);
  const [edit, setEdit] = useState(null);
  const [view, setView] = useState(null); // the document open in the viewer
  const groups = POLICY_CATEGORIES.map((c) => [c, (docs.data || []).filter((d) => d.category === c)]).filter(([, l]) => l.length);

  const download = async (d) => {
    try {
      saveBytes(await api.fileBytes('company-docs', d.file_path), d.file_name);
      toast.success('Downloading', { detail: d.title });
    } catch (e) { toast.error('Couldn’t download', { detail: friendlyError(e) }); }
  };
  const remove = async (d) => {
    if (!window.confirm(`Remove “${d.title}”? Employees will no longer see it.`)) return;
    try { await api.deleteCompanyDoc(d); toast.success('Document removed'); docs.reload(); } catch (e) { toast.error('Couldn’t remove it', { detail: friendlyError(e) }); }
  };

  return (
    <div>
      <PageHeader title="Policies" subtitle="Company rules, policies and on-boarding documents. Tap one to read it, or download it."
        actions={isHr && <button className="btn-primary" onClick={() => setEdit({ title: '', category: POLICY_CATEGORIES[0], onboarding: false })}><Upload className="w-4 h-4" />Upload document</button>} />
      <ErrorNote error={docs.error} onRetry={docs.reload} />
      {!docs.data ? <div className="card p-5"><SkeletonRows rows={4} /></div> : groups.length === 0 ? (
        <div className="card"><EmptyState icon={BookOpen} title="No documents yet" action={isHr && <button className="btn-primary" onClick={() => setEdit({ title: '', category: POLICY_CATEGORIES[0], onboarding: false })}><Upload className="w-4 h-4" />Upload the first one</button>}>
          {isHr ? 'Upload company rules, data confidentiality, employee guidelines, working policies, the complaint policy and on-boarding documents.' : 'HR hasn’t shared any documents yet.'}
        </EmptyState></div>
      ) : (
        <div className="space-y-5">
          {groups.map(([cat, list]) => (
            <section key={cat} className="card overflow-hidden">
              <h2 className="section-title px-5 pt-5 pb-2">{cat}</h2>
              <ul className="divide-y divide-line/60">
                {list.map((d) => (
                  <li key={d.id} className="flex items-center gap-3 px-5 py-3 min-h-[64px]">
                    <div className="w-10 h-10 rounded-xl bg-cobalt-50 dark:bg-cobalt/15 text-cobalt dark:text-cobalt-300 flex items-center justify-center shrink-0"><FileText className="w-5 h-5" /></div>
                    <button type="button" className="flex-1 min-w-0 text-left min-h-[44px]" onClick={() => setView(d)} aria-label={`Open ${d.title}`}><div className="font-medium truncate">{d.title}</div><div className="text-[13px] text-muted truncate">{d.file_name} · {size(d.size_bytes)} · {fmtDate(d.created_at?.slice(0, 10))}{isHr && d.onboarding ? ' · sent with on-boarding' : ''}</div></button>
                    <button className="btn-icon" onClick={() => download(d)} aria-label={`Download ${d.title}`}><Download className="w-5 h-5" /></button>
                    {isHr && <><button className="btn-icon" onClick={() => setEdit({ ...d })} aria-label={`Edit ${d.title}`}><Pencil className="w-[18px] h-[18px]" /></button><button className="btn-icon hover:!text-absent" onClick={() => remove(d)} aria-label={`Remove ${d.title}`}><Trash2 className="w-[18px] h-[18px]" /></button></>}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
      {edit && <DocForm doc={edit} onClose={() => setEdit(null)} onSaved={docs.reload} />}
      <DocViewer open={!!view} onClose={() => setView(null)} title={view?.title || ''} subtitle={view?.category} name={view?.file_name || 'document'}
        load={() => api.fileBytes('company-docs', view.file_path)} />
    </div>
  );
}
