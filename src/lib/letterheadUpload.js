// Browser-only: reads an uploaded letterhead (Word .docx, or a PDF exported from Word)
// and prepares everything the app needs to reuse it:
//   • the letterhead template drawn on every PDF (letterheadDraw.js)
//   • a picture of the top and bottom of the letterhead for emails (emailLetterhead.js)
import { PDFDocument } from 'pdf-lib';
import { parseDocxLetterhead } from './docxLetterhead.js';
import { drawTemplate, templateArea } from './letterheadDraw.js';
import { openPdf, renderPage, closePdf } from './pdfView.js';
import { A4 } from './pdfCommon.js';

const MAX_SIDE = 1800;          // pictures are shrunk to at most this many pixels across
const MAX_TEMPLATE = 1.8e6;     // about 1.8 MB, so the app stays quick to open

const toBase64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml', tif: 'image/tiff', tiff: 'image/tiff' };

/** Loads picture bytes into something a canvas can draw. */
async function decode(bytes, mime) {
  const blob = new Blob([bytes], { type: mime });
  if (mime !== 'image/svg+xml' && 'createImageBitmap' in globalThis) {
    try { return await createImageBitmap(blob); } catch { /* fall back to <img> below */ }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}

/**
 * Turns one picture from the Word file into a PNG or JPEG data URL, applying Word's crop
 * and shrinking very large pictures. Returns null if the browser can't read it (e.g. EMF).
 */
export async function prepareImage({ bytes, ext, crop }) {
  const mime = MIME[ext];
  if (!mime) return null;
  let img;
  try { img = await decode(bytes, mime); } catch { return null; }
  const iw = img.width || img.naturalWidth, ih = img.height || img.naturalHeight;
  if (!iw || !ih) return null;
  const c = crop || { l: 0, t: 0, r: 0, b: 0 };
  const sx = iw * c.l, sy = ih * c.t, sw = iw * (1 - c.l - c.r), sh = ih * (1 - c.t - c.b);
  const k = Math.min(1, MAX_SIDE / Math.max(sw, sh));
  // Small PNG/JPEG pictures without a crop are kept exactly as they are
  if (!crop && k === 1 && (ext === 'png' || ext === 'jpg' || ext === 'jpeg') && bytes.length < 600e3) return `data:${mime};base64,${toBase64(bytes)}`;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(sw * k)); canvas.height = Math.max(1, Math.round(sh * k));
  canvas.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return ext === 'jpg' || ext === 'jpeg' ? canvas.toDataURL('image/jpeg', 0.9) : canvas.toDataURL('image/png');
}

/** A blank A4 page with the letterhead on it (used for previews and for the email pictures). */
export async function samplePdf(tpl, { pages = 1, fill } = {}) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage(A4);
    const area = await drawTemplate(doc, page, tpl, i);
    if (fill) await fill(doc, page, area, i);
  }
  return doc.save();
}

/** Finds where the letterhead's printing stops at the top and starts at the bottom of a page picture. */
function findBands(canvas) {
  const ctx = canvas.getContext('2d');
  const { width, height } = canvas;
  const data = ctx.getImageData(0, 0, width, height).data;
  const inked = (y) => { for (let x = 0; x < width; x += 2) { const i = (y * width + x) * 4; if (data[i] < 235 || data[i + 1] < 235 || data[i + 2] < 235) return true; } return false; };
  let top = 0, bottom = height;
  for (let y = 0; y < height * 0.4; y++) if (inked(y)) top = y + 1;
  for (let y = height - 1; y > height * 0.7; y--) if (inked(y)) bottom = y;
  return { top, bottom, height };
}

/** Pictures of the letterhead's top and bottom for emails (PNG data URLs, 1200 px wide). */
export async function emailStrips(tpl) {
  const pdf = await openPdf(await samplePdf(tpl));
  try {
    const canvas = await renderPage(pdf, 1, 600, { scale: 1200 / A4[0] });
    const k = canvas.width / A4[0];
    const area = templateArea(tpl, A4, 0);
    const band = findBands(canvas);
    const cut = (y0, y1) => {
      if (y1 - y0 < 4) return null;
      const c = document.createElement('canvas');
      c.width = canvas.width; c.height = Math.round(y1 - y0);
      c.getContext('2d').drawImage(canvas, 0, y0, canvas.width, c.height, 0, 0, c.width, c.height);
      return c.toDataURL('image/png');
    };
    // Top strip: from the top of the page to the end of the printed header (or the text start line)
    const headEnd = Math.min(band.top + 8, (A4[1] - area.top) * k);
    const footStart = Math.max(band.bottom - 8, (A4[1] - area.bottom) * k);
    return { header: band.top > 0 ? cut(0, Math.max(headEnd, band.top)) : null, footer: band.bottom < band.height ? cut(Math.min(footStart, band.bottom), band.height) : null, width: 600 };
  } finally { closePdf(pdf); }
}

/**
 * Reads the uploaded file and returns the letterhead template, ready to save in Settings.
 * @param {File} file  .docx (preferred) or .pdf
 */
export async function readLetterheadFile(file) {
  const name = file.name || '';
  const ext = name.split('.').pop().toLowerCase();
  const buf = new Uint8Array(await file.arrayBuffer());
  let tpl;
  if (ext === 'docx' || ext === 'dotx') {
    tpl = await parseDocxLetterhead(buf, { prepareImage });
  } else if (ext === 'pdf') {
    tpl = await readPdfLetterhead(buf);
  } else if (['png', 'jpg', 'jpeg', 'webp'].includes(ext)) {
    tpl = await readPdfLetterhead(await imageToPdf(buf, ext));
    tpl.source = 'image';
  } else if (ext === 'doc' || ext === 'dot') {
    throw new Error('This is an old Word file (.doc). In Word, use File → Save As → Word Document (.docx), then upload that.');
  } else {
    throw new Error('Upload the letterhead as a PDF, a picture (PNG or JPG) or a Word file (.docx).');
  }
  tpl.email = await emailStrips(tpl).catch(() => null);
  tpl.file_name = name;
  const size = JSON.stringify(tpl).length;
  if (size > MAX_TEMPLATE) throw new Error(`The letterhead is too large (${(size / 1e6).toFixed(1)} MB after reading). Use smaller pictures in the Word file (Picture Format → Compress Pictures → Email quality) and upload again.`);
  return tpl;
}

/**
 * A picture of the letterhead (PNG / JPG) becomes a one-page A4 PDF, placed exactly as it is:
 * a full-page picture fills the page; a wide strip (just the header) goes across the top.
 */
async function imageToPdf(buf, ext) {
  const doc = await PDFDocument.create();
  const page = doc.addPage(A4);
  const [W, H] = A4;
  let img;
  if (ext === 'png') img = await doc.embedPng(buf);
  else if (ext === 'jpg' || ext === 'jpeg') img = await doc.embedJpg(buf);
  else {
    const url = await prepareImage({ bytes: buf, ext: 'webp' });
    if (!url) throw new Error('This picture can’t be read. Save it as PNG or JPG and upload again.');
    img = await doc.embedPng(url.split(',')[1]);
  }
  const h = (img.height / img.width) * W;
  page.drawImage(img, { x: 0, y: H - Math.min(h, H), width: W, height: Math.min(h, H) });
  return doc.save();
}

/** A one-page PDF letterhead: its first page is drawn behind every page; the blank space is found automatically. */
async function readPdfLetterhead(buf) {
  let src;
  try { src = await PDFDocument.load(buf, { ignoreEncryption: false }); } catch { throw new Error('This PDF can’t be opened. If it’s password-protected, save it again without a password.'); }
  const one = await PDFDocument.create();
  const [p] = await one.copyPages(src, [0]);
  one.addPage(p);
  const bytes = await one.save();
  const { width, height } = p.getSize();
  // Find the printed top and bottom from a picture of the page
  const pdf = await openPdf(bytes);
  let band;
  try { band = findBands(await renderPage(pdf, 1, 600, { scale: 600 / width })); } finally { closePdf(pdf); }
  const k = height / band.height;
  const top = Math.round(Math.max(56, band.top * k + 14));
  const bottom = Math.round(Math.max(48, (band.height - band.bottom) * k + 14));
  return {
    version: 1, kind: 'pdf', page: { w: width, h: height }, pdf: toBase64(bytes),
    first: { items: [], top, bottom }, rest: null, margins: { top, bottom }, images: {}, source: 'pdf',
    warnings: src.getPageCount() > 1 ? ['Only the first page of the PDF is used as the letterhead.'] : [],
  };
}
