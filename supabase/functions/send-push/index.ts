// send-push: delivers one alert to every phone or computer where that person turned alerts on.
//
// In plain words:
//   - The database calls this right after an alert is saved, with the alert's number and a
//     password that only the database and this sender know (kept in Supabase's Vault).
//   - It looks up the alert and the person's devices, and sends each device the title and
//     text, signed with the HRMS's own key so browsers accept it. It also says which company
//     the alert belongs to, so the phone shows that company's logo.
//   - A device that was switched off or uninstalled answers "gone"; it is removed so we stop
//     sending to it. Anything else that fails is simply skipped: the alert is still under the bell.
//   - It never sends anything unless the password matches, so nobody else can use it.
//   - The very first time it runs it makes the HRMS's signing keys and locks them in Vault
//     (nobody ever sees them). After that it reuses them, so devices keep working.
import { createClient } from 'npm:@supabase/supabase-js@2.49.4';
import webpush from 'npm:web-push@3.6.7';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});

// Compares two passwords without leaking how much of them matched.
function same(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// The folder name for a company's pictures: the first 16 characters of a fingerprint of its id
// (the same as scripts/brand-lib.mjs companyKey), so company ids never appear in addresses.
async function companyKey(id: string) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`hrms-install:${id}`)));
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return reply(405, { error: 'POST only' });

  let { data: cfg, error: cfgErr } = await db.rpc('push_sender_config');
  if (cfgErr) return reply(500, { error: 'Push setup could not be read' });
  // First run: make the signing keys and keep them in Vault (only stored if none exist yet).
  if (!cfg?.hrms_push_private || !cfg?.hrms_push_public) {
    const keys = webpush.generateVAPIDKeys();
    const { error } = await db.rpc('push_store_keys', { p_public: keys.publicKey, p_private: keys.privateKey });
    if (error) return reply(500, { error: 'Push keys could not be stored' });
    ({ data: cfg } = await db.rpc('push_sender_config'));
  }
  let body: { id?: unknown; setup?: boolean } = {};
  try { body = await req.json(); } catch { /* empty body */ }
  if (body.setup) return reply(200, { ready: !!cfg?.hrms_push_public });   // the one-time setup call
  if (!cfg?.hrms_push_hook || !same(req.headers.get('x-hrms-push') ?? '', cfg.hrms_push_hook)) return reply(401, { error: 'Not allowed' });

  const id = Number(body.id);
  if (!Number.isFinite(id)) return reply(400, { error: 'Bad request' });

  const { data: note } = await db.from('notifications').select('id, employee_id, company_id, title, body').eq('id', id).maybeSingle();
  if (!note) return reply(404, { error: 'No such alert' });
  const { data: devices } = await db.from('push_subscriptions').select('id, endpoint, p256dh, auth').eq('employee_id', note.employee_id);
  if (!devices?.length) return reply(200, { sent: 0 });

  webpush.setVapidDetails(cfg.hrms_push_subject || 'mailto:alerts@example.com', cfg.hrms_push_public, cfg.hrms_push_private);
  // What the phone shows: the alert's title and text. Tapping it opens the HRMS.
  // `company` tells the phone which company's logo to show (see the app's sw.js). It is the same
  // short fingerprint of the company id that names the company's folder on the website.
  let companyId: string | null = note.company_id;
  if (!companyId) {
    const { data: emp } = await db.from('employees').select('company_id').eq('id', note.employee_id).maybeSingle();
    companyId = emp?.company_id ?? null;
  }
  const company = companyId ? await companyKey(companyId) : null;
  const payload = JSON.stringify({ title: note.title, body: note.body, tag: `hrms-${note.id}`, url: '#/', company });

  let sent = 0, removed = 0, failed = 0;
  for (const d of devices) {
    try {
      await webpush.sendNotification({ endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } }, payload,
        { TTL: 24 * 60 * 60, urgency: 'high', timeout: 8000 });
      sent++;
      await db.from('push_subscriptions').update({ last_ok_at: new Date().toISOString() }).eq('id', d.id);
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) { removed++; await db.from('push_subscriptions').delete().eq('id', d.id); }
      else { failed++; console.error('push failed', code ?? '', String((e as Error).message ?? e).slice(0, 200)); }
    }
  }
  return reply(200, { sent, removed, failed });
});
