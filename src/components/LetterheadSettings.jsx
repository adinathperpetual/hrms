// Settings → Letterhead: HR or the admin uploads the company letterhead (PDF or picture: placed
// exactly as uploaded; a Word file is redrawn).
// After that, every PDF the app makes (payslips, HR letters, attendance and leave reports)
// is printed on it, and emails get its top and bottom as pictures.
// Only HR and the admin reach Settings, and the database also refuses changes from anyone else.
import { useEffect, useRef, useState } from 'react';
import { Upload, Trash2, Download, SlidersHorizontal, FileText, AlertTriangle } from 'lucide-react';
import { useApp } from './AppContext.jsx';
import { useToast } from './Toast.jsx';
import { useBrand } from './Brand.jsx';
import Modal from './Modal.jsx';
import { DocPreview } from './DocViewer.jsx';
import { Field } from './ui.jsx';
import { saveBytes } from './download.js';
import { api, friendlyError } from '../data/api.js';
import { companyHead } from '../lib/pdfCommon.js';
import { fmtDate, todayIST } from '../lib/dates.js';

const MM = 72 / 25.4; // points per millimetre

/** A short sample letter, printed on the letterhead being previewed. */
async function sampleLetter(settings, brand, template) {
  const { letterPdf } = await import('../lib/letterPdf.js');
  const body = 'This is a sample of how letters, payslips and reports will look on your letterhead.\n\n' +
    'The text starts below the top of the letterhead and stops above its bottom. If it is too close to the letterhead or too far from it, change the space with the sliders.\n\n' +
    'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris.\n\n'.repeat(6);
  return letterPdf({
    company: { name: settings.company_name || 'Company name', address: settings.company_address || '' }, brand,
    head: companyHead({ ...settings, letterhead: template }, 'letter'),
    letter: { title: 'Sample letter', refNo: 'SAMPLE/001', date: todayIST(), subject: 'Letterhead preview', body,
      to: { full_name: 'Employee name', designation: 'Designation', department: 'Department', emp_code: 'E000' }, signatory: { name: 'HR team', designation: 'HR' } },
  });
}

/** The dialog that shows a letterhead before it is saved, with the spacing sliders. */
function LetterheadDraft({ draft, onClose, onSaved }) {
  const { settings } = useApp();
  const brand = useBrand();
  const toast = useToast();
  const tpl0 = draft.tpl;
  const zone = tpl0.first || {};
  const [top, setTop] = useState(Math.round(tpl0.adjust?.top ?? zone.top ?? tpl0.margins?.top ?? 72));
  const [bottom, setBottom] = useState(Math.round(tpl0.adjust?.bottom ?? zone.bottom ?? tpl0.margins?.bottom ?? 72));
  const [pdf, setPdf] = useState(null);
  const [busy, setBusy] = useState(false);
  const pageH = tpl0.page?.h || 842;
  const tpl = { ...tpl0, adjust: { top, bottom } };

  // Redraw the sample shortly after the sliders stop moving
  const timer = useRef(null);
  useEffect(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { sampleLetter(settings, brand, tpl).then(setPdf).catch((e) => toast.error('Couldn’t draw the preview', { detail: friendlyError(e) })); }, pdf ? 350 : 0);
    return () => clearTimeout(timer.current);
  }, [top, bottom]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    setBusy(true);
    try {
      const { emailStrips } = await import('../lib/letterheadUpload.js');
      const template = { ...tpl, email: await emailStrips(tpl).catch(() => tpl0.email || null) };
      await api.saveLetterhead({ template, file: draft.file });
      toast.success('Letterhead saved', { detail: 'Payslips, letters, reports and emails now use it.' });
      onSaved(); onClose();
    } catch (e) { toast.error('Couldn’t save the letterhead', { detail: friendlyError(e) }); } finally { setBusy(false); }
  };

  const slider = (label, value, set, max, hint) => (
    <Field label={`${label}: ${Math.round(value / MM)} mm`} hint={hint}>
      <input type="range" className="w-full h-11 accent-cobalt" min={Math.round(8 * MM)} max={Math.round(max * MM)} step={1} value={value}
        onChange={(e) => set(Number(e.target.value))} aria-label={label} />
    </Field>
  );
  return (
    <Modal open onClose={onClose} wide title={draft.file ? 'Check your letterhead' : 'Adjust the letterhead'} subtitle={tpl0.file_name}
      footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save letterhead'}</button></>}>
      {!!tpl0.warnings?.length && (
        <div className="rounded-2xl bg-half/10 text-ink px-4 py-3 mb-4 text-[14px] flex gap-2.5">
          <AlertTriangle className="w-5 h-5 text-half shrink-0 mt-0.5" />
          <ul className="space-y-1">{tpl0.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
        </div>
      )}
      <div className="grid sm:grid-cols-2 gap-x-5">
        {slider('Space above the text', top, setTop, Math.min(150, (pageH * 0.45) / MM), 'From the top of the page to where the text starts.')}
        {slider('Space below the text', bottom, setBottom, Math.min(110, (pageH * 0.35) / MM), 'From where the text stops to the bottom of the page.')}
      </div>
      <p className="hint !mt-1 mb-3">Sample letter on your letterhead (2 pages):</p>
      <DocPreview bytes={pdf} name="Sample-letter.pdf" />
    </Modal>
  );
}

/** The Letterhead part of the Settings page. */
export default function LetterheadSettings() {
  const { settings, reloadBase } = useApp();
  const toast = useToast();
  const input = useRef(null);
  const [draft, setDraft] = useState(null);
  const [reading, setReading] = useState(false);
  const info = settings.letterhead_info; // undefined while loading, null when none uploaded

  const pick = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setReading(true);
    try {
      const { readLetterheadFile } = await import('../lib/letterheadUpload.js');
      setDraft({ tpl: await readLetterheadFile(file), file });
    } catch (x) { toast.error('Couldn’t read the letterhead', { detail: friendlyError(x) }); } finally { setReading(false); }
  };
  const remove = async () => {
    if (!window.confirm('Remove the letterhead? Payslips, letters and emails go back to the standard company heading.')) return;
    try { await api.removeLetterhead(); await reloadBase(); toast.success('Letterhead removed'); }
    catch (x) { toast.error('Couldn’t remove it', { detail: friendlyError(x) }); }
  };
  const original = async () => {
    try { saveBytes(await api.fileBytes('company-docs', info.file_path), info.file_name); }
    catch (x) { toast.error('Couldn’t download it', { detail: friendlyError(x) }); }
  };

  return (
    <div className="mt-3">
      <div className="rounded-2xl border border-line/70 bg-surface-2 px-4 py-3.5 flex flex-wrap items-center gap-3">
        <div className="w-10 h-10 rounded-xl bg-cobalt-50 dark:bg-cobalt/15 text-cobalt dark:text-cobalt-300 flex items-center justify-center shrink-0"><FileText className="w-5 h-5" /></div>
        <div className="flex-1 min-w-[180px]">
          {info === undefined ? <div className="text-muted text-[14px]">Loading…</div> : info ? (
            <><div className="font-medium break-all">{info.file_name || 'Uploaded letterhead'}</div><div className="text-[13px] text-muted">Uploaded {fmtDate(info.updated_at?.slice(0, 10))} · used on every document and email</div></>
          ) : (
            <><div className="font-medium">No letterhead uploaded</div><div className="text-[13px] text-muted">Documents use the company details chosen below.</div></>
          )}
        </div>
      </div>
      <div className="flex flex-wrap gap-2 mt-3">
        <input ref={input} type="file" accept=".pdf,.png,.jpg,.jpeg,.webp,.docx,.dotx,.doc,image/png,image/jpeg,image/webp,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/pdf" className="hidden" onChange={pick} />
        <button type="button" className="btn-outline" onClick={() => input.current?.click()} disabled={reading}><Upload className="w-4 h-4" />{reading ? 'Reading the file…' : info ? 'Replace letterhead' : 'Upload letterhead'}</button>
        {info && <button type="button" className="btn-ghost" onClick={() => setDraft({ tpl: info.template, file: null })}><SlidersHorizontal className="w-4 h-4" />Adjust spacing</button>}
        {info?.file_path && <button type="button" className="btn-ghost" onClick={original}><Download className="w-4 h-4" />Original file</button>}
        {info && <button type="button" className="btn-ghost hover:!text-absent" onClick={remove}><Trash2 className="w-4 h-4" />Remove</button>}
      </div>
      <p className="hint"><b>Best: a PDF</b> of your letterhead (in Word: File → Save As → PDF) or a <b>picture (PNG / JPG)</b> of the full page. It is printed exactly as uploaded on payslips, HR letters and reports, and its top and bottom go on emails. A Word file (.docx) also works, but it is redrawn, so fonts can differ a little.</p>
      {draft && <LetterheadDraft draft={draft} onClose={() => setDraft(null)} onSaved={reloadBase} />}
    </div>
  );
}
