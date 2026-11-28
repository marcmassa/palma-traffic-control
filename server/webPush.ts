import crypto from 'node:crypto';

/**
 * Minimal Web Push sender (RFC 8030 + VAPID, RFC 8292) with no payload: the push
 * only wakes the service worker, which then fetches the advisory text from
 * /api/citizen. Sending a payload would need RFC 8291 encryption and a dependency.
 *
 * Subscriptions live in memory: they are lost when the process (or the Vercel
 * instance) restarts, and the citizen page re-registers each time it is opened.
 */

export interface VapidConfig {
  publicKey: string;
  privateKey: crypto.KeyObject;
  subject: string;
}

/** Push services browsers actually use; the server never posts anywhere else. */
const PUSH_HOST_SUFFIXES = [
  'fcm.googleapis.com',
  '.push.apple.com',
  'updates.push.services.mozilla.com',
  '.notify.windows.com',
];

const MAX_SUBSCRIPTIONS = 500;
const VAPID_TOKEN_TTL_SEC = 12 * 60 * 60;

/** Reads VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY (base64url, as `web-push generate-vapid-keys` prints them). */
export function loadVapidConfig(env: Record<string, string | undefined>): VapidConfig | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKeyRaw = env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKeyRaw) return null;
  try {
    const point = Buffer.from(publicKey, 'base64url');
    if (point.length !== 65 || point[0] !== 4) return null;
    const privateKey = crypto.createPrivateKey({
      format: 'jwk',
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: point.subarray(1, 33).toString('base64url'),
        y: point.subarray(33, 65).toString('base64url'),
        d: privateKeyRaw,
      },
    });
    return {
      publicKey,
      privateKey,
      subject: env.VAPID_SUBJECT?.trim() || 'mailto:admin@example.com',
    };
  } catch {
    return null;
  }
}

export function isAllowedPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  return PUSH_HOST_SUFFIXES.some((suffix) =>
    suffix.startsWith('.') ? url.hostname.endsWith(suffix) : url.hostname === suffix
  );
}

export function buildVapidAuthorization(
  endpoint: string,
  config: VapidConfig,
  nowMs: number = Date.now()
): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${encode({ typ: 'JWT', alg: 'ES256' })}.${encode({
    aud: new URL(endpoint).origin,
    exp: Math.floor(nowMs / 1000) + VAPID_TOKEN_TTL_SEC,
    sub: config.subject,
  })}`;
  const signature = crypto
    .sign('sha256', Buffer.from(unsigned), { key: config.privateKey, dsaEncoding: 'ieee-p1363' })
    .toString('base64url');
  return `vapid t=${unsigned}.${signature}, k=${config.publicKey}`;
}

export class PushSubscriptionStore {
  private readonly endpoints = new Set<string>();

  public add(endpoint: string): void {
    this.endpoints.delete(endpoint);
    this.endpoints.add(endpoint);
    if (this.endpoints.size > MAX_SUBSCRIPTIONS) {
      const oldest = this.endpoints.values().next().value;
      if (oldest !== undefined) this.endpoints.delete(oldest);
    }
  }

  public remove(endpoint: string): void {
    this.endpoints.delete(endpoint);
  }

  public list(): string[] {
    return [...this.endpoints];
  }

  public get size(): number {
    return this.endpoints.size;
  }
}

/** Wakes every subscriber; drops subscriptions the push service reports as gone. */
export async function sendPushWakeups(
  store: PushSubscriptionStore,
  config: VapidConfig,
  fetchImpl: typeof fetch = fetch
): Promise<{ sent: number; removed: number }> {
  let sent = 0;
  let removed = 0;
  await Promise.all(
    store.list().map(async (endpoint) => {
      try {
        const res = await fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            Authorization: buildVapidAuthorization(endpoint, config),
            TTL: '300',
            Urgency: 'high',
            'Content-Length': '0',
          },
          signal: AbortSignal.timeout(8000),
        });
        if (res.status === 404 || res.status === 410) {
          store.remove(endpoint);
          removed++;
        } else if (res.ok) {
          sent++;
        }
      } catch {
        // Unreachable push service: keep the subscription and retry on the next advisory.
      }
    })
  );
  return { sent, removed };
}
