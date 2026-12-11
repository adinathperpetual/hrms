import { useEffect, useState } from 'react';
import { Send } from 'lucide-react';
import Modal from './Modal.jsx';
import { TextInput, Field } from './ui.jsx';
import { useApp } from './AppContext.jsx';
import { useBrand } from './Brand.jsx';
import { useToast } from './Toast.jsx';
import { api, friendlyError } from '../data/api.js';
import { fmtDate } from '../lib/dates.js';
import { ONBOARDING_DEFAULT } from '../pages/admin/Settings.jsx';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
export const appLink = () => window.location.origin + window.location.pathname;

function fill(t, e, settings) {
  const company = settings.legal_name || settings.company_name || 'Perpetual Capital';
  const map = { first_name: e.full_name.split(' ')[0], name: e.full_name, employee_id: e.emp_code, email: e.email, joining_date: fmtDate(e.joining_date), designation: e.designation || 'a member of our team', company, app_link: appLink() };
  return String(t || '').replace(/\{(\w+)\}/g, (m, k) => map[k] ?? m);
}

/** Compose and queue the on-boarding email (sent by the mailer within ~10 minutes). */
export default function OnboardingEmail({ employee, onClose }) {
  const { settings } = useApp();
  const brand = useBrand();
  const toast = useToast();
  const [docs, setDocs] = useState(null);
  const [picked, setPicked] = useState([]);
  const [subject, setSubject] = useState(fill(settings.onboarding_subject || `Welcome to ${settings.company_name}`, employee, settings));
  const [body, setBody] = useState(fill(settings.onboarding_body || ONBOARDING_DEFAULT, employee, settings));
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.listCompanyDocs().then((d) => { setDocs(d); setPicked(d.filter((x) => x.onboarding).map((x) => x.id)); }).catch(() => setDocs([])); }, []);

  const send = async () => {
    setBusy(true);
    try {
      const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:15px;line-height:1.55;color:#121A2B;max-width:600px">${esc(body).replace(/\n/g, '<br>')}</div>`;
      await api.queueEmail({ to: employee.email, to_name: employee.full_name, subject, text: body, html, attachments: (docs || []).filter((d) => picked.includes(d.id)).map((d) => ({ bucket: 'company-docs', path: d.file_path, filename: d.file_name })), app_name: brand.name, purpose: 'onboarding', employee_id: employee.id });
      toast.success('On-boarding email queued', { detail: `To ${employee.email} — it goes out within about 10 minutes. You can check it in Payroll → Email log.` });
      onClose();
    } catch (e) { toast.error('Couldn’t queue the email', { detail: friendlyError(e) }); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} wide title="Send on-boarding email" subtitle={`To ${employee.full_name} <${employee.email}>`}
      footer={<><button className="btn-ghost" onClick={onClose}>Not now</button><button className="btn-primary" onClick={send} disabled={busy}><Send className="w-4 h-4" />{busy ? 'Queuing…' : 'Send email'}</button></>}>
      <div className="space-y-4 pb-2">
        <TextInput label="Subject" name="ob-subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
        <Field label="Message" htmlFor="ob-body" hint={`Edit freely. The default text is set in Settings → On-boarding email.${settings.letterhead ? ' It is sent with your company letterhead at the top and bottom.' : ''}`}><textarea id="ob-body" className="input py-2.5 min-h-[260px] leading-relaxed" value={body} onChange={(e) => setBody(e.target.value)} /></Field>
        <div>
          <div className="label">Attach documents</div>
          {!docs ? <p className="hint">Loading…</p> : docs.length === 0 ? <p className="hint">No documents uploaded yet. Add them in Policies to send them here.</p> : (
            <div className="space-y-1.5">{docs.map((d) => (
              <label key={d.id} className="flex items-center gap-3 rounded-xl px-3 min-h-[44px] hover:bg-surface-2 cursor-pointer">
                <input type="checkbox" className="w-5 h-5 accent-cobalt" checked={picked.includes(d.id)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, d.id] : p.filter((x) => x !== d.id)))} />
                <span className="flex-1 min-w-0 truncate">{d.title}</span><span className="text-[13px] text-muted">{d.category}</span>
              </label>
            ))}</div>
          )}
        </div>
      </div>
    </Modal>
  );
}
