// Service worker of the citizen view (/ciutada/). It only handles notifications:
// nothing is cached, so the page always loads the live build and live data.

const VIEW_URL = '/ciutada/';
const ICON_URL = '/ciutada/icon-192.png';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

function supportsActions() {
  return 'maxActions' in Notification && Notification.maxActions >= 2;
}

function showAdvisory(notification) {
  const actions = [];
  if (supportsActions() && notification.googleMapsUrl && notification.appleMapsUrl) {
    actions.push({ action: 'google', title: 'Google Maps' }, { action: 'apple', title: 'Apple Maps' });
  }
  return self.registration.showNotification(notification.title, {
    body: notification.body,
    tag: notification.tag,
    icon: ICON_URL,
    lang: 'es',
    actions,
    data: {
      url: notification.url,
      googleMapsUrl: notification.googleMapsUrl,
      appleMapsUrl: notification.appleMapsUrl,
    },
  });
}

// Background push carries no payload: the advisory text is fetched from the API.
self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      // Always show something: browsers penalise silent pushes. An open page shows the
      // same advisory under the same tag, so it is replaced rather than duplicated.
      let latest = null;
      try {
        const res = await fetch('/api/citizen', { cache: 'no-store' });
        if (res.ok) latest = (await res.json()).notifications?.[0] ?? null;
      } catch {
        // Offline or API down: fall back to the generic notice below.
      }
      await showAdvisory(
        latest ?? {
          title: 'Cambios en el tráfico de Palma',
          body: 'Abre Proxffic para ver los avisos activos.',
          tag: 'proxffic-trafico',
          url: VIEW_URL,
        }
      );
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  const data = event.notification.data || {};
  event.notification.close();
  event.waitUntil(
    (async () => {
      if (event.action === 'google' && data.googleMapsUrl) {
        await self.clients.openWindow(data.googleMapsUrl);
        return;
      }
      if (event.action === 'apple' && data.appleMapsUrl) {
        await self.clients.openWindow(data.appleMapsUrl);
        return;
      }
      const target = data.url || VIEW_URL;
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows.find((client) => new URL(client.url).pathname.startsWith(VIEW_URL));
      if (open) {
        open.postMessage({ type: 'open-advisory', url: target });
        await open.focus();
      } else {
        await self.clients.openWindow(target);
      }
    })()
  );
});
