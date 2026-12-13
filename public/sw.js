/* NEPTALKS service worker — surfaces incoming calls even when the app
   tab/window is closed or in the background (Web Push). */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch {}
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const visible = clients.some((c) => c.visibilityState === 'visible');
    if (visible) return; // the in-app incoming-call popup handles it
    await self.registration.showNotification(data.title || 'NEPTALKS call', {
      body: data.body || 'Incoming call…',
      tag: data.tag || 'neptalks-call',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      renotify: true,
      requireInteraction: true,
      data: { url: data.url || '/', acceptUrl: data.acceptUrl || data.url || '/' },
      actions: [
        { action: 'accept', title: 'Accept' },
        { action: 'decline', title: 'Decline' },
      ],
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  if (event.action === 'decline') return; // dismiss — the call times out to a missed call
  let url = (event.notification.data && event.notification.data.url) || '/';
  if (event.action === 'accept' && event.notification.data && event.notification.data.acceptUrl) {
    url = event.notification.data.acceptUrl;
  }
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clients) {
      if ('focus' in client) {
        await client.focus();
        if ('navigate' in client) { try { await client.navigate(url); } catch {} }
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});
