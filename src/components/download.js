// Browser-only helpers for saving and sharing files.
// Every download and share in the app goes through here, so a future Android app
// (the same web app wrapped with Capacitor) only needs these few functions changed.

const TYPES = {
  pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', doc: 'application/msword',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xls: 'application/vnd.ms-excel', csv: 'text/csv',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', txt: 'text/plain',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
};
/** The file type (MIME) for a file name, e.g. "Leave policy.pdf" → application/pdf. */
export const typeFor = (name = '') => TYPES[String(name).split('.').pop().toLowerCase()] || 'application/octet-stream';

export async function saveWorkbook(wb, filename) {
  const XLSX = await import('xlsx');
  XLSX.writeFile(wb, filename, { compression: true });
}

export function saveBytes(bytes, filename, type = typeFor(filename)) {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** True when this phone or browser can share files (WhatsApp, email, Drive…). */
export function canShareFiles(filename = 'file.pdf') {
  try { return !!navigator.canShare?.({ files: [new File([''], filename, { type: typeFor(filename) })] }); } catch { return false; }
}
/** Opens the phone's share sheet with the file. Returns false if sharing isn't possible here. */
export async function shareBytes(bytes, filename, title) {
  const file = new File([bytes], filename, { type: typeFor(filename) });
  if (!navigator.canShare?.({ files: [file] })) return false;
  try { await navigator.share({ files: [file], title: title || filename }); } catch (e) { if (e?.name !== 'AbortError') throw e; }
  return true;
}

export function pdfUrl(bytes) { return URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })); }
