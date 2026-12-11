// Browser-only: draws PDF pages as pictures with pdf.js. Phones (Android Chrome and app
// web views) cannot show a PDF inside the page, so the app draws each page itself.
// The "legacy" build is used because it also works on older Android phones.

let lib = null;
/** Loads pdf.js the first time it is needed (it is large, so it isn't in the main bundle). */
export async function pdfjs() {
  if (!lib) {
    const [m, worker] = await Promise.all([
      import('pdfjs-dist/legacy/build/pdf.mjs'),
      import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
    ]);
    m.GlobalWorkerOptions.workerSrc = worker.default;
    lib = m;
  }
  return lib;
}

/** Opens a PDF from bytes. Remember to call closePdf() on the result when done. */
export async function openPdf(bytes) {
  const { getDocument } = await pdfjs();
  // pdf.js takes ownership of the buffer it is given, so pass a copy
  return getDocument({ data: new Uint8Array(bytes).slice(), isEvalSupported: false }).promise;
}

/**
 * Closes a PDF opened with openPdf and frees its memory. Safe to call with nothing, twice,
 * or while the PDF is still being drawn. (Newer pdf.js versions have no .destroy() on the
 * document itself; calling it crashed the whole page, so always close PDFs through here.)
 */
export function closePdf(pdf) {
  try {
    const task = pdf?.loadingTask;
    const done = task?.destroy ? task.destroy() : pdf?.destroy?.();
    done?.catch?.(() => {});
  } catch { /* already closed: nothing to do */ }
}

/**
 * Renders one page into a new canvas `cssWidth` pixels wide (sharp on high-density screens).
 * @returns {Promise<HTMLCanvasElement>}
 */
export async function renderPage(pdf, pageNo, cssWidth, { scale: forced } = {}) {
  const page = await pdf.getPage(pageNo);
  const base = page.getViewport({ scale: 1 });
  const dpr = Math.min(3, globalThis.devicePixelRatio || 1);
  const scale = forced || (cssWidth / base.width) * dpr;
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  page.cleanup();
  return canvas;
}
