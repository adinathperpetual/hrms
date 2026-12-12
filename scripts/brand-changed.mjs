// The 15-minute check (GitHub Actions → "Update app icon"): has the owner changed
// the product name or logo since the app was last published?
// Also notices when a company changes its own name or logo, or a new company is added,
// because each company's staff install the app with their own company's name and logo.
// Compares the fingerprint in the live site's brand.json with the current names and
// logos in Supabase. Prints changed=true or changed=false for the workflow.
// Usage: node scripts/brand-changed.mjs https://symbiux.github.io/hrms/
import { appendFileSync } from 'node:fs';
import { fetchProductBrand, fetchCompanyBrands, allBrandsHash } from './brand-lib.mjs';

const site = (process.argv[2] || '').replace(/\/?$/, '/');
const out = (changed, why) => {
  console.log(`changed=${changed} (${why})`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
};

let live = '', liveHasCompanies = false;
try {
  const r = await fetch(`${site}brand.json?t=${Date.now()}`, { cache: 'no-store' });
  if (r.ok) { const j = await r.json(); live = j.v || ''; liveHasCompanies = !!j.companies; }
} catch { /* site not reachable: treat as changed so it gets rebuilt */ }

let now;
try {
  // Compare like with like: if the last publish couldn't read the companies (no private
  // key), compare only the product, so we don't publish again every 15 minutes.
  const companies = live && !liveHasCompanies ? null : await fetchCompanyBrands();
  now = allBrandsHash(await fetchProductBrand(), companies);
}
catch (e) { out(false, `couldn't read Supabase: ${e.message}`); process.exit(0); }   // try again next time

out(now !== live, `live ${live || 'none'}, now ${now}`);
