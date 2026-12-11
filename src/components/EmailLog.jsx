// Email log for HR and the admin: every email the app has asked to send (on-boarding emails,
// salary slips) with whether it went out, is still waiting, or failed and why.
// Emails are sent by the mailer on GitHub (scripts/mailer.mjs) every few minutes; it writes the
// result back to the outbox table, and the salary-slip job also records each person's slip.
import { CheckCircle2, Clock, XCircle, AlertTriangle, RefreshCw, Paperclip } from 'lucide-react';
import { useAsync } from './hooks.js';
import { api } from '../data/api.js';
import { monthLabel, fmtDate } from '../lib/dates.js';
import { SkeletonRows, ErrorNote } from './ui.jsx';

const WAIT_WARN_MIN = 45; // the mailer normally runs every 10 minutes; GitHub can delay it a little

const time = (iso) => (iso ? `${fmtDate(iso.slice(0, 10))}, ${new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })}` : '');
const minutesAgo = (iso) => (Date.now() - new Date(iso).getTime()) / 60000;

function what(row) {
  const p = row.payload || {};
  if (row.kind === 'payslips') return `Salary slips for ${monthLabel(p.month)}${p.employee_code ? ` · ${p.employee_code}` : ' · everyone'}`;
  return `${p.purpose === 'onboarding' ? 'On-boarding email' : p.subject || 'Email'} to ${p.to_name || p.to}`;
}

/** For a salary-slip job, how many people were emailed, from the payslips records. */
function slipResult(row, slips) {
  if (row.kind !== 'payslips' || !slips) return null;
  const list = slips.filter((s) => s.month?.slice(0, 7) === row.payload?.month && (!row.payload?.employee_code || s.data?.employee?.emp_code === row.payload.employee_code));
  if (!list.length) return null;
  const failed = list.filter((s) => s.email_error && !s.emailed_at);
  const sent = list.filter((s) => s.emailed_at);
  return { sent: sent.length, total: list.length, failed };
}

export default function EmailLog() {
  const box = useAsync(async () => {
    const [rows, slips] = await Promise.all([api.listOutbox(), api.listPayslips().catch(() => [])]);
    return { rows, slips };
  }, []);
  const rows = box.data?.rows || [];
  const stuck = rows.filter((r) => r.status === 'queued' && minutesAgo(r.created_at) > WAIT_WARN_MIN);
  const oldest = stuck.at(-1);

  return (
    <section className="card overflow-hidden mt-6">
      <div className="flex items-center gap-3 px-5 pt-5 pb-2">
        <div className="flex-1"><h2 className="section-title">Email log</h2><p className="hint !mt-0.5">Every email the app sends, and whether it went out.</p></div>
        <button className="btn-icon" onClick={box.reload} aria-label="Refresh the email log"><RefreshCw className="w-5 h-5" /></button>
      </div>
      <ErrorNote error={box.error} onRetry={box.reload} />
      {stuck.length > 0 && (
        <div className="mx-5 my-2 rounded-2xl bg-absent/10 px-4 py-3 text-[14px] flex gap-2.5" role="alert">
          <AlertTriangle className="w-5 h-5 text-absent shrink-0 mt-0.5" />
          <div><b>{stuck.length === 1 ? '1 email is' : `${stuck.length} emails are`} waiting and not going out.</b> The oldest has waited since {time(oldest.created_at)}. The email sender can't send yet: check its settings on GitHub (README → Step 4) and that Microsoft 365 allows the mailbox to send (README → Step 6). Once fixed, waiting emails go out on the next run.</div>
        </div>
      )}
      {!box.data ? <div className="px-5 pb-5"><SkeletonRows rows={3} /></div> : rows.length === 0 ? (
        <p className="px-5 pb-5 text-muted text-[14px]">No emails sent yet.</p>
      ) : (
        <ul className="divide-y divide-line/60">
          {rows.map((r) => {
            const res = slipResult(r, box.data.slips);
            const files = (r.payload?.attachments || []).map((a) => a.filename);
            const Icon = r.status === 'sent' ? CheckCircle2 : r.status === 'failed' ? XCircle : Clock;
            const tone = r.status === 'sent' ? 'text-present' : r.status === 'failed' ? 'text-absent' : 'text-half';
            const label = r.status === 'sent' ? `Sent ${time(r.sent_at)}` : r.status === 'failed' ? 'Failed' : r.status === 'sending' ? 'Sending now' : 'Waiting to send';
            return (
              <li key={r.id} className="flex gap-3 px-5 py-3">
                <Icon className={`w-5 h-5 shrink-0 mt-0.5 ${tone}`} aria-hidden="true" />
                <div className="flex-1 min-w-0 text-[14px]">
                  <div className="font-medium break-words">{what(r)}</div>
                  <div className={`${tone}`}>{label}<span className="text-muted"> · asked {time(r.created_at)}</span></div>
                  {res && <div className="text-muted">{res.sent} of {res.total} slips emailed{res.failed.length ? ` · not sent: ${res.failed.map((s) => `${s.data?.employee?.emp_code} (${s.email_error})`).join('; ')}` : ''}</div>}
                  {files.length > 0 && <div className="text-muted flex items-start gap-1"><Paperclip className="w-3.5 h-3.5 mt-1 shrink-0" />{files.join(', ')}</div>}
                  {r.kind === 'payslips' && <div className="text-muted">Each person gets only their own salary slip and leave report.</div>}
                  {r.status === 'failed' && r.error && <div className="text-absent break-words">{r.error.slice(-300)}</div>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
