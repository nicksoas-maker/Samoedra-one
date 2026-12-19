const CACHE = 'samoedra-one-enterprise-v112';
const SHELL = [
  './',
  './index.html',
  './app.css',
  './app.js',
  './chatgpt-bridge.js',
  './push-client.js',
  './store.js',
  './storage-idb.js',
  './backup-engine.js',
  './master-transfer.js',
  './product-report-transfer.js',
  './kasir-saku-product-names.js'
];
const OPTIONAL_SHELL = [
  './manifest.webmanifest',
  './icon.svg',
  './icon-192.png',
  './icon-512.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then(async (c) => {
      await c.addAll(SHELL);
      await Promise.allSettled(OPTIONAL_SHELL.map((u) => c.add(u)));
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => k.startsWith('samoedra-one-') && k !== CACHE).map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
      }
      return res;
    }).catch(() => caches.match(e.request).then((hit) => hit || caches.match('./index.html')))
  );
});


self.addEventListener('push', event => {
  event.waitUntil((async () => {
    let payload = {};
    try { payload = event.data ? event.data.json() : {}; } catch (_) {
      payload = { title: 'Pengingat SAMOEDRA ONE', body: event.data ? event.data.text() : 'Ada tagihan yang perlu diperhatikan.' };
    }
    await self.registration.showNotification(payload.title || 'Pengingat SAMOEDRA ONE', {
      body: payload.body || 'Ada tagihan supplier yang perlu diperhatikan.',
      icon: './icon-192.png',
      badge: './icon-192.png',
      tag: payload.tag || 'samoedra-invoice-reminder',
      renotify: false,
      data: { url: payload.url || './' }
    });
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || './', self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await clients.matchAll({ type:'window', includeUncontrolled:true });
    for (const client of windows) {
      if (client.url.startsWith(self.location.origin) && 'focus' in client) {
        await client.focus();
        if ('navigate' in client) await client.navigate(target);
        return;
      }
    }
    if (clients.openWindow) await clients.openWindow(target);
  })());
});
