import { buildAdvisoryNotification } from '../../../shared/citizen';
import type { CitizenAdvisory } from '../../../shared/types';

const SW_URL = '/ciutada/sw.js';
const SW_SCOPE = '/ciutada/';
const ICON_URL = '/ciutada/icon-192.png';

export type NotificationSupport = 'ready' | 'needs-install' | 'unsupported';

function isAppleMobile(): boolean {
  return (
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

/** iOS/iPadOS only expose notifications to web apps added to the home screen. */
export function notificationSupport(): NotificationSupport {
  if ('Notification' in window && 'serviceWorker' in navigator) return 'ready';
  return isAppleMobile() ? 'needs-install' : 'unsupported';
}

export function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return Promise.resolve(null);
  return navigator.serviceWorker.register(SW_URL, { scope: SW_SCOPE }).catch(() => null);
}

function supportsActions(): boolean {
  const max = (Notification as unknown as { maxActions?: number }).maxActions;
  return typeof max === 'number' && max >= 2;
}

export async function showAdvisoryNotification(
  registration: ServiceWorkerRegistration,
  advisory: CitizenAdvisory
): Promise<void> {
  const notification = buildAdvisoryNotification(advisory);
  const actions =
    supportsActions() && notification.googleMapsUrl && notification.appleMapsUrl
      ? [
          { action: 'google', title: 'Google Maps' },
          { action: 'apple', title: 'Apple Maps' },
        ]
      : [];
  // `actions` is valid for service worker notifications but missing from the DOM typings.
  const options: NotificationOptions & { actions: Array<{ action: string; title: string }> } = {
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
  };
  await registration.showNotification(notification.title, options);
}

function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/**
 * Subscribes to background push when the server has VAPID keys. Runs on every
 * load once permission is granted, because the server only keeps subscriptions in memory.
 * Returns whether background push is active.
 */
export async function enableBackgroundPush(registration: ServiceWorkerRegistration): Promise<boolean> {
  if (!('pushManager' in registration)) return false;
  try {
    const res = await fetch('/api/citizen');
    if (!res.ok) return false;
    const { pushPublicKey } = (await res.json()) as { pushPublicKey: string | null };
    if (!pushPublicKey) return false;

    const subscription =
      (await registration.pushManager.getSubscription()) ??
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: decodeBase64Url(pushPublicKey),
      }));
    const saved = await fetch('/api/citizen/push-subscriptions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: subscription.endpoint }),
    });
    return saved.ok;
  } catch {
    return false;
  }
}

/**
 * FEAT-010 R7: the browser permission prompt only after the privacy notice is
 * acknowledged. `acknowledge` shows the notice and resolves true on "accept".
 */
export async function requestPermissionAfterNotice(
  acknowledge: () => Promise<boolean>,
  request: () => Promise<NotificationPermission> = () => Notification.requestPermission()
): Promise<NotificationPermission | 'dismissed'> {
  const accepted = await acknowledge();
  if (!accepted) return 'dismissed';
  return request();
}

/** FEAT-010 R9: unsubscribes in the browser and asks the server to delete the subscription. */
export async function disableBackgroundPush(registration: ServiceWorkerRegistration | null): Promise<void> {
  try {
    const subscription = await registration?.pushManager?.getSubscription();
    if (!subscription) return;
    await fetch('/api/citizen/push-subscriptions', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: subscription.endpoint }),
    });
    await subscription.unsubscribe();
  } catch {
    // Offline: the server also deletes it after the retention period or on 404/410.
  }
}
