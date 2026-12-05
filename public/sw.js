// Minimal service worker: makes VHS Time installable and shows a friendly page when the phone is offline.
// It never caches the app, the API or videos, so updates and streaming always come straight from the server.
const CACHE = 'vhs-offline-v1';

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(['/offline.html', '/icons/icon-192.png']))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return; // everything else goes to the network untouched
  e.respondWith(fetch(e.request).catch(() => caches.match('/offline.html')));
});

// ── Notifications (see push.js on the server) ──
// The server sends { title, body, url, tag }, encrypted so only this browser can read it.
self.addEventListener('push', (e) => {
  let d = {};
  try {
    d = e.data ? e.data.json() : {};
  } catch {
    d = { body: e.data ? e.data.text() : '' };
  }
  e.waitUntil(
    self.registration.showNotification(d.title || 'VHS Time', {
      body: d.body || '',
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-96.png', // Android's status bar uses only the outline, so this one is white on clear
      tag: d.tag || undefined, // a newer message with the same tag replaces the older one
      data: { url: d.url || '/' },
    }),
  );
});

// Tapping a notification opens the club (or brings an open tab forward) on the right page.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/', self.location.origin).href;
  e.waitUntil(
    (async () => {
      const tabs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const t of tabs) {
        if (new URL(t.url).origin !== self.location.origin) continue;
        try {
          await t.focus();
        } catch {
          /* some browsers don't allow focusing */
        }
        try {
          return await t.navigate(url);
        } catch {
          return t.postMessage({ type: 'open', url });
        }
      }
      return self.clients.openWindow(url);
    })(),
  );
});

// The browser replaced this device's notification address: tell the server the new one.
self.addEventListener('pushsubscriptionchange', (e) => {
  e.waitUntil(
    (async () => {
      try {
        const { publicKey } = await (await fetch('/api/push', { credentials: 'same-origin' })).json();
        const sub = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: publicKey,
        });
        await fetch('/api/push/subscribe', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ subscription: sub.toJSON() }),
        });
      } catch {
        /* they'll be asked again next time they open My settings */
      }
    })(),
  );
});
