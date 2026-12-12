// Pictures used on phone and desktop alerts (web push), made at build time for the product
// and for every company, so new companies get them automatically on the next rebuild
// (the 15-minute check rebuilds whenever a company is added or changes its logo).
//
//   alert-icon.png   the big picture on the alert: the company's own logo on white.
//   alert-badge.png  the small icon in the phone's top bar and beside the alert's name.
//                    Android only uses its outline (any colour becomes one flat colour), so a
//                    full-colour square logo shows up as a plain white square. Here we cut out
//                    the logo's shape (its see-through parts, or else everything that differs
//                    from its background colour) and draw that shape in white on see-through.
//                    If no clear shape can be found, a plain bell is used instead.
import sharp from 'sharp';

const SIZE = 96;           // Android asks for 96x96 badges
const bell = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>`);

/** The plain bell, for a product or company without a usable logo. */
export const bellBadge = (path) => sharp(bell).resize(SIZE, SIZE).png().toFile(path);

/** The logo's shape in white on see-through, or null if no clear shape can be found. */
export async function logoShape(logo) {
  const inner = Math.round(SIZE * 0.84);   // a small margin so the shape isn't cut at the edges
  const { data, info } = await sharp(logo).ensureAlpha()
    .resize(inner, inner, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .raw().toBuffer({ resolveWithObject: true });
  const n = info.width * info.height;
  const px = (i) => [data[i * 4], data[i * 4 + 1], data[i * 4 + 2], data[i * 4 + 3]];

  // 1. Logos with see-through parts: their shape is wherever the picture isn't see-through.
  //    (Only counted inside the logo itself, not the margin added by "contain".)
  // (Counted on the logo itself: at least 3% of it must be see-through, so a thin soft edge doesn't count.)
  const own = await sharp(logo).ensureAlpha().extractChannel(3).raw().toBuffer();
  let seeThrough = 0; for (const a of own) if (a < 128) seeThrough++;
  const hasOwnClear = seeThrough / own.length > 0.03;
  const mask = new Uint8Array(n);
  if (hasOwnClear) {
    for (let i = 0; i < n; i++) mask[i] = data[i * 4 + 3];
  } else {
    // 2. Solid logos: take the background colour from the corners of the logo and keep
    //    everything that clearly differs from it.
    const w = info.width, h = info.height;
    const opaque = []; for (let i = 0; i < n; i++) if (data[i * 4 + 3] > 200) opaque.push(i);
    if (!opaque.length) return null;
    const xs = opaque.map((i) => i % w), ys = opaque.map((i) => Math.floor(i / w));
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const corners = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([x, y]) => px(y * w + x));
    const bg = [0, 1, 2].map((k) => corners.reduce((s, c) => s + c[k], 0) / 4);
    for (let i = 0; i < n; i++) {
      const [r, g, b, a] = px(i);
      if (a < 128) continue;
      const d = Math.sqrt((r - bg[0]) ** 2 + (g - bg[1]) ** 2 + (b - bg[2]) ** 2);
      mask[i] = Math.max(0, Math.min(255, Math.round((d - 40) * 4)));   // soft edge between 40 and 104
    }
  }
  // A shape that fills almost nothing or almost everything isn't a useful outline.
  let on = 0; for (let i = 0; i < n; i++) if (mask[i] > 128) on++;
  const share = on / n;
  if (share < 0.02 || share > 0.85) return null;

  const out = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) { out[i * 4] = 255; out[i * 4 + 1] = 255; out[i * 4 + 2] = 255; out[i * 4 + 3] = mask[i]; }
  const shape = await sharp(out, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
  return sharp({ create: { width: SIZE, height: SIZE, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: shape, gravity: 'center' }]).png().toBuffer();
}

/** Write the small badge for a logo (its white shape, or the bell). Returns 'shape' or 'bell'. */
export async function writeBadge(logo, path) {
  const shape = logo ? await logoShape(logo).catch(() => null) : null;
  if (shape) { await sharp(shape).toFile(path); return 'shape'; }
  await bellBadge(path); return 'bell';
}
