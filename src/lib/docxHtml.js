// Turns a Word (.docx) file into simple HTML so it can be read inside the app on any phone
// (Android cannot open Word files in the browser). Keeps headings, bold/italic/underline,
// colours, alignment, bullet lists, tables and pictures; skips page headers and footers.
// Every piece of text is escaped, so a document can't inject anything into the app.
import { readZip } from './zip.js';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const kids = (el, name) => Array.from(el?.childNodes || []).filter((n) => n.nodeType === 1 && (!name || n.localName === name));
const kid = (el, name) => kids(el, name)[0] || null;
const val = (el) => el?.getAttributeNS(W, 'val') ?? el?.getAttribute('w:val') ?? null;
const on = (el) => !!el && !['0', 'false', 'off', 'none'].includes(String(val(el) ?? 'true'));
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

/**
 * @param {ArrayBuffer|Uint8Array} bytes  the .docx file
 * @returns {Promise<string>} HTML to show inside a container with class "doc-html"
 */
export async function docxToHtml(bytes, { DOMParser = globalThis.DOMParser } = {}) {
  const zip = readZip(bytes);
  if (!zip.has('word/document.xml')) throw new Error('This Word file looks damaged. Open it in Word and save it again as .docx.');
  const xml = (t) => new DOMParser().parseFromString(t, 'application/xml');
  const doc = xml(await zip.text('word/document.xml'));
  const rels = {};
  if (zip.has('word/_rels/document.xml.rels')) {
    for (const r of Array.from(xml(await zip.text('word/_rels/document.xml.rels')).getElementsByTagName('Relationship'))) rels[r.getAttribute('Id')] = r.getAttribute('Target');
  }
  // Heading names from the styles file (style ids differ by language, names don't)
  const styleName = {};
  if (zip.has('word/styles.xml')) {
    for (const s of Array.from(xml(await zip.text('word/styles.xml')).getElementsByTagNameNS(W, 'style'))) styleName[s.getAttributeNS(W, 'styleId')] = (val(kid(s, 'name')) || '').toLowerCase();
  }
  const images = {};
  const image = async (rid) => {
    if (!rid || !rels[rid]) return '';
    if (images[rid] !== undefined) return images[rid];
    const path = ('word/' + rels[rid]).replace(/\/[^/]+\/\.\.\//g, '/');
    const type = MIME[path.split('.').pop().toLowerCase()];
    if (!type || !zip.has(path)) return (images[rid] = '');
    const b = await zip.bytes(path);
    let bin = ''; for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
    return (images[rid] = `data:${type};base64,${btoa(bin)}`);
  };

  const run = async (r) => {
    const pr = kid(r, 'rPr');
    let html = '';
    for (const c of kids(r)) {
      if (c.localName === 't') html += esc(c.textContent);
      else if (c.localName === 'tab') html += '&emsp;';
      else if (c.localName === 'br' || c.localName === 'cr') html += '<br>';
      else if (c.localName === 'drawing' || c.localName === 'pict') {
        const blip = c.getElementsByTagNameNS('*', 'blip')[0] || c.getElementsByTagNameNS('*', 'imagedata')[0];
        const rid = blip && (blip.getAttributeNS(R, 'embed') || blip.getAttributeNS(R, 'id') || blip.getAttribute('r:embed') || blip.getAttribute('r:id'));
        const ext = c.getElementsByTagNameNS('*', 'extent')[0];
        const w = ext ? Math.round(Number(ext.getAttribute('cx')) / 9525) : 0; // EMU → px
        const src = await image(rid);
        if (src) html += `<img src="${src}" alt=""${w ? ` style="width:${w}px"` : ''}>`;
      }
    }
    if (!html || !pr) return html;
    if (val(kid(pr, 'vanish')) !== null && on(kid(pr, 'vanish'))) return '';
    const st = [];
    const color = val(kid(pr, 'color'));
    if (color && /^[0-9a-f]{6}$/i.test(color)) st.push(`color:#${color}`);
    const sz = Number(val(kid(pr, 'sz')));
    if (sz >= 8 && sz <= 144) st.push(`font-size:${(sz / 2 / 11).toFixed(2)}em`);
    const hl = val(kid(pr, 'highlight'));
    if (hl && /^[a-z]+$/i.test(hl) && hl !== 'none') st.push(`background:${hl}`);
    if (st.length) html = `<span style="${st.join(';')}">${html}</span>`;
    if (on(kid(pr, 'b'))) html = `<b>${html}</b>`;
    if (on(kid(pr, 'i'))) html = `<i>${html}</i>`;
    if (kid(pr, 'u') && val(kid(pr, 'u')) !== 'none') html = `<u>${html}</u>`;
    if (on(kid(pr, 'strike'))) html = `<s>${html}</s>`;
    return html;
  };
  const inline = async (el) => {
    let html = '';
    for (const c of kids(el)) {
      if (c.localName === 'r') html += await run(c);
      else if (['hyperlink', 'ins', 'smartTag', 'sdt', 'sdtContent', 'fldSimple'].includes(c.localName)) html += await inline(c); // link text only, never the link
    }
    return html;
  };
  const para = async (p) => {
    const pr = kid(p, 'pPr');
    const sid = val(kid(pr, 'pStyle')) || '';
    const name = styleName[sid] || sid.toLowerCase();
    const lvl = name === 'title' ? 1 : Number((name.match(/^heading\s*(\d)/) || [])[1]) || 0;
    const jc = val(kid(pr, 'jc'));
    const align = { center: 'center', right: 'right', end: 'right', both: 'justify' }[jc];
    const list = !!kid(pr, 'numPr') || name.startsWith('list');
    let body = await inline(p);
    if (!body.trim()) return '<p>&nbsp;</p>';
    if (list) body = `<span class="bullet">•</span> ${body}`;
    const tag = name === 'title' ? 'h1' : lvl ? `h${Math.min(lvl + 1, 4)}` : 'p';
    return `<${tag}${align ? ` style="text-align:${align}"` : ''}${list ? ' class="li"' : ''}>${body}</${tag}>`;
  };
  const table = async (t) => {
    let html = '<div class="tbl"><table>';
    for (const tr of kids(t, 'tr')) {
      html += '<tr>';
      for (const tc of kids(tr, 'tc')) {
        const tcPr = kid(tc, 'tcPr');
        const span = Number(val(kid(tcPr, 'gridSpan'))) || 1;
        const vm = kid(tcPr, 'vMerge');
        if (vm && val(vm) !== 'restart') { html += '<td class="merged"></td>'; continue; }
        const fill = kid(tcPr, 'shd')?.getAttributeNS(W, 'fill');
        html += `<td${span > 1 ? ` colspan="${span}"` : ''}${fill && /^[0-9a-f]{6}$/i.test(fill) ? ` style="background:#${fill}"` : ''}>${await blocks(tc)}</td>`;
      }
      html += '</tr>';
    }
    return html + '</table></div>';
  };
  const blocks = async (el) => {
    let html = '';
    for (const c of kids(el)) {
      if (c.localName === 'p') html += await para(c);
      else if (c.localName === 'tbl') html += await table(c);
      else if (c.localName === 'sdt') html += await blocks(kid(c, 'sdtContent'));
    }
    return html;
  };
  const body = doc.getElementsByTagNameNS(W, 'body')[0];
  return blocks(body);
}
