// HRMS owner screen: the SaaS product's own name and logo.
//
// This is the name the HRMS owner sees in the menu and on the loading screen,
// and what the sign-in page shows when opened without a company's link. Each
// company's staff still see their own company's name and logo, which that
// company's admin sets in Settings → Branding.
//
// Only the HRMS owner can change it; the database refuses anyone else.
import { useEffect, useRef, useState } from 'react';
import { ImageUp, RotateCcw } from 'lucide-react';
import { TextInput, ErrorNote, SkeletonRows } from '../../components/ui.jsx';
import { PreviewLogo } from '../../components/Logo.jsx';
import { fileToLogo, useBrand, DEFAULT_APP_NAME } from '../../components/Brand.jsx';
import { useToast } from '../../components/Toast.jsx';
import { api, friendlyError } from '../../data/api.js';

export default function ProductName() {
  const toast = useToast();
  const brand = useBrand();
  const fileRef = useRef(null);
  const [f, setF] = useState(null); // { name, logo } once loaded
  const [error, setError] = useState(null);
  const [nameErr, setNameErr] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () => { setError(null); api.platformBranding().then((b) => setF({ name: b?.app_name || '', logo: b?.logo_data || '' })).catch(setError); };
  useEffect(load, []);

  const pickLogo = async (e) => {
    const file = e.target.files?.[0]; e.target.value = '';
    if (!file) return;
    try { const logo = await fileToLogo(file); setF((x) => ({ ...x, logo })); } catch (ex) { toast.error('Couldn’t use that image', { detail: ex.message }); }
  };

  const save = async (e) => {
    e.preventDefault();
    const name = f.name.trim();
    if (name.length < 2 || name.length > 60) { setNameErr('Use 2 to 60 characters.'); return; }
    setNameErr(''); setBusy(true);
    try {
      const saved = await api.savePlatformBranding({ name, logo: f.logo });
      // The owner's own menu and loading screen switch to the new name straight away.
      if (!brand.company) brand.setBrand(saved, { fromAccount: true });
      toast.success('Product name saved', { detail: 'Companies keep their own names.' });
    } catch (ex) {
      toast.error('Couldn’t save the product name', { detail: friendlyError(ex) });
    } finally { setBusy(false); }
  };

  if (error) return <ErrorNote error={error} onRetry={load} />;
  if (!f) return <SkeletonRows rows={2} />;
  return (
    <form onSubmit={save} noValidate className="card p-5 sm:p-6 max-w-2xl space-y-4">
      <div>
        <h2 className="section-title">Your product’s name</h2>
        <p className="hint !mt-0.5">You see this in the menu and on the loading screen, and so does anyone opening the sign-in page without a company’s link. Each company’s staff see their own company’s name instead.</p>
      </div>
      <TextInput label="Product name" name="product_name" value={f.name} error={nameErr} onChange={(e) => setF((x) => ({ ...x, name: e.target.value }))}
        hint="The last word is shown in a lighter weight, for example Acme HRMS." />
      <div className="flex flex-wrap gap-2">
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/svg+xml,image/webp" className="hidden" onChange={pickLogo} />
        <button type="button" className="btn-outline" onClick={() => fileRef.current?.click()}><ImageUp className="w-4 h-4" />Upload logo</button>
        {f.logo && <button type="button" className="btn-ghost" onClick={() => setF((x) => ({ ...x, logo: '' }))}><RotateCcw className="w-4 h-4" />Use default</button>}
      </div>
      <div className="rounded-2xl bg-navy px-4 py-3.5" aria-label="Preview">
        <PreviewLogo name={f.name.trim() || DEFAULT_APP_NAME} logo={f.logo} />
      </div>
      <button className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
    </form>
  );
}
