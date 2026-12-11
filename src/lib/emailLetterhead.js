// Puts the company letterhead on emails.
// When HR uploads a letterhead (Settings → Letterhead), the app also makes two pictures of it:
// the printed top of the page and the printed bottom (template.email.header / .footer).
// Emails show those pictures at the top and bottom, so they look like the company's paper.
// Used by scripts/mailer.mjs (emails the app queues) and scripts/payslips.mjs (monthly payslips).
// Works in Node and in the browser: it only builds HTML text and nodemailer attachment entries.

const HEAD_CID = 'letterhead-top@hrms';
const FOOT_CID = 'letterhead-bottom@hrms';
const isPng = (s) => typeof s === 'string' && s.startsWith('data:image/png;base64,');

/** True when the letterhead has email pictures. */
export const hasEmailLetterhead = (template) => isPng(template?.email?.header) || isPng(template?.email?.footer);

/**
 * The pieces to add to an email:
 *  - header / footer: table rows (<tr>…</tr>) with the pictures, or '' when there is none
 *  - attachments: nodemailer attachments that carry the pictures inside the email (not as downloads)
 * Pictures are sent inside the email ("cid" images) because many mail apps block pictures from links.
 */
export function emailLetterhead(template) {
  const e = template?.email || {};
  const row = (cid, alt) => `<tr><td style="padding:0;line-height:0;font-size:0;background:#fff"><img src="cid:${cid}" alt="${alt}" width="560" style="display:block;width:100%;max-width:560px;height:auto;border:0"></td></tr>`;
  const attachments = [];
  if (isPng(e.header)) attachments.push({ filename: 'letterhead-top.png', path: e.header, cid: HEAD_CID, contentDisposition: 'inline' });
  if (isPng(e.footer)) attachments.push({ filename: 'letterhead-bottom.png', path: e.footer, cid: FOOT_CID, contentDisposition: 'inline' });
  return {
    header: isPng(e.header) ? row(HEAD_CID, 'Company letterhead') : '',
    footer: isPng(e.footer) ? row(FOOT_CID, '') : '',
    attachments,
  };
}

/**
 * Wraps the body of an email in the letterhead: picture on top, the message, picture at the bottom.
 * `html` is the message as the app wrote it (a <div> or a whole <html> page).
 * Without a letterhead the email is returned unchanged.
 */
export function wrapWithLetterhead(html, template) {
  if (!hasEmailLetterhead(template)) return { html, attachments: [] };
  const lh = emailLetterhead(template);
  const inner = String(html || '').replace(/^[\s\S]*?<body[^>]*>/i, '').replace(/<\/body>[\s\S]*$/i, '');
  const page = `<!doctype html><html><body style="margin:0;background:#F3F5F9;font-family:Segoe UI,Arial,sans-serif;color:#121A2B">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#F3F5F9;padding:24px 12px"><tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#fff;border:1px solid #E3E7EE">
${lh.header}
<tr><td style="padding:24px 28px;font-size:15px;line-height:1.5">${inner}</td></tr>
${lh.footer}
</table></td></tr></table></body></html>`;
  return { html: page, attachments: lh.attachments };
}
