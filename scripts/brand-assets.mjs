// Build step: make the INSTALLED APP (phone home screen, desktop app) show the
// HRMS product's own name and logo — the ones the owner sets on the owner
// screen → Product name. Runs after `vite build` and changes files in dist/:
//
//   * dist/icons/*.png            – app icons made from the product logo
//   * dist/manifest.webmanifest   – app name, short name (the label under the
//                                   icon on Android) and icon addresses
//   * dist/index.html             – the name iPhones use when "Add to Home Screen"
//                                   is tapped, and the icon links
//   * dist/m/<key>/               – one folder per company: its own manifest and icons,
//                                   made from the company's name and logo (Settings →
//                                   Branding). After someone signs in, the app points
//                                   the phone at their company's folder, so Chrome's
//                                   "Install app" uses that company's name and logo.
//                                   <key> is a fingerprint of the company id, so the
//                                   list of customers can't be read from the site.
//   * icons/alert-badge.png and m/<key>/alert-icon.png + alert-badge.png
//                                 – the pictures on phone and desktop alerts: the company's
//                                   logo, and a one-colour outline of it for the phone's top
//                                   bar (see alert-icons.mjs). Made for every company.
//   * dist/brand.json             – a fingerprint of all names and logos used, so the
//                                   15-minute check (brand-changed.mjs) can tell
//                                   when the owner or a company changes them and rebuild.
//
// Every icon address gets "?v=<fingerprint>", so phones see a new address and
// fetch the new icon instead of keeping the old one. The manifest's own address
// stays the same on purpose: Android ties an installed app to it, and a new
// address would stop the installed app from updating. Without a product logo the
// default icons stay. These are what someone installs before signing in; once signed
// in, they install with their own company's name and logo (the m/ folders below).
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import sharp from 'sharp';
import { fetchProductBrand, fetchCompanyBrands, brandHash, allBrandsHash } from './brand-lib.mjs';
import { writeBadge } from './alert-icons.mjs';

const root = new URL('..', import.meta.url);
const dist = (f) => new URL(`dist/${f}`, root);
const icon = (f) => dist(`icons/${f}`).pathname;

let brand;
try { brand = await fetchProductBrand(); }
catch (e) { console.warn(`brand-assets: couldn't read the product name and logo (${e.message}); keeping default icons`); process.exit(0); }

const { name } = brand;
const v = brandHash(brand);
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const manifest = JSON.parse(readFileSync(dist('manifest.webmanifest'), 'utf8'));
manifest.name = name;
manifest.description = `${name}: attendance, leave and payslips.`;

const white = { r: 255, g: 255, b: 255, alpha: 1 };
const logoOf = (data) => { const x = /^data:image\/[a-z+]+;base64,(.+)$/.exec(data || ''); return x ? Buffer.from(x[1], 'base64') : null; };
/** Logo centred on a white square; `scale` leaves a margin (maskable icons need a wider safe zone). */
const square = async (logo, path, size, scale) => {
  const side = Math.round(size * scale);
  const inner = await sharp(logo).resize(side, side, { fit: 'contain', background: white }).flatten({ background: white }).png().toBuffer();
  await sharp({ create: { width: size, height: size, channels: 4, background: white } }).composite([{ input: inner, gravity: 'center' }]).png().toFile(path);
};
// Android shows short_name under the icon; long names are cut, so keep it to the first 15 characters.
const shortName = (n) => (n.length <= 15 ? n : n.split(/\s+/)[0].slice(0, 15));
manifest.short_name = shortName(name);

const logo = logoOf(brand.logo);
const m = !!logo;
if (logo) {
  await square(logo, icon('icon-192.png'), 192, 0.9);
  await square(logo, icon('icon-512.png'), 512, 0.9);
  await square(logo, icon('apple-touch-icon.png'), 180, 0.86);
  await square(logo, icon('icon-maskable-512.png'), 512, 0.66);
  await square(logo, icon('favicon-64.png'), 64, 0.9);
  // Without the default SVG, browsers use the logo PNGs for the install dialog and home screen.
  manifest.icons = manifest.icons.filter((i) => !i.src.endsWith('.svg'));
}
// Small one-colour icon for alerts when no company is known (or a company has no logo).
const productBadge = await writeBadge(logo, icon('alert-badge.png'));
manifest.icons = manifest.icons.map((i) => ({ ...i, src: `${i.src.split('?')[0]}?v=${v}` }));
writeFileSync(dist('manifest.webmanifest'), JSON.stringify(manifest, null, 2) + '\n');

// index.html: names and icon links (iPhones read these, not the manifest).
let html = readFileSync(dist('index.html'), 'utf8');
html = html
  .replace(/<title>[^<]*<\/title>/, `<title>${esc(name)}</title>`)
  .replace(/(<meta name="(?:application-name|apple-mobile-web-app-title)" content=")[^"]*(")/g, `$1${esc(name)}$2`)
  .replace(/(<meta name="description" content=")[^"]*(")/, `$1${esc(manifest.description)}$2`)
  .replace(/href="\.\/icons\/(icon-192\.png|apple-touch-icon\.png)[^"]*"/g, `href="./icons/$1?v=${v}"`);
if (m) html = html.replace(/<link rel="icon" type="image\/svg\+xml" href="[^"]*" \/>/, `<link rel="icon" type="image/png" sizes="64x64" href="./icons/favicon-64.png?v=${v}" />`);
writeFileSync(dist('index.html'), html);

// One folder per company. A company without its own logo gets the product's icons
// with its own name. Each has its own "id", so a phone can tell the apps apart.
let companies = null;
try { companies = await fetchCompanyBrands(); }
catch (e) { console.warn(`brand-assets: couldn't read the companies (${e.message}); everyone installs with the product name`); }
if (!companies) console.log('brand-assets: no private key, so everyone installs with the product name');
for (const c of companies || []) {
  const dir = dist(`m/${c.key}/`).pathname;
  mkdirSync(dir, { recursive: true });
  const cv = brandHash(c);
  const own = logoOf(c.logo);
  const src = (f) => (own ? `${f}?v=${cv}` : `../../icons/${f}?v=${v}`);
  if (own) {
    await square(own, `${dir}icon-192.png`, 192, 0.9);
    await square(own, `${dir}icon-512.png`, 512, 0.9);
    await square(own, `${dir}apple-touch-icon.png`, 180, 0.86);
    await square(own, `${dir}icon-maskable-512.png`, 512, 0.66);
  }
  // Alert pictures: the company's logo, else the product's.
  if (own) copyFileSync(`${dir}icon-192.png`, `${dir}alert-icon.png`); else copyFileSync(icon('icon-192.png'), `${dir}alert-icon.png`);
  if (own) await writeBadge(own, `${dir}alert-badge.png`); else copyFileSync(icon('alert-badge.png'), `${dir}alert-badge.png`);
  const cm = {
    ...manifest,
    id: `./?app=${c.key}`,          // read against the address the app starts at
    name: c.name, short_name: shortName(c.name), description: `${c.name}: attendance, leave and payslips.`,
    start_url: '../../#/', scope: '../../',  // the app itself, two folders up from this file
    icons: [
      { src: src('icon-192.png'), sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: src('icon-512.png'), sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: src('icon-maskable-512.png'), sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
    apple_touch_icon: src('apple-touch-icon.png'),  // not a manifest field: the app reads it for iPhones
  };
  writeFileSync(`${dir}manifest.webmanifest`, JSON.stringify(cm, null, 2) + '\n');
}

writeFileSync(dist('brand.json'), JSON.stringify({ name, v: allBrandsHash(brand, companies), companies: !!companies }) + '\n');
console.log(`brand-assets: "${name}" ${m ? 'with the product logo' : 'with the default icons'} (fingerprint ${v}); ${companies ? companies.length : 0} company install file(s); alert badge: ${productBadge}`);
