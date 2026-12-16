// Turns a company letterhead made in Microsoft Word (.docx) into a "letterhead template":
// a list of pictures, text and coloured shapes with their exact place on the page.
// The template is saved in Settings and drawn on every PDF the app makes (pdfCommon.js),
// in the browser and in the monthly email job, so the Word file only has to be read once.
//
// What is read: the page size and margins, the header and footer (first-page versions too),
// pictures (inline or floating), text with its size, colour, bold/italic and alignment,
// tables (e.g. logo on the left, address on the right), coloured bars and lines, text boxes,
// paragraph rules, and page numbers. If the header and footer are empty, the page body is used.
// Fonts are drawn with the closest standard PDF font (Helvetica, Times or Courier).

import { PDFDocument, StandardFonts } from 'pdf-lib';
import { readZip } from './zip.js';

const EMU = 12700; // 1 pt = 12 700 EMU (Word drawing units)
const tw = (v, d = 0) => (v == null || v === '' ? d : Number(v) / 20); // twentieths of a point → pt
const emu = (v, d = 0) => (v == null || v === '' ? d : Number(v) / EMU);

// ---------------------------------------------------------------- small XML helpers
const els = (el) => (el ? [...el.childNodes].filter((n) => n.nodeType === 1) : []);
const kids = (el, name) => els(el).filter((n) => n.nodeName === name);
const kid = (el, name) => els(el).find((n) => n.nodeName === name) || null;
const path = (el, ...names) => names.reduce((e, n) => (e ? kid(e, n) : null), el);
const find = (el, name) => (el ? el.getElementsByTagName(name)[0] || null : null);
const findAll = (el, name) => (el ? [...el.getElementsByTagName(name)] : []);
const at = (el, name) => (el && el.getAttribute(name)) ?? null;
const val = (el) => at(el, 'w:val');
const on = (el) => !!el && !['0', 'false', 'off', 'none'].includes(String(val(el)));

/** Replaces <mc:AlternateContent> with its first choice (or fallback) so we see one version. */
function unwrapAlt(el) {
  return els(el).flatMap((c) => {
    if (c.nodeName !== 'mc:AlternateContent') return [c];
    const pick = kid(c, 'mc:Choice') || kid(c, 'mc:Fallback');
    return pick ? els(pick) : [];
  });
}
/** Block-level children of a body/header/cell: paragraphs and tables (content controls unwrapped). */
function blocksOf(el) {
  return unwrapAlt(el).flatMap((c) => {
    if (c.nodeName === 'w:p' || c.nodeName === 'w:tbl') return [c];
    if (c.nodeName === 'w:sdt') return blocksOf(kid(c, 'w:sdtContent'));
    if (c.nodeName === 'w:customXml') return blocksOf(c);
    return [];
  });
}

// ---------------------------------------------------------------- colours (incl. theme colours)
function hsl(hex) {
  const n = parseInt(hex, 16), r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l];
  const d = mx - mn, s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  const h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}
function fromHsl([h, s, l]) {
  const f = (p, q, t) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  let r = l, g = l, b = l;
  if (s) { const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q; r = f(p, q, h + 1 / 3); g = f(p, q, h); b = f(p, q, h - 1 / 3); }
  return [r, g, b].map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
}
/** Applies lumMod/lumOff/tint/shade from a DrawingML colour element. */
function colourMods(hex, el) {
  let c = hex;
  for (const m of els(el)) {
    const v = Number(at(m, 'val')) / 100000;
    const [h, s, l] = hsl(c);
    if (m.nodeName === 'a:lumMod') c = fromHsl([h, s, l * v]);
    else if (m.nodeName === 'a:lumOff') c = fromHsl([h, s, l + v]);
    else if (m.nodeName === 'a:tint') c = fromHsl([h, s, l + (1 - l) * (1 - v)]);
    else if (m.nodeName === 'a:shade') c = fromHsl([h, s, l * v]);
  }
  return c;
}

// ---------------------------------------------------------------- styles
function readRPr(rPr, base, theme) {
  const p = { ...base };
  if (!rPr) return p;
  const b = kid(rPr, 'w:b'); if (b) p.bold = on(b);
  const i = kid(rPr, 'w:i'); if (i) p.italic = on(i);
  const u = kid(rPr, 'w:u'); if (u) p.underline = on(u);
  const caps = kid(rPr, 'w:caps'); if (caps) p.caps = on(caps);
  const sz = kid(rPr, 'w:sz'); if (sz) p.size = Number(val(sz)) / 2;
  const col = kid(rPr, 'w:color');
  if (col) {
    const tc = at(col, 'w:themeColor');
    if (tc && theme[themeKey(tc)]) p.color = theme[themeKey(tc)];
    else if (val(col) && val(col) !== 'auto') p.color = val(col).toUpperCase();
    else if (val(col) === 'auto') p.color = '000000';
  }
  const f = kid(rPr, 'w:rFonts');
  if (f) p.font = at(f, 'w:ascii') || at(f, 'w:hAnsi') || p.font;
  const hide = kid(rPr, 'w:vanish'); if (hide) p.hidden = on(hide);
  return p;
}
function readPPr(pPr, base) {
  const p = { ...base, tabs: [...(base.tabs || [])] };
  if (!pPr) return p;
  const jc = kid(pPr, 'w:jc'); if (jc) p.jc = val(jc);
  const sp = kid(pPr, 'w:spacing');
  if (sp) {
    if (at(sp, 'w:before') != null) p.before = tw(at(sp, 'w:before'));
    if (at(sp, 'w:after') != null) p.after = tw(at(sp, 'w:after'));
    if (at(sp, 'w:line') != null) { p.line = Number(at(sp, 'w:line')); p.lineRule = at(sp, 'w:lineRule') || 'auto'; }
  }
  const ind = kid(pPr, 'w:ind');
  if (ind) {
    const l = at(ind, 'w:left') ?? at(ind, 'w:start'), r = at(ind, 'w:right') ?? at(ind, 'w:end');
    if (l != null) p.indL = tw(l);
    if (r != null) p.indR = tw(r);
    if (at(ind, 'w:firstLine') != null) p.first = tw(at(ind, 'w:firstLine'));
    if (at(ind, 'w:hanging') != null) p.first = -tw(at(ind, 'w:hanging'));
  }
  const tabs = kid(pPr, 'w:tabs');
  if (tabs) {
    for (const t of kids(tabs, 'w:tab')) {
      const pos = tw(at(t, 'w:pos')), kind = val(t);
      p.tabs = p.tabs.filter((x) => Math.abs(x.pos - pos) > 0.5);
      if (kind !== 'clear') p.tabs.push({ pos, kind: kind === 'end' ? 'right' : kind === 'start' ? 'left' : kind });
    }
    p.tabs.sort((a, b) => a.pos - b.pos);
  }
  const bdr = kid(pPr, 'w:pBdr');
  if (bdr) for (const side of ['top', 'bottom']) { const e = kid(bdr, `w:${side}`); if (e) p[`bdr_${side}`] = lineOf(e); }
  const shd = kid(pPr, 'w:shd'); if (shd && at(shd, 'w:fill') && at(shd, 'w:fill') !== 'auto') p.shade = at(shd, 'w:fill').toUpperCase();
  return p;
}
/** A Word border element → { w, color, space } or null when it is switched off. */
function lineOf(e) {
  const v = val(e);
  if (!e || !v || v === 'nil' || v === 'none') return null;
  const c = at(e, 'w:color');
  return { w: Math.max(0.25, Number(at(e, 'w:sz') || 4) / 8), color: c && c !== 'auto' ? c.toUpperCase() : '000000', space: Number(at(e, 'w:space') || 0) };
}
const themeKey = (k) => ({ text1: 'dk1', background1: 'lt1', text2: 'dk2', background2: 'lt2', tx1: 'dk1', bg1: 'lt1', tx2: 'dk2', bg2: 'lt2', dark1: 'dk1', light1: 'lt1', dark2: 'dk2', light2: 'lt2' }[k] || k);

function readStyles(doc, theme) {
  const out = { r: { size: 10, color: '000000', font: 'Calibri' }, p: { jc: 'left', before: 0, after: 0, line: 240, lineRule: 'auto', indL: 0, indR: 0, first: 0, tabs: [] }, byId: new Map(), defaultPara: null };
  if (!doc) return out;
  const dd = find(doc, 'w:docDefaults');
  out.r = readRPr(path(dd, 'w:rPrDefault', 'w:rPr'), out.r, theme);
  out.p = readPPr(path(dd, 'w:pPrDefault', 'w:pPr'), out.p);
  for (const s of findAll(doc, 'w:style')) {
    const id = at(s, 'w:styleId');
    out.byId.set(id, { type: at(s, 'w:type'), basedOn: val(kid(s, 'w:basedOn')), rPr: kid(s, 'w:rPr'), pPr: kid(s, 'w:pPr'), tblPr: kid(s, 'w:tblPr'), isDefault: at(s, 'w:default') === '1' });
    if (at(s, 'w:type') === 'paragraph' && at(s, 'w:default') === '1') out.defaultPara = id;
  }
  return out;
}
/** Style chain (base first) for a style id. */
function chain(styles, id) {
  const list = [];
  for (let s = styles.byId.get(id), guard = 0; s && guard < 20; s = styles.byId.get(s.basedOn), guard++) list.unshift(s);
  return list;
}

// ---------------------------------------------------------------- fonts (for measuring text)
async function loadFonts() {
  const d = await PDFDocument.create();
  const names = {
    helv: [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.HelveticaBoldOblique],
    times: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.TimesRomanItalic, StandardFonts.TimesRomanBoldItalic],
    cour: [StandardFonts.Courier, StandardFonts.CourierBold, StandardFonts.CourierOblique, StandardFonts.CourierBoldOblique],
  };
  const fonts = {};
  for (const [fam, list] of Object.entries(names)) fonts[fam] = await Promise.all(list.map(async (n) => ({ name: n, font: await d.embedFont(n) })));
  return fonts;
}
const family = (name = '') => (/times|georgia|cambria|garamond|book|serif|roman|palatino/i.test(name) && !/sans/i.test(name) ? 'times' : /courier|consol|mono/i.test(name) ? 'cour' : 'helv');
export const cleanText = (s) => String(s ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/[   ]/g, ' ').replace(/[^\x20-\x7E\xA0-\xFF]/g, '');

// ---------------------------------------------------------------- the reader
/**
 * @param {ArrayBuffer|Uint8Array} buf   the .docx file
 * @param {object} opts
 * @param {typeof DOMParser} [opts.DOMParser]   XML parser (the browser's by default)
 * @param {(img:{bytes:Uint8Array, ext:string, crop?:object}) => Promise<string|null>} [opts.prepareImage]
 *        turns picture bytes into a PNG/JPEG data URL (the browser version also converts GIF/WebP/SVG and shrinks big pictures)
 * @returns {Promise<object>} the letterhead template
 */
export async function parseDocxLetterhead(buf, opts = {}) {
  const Parser = opts.DOMParser || globalThis.DOMParser;
  const prepareImage = opts.prepareImage || defaultPrepareImage;
  const zip = readZip(buf);
  if (!zip.has('word/document.xml')) throw new Error('This doesn’t look like a Word document. Save it from Word as .docx and try again.');
  const xml = async (name) => { const t = await zip.text(name); return t ? new Parser().parseFromString(t, 'application/xml') : null; };
  const rels = async (part) => {
    const dir = part.slice(0, part.lastIndexOf('/') + 1);
    const d = await xml(`${dir}_rels/${part.slice(dir.length)}.rels`);
    const m = new Map();
    for (const r of findAll(d, 'Relationship')) {
      const t = at(r, 'Target') || '';
      m.set(at(r, 'Id'), { target: t.startsWith('/') ? t.slice(1) : normalise(dir + t), external: at(r, 'TargetMode') === 'External', type: at(r, 'Type') || '' });
    }
    return m;
  };

  // Theme colours (for "Accent 1" etc.)
  const theme = {};
  const th = await xml('word/theme/theme1.xml');
  const scheme = find(th, 'a:clrScheme');
  for (const c of els(scheme)) {
    const s = kid(c, 'a:srgbClr'), sys = kid(c, 'a:sysClr');
    theme[c.nodeName.replace('a:', '')] = (s ? at(s, 'val') : at(sys, 'lastClr') || '000000').toUpperCase();
  }
  const styles = readStyles(await xml('word/styles.xml'), theme);
  const fonts = await loadFonts();
  const warnings = new Set();
  const images = {};
  const imageIds = new Map();
  let imgCount = 0;

  const docXml = await xml('word/document.xml');
  const body = find(docXml, 'w:body');
  const sect = kids(body, 'w:sectPr').at(-1) || findAll(docXml, 'w:sectPr').at(-1);
  const pgSz = kid(sect, 'w:pgSz'), pgMar = kid(sect, 'w:pgMar');
  const page = {
    w: tw(at(pgSz, 'w:w'), 595.3), h: tw(at(pgSz, 'w:h'), 841.9),
    top: Math.abs(tw(at(pgMar, 'w:top'), 72)), bottom: Math.abs(tw(at(pgMar, 'w:bottom'), 72)),
    left: tw(at(pgMar, 'w:left'), 72), right: tw(at(pgMar, 'w:right'), 72),
    header: tw(at(pgMar, 'w:header'), 36), footer: tw(at(pgMar, 'w:footer'), 36),
  };
  if (at(pgSz, 'w:orient') === 'landscape') warnings.add('The Word page is set to landscape. PDFs are portrait, so the letterhead is scaled to fit the width.');
  const docRels = await rels('word/document.xml');
  const titlePg = on(kid(sect, 'w:titlePg')) || (kid(sect, 'w:titlePg') && val(kid(sect, 'w:titlePg')) == null);
  const refs = (tag) => Object.fromEntries(kids(sect, tag).map((r) => [at(r, 'w:type') || 'default', docRels.get(at(r, 'r:id'))?.target]));
  const heads = refs('w:headerReference'), feet = refs('w:footerReference');

  // ------------------------------------------------ pictures
  async function image(partRels, rId, crop) {
    const rel = partRels.get(rId);
    if (!rel || rel.external) { if (rel?.external) warnings.add('A picture is linked to a file on someone’s computer instead of being inside the document. In Word, insert the picture again (Insert → Pictures → This Device).'); return null; }
    const key = rel.target + (crop ? JSON.stringify(crop) : '');
    if (imageIds.has(key)) return imageIds.get(key);
    const bytes = await zip.bytes(rel.target);
    if (!bytes) return null;
    const ext = rel.target.split('.').pop().toLowerCase();
    const src = await prepareImage({ bytes, ext, crop });
    if (!src) {
      warnings.add(ext === 'emf' || ext === 'wmf'
        ? 'One picture is in an old Windows drawing format (EMF/WMF) that can’t be used. In Word, right-click it → Save as Picture → PNG, then insert that PNG instead.'
        : `One picture (${ext.toUpperCase()}) couldn’t be read. Insert it as PNG or JPG.`);
      imageIds.set(key, null);
      return null;
    }
    const id = `i${++imgCount}`;
    images[id] = src;
    imageIds.set(key, id);
    return id;
  }
  const cropOf = (blipFill) => {
    const r = kid(blipFill, 'a:srcRect');
    if (!r) return null;
    const c = { l: Number(at(r, 'l') || 0) / 1e5, t: Number(at(r, 't') || 0) / 1e5, r: Number(at(r, 'r') || 0) / 1e5, b: Number(at(r, 'b') || 0) / 1e5 };
    return c.l || c.t || c.r || c.b ? c : null;
  };
  /** Colour from a DrawingML fill (solid or the first gradient stop); null for none. */
  const fillOf = (sp) => {
    if (!sp || kid(sp, 'a:noFill')) return null;
    const fill = kid(sp, 'a:solidFill') || (kid(sp, 'a:gradFill') && find(kid(sp, 'a:gradFill'), 'a:gs'));
    if (!fill) return null;
    const s = kid(fill, 'a:srgbClr'), sc = kid(fill, 'a:schemeClr'), sys = kid(fill, 'a:sysClr');
    if (s) return colourMods(at(s, 'val').toUpperCase(), s);
    if (sc) return colourMods(theme[themeKey(at(sc, 'val'))] || '000000', sc);
    if (sys) return (at(sys, 'lastClr') || '000000').toUpperCase();
    return null;
  };
  const styleFill = (wsp, ref) => { // shape colours that come from the theme style (Insert → Shapes default)
    const r = path(wsp, 'wps:style', ref);
    const sc = kid(r, 'a:schemeClr');
    return sc ? colourMods(theme[themeKey(at(sc, 'val'))] || '000000', sc) : null;
  };

  // ------------------------------------------------ layout
  const measure = (s, st) => fontOf(st).font.widthOfTextAtSize(s, st.size);
  function fontOf(st) { const fam = fonts[family(st.font)]; return fam[(st.bold ? 1 : 0) + (st.italic ? 2 : 0)]; }

  /**
   * Lays out paragraphs and tables top to bottom inside a column.
   * ctx: { rels, items, x, w, y }  → returns the y below the last block.
   */
  async function flow(blocks, ctx) {
    let y = ctx.y;
    for (const b of blocks) {
      y = b.nodeName === 'w:tbl' ? await table(b, { ...ctx, y }) : await paragraph(b, { ...ctx, y });
    }
    return y;
  }

  async function paragraph(p, ctx) {
    const pPrEl = kid(p, 'w:pPr');
    const pStyle = val(kid(pPrEl, 'w:pStyle')) || styles.defaultPara;
    let pp = styles.p, rBase = styles.r;
    for (const s of chain(styles, pStyle)) { pp = readPPr(s.pPr, pp); rBase = readRPr(s.rPr, rBase, theme); }
    pp = readPPr(pPrEl, pp);
    const markR = readRPr(kid(pPrEl, 'w:rPr'), rBase, theme);

    // Collect pieces: text runs, tabs, breaks, inline pictures, floating drawings
    const pieces = [];
    const floats = [];
    let field = null; // complex field state
    const runs = (parent) => unwrapAlt(parent).forEach((c) => {
      if (c.nodeName === 'w:r') run(c);
      else if (['w:hyperlink', 'w:smartTag', 'w:ins', 'w:customXml'].includes(c.nodeName)) runs(c);
      else if (c.nodeName === 'w:sdt') runs(kid(c, 'w:sdtContent'));
      else if (c.nodeName === 'w:fldSimple') {
        const isPage = /^\s*PAGE\b/i.test(at(c, 'w:instr') || '');
        const before = pieces.length; runs(c);
        if (isPage) pieces.slice(before).forEach((x) => { if (x.k === 'text') x.field = 'PAGE'; });
      }
    });
    const run = (r) => {
      const rPrEl = kid(r, 'w:rPr');
      let st = rBase;
      const rStyle = val(kid(rPrEl, 'w:rStyle'));
      for (const s of chain(styles, rStyle)) st = readRPr(s.rPr, st, theme);
      st = readRPr(rPrEl, st, theme);
      for (const c of unwrapAlt(r)) {
        const n = c.nodeName;
        if (n === 'w:fldChar') {
          const t = at(c, 'w:fldCharType');
          if (t === 'begin') field = { instr: '', result: false };
          else if (t === 'separate' && field) field.result = true;
          else if (t === 'end') field = null;
        } else if (n === 'w:instrText' && field) field.instr += c.textContent;
        else if ((n === 'w:t' || n === 'w:sym') && !st.hidden) {
          if (field && !field.result) continue;
          let s = n === 'w:t' ? c.textContent : '';
          if (st.caps) s = s.toUpperCase();
          const clean = cleanText(s);
          if (clean.length < s.replace(/[‘’“”–—… ]/g, 'x').length) warnings.add('Some characters (for example ₹ or Hindi text) can’t be printed with standard PDF fonts and were left out.');
          if (clean) pieces.push({ k: 'text', s: clean, st, field: field && /^\s*PAGE\b/i.test(field.instr) ? 'PAGE' : undefined });
        } else if (n === 'w:tab' || n === 'w:ptab') pieces.push({ k: 'tab', st, ptab: n === 'w:ptab' ? at(c, 'w:alignment') : null });
        else if (n === 'w:br' || n === 'w:cr') { if (at(c, 'w:type') !== 'page') pieces.push({ k: 'br', st }); }
        else if (n === 'w:drawing') {
          const inl = kid(c, 'wp:inline'), anc = kid(c, 'wp:anchor');
          if (inl) pieces.push({ k: 'draw', el: inl, st, w: emu(at(kid(inl, 'wp:extent'), 'cx')), h: emu(at(kid(inl, 'wp:extent'), 'cy')) });
          if (anc) floats.push(anc);
        } else if (n === 'w:pict' || n === 'w:object') {
          const shape = find(c, 'v:shape') || find(c, 'v:rect') || find(c, 'v:roundrect') || find(c, 'v:line');
          if (!shape) continue;
          const css = vmlStyle(at(shape, 'style'));
          if (css.position === 'absolute') floats.push({ vml: shape, css });
          else pieces.push({ k: 'vml', el: shape, st, w: css.width || 0, h: css.height || 0 });
        }
      }
    };
    runs(p);

    const x0 = ctx.x + (pp.indL || 0), w = Math.max(10, ctx.w - (pp.indL || 0) - (pp.indR || 0));
    let y = ctx.y + (pp.before || 0);
    const paraTop = y;
    const lineMult = (pp.lineRule || 'auto') === 'auto' ? (pp.line || 240) / 240 : 1;
    const exact = pp.lineRule === 'exact' ? tw(pp.line) : null;
    const atLeast = pp.lineRule === 'atLeast' ? tw(pp.line) : 0;
    const lineHeightFor = (size, boxH = 0) => exact ?? Math.max(atLeast, Math.max(size * 1.17 * lineMult, boxH));

    // Split into lines: wrap words; tabs move to the next tab stop.
    const lines = [];
    let cur = { parts: [], width: 0, size: 0, boxH: 0 };
    const flush = (hard) => { lines.push({ ...cur, hard }); cur = { parts: [], width: 0, size: 0, boxH: 0 }; };
    const addBox = (part, width, size, boxH) => { cur.parts.push({ ...part, x: cur.width, width }); cur.width += width; cur.size = Math.max(cur.size, size); cur.boxH = Math.max(cur.boxH, boxH); };
    const hasTabs = pieces.some((x) => x.k === 'tab');
    for (const piece of pieces) {
      if (piece.k === 'br') { cur.size = Math.max(cur.size, piece.st.size); flush(true); continue; }
      if (piece.k === 'tab') {
        // Next tab stop after the current position (custom stops first, then every 0.5 inch)
        // position in the line (from the left indent); never go back before the previous tab stop
        const pos = Math.max(cur.width, cur.lastStop ?? -1);
        let stop = (pp.tabs || []).find((t) => t.pos - (pp.indL || 0) > pos + 0.5 && t.kind !== 'bar');
        if (piece.ptab) stop = { pos: piece.ptab === 'right' ? w : piece.ptab === 'center' ? w / 2 : 0, kind: piece.ptab };
        if (!stop) stop = { pos: (Math.floor(pos / 36) + 1) * 36, kind: 'left' };
        cur.parts.push({ k: 'stop', x: cur.width, stop: { ...stop, pos: stop.pos - (piece.ptab ? 0 : pp.indL || 0) } });
        cur.lastStop = stop.pos - (piece.ptab ? 0 : pp.indL || 0);
        cur.size = Math.max(cur.size, piece.st.size);
        continue;
      }
      if (piece.k === 'draw' || piece.k === 'vml') {
        if (!hasTabs && cur.width + piece.w > w && cur.parts.length) flush(false);
        addBox(piece, piece.w, piece.st.size, piece.h);
        continue;
      }
      // text: split into words keeping spaces
      for (const word of piece.s.split(/(\s+)/)) {
        if (!word) continue;
        const ww = measure(word, piece.st);
        if (!hasTabs && /\S/.test(word) && cur.width + ww > w && cur.parts.length) flush(false);
        if (!cur.parts.length && /^\s+$/.test(word) && lines.length && !lines.at(-1).hard) continue; // no leading space after a wrap
        addBox({ k: 'text', s: word, st: piece.st, field: piece.field }, ww, piece.st.size, 0);
      }
    }
    if (cur.parts.length || !lines.length) { if (!cur.size) cur.size = markR.size; flush(true); }

    // Shade and top border
    const startY = y;
    if (pp.bdr_top) { ctx.items.push({ t: 'line', x1: x0, y1: y, x2: x0 + w, y2: y, w: pp.bdr_top.w, color: pp.bdr_top.color, flow: true }); y += pp.bdr_top.space + pp.bdr_top.w; }

    for (const line of lines) {
      const size = line.size || markR.size;
      const lh = lineHeightFor(size, line.boxH);
      // pictures sit on the text baseline; text baseline is about 0.93 × font size below the line top
      const baseline = y + Math.max(line.boxH, size * 0.93) + (exact ? Math.max(0, (exact - size * 1.17) / 2) : 0);
      // resolve tab stops: each stop shifts the parts after it
      const segs = [[]];
      for (const part of line.parts) { if (part.k === 'stop') segs.push([part]); else segs.at(-1).push(part); }
      let xCursor = 0;
      const placed = [];
      segs.forEach((seg, i) => {
        const stop = i > 0 ? seg[0].stop : null;
        const content = i > 0 ? seg.slice(1) : seg;
        const segW = content.reduce((a, q) => a + q.width, 0);
        let sx = xCursor;
        if (stop) sx = stop.kind === 'right' ? Math.max(xCursor, stop.pos - segW) : stop.kind === 'center' ? Math.max(xCursor, stop.pos - segW / 2) : Math.max(xCursor, stop.pos);
        let xx = sx;
        for (const q of content) { placed.push({ ...q, x: xx }); xx += q.width; }
        xCursor = xx;
      });
      // trim trailing spaces, then align the whole line
      while (placed.length && placed.at(-1).k === 'text' && !/\S/.test(placed.at(-1).s)) placed.pop();
      const lineW = placed.length ? placed.at(-1).x + placed.at(-1).width : 0;
      const firstInd = line === lines[0] ? (pp.first || 0) : 0;
      const jc = hasTabs ? 'left' : pp.jc;
      const shift = jc === 'center' ? (w - lineW) / 2 : jc === 'right' || jc === 'end' ? w - lineW : firstInd;
      // merge neighbouring words with the same style into one text item
      let run = null;
      for (const q of placed) {
        const qx = x0 + shift + q.x;
        if (q.k === 'text') {
          if (run && run.st === q.st && run.field === q.field && Math.abs(run.end - qx) < 0.01) { run.s += q.s; run.end = qx + q.width; continue; }
          if (run) pushText(run);
          run = { s: q.s, st: q.st, field: q.field, x: qx, end: qx + q.width };
        } else {
          if (run) { pushText(run); run = null; }
          if (q.k === 'draw') await drawing(q.el, { ...ctx, inline: { x: qx } }, baseline);
          else await vml(q.el, vmlStyle(at(q.el, 'style')), ctx, { x: qx, y: baseline - (q.h || 0) });
        }
      }
      if (run) pushText(run);
      function pushText(r) {
        if (!/\S/.test(r.s)) return;
        const fnt = fontOf(r.st);
        ctx.items.push({ t: 'text', s: r.s.replace(/\s+$/, ''), x: r.x, y: baseline, size: r.st.size, font: fnt.name, color: r.st.color || '000000', u: r.st.underline || undefined, field: r.field, flow: true });
      }
      y += lh;
    }
    if (pp.bdr_bottom) { y += pp.bdr_bottom.space + pp.bdr_bottom.w / 2; ctx.items.push({ t: 'line', x1: x0, y1: y, x2: x0 + w, y2: y, w: pp.bdr_bottom.w, color: pp.bdr_bottom.color, flow: true }); y += pp.bdr_bottom.w / 2; }
    if (pp.shade) ctx.items.splice(ctx.items.length, 0, { t: 'rect', x: x0, y: startY, w, h: y - startY, fill: pp.shade, flow: true, under: true });
    y += pp.after || 0;

    for (const f of floats) {
      if (f.vml) await vml(f.vml, f.css, { ...ctx, paraTop }, null);
      else await anchor(f, { ...ctx, paraTop });
    }
    return y;
  }

  async function table(tbl, ctx) {
    const tblPr = kid(tbl, 'w:tblPr');
    const grid = kids(kid(tbl, 'w:tblGrid'), 'w:gridCol').map((g) => tw(at(g, 'w:w')));
    const styleBorders = chain(styles, val(kid(tblPr, 'w:tblStyle'))).map((s) => kid(s.tblPr, 'w:tblBorders')).filter(Boolean).at(-1);
    const tblBorders = kid(tblPr, 'w:tblBorders') || styleBorders;
    const mar = kid(tblPr, 'w:tblCellMar');
    const padL = tw(at(kid(mar, 'w:left') || kid(mar, 'w:start'), 'w:w'), 5.4), padR = tw(at(kid(mar, 'w:right') || kid(mar, 'w:end'), 'w:w'), 5.4);
    const total = grid.reduce((a, b) => a + b, 0) || ctx.w;
    const jc = val(kid(tblPr, 'w:jc'));
    let x = ctx.x + tw(at(kid(tblPr, 'w:tblInd'), 'w:w'), 0);
    if (jc === 'center') x = ctx.x + (ctx.w - total) / 2; else if (jc === 'right' || jc === 'end') x = ctx.x + ctx.w - total;
    let y = ctx.y;
    const rows = kids(tbl, 'w:tr');
    rows.forEach((tr, ri) => { tr.__ri = ri; });
    for (const tr of rows) {
      const trH = kid(kid(tr, 'w:trPr'), 'w:trHeight');
      const minH = trH ? tw(val(trH)) : 0, exactH = at(trH, 'w:hRule') === 'exact';
      let col = Number(val(kid(kid(tr, 'w:trPr'), 'w:gridBefore')) || 0);
      const cells = [];
      for (const tc of kids(tr, 'w:tc')) {
        const tcPr = kid(tc, 'w:tcPr');
        const span = Number(val(kid(tcPr, 'w:gridSpan')) || 1);
        const cx = x + grid.slice(0, col).reduce((a, b) => a + b, 0);
        const cw = grid.slice(col, col + span).reduce((a, b) => a + b, 0) || total / Math.max(1, kids(tr, 'w:tc').length);
        const vm = kid(tcPr, 'w:vMerge');
        const cm = kid(tcPr, 'w:tcMar');
        const pl = cm && kid(cm, 'w:left') ? tw(at(kid(cm, 'w:left'), 'w:w')) : padL, pr = cm && kid(cm, 'w:right') ? tw(at(kid(cm, 'w:right'), 'w:w')) : padR;
        const items = [];
        const end = vm && val(vm) !== 'restart' ? y : await flow(blocksOf(tc), { ...ctx, items, x: cx + pl, w: Math.max(5, cw - pl - pr), y });
        cells.push({ tc, tcPr, cx, cw, items, h: end - y, col, span });
        col += span;
      }
      const rowH = exactH ? minH : Math.max(minH, ...cells.map((c) => c.h), 0);
      for (const c of cells) {
        const shd = kid(c.tcPr, 'w:shd');
        const fill = at(shd, 'w:fill');
        if (fill && fill !== 'auto') ctx.items.push({ t: 'rect', x: c.cx, y, w: c.cw, h: rowH, fill: fill.toUpperCase(), flow: true, under: true });
        const va = val(kid(c.tcPr, 'w:vAlign'));
        const dy = va === 'center' ? (rowH - c.h) / 2 : va === 'bottom' ? rowH - c.h : 0;
        for (const it of c.items) ctx.items.push(dy && it.flow ? shiftItem(it, dy) : it);
        // borders: the cell's own, else the table's outer/inside lines
        const tcB = kid(c.tcPr, 'w:tcBorders');
        const pick = (side, outer, inner, isEdge) => { const own = kid(tcB, `w:${side}`); if (own) return lineOf(own); return lineOf(kid(tblBorders, `w:${isEdge ? outer : inner}`)); };
        const first = tr.__ri === 0, last = tr.__ri === rows.length - 1;
        const edges = {
          top: pick('top', 'top', 'insideH', first), bottom: pick('bottom', 'bottom', 'insideH', last),
          left: pick('left', 'left', 'insideV', c.col === 0) || pick('start', 'start', 'insideV', c.col === 0),
          right: pick('right', 'right', 'insideV', c.col + c.span >= grid.length) || pick('end', 'end', 'insideV', c.col + c.span >= grid.length),
        };
        if (edges.top) ctx.items.push({ t: 'line', x1: c.cx, y1: y, x2: c.cx + c.cw, y2: y, w: edges.top.w, color: edges.top.color, flow: true });
        if (edges.bottom) ctx.items.push({ t: 'line', x1: c.cx, y1: y + rowH, x2: c.cx + c.cw, y2: y + rowH, w: edges.bottom.w, color: edges.bottom.color, flow: true });
        if (edges.left) ctx.items.push({ t: 'line', x1: c.cx, y1: y, x2: c.cx, y2: y + rowH, w: edges.left.w, color: edges.left.color, flow: true });
        if (edges.right) ctx.items.push({ t: 'line', x1: c.cx + c.cw, y1: y, x2: c.cx + c.cw, y2: y + rowH, w: edges.right.w, color: edges.right.color, flow: true });
      }
      y += rowH;
    }
    return y;
  }

  /** Inline or floating DrawingML object (picture, shape, text box or group) inside a box. */
  async function graphic(gd, box, ctx) {
    const pic = find(gd, 'pic:pic'), wsp = kid(gd, 'wps:wsp'), wgp = kid(gd, 'wpg:wgp');
    if (wgp) return group(wgp, box, ctx);
    if (wsp) return shape(wsp, box, ctx);
    if (pic) return picture(pic, box, ctx);
    if (gd) warnings.add('A chart, SmartArt or WordArt in the letterhead was skipped. Use a picture (PNG) for it instead.');
  }

  async function picture(pic, box, ctx) {
    const blip = find(pic, 'a:blip');
    const svg = blip && blip.getElementsByTagName('asvg:svgBlip')[0];
    // Use the PNG copy Word keeps next to an SVG; fall back to the SVG itself
    const id = (await image(ctx.rels, at(blip, 'r:embed'), cropOf(find(pic, 'pic:blipFill')))) || (svg ? await image(ctx.rels, at(svg, 'r:embed')) : null);
    if (id) ctx.items.push({ t: 'img', id, x: box.x, y: box.y, w: box.w, h: box.h, flow: box.flow, behind: box.behind });
  }

  async function shape(wsp, box, ctx) {
    const spPr = kid(wsp, 'wps:spPr');
    const geom = at(find(spPr, 'a:prstGeom'), 'prst') || 'rect';
    const fill = fillOf(spPr) ?? (kid(spPr, 'a:noFill') ? null : styleFill(wsp, 'a:fillRef'));
    const ln = kid(spPr, 'a:ln');
    const lnColor = ln ? (kid(ln, 'a:noFill') ? null : fillOf(ln)) : styleFill(wsp, 'a:lnRef');
    const lnW = ln && at(ln, 'w') ? emu(at(ln, 'w')) : 0.75;
    const xfrm = kid(spPr, 'a:xfrm');
    const flipV = at(xfrm, 'flipV') === '1', flipH = at(xfrm, 'flipH') === '1';
    const blipFill = kid(spPr, 'a:blipFill');
    if (blipFill) {
      const id = await image(ctx.rels, at(kid(blipFill, 'a:blip'), 'r:embed'), cropOf(blipFill));
      if (id) ctx.items.push({ t: 'img', id, ...box });
    } else if (/line|connector/i.test(geom)) {
      if (lnColor) ctx.items.push({ t: 'line', x1: box.x + (flipH ? box.w : 0), y1: box.y + (flipV ? box.h : 0), x2: box.x + (flipH ? 0 : box.w), y2: box.y + (flipV ? 0 : box.h), w: lnW, color: lnColor, flow: box.flow, behind: box.behind });
    } else if (fill || lnColor) {
      ctx.items.push({ t: geom === 'ellipse' ? 'ellipse' : 'rect', ...box, fill: fill || undefined, stroke: lnColor || undefined, sw: lnColor ? lnW : undefined, round: geom === 'roundRect' ? Math.min(box.w, box.h) * 0.16 : undefined });
      if (!/^(rect|roundRect|ellipse|flowChartProcess)$/.test(geom)) warnings.add(`A "${geom}" shape is drawn as a plain rectangle.`);
    }
    const txbx = find(wsp, 'w:txbxContent');
    if (txbx) {
      const bp = kid(wsp, 'wps:bodyPr');
      const l = emu(at(bp, 'lIns') ?? 91440), r = emu(at(bp, 'rIns') ?? 91440), t = emu(at(bp, 'tIns') ?? 45720), b = emu(at(bp, 'bIns') ?? 45720);
      const items = [];
      const end = await flow(blocksOf(txbx), { ...ctx, items, x: box.x + l, w: Math.max(5, box.w - l - r), y: box.y + t });
      const anchorV = at(bp, 'anchor');
      const dy = anchorV === 'ctr' ? (box.h - t - b - (end - box.y - t)) / 2 : anchorV === 'b' ? box.h - b - (end - box.y) : 0;
      for (const it of items) ctx.items.push(shiftItem({ ...it, flow: box.flow }, dy));
    }
  }

  async function group(wgp, box, ctx) {
    const gx = find(kid(wgp, 'wpg:grpSpPr'), 'a:xfrm');
    const ch = { x: emu(at(kid(gx, 'a:chOff'), 'x')), y: emu(at(kid(gx, 'a:chOff'), 'y')), w: emu(at(kid(gx, 'a:chExt'), 'cx')) || box.w, h: emu(at(kid(gx, 'a:chExt'), 'cy')) || box.h };
    const sx = box.w / (ch.w || 1), sy = box.h / (ch.h || 1);
    for (const c of unwrapAlt(wgp)) {
      const xf = find(c, 'a:xfrm');
      if (!xf || c.nodeName === 'wpg:grpSpPr' || c.nodeName === 'wpg:cNvGrpSpPr') continue;
      const child = { x: box.x + (emu(at(kid(xf, 'a:off'), 'x')) - ch.x) * sx, y: box.y + (emu(at(kid(xf, 'a:off'), 'y')) - ch.y) * sy, w: emu(at(kid(xf, 'a:ext'), 'cx')) * sx, h: emu(at(kid(xf, 'a:ext'), 'cy')) * sy, flow: box.flow, behind: box.behind };
      if (c.nodeName === 'wps:wsp') await shape(c, child, ctx);
      else if (c.nodeName === 'pic:pic') await picture(c, child, ctx);
      else if (c.nodeName === 'wpg:grpSp') await group(c, child, ctx);
    }
  }

  async function drawing(inline, ctx, baseline) {
    const ext = kid(inline, 'wp:extent');
    const w = emu(at(ext, 'cx')), h = emu(at(ext, 'cy'));
    await graphic(find(inline, 'a:graphicData'), { x: ctx.inline.x, y: baseline - h, w, h, flow: true }, ctx);
  }

  async function anchor(a, ctx) {
    const ext = kid(a, 'wp:extent');
    const w = emu(at(ext, 'cx')), h = emu(at(ext, 'cy'));
    const ph = kid(a, 'wp:positionH'), pv = kid(a, 'wp:positionV');
    const rh = at(ph, 'relativeFrom') || 'column', rv = at(pv, 'relativeFrom') || 'paragraph';
    const areaH = { page: [0, page.w], margin: [page.left, page.w - page.right], column: [ctx.x, ctx.x + ctx.w], character: [ctx.x, ctx.x + ctx.w], leftMargin: [0, page.left], insideMargin: [0, page.left], rightMargin: [page.w - page.right, page.w], outsideMargin: [page.w - page.right, page.w] }[rh] || [page.left, page.w - page.right];
    const areaV = { page: [0, page.h], margin: [page.top, page.h - page.bottom], topMargin: [0, page.top], insideMargin: [0, page.top], bottomMargin: [page.h - page.bottom, page.h], outsideMargin: [page.h - page.bottom, page.h], paragraph: [ctx.paraTop, ctx.paraTop + h], line: [ctx.paraTop, ctx.paraTop + h] }[rv] || [ctx.paraTop, ctx.paraTop + h];
    const pos = (el, area, size) => {
      const al = kid(el, 'wp:align')?.textContent;
      const pct = el && [...el.getElementsByTagName('wp14:pctPosHOffset'), ...el.getElementsByTagName('wp14:pctPosVOffset')][0];
      if (al) return al === 'center' ? area[0] + (area[1] - area[0] - size) / 2 : al === 'right' || al === 'bottom' || al === 'outside' ? area[1] - size : area[0];
      if (pct) return area[0] + (area[1] - area[0]) * Number(pct.textContent) / 100000;
      return area[0] + emu(kid(el, 'wp:posOffset')?.textContent || 0);
    };
    const x = pos(ph, areaH, w), y = pos(pv, areaV, h);
    const relFlow = rv === 'paragraph' || rv === 'line';
    const behind = at(a, 'behindDoc') === '1';
    await graphic(find(a, 'a:graphicData'), { x, y, w, h, flow: relFlow, behind }, ctx);
  }

  /** Old-style (VML) pictures and rectangles. */
  async function vml(shapeEl, css, ctx, inlineAt) {
    const w = css.width || 0, h = css.height || 0;
    let x, y, flowPos = true;
    if (inlineAt) { x = inlineAt.x; y = inlineAt.y; }
    else {
      const rh = css['mso-position-horizontal-relative'] || 'text', rv = css['mso-position-vertical-relative'] || 'text';
      const bx = rh === 'page' ? 0 : rh === 'margin' ? page.left : ctx.x;
      const by = rv === 'page' ? 0 : rv === 'margin' ? page.top : rv === 'top-margin-area' ? 0 : ctx.paraTop;
      x = bx + (css['margin-left'] || css.left || 0);
      y = by + (css['margin-top'] || css.top || 0);
      const ah = css['mso-position-horizontal'], av = css['mso-position-vertical'];
      if (ah === 'center') x = (rh === 'page' ? page.w : ctx.w) / 2 - w / 2 + (rh === 'page' ? 0 : bx);
      if (ah === 'right') x = (rh === 'page' ? page.w : bx + ctx.w) - w;
      if (av === 'top' && rv === 'page') y = 0;
      if (av === 'bottom' && rv === 'page') y = page.h - h;
      flowPos = !(rv === 'page' || rv === 'margin');
    }
    const box = { x, y, w, h, flow: flowPos, behind: /z-index:\s*-/.test(at(shapeEl, 'style') || '') };
    const imgData = find(shapeEl, 'v:imagedata') || find(shapeEl, 'v:fill');
    const rid = at(imgData, 'r:id') || at(imgData, 'r:pict');
    if (rid) { const id = await image(ctx.rels, rid); if (id) ctx.items.push({ t: 'img', id, ...box }); return; }
    const fc = at(shapeEl, 'fillcolor');
    if (fc && at(shapeEl, 'filled') !== 'f') ctx.items.push({ t: 'rect', ...box, fill: vmlColour(fc) });
    const tb = find(shapeEl, 'w:txbxContent');
    if (tb) { const items = []; await flow(blocksOf(tb), { ...ctx, items, x: box.x + 7.2, w: Math.max(5, w - 14.4), y: box.y + 3.6 }); items.forEach((i) => ctx.items.push({ ...i, flow: box.flow })); }
  }

  // ------------------------------------------------ build one header/footer
  async function part(target, kind) {
    if (!target || !zip.has(target)) return { items: [], height: 0 };
    const d = await xml(target);
    const root = d.documentElement;
    const partRels = await rels(target);
    const items = [];
    const ctx = { rels: partRels, items, x: page.left, w: page.w - page.left - page.right, y: 0 };
    if (kind === 'header') {
      const end = await flow(blocksOf(root), { ...ctx, y: page.header });
      return { items, height: end };
    }
    // Footers grow upwards from the bottom: lay out from 0, then move flow items down.
    const end = await flow(blocksOf(root), ctx);
    const top = page.h - page.footer - end;
    return { items: items.map((it) => (it.flow ? shiftItem(it, top) : it)), height: end };
  }

  async function set(which) {
    const h = await part(heads[which] || (which === 'first' ? null : heads.default), 'header');
    const f = await part(feet[which] || (which === 'first' ? null : feet.default), 'footer');
    return [...h.items, ...f.items];
  }

  let first = titlePg && (heads.first || feet.first) ? await set('first') : await set('default');
  let rest = titlePg ? await set('default') : first;
  let source = 'header';
  if (!first.length && !rest.length) {
    // Nothing in the header/footer: the design is in the page itself.
    const items = [];
    await flow(blocksOf(body), { rels: docRels, items, x: page.left, w: page.w - page.left - page.right, y: page.top });
    first = rest = items.filter((it) => it.t !== 'text' || it.y < page.h * 0.4 || it.y > page.h * 0.75);
    source = 'body';
    if (items.length) warnings.add('Your Word file has no header or footer, so the design on the page itself was used. For the best result, put the letterhead in Word’s header and footer (Insert → Header).');
  }
  if (!first.length && !rest.length) throw new Error('No letterhead design was found in this Word file. Put your logo and company details in Word’s header and footer (Insert → Header), save as .docx and upload again.');

  const zone = (items) => finishZone(items, page);
  return {
    version: 1,
    kind: 'docx',
    page: { w: round(page.w), h: round(page.h) },
    images,
    first: zone(first),
    rest: rest === first ? null : zone(rest),
    margins: { top: round(page.top), bottom: round(page.bottom) },
    source,
    warnings: [...warnings, 'A Word file is redrawn, so fonts and spacing can differ a little. For an exact copy, open it in Word, choose File → Save As → PDF, and upload the PDF instead.'],
  };
}

/** Works out where body text may start and stop around a set of items (all in points from the top). */
function finishZone(items, page) {
  const clean = items.map((it) => { const o = { ...it }; delete o.flow; for (const k of Object.keys(o)) if (typeof o[k] === 'number') o[k] = round(o[k]); return o; });
  // Full-page pictures behind the text are drawn as a page background.
  const isBg = (it) => (it.t === 'img' || it.t === 'rect') && it.w * it.h > page.w * page.h * 0.55;
  const box = (it) => (it.t === 'line' ? { y0: Math.min(it.y1, it.y2), y1: Math.max(it.y1, it.y2) } : it.t === 'text' ? { y0: it.y - it.size, y1: it.y + it.size * 0.25 } : { y0: it.y, y1: it.y + it.h });
  let headerEnd = 0, footerStart = page.h;
  for (const it of clean) {
    if (isBg(it)) { it.bg = true; continue; }
    const b = box(it);
    if ((b.y0 + b.y1) / 2 < page.h / 2) { it.zone = 'top'; headerEnd = Math.max(headerEnd, b.y1); }
    else { it.zone = 'bottom'; footerStart = Math.min(footerStart, b.y0); }
  }
  // Pictures first, then shapes, then text, so text is never hidden; "under" shading goes below everything.
  const order = (it) => (it.bg ? 0 : it.under ? 1 : it.behind ? 2 : it.t === 'img' ? 3 : it.t === 'text' ? 5 : 4);
  clean.sort((a, b) => order(a) - order(b));
  return {
    items: clean,
    top: round(Math.max(page.top, headerEnd + 10)),
    bottom: round(Math.max(page.bottom, page.h - footerStart + 10)),
  };
}

function shiftItem(it, dy) {
  if (!dy) return it;
  if (it.t === 'line') return { ...it, y1: it.y1 + dy, y2: it.y2 + dy };
  return { ...it, y: it.y + dy };
}
const round = (n) => Math.round(n * 100) / 100;
function normalise(p) {
  const out = [];
  for (const s of p.split('/')) { if (s === '..') out.pop(); else if (s && s !== '.') out.push(s); }
  return out.join('/');
}
/** Parses a VML style string into numbers (pt) where possible. */
function vmlStyle(s = '') {
  const o = {};
  for (const part of String(s || '').split(';')) {
    const [k, v] = part.split(':').map((x) => x && x.trim());
    if (!k || v == null) continue;
    const m = /^(-?[\d.]+)(pt|in|px|cm|mm|emu)?$/.exec(v);
    o[k] = m ? Number(m[1]) * ({ pt: 1, in: 72, px: 0.75, cm: 28.3465, mm: 2.83465, emu: 1 / EMU }[m[2] || 'px'] ?? 1) : v;
  }
  return o;
}
function vmlColour(c) {
  const m = /#?([0-9a-f]{6}|[0-9a-f]{3})/i.exec(c || '');
  if (!m) return '000000';
  const h = m[1].length === 3 ? m[1].split('').map((x) => x + x).join('') : m[1];
  return h.toUpperCase();
}

/** Without a browser we can only keep PNG and JPEG pictures as they are. */
async function defaultPrepareImage({ bytes, ext }) {
  const mime = ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : null;
  if (!mime) return null;
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(s)}`;
}
