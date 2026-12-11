import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api } from '../data/api.js';

// Shown only if nothing else is known yet (very first visit, offline). The real
// names come from the database: each company's own app name, or the product name
// the HRMS owner sets on the owner screen.
export const DEFAULT_APP_NAME = 'HRMS';
const Ctx = createContext({ name: DEFAULT_APP_NAME, logo: '', company: '', setBrand: () => {}, reload: () => {} });
const CACHE = 'pc-hrms-brand';

/**
 * The name and logo on the loading screen, sign-in page, menu and browser tab.
 *
 *   * A company's staff see their company's own name and logo (Settings → Branding).
 *   * The HRMS owner, and the sign-in page opened without a company link, see the
 *     product name and logo (owner screen → Product name).
 *
 * The last name and logo seen are remembered on this device, so after a refresh the
 * loading animation already shows the right name. Once someone has signed in, the
 * remembered name comes from their own account ("fromAccount") and is not replaced
 * by the sign-in page's name on the next refresh.
 */
export function BrandProvider({ children }) {
  const [brand, setBrandState] = useState(() => {
    try { return JSON.parse(localStorage.getItem(CACHE)) || { name: DEFAULT_APP_NAME, logo: '' }; } catch { return { name: DEFAULT_APP_NAME, logo: '' }; }
  });
  // b: a settings row or a branding answer from the database. fromAccount: it came from the signed-in account.
  const setBrand = useCallback((b, { fromAccount = false } = {}) => {
    const next = {
      name: b.app_name?.trim() || b.name?.trim() || DEFAULT_APP_NAME, logo: b.logo_data ?? b.logo ?? '',
      company: b.is_product ? '' : (b.company_name || b.company || ''), fromAccount,
    };
    setBrandState(next);
    try { localStorage.setItem(CACHE, JSON.stringify(next)); } catch { /* storage full or blocked */ }
  }, []);
  // The sign-in page's name: the company in the link (?c=code) or the one last used on this device, else the product.
  const reload = useCallback(() => api.getBranding().then((b) => b && setBrand(b)).catch(() => {}), [setBrand]);
  useEffect(() => {
    const hasLink = new URLSearchParams(window.location.search).has('c');
    if (hasLink || !brand.fromAccount) reload();
  }, [reload]); // eslint-disable-line react-hooks/exhaustive-deps -- only when the app first opens
  useEffect(() => { document.title = brand.name; }, [brand.name]);
  // Browser-tab and home-screen icons follow the uploaded logo (default icons when there is none).
  useEffect(() => {
    for (const link of document.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"]')) {
      if (!link.dataset.defaultHref) link.dataset.defaultHref = link.getAttribute('href');
      if (brand.logo) { link.setAttribute('href', brand.logo); link.removeAttribute('type'); link.removeAttribute('sizes'); }
      else link.setAttribute('href', link.dataset.defaultHref);
    }
  }, [brand.logo]);
  const value = useMemo(() => ({ ...brand, setBrand, reload }), [brand, setBrand, reload]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useBrand = () => useContext(Ctx);

/** "Perpetual Capital HRMS" → ["Perpetual Capital", "HRMS"]: the last word is set in a lighter weight. */
export function splitName(name) {
  const words = name.trim().split(/\s+/);
  return words.length > 1 ? [words.slice(0, -1).join(' '), words.at(-1)] : [name, ''];
}

/** Resize any image file to a square PNG data URL (max 256 px), so it stays small in the database. */
export function fileToLogo(file) {
  return new Promise((resolve, reject) => {
    if (!/^image\/(png|jpe?g|svg\+xml|webp|gif)$/.test(file.type)) return reject(new Error('Use a PNG, JPG, SVG or WebP image.'));
    if (file.size > 5 * 1024 * 1024) return reject(new Error('That image is over 5 MB. Use a smaller file.'));
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const size = 256, c = document.createElement('canvas');
      c.width = c.height = size;
      const ctx = c.getContext('2d');
      const w = img.naturalWidth || size, h = img.naturalHeight || size;
      const s = Math.min(size / w, size / h);
      ctx.drawImage(img, (size - w * s) / 2, (size - h * s) / 2, w * s, h * s);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/png'));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file could not be read as an image.')); };
    img.src = url;
  });
}
