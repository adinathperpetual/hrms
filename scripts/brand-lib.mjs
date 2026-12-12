// Shared by the build (brand-assets.mjs) and the 15-minute check (brand-changed.mjs):
// reads the HRMS product's name and logo from Supabase and gives them a short
// fingerprint, so we can tell when the owner has changed them.
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

const root = new URL('..', import.meta.url);

/** Supabase address and public key: from the environment, else from the committed .env file. */
export function supabaseEnv() {
  const file = existsSync(new URL('.env', root)) ? readFileSync(new URL('.env', root), 'utf8') : '';
  const fromFile = Object.fromEntries(file.split('\n').map((l) => l.match(/^\s*([\w]+)\s*=\s*(.*)\s*$/)).filter(Boolean).map((m) => [m[1], m[2]]));
  // An empty value in the environment (an unset GitHub secret) must not hide the file's value.
  const pick = (...keys) => keys.map((k) => process.env[k] || fromFile[k]).find(Boolean);
  return { url: pick('VITE_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL'), key: pick('VITE_SUPABASE_ANON_KEY', 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY') };
}

/** The product's name and logo (owner screen → Product name), as the sign-in page gets them without a company link. */
export async function fetchProductBrand() {
  const { url, key } = supabaseEnv();
  if (!url || !key) throw new Error('no Supabase settings');
  const r = await fetch(`${url}/rest/v1/rpc/public_branding`, { method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json' }, body: '{}' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const b = await r.json();
  return { name: (b.app_name || 'HRMS').trim(), logo: b.logo_data || '' };
}

/** A short fingerprint of the name and logo. It changes whenever either changes. */
export const brandHash = ({ name, logo }) => createHash('sha256').update(`${name}\n${logo}`).digest('hex').slice(0, 12);

/** The folder name for a company's own install files: a short fingerprint of its id, so
 *  the company id itself is not in the address and the folders can't be guessed. The app
 *  works out the same name in the browser (src/components/Brand.jsx). */
export const companyKey = (id) => createHash('sha256').update(`hrms-install:${id}`).digest('hex').slice(0, 16);

/**
 * Every company's own name and logo (Settings → Branding), for the installed app.
 * Needs the private service key (SUPABASE_SERVICE_ROLE_KEY), which only the build and the
 * 15-minute check have; it is never put into the app. Without it, returns null and the
 * installed app keeps the product's name and logo for everyone.
 */
export async function fetchCompanyBrands() {
  const { url } = supabaseEnv();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  const get = async (path) => {
    const r = await fetch(`${url}/rest/v1/${path}`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  };
  const [companies, settings] = await Promise.all([get('companies?select=id,name&order=id'), get('settings?select=company_id,app_name,company_name,logo_data')]);
  const byCompany = new Map(settings.map((s) => [s.company_id, s]));
  // The same name the app shows inside: the company's app name, else its company name.
  return companies.map((c) => {
    const s = byCompany.get(c.id) || {};
    return { key: companyKey(c.id), name: (s.app_name || s.company_name || c.name || 'HRMS').trim(), logo: s.logo_data || '' };
  });
}

/** One fingerprint for the product and every company's name and logo. */
export const allBrandsHash = (product, companies) =>
  createHash('sha256').update(JSON.stringify([brandHash(product), (companies || []).map((c) => [c.key, brandHash(c)])])).digest('hex').slice(0, 12);
