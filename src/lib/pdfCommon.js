// Shared pdf-lib pieces: colours, letterhead band with the company logo and name, tables and footer.
// Used by salary slips, attendance and leave reports, and HR letters (browser and Node).
import { PDFDocument, StandardFonts, rgb, LineCapStyle } from 'pdf-lib';
import { drawTemplate, hasTemplate } from './letterheadDraw.js';
import { signOffTemplate } from './signOff.js';

export const A4 = [595.28, 841.89];
export const M = 40;
export const hex = (h) => { const n = parseInt(h.slice(1), 16); return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255); };
export const C = {
  NAVY: hex('#15233F'), COBALT: hex('#1D4ED8'), INK: hex('#1B2233'), MUTED: hex('#5B6475'), LINE: hex('#DDE2EA'),
  SOFT: hex('#F4F6FA'), WHITE: rgb(1, 1, 1), MINT: hex('#E8F5EF'), GREEN: hex('#14724D'), RED: hex('#C2413A'), AMBER: hex('#9A6A00'), LIGHT: hex('#AFC3F5'),
};
// Standard PDF fonts only cover Latin-1: drop anything else (e.g. ₹ → caller prints "Rs.").
export const clean = (s) => String(s ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/[^\x20-\x7E -ÿ]/g, '');
export const money = (n) => 'Rs. ' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export async function newDoc({ title, author, creator }) {
  const doc = await PDFDocument.create();
  doc.setTitle(clean(title)); doc.setAuthor(clean(author)); doc.setCreator(clean(creator)); doc.setProducer(clean(creator));
  const reg = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ital = await doc.embedFont(StandardFonts.HelveticaOblique);
  return { doc, reg, bold, ital };
}

/** Text helpers bound to a page. */
export function pen(page, f) {
  const text = (s, x, y, { font = f.reg, size = 10, color = C.INK } = {}) => page.drawText(clean(s), { x, y, font, size, color });
  const right = (s, x, y, o = {}) => { const font = o.font || f.reg, size = o.size || 10; text(s, x - font.widthOfTextAtSize(clean(s), size), y, o); };
  const width = (s, { font = f.reg, size = 10 } = {}) => font.widthOfTextAtSize(clean(s), size);
  /** Wrap text to a width; returns the lines. */
  const wrap = (s, maxW, { font = f.reg, size = 10 } = {}) => {
    const out = [];
    for (const para of clean(s).split('\n')) {
      let line = '';
      for (const w of para.split(/\s+/)) {
        const t = line ? line + ' ' + w : w;
        if (font.widthOfTextAtSize(t, size) > maxW && line) { out.push(line); line = w; } else line = t;
      }
      out.push(line);
    }
    return out;
  };
  return { text, right, width, wrap };
}

const SQUARE = 'M116 0 H396 A116 116 0 0 1 512 116 V396 A116 116 0 0 1 396 512 H116 A116 116 0 0 1 0 396 V116 A116 116 0 0 1 116 0 Z';

/** Company logo (uploaded PNG/JPEG data URL) or the default tick mark, in a rounded square. */
export async function drawLogo(doc, page, x, y, size, logo) {
  const k = size / 512;
  const m = /^data:image\/(png|jpe?g);base64,(.+)$/.exec(logo || '');
  let img = null;
  if (m) { try { img = m[1] === 'png' ? await doc.embedPng(m[2]) : await doc.embedJpg(m[2]); } catch { img = null; } }
  if (img) {
    page.drawSvgPath(SQUARE, { x, y: y + size, scale: k, color: C.WHITE });
    const pad = size * 0.08, box = size - 2 * pad, sc = Math.min(box / img.width, box / img.height);
    page.drawImage(img, { x: x + (size - img.width * sc) / 2, y: y + (size - img.height * sc) / 2, width: img.width * sc, height: img.height * sc });
    return;
  }
  page.drawSvgPath(SQUARE, { x, y: y + size, scale: k, color: hex('#2A4170') });
  page.drawSvgPath('M150 268 L226 344 L366 184', { x, y: y + size, scale: k, borderColor: C.WHITE, borderWidth: 48, borderLineCap: LineCapStyle.Round });
}

/**
 * Company details to print, filtered by Settings → Letterhead ('letter' or 'payslip').
 * When HR has uploaded a letterhead (Settings → Letterhead → Upload), it is passed along as
 * `template` and used instead of the built-in design — on letters, reports and salary slips alike.
 */
export function companyHead(settings = {}, kind = 'letter') {
  const head = companyFields(settings, kind);
  if (hasTemplate(settings.letterhead)) Object.defineProperty(head, 'template', { value: settings.letterhead, enumerable: false });
  // The company's own sign-off (Settings → Sign-off on documents), still with {company} in it.
  // Kept out of the printed letterhead fields (not enumerable), like the template above.
  Object.defineProperty(head, 'signOff', { value: { letter: signOffTemplate(settings, 'letter'), payslip: signOffTemplate(settings, 'payslip') }, enumerable: false });
  return head;
}
function companyFields(settings, kind) {
  const fields = (kind === 'payslip' ? settings.payslip_fields : settings.letterhead_fields) || ['name', 'cin', 'gstin'];
  const all = {
    name: settings.legal_name || settings.company_name || '', tagline: settings.tagline, cin: settings.cin, gstin: settings.gstin,
    phone: settings.phone, email: settings.company_email, website: settings.website, address: settings.company_address,
  };
  return Object.fromEntries(Object.entries(all).filter(([k, v]) => v && (k === 'name' || fields.includes(k))).map(([k, v]) => [k, k === 'name' && !fields.includes('name') ? '' : v]));
}

/**
 * Letterhead in the company's style: logo on the left, legal name (first word in indigo), tagline,
 * a rule, CIN / GSTIN and contact details; a label and title on the right. Returns y below it.
 * `company` may be a name string or a companyHead() object.
 */
// Lowest y that body text may use on each page (above the footer / the uploaded letterhead's footer).
const pageBottoms = new WeakMap();
/** The lowest point body text may reach on this page (PDF points from the bottom). */
export const contentBottom = (page) => pageBottoms.get(page) ?? 80;

export async function letterhead(doc, page, f, { company, head, logo, label, title }) {
  const h = head || (typeof company === 'object' && company) || { name: company || '' };
  const { width, height } = page.getSize();
  const p = pen(page, f);
  const INDIGO = hex('#3B3394');
  if (h.template) {
    // Uploaded letterhead: draw it, then the document's label and title on one line under it.
    const area = await drawTemplate(doc, page, h.template, doc.getPages().indexOf(page));
    pageBottoms.set(page, area.bottom + 48);
    let y = area.top - 4;
    if (label || title) {
      y -= 12;
      if (label) p.text(label.toUpperCase(), M, y, { font: f.bold, size: 9, color: INDIGO });
      if (title) p.right(title, width - M, y - 1, { font: f.bold, size: 14, color: C.INK });
      y -= 10;
      page.drawLine({ start: { x: M, y }, end: { x: width - M, y }, thickness: 0.8, color: C.LINE });
    }
    return y - 6;
  }
  const top = height - 34;
  const size = 56;
  await drawLogo(doc, page, M, top - size, size, logo);
  const x = M + size + 14;
  const rightW = title || label ? 150 : 0;
  const maxW = width - M - x - rightW;
  let y = top - 16;
  if (h.name) {
    const words = clean(h.name).split(/\s+/);
    let sz = 17;
    while (sz > 11 && f.bold.widthOfTextAtSize(words.join(' '), sz) > maxW) sz -= 0.5;
    p.text(words[0], x, y, { font: f.bold, size: sz, color: INDIGO });
    if (words.length > 1) p.text(' ' + words.slice(1).join(' '), x + f.bold.widthOfTextAtSize(words[0], sz), y, { font: f.bold, size: sz, color: C.INK });
    y -= 15;
  }
  if (h.tagline) { p.text(h.tagline, x, y, { font: f.bold, size: 9.5, color: hex('#4A4F5C') }); y -= 7; }
  page.drawLine({ start: { x, y }, end: { x: Math.min(x + 300, width - M - rightW), y }, thickness: 1.2, color: INDIGO });
  y -= 12;
  const reg = [h.cin && `CIN: ${h.cin}`, h.gstin && `GSTIN: ${h.gstin}`].filter(Boolean).join('     ');
  if (reg) { p.text(reg, x, y, { size: 8.5, color: C.MUTED }); y -= 12; }
  const contact = [h.phone, h.email, h.website].filter(Boolean).join('   |   ');
  if (contact) { for (const line of p.wrap(contact, width - M - x, { size: 8.5 })) { p.text(line, x, y, { size: 8.5, color: C.INK }); y -= 11; } }
  if (h.address) { for (const line of p.wrap(h.address, width - M - x, { size: 8.5 })) { p.text(line, x, y, { size: 8.5, color: C.INK }); y -= 11; } }
  if (label) p.right(label.toUpperCase(), width - M, top - 10, { font: f.bold, size: 9, color: INDIGO });
  if (title) p.right(title, width - M, top - 28, { font: f.bold, size: 15, color: C.INK });
  const bottom = Math.min(y, top - size) - 10;
  page.drawRectangle({ x: 0, y: bottom, width, height: 2.5, color: INDIGO });
  return bottom - 6;
}

/** Small print at the bottom of a page; sits just above an uploaded letterhead's footer when there is one. */
export function footer(page, f, left, right = '') {
  const { width } = page.getSize();
  const p = pen(page, f);
  const base = pageBottoms.has(page) ? pageBottoms.get(page) - 56 : 24; // just above the letterhead's own footer
  page.drawLine({ start: { x: M, y: base + 32 }, end: { x: width - M, y: base + 32 }, thickness: 0.6, color: C.LINE });
  p.text(left, M, base + 16, { size: 8.5, color: C.MUTED });
  if (right) p.right(right, width - M, base + 16, { size: 8.5, color: C.MUTED });
}

/**
 * Draws a table that flows onto new pages. cols: [{ label, w, align }]; rows: arrays of strings.
 * rowStyle(i) may return { color, bold, fill }. Returns { page, y } where drawing stopped.
 */
export async function table(ctx, { y, cols, rows, rowH = 18, size = 8.5, rowStyle }) {
  let { page } = ctx;
  const f = ctx.f;
  const head = (yy) => {
    const p = pen(page, f);
    page.drawRectangle({ x: M, y: yy - 6, width: page.getSize().width - 2 * M, height: rowH + 2, color: C.NAVY });
    let x = M + 6;
    for (const c of cols) {
      if (c.align === 'right') p.right(c.label, x + c.w - 10, yy, { font: f.bold, size, color: C.WHITE });
      else p.text(c.label, x, yy, { font: f.bold, size, color: C.WHITE });
      x += c.w;
    }
    return yy - rowH - 2;
  };
  y = head(y);
  for (let i = 0; i < rows.length; i++) {
    if (y < contentBottom(page)) { page = await ctx.newPage(); y = head(ctx.top); }
    const p = pen(page, f);
    const st = rowStyle?.(i) || {};
    if (st.fill) page.drawRectangle({ x: M, y: y - 5, width: page.getSize().width - 2 * M, height: rowH, color: st.fill });
    let x = M + 6;
    rows[i].forEach((cell, j) => {
      const c = cols[j];
      let s = String(cell ?? '');
      const font = st.bold ? f.bold : f.reg;
      while (s && font.widthOfTextAtSize(clean(s), size) > c.w - 8) s = s.slice(0, -2) + '…';
      const color = (j === st.colorCol ? st.color : null) || C.INK;
      if (c.align === 'right') p.right(s, x + c.w - 10, y, { font, size, color }); else p.text(s, x, y, { font, size, color });
      x += c.w;
    });
    page.drawLine({ start: { x: M, y: y - 6 }, end: { x: page.getSize().width - M, y: y - 6 }, thickness: 0.4, color: C.LINE });
    y -= rowH;
  }
  ctx.page = page;
  return { page, y };
}
