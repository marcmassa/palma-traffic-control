/**
 * FEAT-009 T8 (R1), T9 (R2), T23 (R16): AIS provider configuration, bbox subscription,
 * key redaction everywhere, backoff, and a static check that the AIS socket is only
 * ever written by the subscription. Fake sockets only: never the live feed.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import { createServer } from '../index.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import {
  AISSTREAM_URL,
  AisStreamProvider,
  BACKOFF_MAX_MS,
  BACKOFF_MIN_MS,
  createAisProvider,
  MALLORCA_BBOX,
  type SocketLike,
} from './aisProvider.js';
import { sample, T0 } from './fixtures/messages.js';
import { MaritimeService } from './service.js';

const KEY = 'AISKEY-SECRET-123456';

class FakeAisSocket implements SocketLike {
  sent: string[] = [];
  closed = false;
  private readonly handlers = new Map<string, Array<(...args: unknown[]) => void>>();
  constructor(readonly url: string) {}
  on(event: string, fn: (...args: never[]) => void): this {
    const list = this.handlers.get(event) ?? [];
    list.push(fn as (...args: unknown[]) => void);
    this.handlers.set(event, list);
    return this;
  }
  emit(event: string, ...args: unknown[]): void {
    for (const fn of this.handlers.get(event) ?? []) fn(...args);
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.closed = true;
  }
}

function fakeProvider(timers: Array<{ fn: () => void; ms: number }> = []) {
  const sockets: FakeAisSocket[] = [];
  const provider = new AisStreamProvider({
    apiKey: KEY,
    socketFactory: (url) => {
      const s = new FakeAisSocket(url);
      sockets.push(s);
      return s;
    },
    setTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    clearTimer: () => undefined,
  });
  return { provider, sockets, timers };
}

test('T8/R1: without configuration there is no AIS provider and no connection', () => {
  assert.equal(createAisProvider({}), undefined);
  assert.equal(createAisProvider({ AIS_PROVIDER: 'aisstream' }), undefined, 'no key, no provider');
  assert.equal(createAisProvider({ AISSTREAM_API_KEY: KEY, AIS_PROVIDER: 'none' }), undefined);
  assert.ok(createAisProvider({ AISSTREAM_API_KEY: KEY }) instanceof AisStreamProvider);
  // The server without a provider runs the scheduled fallback and opens nothing.
  const quiet = new PalmaTrafficEngine(false, { seed: 1 });
  quiet.setClock('2026-06-17T02:00:00'); // no scheduled call within 90 min
  const srv = createServer({ engine: quiet, env: {} });
  try {
    assert.equal(srv.maritime.hasProvider, false);
    assert.equal(srv.maritime.evaluate(T0).source, 'scheduled');
    assert.equal(srv.maritime.getState().feedStatus, 'disabled');
  } finally {
    void srv.close();
  }
});

test('T8/R1: with configuration the bounding-box subscription is sent on open', () => {
  const { provider, sockets } = fakeProvider();
  const received: unknown[] = [];
  provider.start({ onMessage: (m) => received.push(m) });
  assert.equal(sockets.length, 1);
  assert.equal(sockets[0].url, AISSTREAM_URL);
  assert.equal(sockets[0].sent.length, 0, 'nothing is sent before the socket opens');
  sockets[0].emit('open');
  assert.equal(sockets[0].sent.length, 1);
  const sub = JSON.parse(sockets[0].sent[0]) as { APIKey: string; BoundingBoxes: number[][][]; FilterMessageTypes: string[] };
  assert.equal(sub.APIKey, KEY);
  assert.deepEqual(sub.BoundingBoxes, [MALLORCA_BBOX]);
  // The box covers both ports.
  const [[s, w], [n, e]] = sub.BoundingBoxes[0];
  for (const p of [{ lat: 39.56, lng: 2.63 }, { lat: 39.835, lng: 3.14 }]) {
    assert.ok(p.lat > s && p.lat < n && p.lng > w && p.lng < e);
  }
  assert.ok(sub.FilterMessageTypes.includes('PositionReport'));
  assert.ok(sub.FilterMessageTypes.includes('AidsToNavigationReport'));
  sockets[0].emit('message', Buffer.from(JSON.stringify(sample('ferryPosition'))));
  assert.equal(received.length, 1);
  assert.equal(provider.status().status, 'ok');
  provider.stop();
  assert.equal(sockets[0].closed, true);
});

test('R1: disconnects reconnect with backoff from 1 to 30 minutes', () => {
  const { provider, sockets, timers } = fakeProvider();
  provider.start({ onMessage: () => undefined });
  for (let i = 0; i < 8; i++) {
    sockets.at(-1)!.emit('close');
    timers.at(-1)!.fn();
  }
  assert.deepEqual(
    timers.map((t) => t.ms),
    [1, 2, 4, 8, 16, 30, 30, 30].map((m) => Math.min(BACKOFF_MAX_MS, m * BACKOFF_MIN_MS))
  );
  assert.equal(sockets.length, 9);
  assert.equal(provider.status().status, 'down', 'at the maximum backoff the feed is down');
});

test('T9/R2: the key never appears in responses, WebSocket messages, events, errors or logs', async () => {
  const lines: string[] = [];
  const saved = { log: console.log, warn: console.warn, error: console.error };
  for (const k of ['log', 'warn', 'error'] as const) console[k] = (...a: unknown[]) => void lines.push(a.map(String).join(' '));
  const { provider, sockets } = fakeProvider();
  const engine = new PalmaTrafficEngine(false, { seed: 1 });
  engine.setClock('2026-06-17T02:00:00');
  const srv = createServer({ engine, env: {}, aisProvider: provider, maritime: true });
  try {
    await new Promise<void>((r) => srv.http.listen(0, r));
    const { port } = srv.http.address() as AddressInfo;
    const s = sockets[0];
    s.emit('open');
    s.emit('error', new Error(`connect failed wss://stream.aisstream.io/v0/stream?key=${KEY} (${KEY})`));
    s.emit('message', JSON.stringify({ error: `Api Key ${KEY} Is Not Valid` }));
    s.emit('close');
    srv.maritime.evaluate();
    const state = srv.maritime.getState();
    assert.equal(state.feedStatus, 'down', 'a rejected key puts the feed down');
    assert.ok(state.feedError, 'the error is reported');
    const bodies = [
      JSON.stringify(state),
      JSON.stringify(engine.getState()),
      await (await fetch(`http://127.0.0.1:${port}/api/state`)).text(),
      await (await fetch(`http://127.0.0.1:${port}/api/citizen/state`)).text(),
    ];
    const wsFirst = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      ws.once('message', (d) => {
        resolve(String(d));
        ws.close();
      });
      ws.once('error', reject);
    });
    bodies.push(wsFirst);
    assert.ok(wsFirst.includes('"maritime"'), 'the WebSocket carries the maritime state');
    for (const b of [...bodies, ...lines]) assert.ok(!b.includes(KEY), `key leaked: ${b.slice(0, 200)}`);
    assert.ok(!JSON.stringify(provider.status()).includes(KEY));
  } finally {
    Object.assign(console, saved);
    await srv.close();
  }
});

test('T23/R16: no code path writes to the AIS socket except the subscription message', () => {
  const dir = path.dirname(new URL(import.meta.url).pathname);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
  const writes: string[] = [];
  for (const f of files) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    text.split('\n').forEach((line, i) => {
      if (/\.(send|write)\s*\(/.test(line) && !line.trim().startsWith('*') && !line.trim().startsWith('//')) {
        writes.push(`${f}:${i + 1}: ${line.trim()}`);
      }
    });
    // No outbound HTTP or second channel from the maritime layer.
    assert.ok(!/\bfetch\s*\(|node:http|https\.request|dgram|net\.connect/.test(text), `${f}: no outbound requests`);
  }
  assert.equal(writes.length, 1, writes.join('\n'));
  assert.ok(writes[0].startsWith('aisProvider.ts:') && writes[0].includes('socket.send(subscriptionMessage('), writes[0]);
  // The provider interface exposes no way to send anything else.
  const api = Object.getOwnPropertyNames(AisStreamProvider.prototype).filter((n) => !n.startsWith('constructor'));
  assert.ok(!api.some((n) => /^(send|transmit|publish|write)/i.test(n)), api.join(','));
  // …and the service has no endpoint or method that talks to vessels.
  const serviceApi = Object.getOwnPropertyNames(MaritimeService.prototype);
  assert.ok(!serviceApi.some((n) => /^(send|transmit|notify|message)/i.test(n)), serviceApi.join(','));
});
