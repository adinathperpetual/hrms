// One way to send email for the payslip job and the mailer.
//   RESEND_API_KEY set → Resend (https://resend.com), sender MAIL_FROM (e.g. hr@mail.perpetualinv.com)
//   otherwise          → Microsoft 365 SMTP with SMTP_USER / SMTP_PASS
// send({ fromName, to, toName, replyTo, subject, text, html, attachments, idempotencyKey }) → message id
// Attachments use nodemailer's shape: { filename, content (Buffer) | path (data: URL), contentType, cid }.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function attachmentBuffer(a) {
  if (a.content != null) return Buffer.isBuffer(a.content) ? a.content : Buffer.from(a.content);
  const m = /^data:[^;,]+;base64,(.*)$/s.exec(a.path || '');
  if (m) return Buffer.from(m[1], 'base64');
  throw new Error(`Attachment ${a.filename} has no content.`);
}

export async function makeTransport(env = process.env) {
  if (env.RESEND_API_KEY) {
    const { Resend } = await import('resend');
    const resend = new Resend(env.RESEND_API_KEY);
    const address = env.MAIL_FROM || 'onboarding@resend.dev';
    return {
      name: 'Resend',
      address,
      async verify() {
        // A sending-only key can't list domains ("restricted"), which is fine; anything else is a real problem.
        let error;
        try { ({ error } = await resend.domains.list()); } catch (e) { error = { message: e.message }; }
        if (error && !/restricted/i.test(error.message)) throw new Error(`Resend: ${error.message}`);
      },
      async send(m) {
        const payload = {
          from: `${m.fromName} <${address}>`,
          to: [m.toName ? `${m.toName} <${m.to}>` : m.to],
          replyTo: m.replyTo || undefined,
          subject: m.subject, text: m.text, html: m.html,
          attachments: (m.attachments || []).map((a) => ({
            filename: a.filename, content: attachmentBuffer(a), contentType: a.contentType,
            ...(a.cid ? { inlineContentId: a.cid } : {}),
          })),
        };
        // Retry network errors, 429 and 5xx with backoff; other 4xx errors are final.
        for (let attempt = 1; ; attempt++) {
          let res;
          try { res = await resend.emails.send(payload, m.idempotencyKey ? { idempotencyKey: m.idempotencyKey } : undefined); }
          catch (e) { res = { error: { message: e.message, statusCode: 0 } }; }
          if (!res.error) return res.data.id;
          const code = res.error.statusCode ?? 0;
          const retry = (code === 0 || code === 429 || code >= 500) && attempt < 4;
          if (!retry) throw new Error(`Resend: ${res.error.message}${code ? ` (${code})` : ''}`);
          await sleep(1000 * 2 ** attempt);
        }
      },
    };
  }
  if (!env.SMTP_USER || !env.SMTP_PASS) return null;
  const nodemailer = (await import('nodemailer')).default;
  const t = nodemailer.createTransport({ host: 'smtp.office365.com', port: 587, secure: false, requireTLS: true, auth: { user: env.SMTP_USER, pass: env.SMTP_PASS }, tls: { minVersion: 'TLSv1.2' } });
  const address = env.MAIL_FROM || env.SMTP_USER;
  return {
    name: 'Microsoft 365',
    address,
    verify: () => t.verify(),
    async send(m) {
      const info = await t.sendMail({ from: { name: m.fromName, address }, to: m.toName ? { name: m.toName, address: m.to } : m.to, replyTo: m.replyTo || undefined, subject: m.subject, text: m.text, html: m.html, attachments: m.attachments });
      return info.messageId;
    },
  };
}
