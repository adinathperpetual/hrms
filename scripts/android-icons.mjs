// Android app icons, notification icon and splash from the company logo (Settings → Logo).
// Usage: node scripts/android-icons.mjs <logo.png>
// A logo with its name under the symbol (like Perpetual's ∞ over "PERPETUAL CAPITAL") is split:
// the launcher and notification icons use just the symbol, large; the splash shows the whole logo.
import sharp from 'sharp';
import { readdirSync } from 'node:fs';

const file = process.argv[2];
if (!file) { console.error('Usage: node scripts/android-icons.mjs <logo.png>'); process.exit(1); }

// The logo on white, with the empty border cut off.
// Cuts a picture down to where there is ink (anything clearly darker than white).
async function inkBox(buf, height) {
  const { data, info } = await sharp(buf).greyscale().raw().toBuffer({ resolveWithObject: true });
  const H = height ?? info.height, W = info.width, ch = info.channels;
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (data[(y * W + x) * ch] < 225) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) return buf;
  return sharp(buf).extract({ left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 }).png().toBuffer();
}
const full = await inkBox(await sharp(file).flatten({ background: '#ffffff' }).png().toBuffer());
// The symbol: the part above the first clear horizontal gap, when there is one in the top 75%.
async function symbolOf(buf) {
  const { data, info } = await sharp(buf).greyscale().raw().toBuffer({ resolveWithObject: true });
  const ch = info.channels;
  const inked = (y) => { for (let x = 0; x < info.width; x++) if (data[(y * info.width + x) * ch] < 200) return true; return false; };
  const minGap = Math.max(2, Math.round(info.height * 0.03));
  let run = 0;
  for (let y = Math.round(info.height * 0.2); y < info.height * 0.75; y++) {
    run = inked(y) ? 0 : run + 1;
    if (run >= minGap) {
      return inkBox(buf, y - run + 1);
    }
  }
  return buf;
}
const mark = await symbolOf(full);
let src = mark;
const RES = 'android/app/src/main/res';
const white = { r: 255, g: 255, b: 255, alpha: 1 };
const navy = { r: 21, g: 35, b: 63, alpha: 1 }; // #15233F, the app's own background
const DENS = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };

// The logo centred on a square of `size`, taking `scale` of it.
async function square(size, scale, bg, round = false) {
  const inner = await sharp(src).resize(Math.round(size * scale), Math.round(size * scale), { fit: 'contain', background: white }).flatten({ background: white }).png().toBuffer();
  let img = sharp({ create: { width: size, height: size, channels: 4, background: bg } }).composite([{ input: inner, gravity: 'center' }]);
  if (round) {
    const mask = Buffer.from(`<svg width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}"/></svg>`);
    img = sharp(await img.png().toBuffer()).composite([{ input: mask, blend: 'dest-in' }]);
  }
  return img.png().toBuffer();
}

for (const [d, k] of Object.entries(DENS)) {
  const dir = `${RES}/mipmap-${d}`;
  await sharp(await square(Math.round(48 * k), 0.8, white)).toFile(`${dir}/ic_launcher.png`);
  await sharp(await square(Math.round(48 * k), 0.66, white, true)).toFile(`${dir}/ic_launcher_round.png`);
  // Adaptive icon foreground: 108 dp, logo inside the 66 dp safe zone
  await sharp(await square(Math.round(108 * k), 0.56, white)).toFile(`${dir}/ic_launcher_foreground.png`);
}

// Notification icon: Android shows it as a white shape, so the symbol's ink becomes white on transparent.
for (const [d, k] of Object.entries(DENS)) {
  const size = Math.round(24 * k), inner = Math.round(size * 0.9);
  const g = await sharp(mark).resize(inner, inner, { fit: 'contain', background: white }).flatten({ background: white }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const rgba = Buffer.alloc(inner * inner * 4);
  for (let i = 0; i < inner * inner; i++) { rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = 255; rgba[i * 4 + 3] = Math.max(0, Math.min(255, (235 - g.data[i]) * 1.6)); }
  const glyph = await sharp(rgba, { raw: { width: inner, height: inner, channels: 4 } }).png().toBuffer();
  const { mkdirSync } = await import('node:fs'); mkdirSync(`${RES}/drawable-${d}`, { recursive: true });
  await sharp({ create: { width: size, height: size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([{ input: glyph, gravity: 'center' }]).png().toFile(`${RES}/drawable-${d}/ic_stat_hrms.png`);
}

// Splash screens: the logo on a white card in the middle of the app's navy background.
for (const dir of readdirSync(RES).filter((f) => f.startsWith('drawable'))) {
  const files = readdirSync(`${RES}/${dir}`).filter((f) => f === 'splash.png');
  for (const f of files) {
    const meta = await sharp(`${RES}/${dir}/${f}`).metadata();
    const side = Math.round(Math.min(meta.width, meta.height) * 0.6);
    src = full; const logo = await square(side, 0.88, white); src = mark;
    await sharp({ create: { width: meta.width, height: meta.height, channels: 4, background: navy } }).composite([{ input: logo, gravity: 'center' }]).png().toFile(`${RES}/${dir}/${f}.tmp`);
    const { renameSync } = await import('node:fs'); renameSync(`${RES}/${dir}/${f}.tmp`, `${RES}/${dir}/${f}`);
  }
}
console.log('Android icons, notification icon and splash screens made from', file);
