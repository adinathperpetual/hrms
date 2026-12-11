// Build step: make the installed-app icons and name match Settings → Branding.
// Reads the app name and logo from Supabase (public_branding) and writes
// dist/icons/*.png and dist/manifest.webmanifest (runs after vite build; the repository keeps the default icons). Without a logo, the default icons stay.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import sharp from 'sharp';

const root = new URL('..', import.meta.url);
const env = { ...Object.fromEntries((existsSync(new URL('.env', root)) ? readFileSync(new URL('.env', root), 'utf8') : '')
  .split('\n').map((l) => l.match(/^\s*([\w]+)\s*=\s*(.*)\s*$/)).filter(Boolean).map((m) => [m[1], m[2]])), ...process.env };
const url = env.VITE_SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.VITE_SUPABASE_ANON_KEY || env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const manifestPath = new URL('dist/manifest.webmanifest', root);
const icon = (f) => new URL(`dist/icons/${f}`, root).pathname;

if (!url || !key) { console.log('brand-assets: no Supabase settings, keeping default icons'); process.exit(0); }
let brand;
try {
  const r = await fetch(`${url}/rest/v1/rpc/public_branding`, { method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json' }, body: '{}' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  brand = await r.json();
} catch (e) { console.warn(`brand-assets: couldn't read branding (${e.message}); keeping default icons`); process.exit(0); }

const name = (brand.app_name || 'Perpetual Capital HRMS').trim();
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
manifest.name = name;
const m = /^data:image\/[a-z+]+;base64,(.+)$/.exec(brand.logo_data || '');
if (m) {
  const logo = Buffer.from(m[1], 'base64');
  const white = { r: 255, g: 255, b: 255, alpha: 1 };
  /** Logo centred on a white square; `scale` leaves a margin (maskable icons need a wider safe zone). */
  const square = async (file, size, scale) => {
    const side = Math.round(size * scale);
    const inner = await sharp(logo).resize(side, side, { fit: 'contain', background: white }).flatten({ background: white }).png().toBuffer();
    await sharp({ create: { width: size, height: size, channels: 4, background: white } }).composite([{ input: inner, gravity: 'center' }]).png().toFile(icon(file));
  };
  await square('icon-192.png', 192, 0.9);
  await square('icon-512.png', 512, 0.9);
  await square('apple-touch-icon.png', 180, 0.86);
  await square('icon-maskable-512.png', 512, 0.66);
  // Without the default SVG, browsers use the logo PNGs for the install dialog and home screen.
  manifest.icons = manifest.icons.filter((i) => !i.src.endsWith('.svg'));
  console.log(`brand-assets: "${name}" with the uploaded logo`);
} else console.log(`brand-assets: "${name}" with the default icons`);
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
