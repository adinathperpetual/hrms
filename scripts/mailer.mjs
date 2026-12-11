#!/usr/bin/env node
// Sends the emails the app queues in the `outbox` table, through Resend (RESEND_API_KEY) or Microsoft 365 SMTP.
//   kind 'email'    → { to, to_name, subject, text, html, attachments: [{ bucket, path, filename }] }
//   kind 'payslips' → { month, employee_code?, resend? }  (runs scripts/payslips.mjs)
// Runs every 10 minutes from .github/workflows/mailer.yml.
// Several companies: each queued email carries the company that queued it (outbox.company_id).
// It is sent with that company's app name, reply-to address and letterhead, may only attach that
// company's documents, and may only go to that company's own staff.
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and RESEND_API_KEY + MAIL_FROM, or SMTP_USER + SMTP_PASS.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createClient } from '@supabase/supabase-js';
import { makeTransport } from './mail-transport.mjs';
import { wrapWithLetterhead } from '../src/lib/emailLetterhead.js';

const env = process.env;
const run = promisify(execFile);
// Without these settings nothing can be sent. The run still ends normally (so GitHub doesn't email a
// failure every 10 minutes), but it shows a warning, and the app's Email log shows emails waiting.
if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) { console.log('::warning::Emails are NOT being sent: add the SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY secrets (README → Step 4). Skipping.'); process.exit(0); }
const sb = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

const { data: jobs, error } = await sb.from('outbox').select('*').eq('status', 'queued').order('created_at').limit(25);
if (error) { console.error('✖', error.message); process.exit(1); }
if (!jobs.length) { console.log('Nothing to send.'); process.exit(0); }
const mailer = await makeTransport(env);
if (!mailer) { console.error('✖ Emails are NOT being sent: add the RESEND_API_KEY secret (or SMTP_USER and SMTP_PASS) — README → Step 4.'); process.exit(1); }

// Everything about the company that queued an email: name, settings, letterhead and its documents.
// Read once per company per run. `companyId` is undefined on a database from before the
// multi-company change; then there is one company and the old one-row tables are used.
const companies = new Map();
async function companyInfo(companyId) {
  if (companies.has(companyId)) return companies.get(companyId);
  const byCompany = (q) => (companyId ? q.eq('company_id', companyId) : q.eq('id', 1));
  const { data: company } = companyId ? await sb.from('companies').select('id, code, name, status, features').eq('id', companyId).maybeSingle() : { data: null };
  const { data: settings } = await byCompany(sb.from('settings').select('*')).maybeSingle();
  // The company letterhead HR uploaded (if any): its pictures go at the top and bottom of every email.
  const { data: lh } = await byCompany(sb.from('letterheads').select('template')).maybeSingle(); // no table yet → no letterhead
  let docs = sb.from('company_documents').select('file_path, file_name');
  if (companyId) docs = docs.eq('company_id', companyId);
  const { data: companyDocs } = await docs;
  const info = {
    company, settings, app: settings?.app_name || 'Perpetual Capital HRMS', letterhead: lh?.template || null,
    allowedDocs: new Map((companyDocs || []).map((d) => [d.file_path, d.file_name])),
  };
  companies.set(companyId, info);
  return info;
}
// Check the email service first. If it refuses, stop with a plain message and leave every
// email waiting, so they all go out on the first run after it's fixed.
try { await mailer.verify(); } catch (e) {
  console.log(`::error::${mailer.name} refused to send (${e.responseCode || e.code || e.message}). No email was sent; they all stay waiting. ` +
    (mailer.name === 'Resend' ? 'Fix: check the RESEND_API_KEY secret, and that MAIL_FROM is on a domain verified in Resend.'
      : 'Fix: README → Step 6 (turn on Authenticated SMTP for this mailbox, check SMTP_PASS, or ask IT to allow SMTP sign-in).'));
  process.exit(1);
}
const mark = (id, patch) => sb.from('outbox').update(patch).eq('id', id);

// Attachments: only company documents that HR uploaded in Policies can be attached, picked by
// their storage path. Anything else (another bucket, an address proof, a made-up path) is refused,
// so an email can never carry a file it shouldn't. Very large emails are refused.
const MAX_ATTACH = 20 * 1024 * 1024;
async function loadAttachments(list, allowedDocs) {
  const out = [];
  let total = 0;
  for (const a of list || []) {
    if (a.bucket !== 'company-docs' || !allowedDocs.has(a.path)) throw new Error(`Attachment "${a.filename}" isn't one of the company documents in Policies, so it wasn't sent. Pick the documents again and resend.`);
    const { data, error: e } = await sb.storage.from('company-docs').download(a.path);
    if (e) throw new Error(`Attachment ${a.filename} couldn't be read: ${e.message}. It may have been removed from Policies.`);
    const content = Buffer.from(await data.arrayBuffer());
    total += content.length;
    if (total > MAX_ATTACH) throw new Error('The attachments add up to more than 20 MB, which may be refused. Send fewer documents.');
    out.push({ filename: allowedDocs.get(a.path) || a.filename, content });
  }
  return out;
}
// The address must be the employee's own email when the email is for an employee (e.g. on-boarding).
// It must also be someone in the same company as the person who queued it.
async function checkRecipient(p, companyId) {
  if (!p.to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.to)) throw new Error(`"${p.to || ''}" isn't a valid email address.`);
  if (!p.employee_id) return;
  let q = sb.from('employees').select('email').eq('id', p.employee_id);
  if (companyId) q = q.eq('company_id', companyId);
  const { data: emp } = await q.maybeSingle();
  if (!emp) throw new Error('The employee for this email no longer exists.');
  if (String(emp.email).toLowerCase() !== String(p.to).toLowerCase()) throw new Error(`The address ${p.to} isn't this employee's email (${emp.email}) any more. Open the employee and send again.`);
}

let failed = 0;
const done = new Map(); // payslip requests already run in this round, so a person isn't emailed twice
for (const job of jobs) {
  const { count } = await sb.from('outbox').update({ status: 'sending' }, { count: 'exact' }).eq('id', job.id).eq('status', 'queued');
  if (!count) continue; // another run took it
  try {
    const { company, settings, app, letterhead, allowedDocs } = await companyInfo(job.company_id);
    if (company && company.status !== 'active') throw new Error(`${company.name} is paused, so its emails are not sent.`);
    if (job.kind === 'email') {
      const p = job.payload;
      // Respect the company's package: no welcome emails if that feature is switched off.
      if (p.purpose === 'onboarding' && company?.features?.onboarding_email === false) throw new Error('Welcome emails are switched off for this company.');
      await checkRecipient(p, job.company_id);
      const attachments = await loadAttachments(p.attachments, allowedDocs);
      const branded = p.html ? wrapWithLetterhead(p.html, letterhead) : { html: p.html, attachments: [] };
      const msgId = await mailer.send({
        fromName: app, to: p.to, toName: p.to_name, idempotencyKey: `outbox-${job.id}`,
        replyTo: settings?.hr_email || undefined, subject: p.subject, text: p.text, html: branded.html, attachments: [...attachments, ...branded.attachments],
      });
      console.log(`✓ #${job.id} email to ${p.to} (${mailer.name} ${msgId})${attachments.length ? ` with ${attachments.map((a) => a.filename).join(', ')}` : ''}`);
    } else if (job.kind === 'payslips') {
      const p = job.payload;
      // HR may press "Email" more than once before the mailer runs; send each request only once.
      const key = `${company?.code || ''}|${p.month}|${p.employee_code || 'all'}`;
      if (done.has(key)) {
        await mark(job.id, { status: 'sent', sent_at: new Date().toISOString(), error: `Same request as #${done.get(key)}, sent once.` });
        console.log(`– #${job.id} payslips ${key}: same as #${done.get(key)}, not sent twice`);
        continue;
      }
      done.set(key, job.id);
      const { stdout } = await run('node', ['scripts/payslips.mjs'], { env: { ...env, COMPANY: company?.code || '', MONTH: p.month || '', EMPLOYEE_ID: p.employee_code || '', RESEND: p.resend ? 'true' : '', DRY_RUN: '' }, maxBuffer: 10 * 1024 * 1024 });
      console.log(`✓ #${job.id} payslips ${p.month}${p.employee_code ? ' ' + p.employee_code : ''}\n${stdout.split('\n').slice(-3).join('\n')}`);
    }
    await mark(job.id, { status: 'sent', sent_at: new Date().toISOString(), error: null });
    await new Promise((r) => setTimeout(r, 2500));
  } catch (e) {
    failed++;
    const msg = (e.stderr || e.message || String(e)).toString().slice(-800);
    console.error(`✖ #${job.id} ${job.kind}: ${msg}`);
    await mark(job.id, { status: 'failed', error: msg });
  }
}
if (failed) process.exit(1);
