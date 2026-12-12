// HRMS service worker: keeps the app shell available offline
// and makes the app installable. Data always comes from the network.
// v4: the installed app now uses the product's name and icon (Dec 2026); a new
// name makes every phone drop the old cached copy.
// v5: phone and desktop alerts (Dec 2026), shown by the 'push' handler below.
// v6: alerts show the company's own logo.
const CACHE = 'hrms-v6';
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['./', './index.html'])).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  // Network first for pages; cache first for hashed assets.
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put('./index.html', copy)); return r; }).catch(() => caches.match('./index.html')));
    return;
  }
  // Icons and the manifest change when HR uploads a new logo: always try the network first.
  if (url.pathname.includes('/icons/') || url.pathname.endsWith('.webmanifest')) {
    e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
    return;
  }
  if (url.pathname.includes('/assets/')) {
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request).then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r; })));
  }
});

// Phone and desktop alerts: the HRMS's sender delivers an alert (title and text) and this
// shows it as a notification, even when the app is closed.
// Pictures: the company's own logo (big picture) and a one-colour outline of it (the small
// icon in the phone's top bar), from the company's folder m/<company>/ that every build makes
// for every company. If that folder isn't there yet (a company added in the last few minutes),
// the product's pictures are used instead.
const at = (p) => new URL(p, self.registration.scope).href;
async function alertPictures(company) {
  const fallback = { icon: at('icons/icon-192.png'), badge: at('icons/alert-badge.png') };
  if (!company || !/^[0-9a-f]{16}$/.test(company)) return fallback;
  const own = { icon: at(`m/${company}/alert-icon.png`), badge: at(`m/${company}/alert-badge.png`) };
  try { const r = await fetch(own.icon, { method: 'HEAD' }); return r.ok ? own : fallback; } catch { return fallback; }
}
self.addEventListener('push', (e) => {
  let a = {};
  try { a = e.data ? e.data.json() : {}; } catch { a = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(alertPictures(a.company).then(({ icon, badge }) => self.registration.showNotification(a.title || 'HRMS alert', {
    body: a.body || '', icon, badge, tag: a.tag || undefined,
    data: { url: at(a.url || './') },
  })));
});

// Tapping the alert opens the HRMS (or brings an open copy to the front).
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || self.registration.scope;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
    const open = wins.find((w) => w.url.startsWith(self.registration.scope));
    if (open) return open.focus().then((w) => (w && 'navigate' in w ? w.navigate(url) : w)).catch(() => open.focus());
    return self.clients.openWindow(url);
  }));
});
