// Draws an uploaded letterhead template (made by docxLetterhead.js or letterheadUpload.js)
// on a pdf-lib page. Used by every PDF the app makes, in the browser and in the email jobs.
import { rgb, StandardFonts } from 'pdf-lib';

const colour = (h = '000000') => { const n = parseInt(String(h).replace('#', ''), 16) || 0; return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255); };
const embedded = new WeakMap(); // pdf document → its pictures, fonts and letterhead page, so each is added once

function cache(doc) {
  if (!embedded.has(doc)) embedded.set(doc, { img: new Map(), font: new Map(), pdf: null });
  return embedded.get(doc);
}
async function imageFor(doc, tpl, id) {
  const c = cache(doc);
  if (c.img.has(id)) return c.img.get(id);
  const m = /^data:image\/(png|jpe?g);base64,(.+)$/.exec(tpl.images?.[id] || '');
  let img = null;
  if (m) { try { img = m[1] === 'png' ? await doc.embedPng(m[2]) : await doc.embedJpg(m[2]); } catch { img = null; } }
  c.img.set(id, img);
  return img;
}
async function fontFor(doc, name) {
  const c = cache(doc);
  if (!c.font.has(name)) c.font.set(name, await doc.embedFont(Object.values(StandardFonts).includes(name) ? name : StandardFonts.Helvetica));
  return c.font.get(name);
}

/** True when a usable uploaded letterhead is set. */
export const hasTemplate = (tpl) => !!tpl && ((tpl.kind === 'pdf' && tpl.pdf) || (tpl.kind === 'docx' && (tpl.first?.items?.length || tpl.rest?.items?.length)));

/**
 * Where body text may go on a page with this letterhead, in PDF points from the bottom.
 * HR can override the space at the top and bottom in Settings → Letterhead (tpl.adjust).
 */
export function templateArea(tpl, pageSize, pageIndex = 0) {
  const [W, H] = pageSize;
  // Every letterhead keeps its proportions: it is scaled to the page width, never stretched.
  const k = W / (tpl.page?.w || W);
  const zone = (pageIndex > 0 && tpl.rest) || tpl.first || {};
  const top = tpl.adjust?.top ?? zone.top ?? tpl.margins?.top ?? 72;
  const bottom = tpl.adjust?.bottom ?? zone.bottom ?? tpl.margins?.bottom ?? 72;
  return { top: H - top * k, bottom: bottom * k };
}

/**
 * Draws the letterhead on a page. pageIndex 0 uses the first-page design when the Word file has one.
 * Returns the same as templateArea().
 */
export async function drawTemplate(doc, page, tpl, pageIndex = 0) {
  const { width: W, height: H } = page.getSize();
  if (tpl.kind === 'pdf') {
    // The uploaded page itself is placed on the document, so it looks exactly as uploaded.
    const c = cache(doc);
    const pw = tpl.page?.w || W, ph = tpl.page?.h || H, k = W / pw;
    const same = Math.abs(ph * k - H) < 2; // same shape as the document page (e.g. both A4)
    if (!c.pdf) {
      const bytes = Uint8Array.from(atob(tpl.pdf), (ch) => ch.charCodeAt(0));
      if (same) [c.pdf] = await doc.embedPdf(bytes, [0]);
      else {
        // Another page size (e.g. US Letter): the top half stays at the top and the bottom half at
        // the bottom, both at the same scale, so nothing is stretched.
        const { PDFDocument } = await import('pdf-lib');
        const src = (await PDFDocument.load(bytes)).getPage(0);
        const mid = Math.min(ph / 2, H / k / 2);
        c.pdf = { top: await doc.embedPage(src, { left: 0, right: pw, bottom: ph - mid, top: ph }), bottom: await doc.embedPage(src, { left: 0, right: pw, bottom: 0, top: mid }), mid };
      }
    }
    if (c.pdf.top) {
      page.drawPage(c.pdf.top, { x: 0, y: H - c.pdf.mid * k, width: W, height: c.pdf.mid * k });
      page.drawPage(c.pdf.bottom, { x: 0, y: 0, width: W, height: c.pdf.mid * k });
    } else page.drawPage(c.pdf, { x: 0, y: 0, width: W, height: H });
    return templateArea(tpl, [W, H], pageIndex);
  }
  const src = tpl.page || { w: W, h: H };
  const k = W / src.w; // keep proportions; fit the width of the PDF page
  const zone = (pageIndex > 0 && tpl.rest) || tpl.first;
  // Items in the top half keep their distance from the top; items in the bottom half keep their distance from the bottom.
  const Y = (it, y) => (it.bg ? H - y * (H / src.h) : it.zone === 'bottom' ? (src.h - y) * k : H - y * k);
  const X = (it, x) => (it.bg ? x * (W / src.w) : x * k);
  const S = (it, v) => (it.bg ? v * (H / src.h) : v * k);
  for (const it of zone?.items || []) {
    if (it.t === 'img') {
      const img = await imageFor(doc, tpl, it.id);
      if (img) page.drawImage(img, { x: X(it, it.x), y: Y(it, it.y + it.h), width: it.bg ? it.w * (W / src.w) : it.w * k, height: S(it, it.h) });
    } else if (it.t === 'rect' || it.t === 'ellipse') {
      const o = { color: it.fill ? colour(it.fill) : undefined, borderColor: it.stroke ? colour(it.stroke) : undefined, borderWidth: it.stroke ? (it.sw || 0.75) * k : 0 };
      const w = it.bg ? it.w * (W / src.w) : it.w * k, h = S(it, it.h);
      if (it.t === 'ellipse') page.drawEllipse({ x: X(it, it.x) + w / 2, y: Y(it, it.y + it.h) + h / 2, xScale: w / 2, yScale: h / 2, ...o });
      else page.drawRectangle({ x: X(it, it.x), y: Y(it, it.y + it.h), width: w, height: h, ...o });
    } else if (it.t === 'line') {
      page.drawLine({ start: { x: X(it, it.x1), y: Y(it, it.y1) }, end: { x: X(it, it.x2), y: Y(it, it.y2) }, thickness: Math.max(0.3, it.w * k), color: colour(it.color) });
    } else if (it.t === 'text') {
      const font = await fontFor(doc, it.font);
      const s = it.field === 'PAGE' ? String(pageIndex + 1) : it.s;
      const size = it.size * k;
      page.drawText(s, { x: X(it, it.x), y: Y(it, it.y), size, font, color: colour(it.color) });
      if (it.u) page.drawLine({ start: { x: X(it, it.x), y: Y(it, it.y) - size * 0.12 }, end: { x: X(it, it.x) + font.widthOfTextAtSize(s, size), y: Y(it, it.y) - size * 0.12 }, thickness: size * 0.06, color: colour(it.color) });
    }
  }
  return templateArea(tpl, [W, H], pageIndex);
}
