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

// Inside the Android app (Capacitor), a browser download does nothing, so files are
// written to the app's cache and handed to the phone's share sheet (save to Files,
// Drive, WhatsApp, email…). The web page reaches the native plugins through window.Capacitor.
const native = () => !!window.Capacitor?.isNativePlatform?.();
const toBase64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
async function nativeShare(bytes, filename, title) {
  const { Filesystem, Share } = window.Capacitor.Plugins;
  const data = toBase64(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  const { uri } = await Filesystem.writeFile({ path: filename.replace(/[\\/:*?"<>|]+/g, '_'), data, directory: 'CACHE' });
  await Share.share({ title: title || filename, files: [uri], dialogTitle: title || filename }).catch((e) => { if (!/cancel/i.test(e?.message || '')) throw e; });
}

export async function saveWorkbook(wb, filename) {
  const XLSX = await import('xlsx');
  // Every Excel file made in the app is written to the activity log (SQL only).
  import('../data/api.js').then(({ api }) => api.logActivity?.('report.export', { file: filename }), () => {});
  if (native()) return saveBytes(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx', compression: true })), filename);
  XLSX.writeFile(wb, filename, { compression: true });
}

export function saveBytes(bytes, filename, type = typeFor(filename)) {
  if (native()) { nativeShare(bytes, filename).catch((e) => console.error('Couldn’t save the file', e)); return; }
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** True when this phone or browser can share files (WhatsApp, email, Drive…). */
export function canShareFiles(filename = 'file.pdf') {
  if (native()) return true;
  try { return !!navigator.canShare?.({ files: [new File([''], filename, { type: typeFor(filename) })] }); } catch { return false; }
}
/** Opens the phone's share sheet with the file. Returns false if sharing isn't possible here. */
export async function shareBytes(bytes, filename, title) {
  if (native()) { await nativeShare(bytes, filename, title); return true; }
  const file = new File([bytes], filename, { type: typeFor(filename) });
  if (!navigator.canShare?.({ files: [file] })) return false;
  try { await navigator.share({ files: [file], title: title || filename }); } catch (e) { if (e?.name !== 'AbortError') throw e; }
  return true;
}

export function pdfUrl(bytes) { return URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })); }
