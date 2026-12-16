// Phone and desktop alerts (web push).
//
// In plain words: when someone turns alerts on for a device, the browser asks them to allow
// notifications, then gives us a private delivery address for that device. We save that address
// (tied to whoever is signed in), and from then on every alert under the bell is also sent to
// the device, even when the HRMS is closed. Turning alerts off, or signing out, removes the
// device again, so a shared phone never shows the last person's alerts.
//
// Where it works: Chrome, Edge and Firefox on Android, Windows, Mac and Linux, Safari on a Mac,
// and on iPhone or iPad only after the HRMS is added to the Home Screen (Apple's rule).
import { api } from '../data/api.js';

// ---- Inside the Android app: alerts come through Google's Firebase, not web push ----
// The plugin is only in app builds made with a Firebase setup (see .github/workflows/android.yml).
const cap = () => window.Capacitor;
const inApp = () => !!cap()?.isNativePlatform?.();
const appPush = () => (cap()?.isPluginAvailable?.('PushNotifications') ? cap().Plugins.PushNotifications : null);
const TOKEN_KEY = 'hrms-app-push-token';
const savedToken = () => { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } };
const keepToken = (t) => { try { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); } catch { /* fine */ } };
async function appToken(P) {
  // register() answers through events: wait for the token (or an error), up to 20 seconds.
  return new Promise((resolve, reject) => {
    const subs = [];
    const done = (fn, v) => { subs.forEach((h) => h.then?.((x) => x.remove()).catch?.(() => {})); fn(v); };
    subs.push(P.addListener('registration', (t) => done(resolve, t.value)));
    subs.push(P.addListener('registrationError', (e) => done(reject, new Error(e?.error || 'This phone could not register for alerts.'))));
    setTimeout(() => done(reject, new Error('This phone did not answer. Check the internet connection and try again.')), 20000);
    P.register().catch((e) => done(reject, e));
  });
}
async function appState() {
  const P = appPush();
  if (!P) return 'unavailable';
  const { receive } = await P.checkPermissions();
  if (receive === 'denied') return 'blocked';
  return receive === 'granted' && savedToken() ? 'on' : 'off';
}
async function appEnable() {
  const P = appPush();
  if (!P) throw new Error('Alerts are not set up in this version of the app.');
  let { receive } = await P.checkPermissions();
  if (receive !== 'granted') ({ receive } = await P.requestPermissions());
  if (receive !== 'granted') throw new Error('Notifications are not allowed. Allow them for this app in the phone’s Settings → Apps → Notifications.');
  await P.createChannel?.({ id: 'hrms_alerts', name: 'HRMS alerts', description: 'Approvals, requests and reminders', importance: 4, visibility: 1, vibration: true }).catch(() => {});
  const token = await appToken(P);
  await api.saveAppPushToken(token, 'Android app');
  keepToken(token);
}
async function appDisable() {
  const t = savedToken();
  if (t) await api.deletePushSubscription('fcm:' + t).catch(() => {});
  keepToken(null);
  await appPush()?.unregister?.().catch(() => {});
}

const ua = () => navigator.userAgent || '';
export const isIOS = () => /iphone|ipad|ipod/i.test(ua()) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isInstalled = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

// A short name for the device, so a person can tell their phone from their laptop.
const deviceName = () => {
  const u = ua();
  const os = /android/i.test(u) ? 'Android' : isIOS() ? 'iPhone/iPad' : /windows/i.test(u) ? 'Windows' : /mac os/i.test(u) ? 'Mac' : /linux/i.test(u) ? 'Linux' : 'Device';
  const br = /edg\//i.test(u) ? 'Edge' : /firefox/i.test(u) ? 'Firefox' : /chrome|crios/i.test(u) ? 'Chrome' : /safari/i.test(u) ? 'Safari' : 'Browser';
  return `${br} on ${os}`;
};

// The browser wants the public key as raw bytes, not text.
function keyBytes(base64url) {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function registration() {
  // The app registers its service worker on load; wait for it (up to 10 seconds).
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, no) => setTimeout(() => no(new Error('The app is still loading on this device. Try again in a moment.')), 10000)),
  ]);
}

let keyCache;
async function publicKey() {
  if (keyCache === undefined) keyCache = await api.pushPublicKey().catch(() => null);
  return keyCache;
}

// Where this device stands. One of:
//   'unavailable'  the HRMS isn't set up for push (no key), so nothing to show
//   'unsupported'  this browser can't receive alerts
//   'ios-install'  iPhone/iPad: add to Home Screen first
//   'blocked'      the person said no to notifications; only the browser settings can undo it
//   'off'          can be turned on
//   'on'           alerts reach this device
export async function pushState() {
  if (inApp()) return appState();
  if (!(await publicKey())) return 'unavailable';
  if (isIOS() && !isInstalled()) return 'ios-install';
  if (!supported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  if (Notification.permission !== 'granted') return 'off';
  try {
    const sub = await (await registration()).pushManager.getSubscription();
    return sub ? 'on' : 'off';
  } catch { return 'off'; }
}

// Turn alerts on for this device. Must be called from a button press (browsers insist).
export async function enablePush() {
  if (inApp()) return appEnable();
  const key = await publicKey();
  if (!key) throw new Error('Phone and desktop alerts are not set up yet.');
  const answer = await Notification.requestPermission();
  if (answer !== 'granted') throw new Error(answer === 'denied'
    ? 'Notifications are blocked for this site. Allow them in your browser settings, then try again.'
    : 'Notifications were not allowed.');
  const reg = await registration();
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
  await api.savePushSubscription(sub.toJSON(), deviceName());
}

// Turn alerts off for this device.
export async function disablePush() {
  if (inApp()) return appDisable();
  if (!supported()) return;
  const sub = await (await registration()).pushManager.getSubscription().catch(() => null);
  if (!sub) return;
  await api.deletePushSubscription(sub.endpoint).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}

// After someone signs in on a device that already has alerts on, tie the device to them.
export async function refreshPush() {
  try {
    if (inApp()) {
      const P = appPush();
      if (!P || !savedToken() || (await P.checkPermissions()).receive !== 'granted') return;
      const t = await appToken(P); keepToken(t); await api.saveAppPushToken(t, 'Android app'); return;
    }
    if (!supported() || Notification.permission !== 'granted' || !(await publicKey())) return;
    const sub = await (await registration()).pushManager.getSubscription();
    if (sub) await api.savePushSubscription(sub.toJSON(), deviceName());
  } catch { /* nothing to do: the bell still works */ }
}

// Before signing out: stop this device getting the person's alerts. Quick, never blocks sign-out.
export async function forgetPushOnSignOut() {
  try {
    if (inApp()) {
      const t = savedToken();
      if (t) await Promise.race([api.deletePushSubscription('fcm:' + t), new Promise((r) => setTimeout(r, 3000))]).catch(() => {});
      keepToken(null); return;
    }
    if (!supported()) return;
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return;
    await Promise.race([api.deletePushSubscription(sub.endpoint), new Promise((r) => setTimeout(r, 3000))]).catch(() => {});
    await sub.unsubscribe().catch(() => {});
  } catch { /* sign-out goes ahead regardless */ }
}

export const sendTestPush = () => api.sendTestPush();
