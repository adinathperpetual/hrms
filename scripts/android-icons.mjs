// Android app icons and splash from the company logo (the 512 px icon the website build makes
// from Settings → Logo). Usage: node scripts/android-icons.mjs <logo.png>
// Writes the launcher icons (normal, round and adaptive foreground) and the splash screens.
import sharp from 'sharp';
import { readdirSync } from 'node:fs';

const src = process.argv[2];
if (!src) { console.error('Usage: node scripts/android-icons.mjs <logo.png>'); process.exit(1); }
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
  await sharp(await square(Math.round(48 * k), 0.86, white)).toFile(`${dir}/ic_launcher.png`);
  await sharp(await square(Math.round(48 * k), 0.72, white, true)).toFile(`${dir}/ic_launcher_round.png`);
  // Adaptive icon foreground: 108 dp, logo inside the 66 dp safe zone
  await sharp(await square(Math.round(108 * k), 0.58, { r: 0, g: 0, b: 0, alpha: 0 })).toFile(`${dir}/ic_launcher_foreground.png`);
}

// Splash screens: the logo on a white card in the middle of the app's navy background.
for (const dir of readdirSync(RES).filter((f) => f.startsWith('drawable'))) {
  const files = readdirSync(`${RES}/${dir}`).filter((f) => f === 'splash.png');
  for (const f of files) {
    const meta = await sharp(`${RES}/${dir}/${f}`).metadata();
    const side = Math.round(Math.min(meta.width, meta.height) * 0.32);
    const logo = await square(side, 0.8, white);
    await sharp({ create: { width: meta.width, height: meta.height, channels: 4, background: navy } }).composite([{ input: logo, gravity: 'center' }]).png().toFile(`${RES}/${dir}/${f}.tmp`);
    const { renameSync } = await import('node:fs'); renameSync(`${RES}/${dir}/${f}.tmp`, `${RES}/${dir}/${f}`);
  }
}
console.log('Android icons and splash screens made from', src);
