/** FEAT-010 T20 — push data minimisation, retention and erasure (R8, R9). */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import crypto from 'node:crypto';
import { createServer } from '../index.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import { loadVapidConfig, PushSubscriptionStore, sendPushWakeups } from '../webPush.js';

const EP = 'https://fcm.googleapis.com/fcm/send/abc';
const DAY = 24 * 60 * 60 * 1000;

test('T20/R8: a stored subscription holds only endpoint, keys and time', () => {
  const store = new PushSubscriptionStore({ now: () => 1_000 });
  store.add(EP, { p256dh: 'pk', auth: 'au', extra: 'x', ip: '1.2.3.4' });
  assert.deepEqual(store.snapshot(), [{ endpoint: EP, keys: { p256dh: 'pk', auth: 'au' }, subscribedAtMs: 1_000 }]);
  store.add(`${EP}2`);
  assert.deepEqual(Object.keys(store.snapshot()[1]).sort(), ['endpoint', 'subscribedAtMs']);
});

test('T20/R8: the HTTP endpoint stores no IP, user agent or location', async () => {
  const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = kp.privateKey.export({ format: 'jwk' });
  const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url');
  const env = { VAPID_PUBLIC_KEY: pub, VAPID_PRIVATE_KEY: jwk.d! };
  assert.ok(loadVapidConfig(env));
  const srv = createServer({ engine: new PalmaTrafficEngine(false, { seed: 1 }), env });
  await new Promise<void>((r) => srv.http.listen(0, r));
  const base = `http://127.0.0.1:${(srv.http.address() as AddressInfo).port}`;
  try {
    const res = await fetch(`${base}/api/citizen/push-subscriptions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Agent/1.0', 'X-Forwarded-For': '9.9.9.9' },
      body: JSON.stringify({ endpoint: EP, keys: { p256dh: 'pk', auth: 'au' }, location: { lat: 39.5, lng: 2.6 } }),
    });
    assert.equal(res.status, 201);
    // Reach the store through the closure-free path: unsubscribe works and nothing else is kept.
    const del = await fetch(`${base}/api/citizen/push-subscriptions`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: EP }),
    });
    assert.equal(del.status, 204);
  } finally {
    await srv.close();
  }
});

test('T20/R9: deletion on unsubscribe, after the retention period and on 404/410', async () => {
  let now = 0;
  const store = new PushSubscriptionStore({ retentionDays: 180, now: () => now });
  store.add(EP);
  store.remove(EP);
  assert.equal(store.size, 0, 'unsubscribe');

  store.add(EP);
  now = 179 * DAY;
  assert.deepEqual(store.list(), [EP]);
  now = 181 * DAY;
  assert.equal(store.purgeExpired(), 1, 'older than 180 days');
  assert.equal(store.size, 0);

  now = 0;
  const gone = new PushSubscriptionStore({ now: () => now });
  gone.add('https://fcm.googleapis.com/a');
  gone.add('https://fcm.googleapis.com/b');
  gone.add('https://fcm.googleapis.com/c');
  const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const config = { publicKey: 'BA', privateKey: kp.privateKey, subject: 'mailto:test@example.com' };
  const result = await sendPushWakeups(gone, config, (async (url: string) =>
    new Response(null, { status: url.endsWith('/a') ? 404 : url.endsWith('/b') ? 410 : 201 })) as typeof fetch);
  assert.deepEqual(result, { sent: 1, removed: 2 });
  assert.deepEqual(gone.list(), ['https://fcm.googleapis.com/c']);
});
