// Shows a document inside the app: PDF, Word, Excel, pictures and text.
// Phones (Android above all) can't show PDFs or Word files inside a web page, and opening
// them in another app loses the user. So the app draws them itself:
//   PDF   → each page drawn as a picture with pdf.js
//   Word  → turned into simple HTML (lib/docxHtml.js)
//   Excel → each sheet turned into a table (SheetJS)
// Used for payslips, HR letters, company policies and the letterhead preview.
import { useEffect, useRef, useState } from 'react';
import { Download, Share2, FileQuestion } from 'lucide-react';
import Modal from './Modal.jsx';
import { Segmented, Skeleton } from './ui.jsx';
import { useToast } from './Toast.jsx';
import { saveBytes, shareBytes, canShareFiles } from './download.js';
import { friendlyError } from '../data/api.js';

const MAX_PAGES = 40; // very long PDFs: show the first 40 pages, the rest via Download

/** What kind of file this is, from its name and its first bytes. */
function kindOf(name = '', bytes) {
  const ext = String(name).split('.').pop().toLowerCase();
  const head = bytes ? String.fromCharCode(...bytes.subarray(0, 5)) : '';
  if (ext === 'pdf' || head === '%PDF-') return 'pdf';
  if (['docx', 'dotx', 'docm'].includes(ext)) return 'docx';
  if (['xlsx', 'xls', 'xlsm', 'csv', 'ods'].includes(ext)) return 'sheet';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext)) return 'image';
  if (['txt', 'md'].includes(ext)) return 'text';
  return 'other';
}

/** The document itself (no dialog). Give it the file's bytes and its name. */
export function DocPreview({ bytes, name, className = '' }) {
  const kind = bytes ? kindOf(name, bytes) : null;
  const [state, setState] = useState({ status: 'loading' });
  const [sheet, setSheet] = useState(0);
  const pagesRef = useRef(null);

  useEffect(() => {
    if (!bytes) return undefined;
    let cancelled = false, pdf = null, url = null, close = null;
    setState({ status: 'loading' }); setSheet(0);
    (async () => {
      try {
        if (kind === 'pdf') {
          const { openPdf, renderPage, closePdf } = await import('../lib/pdfView.js');
          close = closePdf;
          pdf = await openPdf(bytes);
          const box = pagesRef.current;
          if (cancelled || !box) return;
          box.replaceChildren();
          const width = Math.max(280, box.clientWidth || 600);
          const pages = Math.min(pdf.numPages, MAX_PAGES);
          for (let i = 1; i <= pages && !cancelled; i++) {
            const canvas = await renderPage(pdf, i, width);
            canvas.style.width = '100%'; canvas.style.height = 'auto';
            canvas.className = 'block rounded-lg border border-line/70 shadow-sm bg-white';
            canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', `Page ${i} of ${pdf.numPages}`);
            box.appendChild(canvas);
            if (i === 1) setState({ status: 'ready', pages: pdf.numPages });
          }
        } else if (kind === 'docx') {
          const { docxToHtml } = await import('../lib/docxHtml.js');
          const html = await docxToHtml(bytes);
          if (!cancelled) setState({ status: 'ready', html });
        } else if (kind === 'sheet') {
          const XLSX = await import('xlsx');
          const wb = XLSX.read(bytes, { type: 'array' });
          const sheets = wb.SheetNames.map((n) => ({ name: n, html: XLSX.utils.sheet_to_html(wb.Sheets[n], { header: '', footer: '' }) }));
          if (!cancelled) setState({ status: 'ready', sheets });
        } else if (kind === 'image' || kind === 'text') {
          if (kind === 'text') { if (!cancelled) setState({ status: 'ready', text: new TextDecoder().decode(bytes) }); return; }
          url = URL.createObjectURL(new Blob([bytes]));
          if (!cancelled) setState({ status: 'ready', url });
        } else setState({ status: 'other' });
      } catch (e) { if (!cancelled) setState({ status: 'error', error: e }); }
    })();
    // Runs when the file changes or the viewer closes. It must never throw: an error here
    // would blank the whole app.
    return () => { cancelled = true; if (pdf) close?.(pdf); if (url) URL.revokeObjectURL(url); };
  }, [bytes, kind]);

  if (!bytes) return <Skeleton className="h-[60dvh] rounded-xl" />;
  if (state.status === 'other' || state.status === 'error') {
    return (
      <div className={`card-flat p-6 text-center ${className}`}>
        <FileQuestion className="w-8 h-8 mx-auto text-muted" />
        <p className="font-medium mt-2">{state.status === 'other' ? 'This type of file can’t be shown in the app' : 'Couldn’t show this file'}</p>
        <p className="hint">{state.status === 'error' ? friendlyError(state.error) + ' ' : ''}Use Download to open it on your phone or computer.</p>
      </div>
    );
  }
  return (
    <div className={className}>
      {state.status === 'loading' && <Skeleton className="h-[60dvh] rounded-xl" />}
      {kind === 'pdf' && (
        <>
          <div ref={pagesRef} className="space-y-3" />
          {state.pages > MAX_PAGES && <p className="hint text-center mt-3">Showing the first {MAX_PAGES} of {state.pages} pages. Download the file to see the rest.</p>}
        </>
      )}
      {state.html && <div className="doc-html" dangerouslySetInnerHTML={{ __html: state.html }} />}
      {state.sheets && (
        <>
          {state.sheets.length > 1 && <Segmented id="doc-sheets" size="sm" className="mb-3 max-w-full overflow-x-auto" value={sheet} onChange={setSheet} options={state.sheets.map((s, i) => ({ value: i, label: s.name }))} />}
          <div className="doc-html"><div className="tbl" dangerouslySetInnerHTML={{ __html: state.sheets[sheet]?.html || '' }} /></div>
        </>
      )}
      {state.url && <img src={state.url} alt={name} className="w-full h-auto rounded-xl border border-line/70 bg-white" />}
      {state.text !== undefined && <pre className="doc-html whitespace-pre-wrap font-sans">{state.text}</pre>}
    </div>
  );
}

/**
 * The document in a dialog (a sheet from the bottom on phones) with Download and Share.
 * Pass `bytes` directly, or `load` (an async function returning the bytes) to fetch it when opened.
 * `footer` replaces the standard buttons when a page needs its own (e.g. "Save & download").
 */
export default function DocViewer({ open, onClose, title, subtitle, name, bytes: given, load, footer }) {
  const toast = useToast();
  const [bytes, setBytes] = useState(null);
  useEffect(() => {
    if (!open) { setBytes(null); return undefined; }
    if (given) { setBytes(given); return undefined; }
    let cancelled = false;
    Promise.resolve(load?.()).then((b) => { if (!cancelled) setBytes(b); })
      .catch((e) => { if (!cancelled) { toast.error('Couldn’t open the file', { detail: friendlyError(e) }); onClose?.(); } });
    return () => { cancelled = true; };
  }, [open, given]); // eslint-disable-line react-hooks/exhaustive-deps

  const share = async () => {
    try { if (!(await shareBytes(bytes, name, title))) saveBytes(bytes, name); }
    catch (e) { toast.error('Couldn’t share the file', { detail: friendlyError(e) }); }
  };
  const buttons = footer ?? (
    <>
      {canShareFiles(name) && <button className="btn-outline" onClick={share} disabled={!bytes}><Share2 className="w-4 h-4" />Share</button>}
      <button className="btn-primary" onClick={() => saveBytes(bytes, name)} disabled={!bytes}><Download className="w-4 h-4" />Download</button>
    </>
  );
  return (
    <Modal open={open} onClose={onClose} wide title={title} subtitle={subtitle} footer={buttons}>
      {open && <DocPreview bytes={bytes} name={name} />}
    </Modal>
  );
}
