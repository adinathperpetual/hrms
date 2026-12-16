import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.jsx';
import CrashScreen from './components/CrashScreen.jsx';
import { api } from './data/api.js';

// Supabase puts recovery / confirmation tokens in the URL hash, which HashRouter also uses.
// Let Supabase read them first, then hand the router a clean "#/".
const hash = window.location.hash;
const query = new URLSearchParams(window.location.search);
const authError = /error_description=([^&]+)/.exec(hash)?.[1];
let recovery = /type=recovery/.test(hash) ? { step: 'new' } : null;

async function boot() {
  await api.init().catch(() => {});
  // Reset link from the email: ?token_hash=…&type=recovery
  const tokenHash = query.get('token_hash');
  if (tokenHash && query.get('type') === 'recovery') {
    try { await api.verifyTokenHash(tokenHash); recovery = { step: 'new' }; }
    catch { recovery = { step: 'email', error: 'This reset link has expired or was already used. Enter your email to get a new one.' }; }
  }
  if (tokenHash || query.get('type')) window.history.replaceState(null, '', window.location.pathname + '#/');
}

boot().finally(() => {
  if (/access_token=|error_description=|type=(recovery|signup)/.test(window.location.hash)) {
    window.history.replaceState(null, '', window.location.pathname + window.location.search + '#/');
  }
  createRoot(document.getElementById('root')).render(
    <StrictMode><CrashScreen><App initialRecovery={recovery} initialAuthError={authError ? decodeURIComponent(authError.replace(/\+/g, ' ')) : null} /></CrashScreen></StrictMode>,
  );
});

// Inside the Android app (its user agent ends with "PerpetualHRMSApp") the page must come straight
// from the network: a page served by the service worker would not get the app's bridge to the
// phone (alerts, file sharing). So the app removes the service worker and reloads once.
const IN_ANDROID_APP = /PerpetualHRMSApp/.test(navigator.userAgent);
if ('serviceWorker' in navigator && IN_ANDROID_APP) {
  navigator.serviceWorker.getRegistrations().then(async (regs) => {
    if (!regs.length) return;
    await Promise.all(regs.map((r) => r.unregister()));
    try { for (const k of await caches.keys()) await caches.delete(k); } catch { /* fine */ }
    if (!window.Capacitor) window.location.reload();
  }).catch(() => {});
} else if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
}
