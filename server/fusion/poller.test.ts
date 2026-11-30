import assert from 'node:assert/strict';
import test from 'node:test';
import { EAST, jsonResponse, NORTH, stubFetch } from '../providers/fixtures/links.js';
import { HereProvider } from '../providers/here.js';
import { createProviderRegistry, readLimits } from '../providers/registry.js';
import type { Provider, ProviderId } from '../providers/types.js';
import { createRedactor } from '../security/redact.js';
import { fuseAll } from './fusion.js';
import { MAX_BACKOFF_MS, nextBackoffMs, POLL_TIMEOUT_MS, Poller } from './poller.js';

const T0 = Date.parse('2026-11-28T10:00:00Z');

function fake(id: ProviderId, poll: Provider['poll'], limits = { perMinute: 100, perDay: 1000 }, cost = 1): Provider & { calls: number } {
  const p = {
    id,
    ttlMs: 900_000,
    limits,
    pollSec: 30,
    calls: 0,
    requestCost: () => cost,
    poll: (links: Parameters<Provider['poll']>[0], s: AbortSignal) => {
      p.calls++;
      return poll(links, s);
    },
  };
  return p;
}

const okObs = (source: string) => async () => ({
  observations: [{ linkId: 'seg-east', source, speedRatio: 0.6, observedAt: T0 }],
});

test('T23/R11 per-minute and per-day limits stop polling and set quota-exhausted', async () => {
  let now = T0;
  const p = fake('here', okObs('here'), { perMinute: 2, perDay: 3 });
  const poller = new Poller({ providers: [p], links: () => [EAST], redact: createRedactor([]), now: () => now });
  p.pollSec = 0;
  await poller.pollDue();
  now += 1;
  await poller.pollDue();
  now += 1;
  await poller.pollDue(); // third in the same minute → blocked
  assert.equal(p.calls, 2);
  assert.equal(poller.status()[0].status, 'quota-exhausted');
  now += 10_000;
  await poller.pollDue();
  assert.equal(p.calls, 2, 'stays stopped for the rest of the minute');
  now = T0 + 60_000;
  await poller.pollDue();
  assert.equal(p.calls, 3, 'new minute window');
  now += 60_000;
  await poller.pollDue();
  assert.equal(p.calls, 3, 'daily limit reached');
  assert.equal(poller.status()[0].status, 'quota-exhausted');
  assert.equal(poller.status()[0].requestsToday, 3);
  now = T0 + 86_400_000;
  await poller.pollDue();
  assert.equal(p.calls, 4, 'new day');
});

test('T24/R12 timeout, 500 and malformed do not stop other providers; backoff 1→2→4… ≤30 min', async () => {
  let now = T0;
  const hang = fake('google', (_l, signal) => new Promise((_r, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))));
  const { fetch } = stubFetch([['here', () => jsonResponse('oops', 500)]]);
  const http500 = new HereProvider({ limits: { perMinute: 100, perDay: 1000 }, pollSec: 30, ttlMs: 900_000, apiKey: 'k', fetch });
  const malformed = fake('dgt', async () => null as never);
  const ok = fake('tomtom', okObs('tomtom'));
  const poller = new Poller({ providers: [hang, http500, malformed, ok], links: () => [EAST, NORTH], redact: createRedactor([]), now: () => now, timeoutMs: 50 });

  await poller.pollDue(); // timeout shortened to 50 ms here; default is POLL_TIMEOUT_MS = 10 s
  const st = Object.fromEntries(poller.status().map((s) => [s.id, s]));
  assert.equal(st.tomtom.status, 'ok');
  for (const id of ['google', 'here', 'dgt']) assert.equal(st[id].status, 'degraded', id);
  assert.match(st.google.lastError!, /tiempo de espera/);
  assert.match(st.here.lastError!, /HTTP 500/);
  const fused = fuseAll(poller.store, ['seg-east'], T0, () => 900_000);
  assert.deepEqual(fused.get('seg-east')?.sources, ['tomtom']);

  // Backoff: not retried before 1 min, retried after.
  now = T0 + 59_000;
  await poller.pollDue();
  assert.equal(malformed.calls, 1);
  now = T0 + 60_000;
  await poller.pollDue();
  assert.equal(malformed.calls, 2);

  let b = 0;
  const seq = Array.from({ length: 7 }, () => (b = nextBackoffMs(b)) / 60_000);
  assert.deepEqual(seq, [1, 2, 4, 8, 16, 30, 30]);
  assert.equal(POLL_TIMEOUT_MS, 10_000);
  assert.equal(nextBackoffMs(MAX_BACKOFF_MS), MAX_BACKOFF_MS);
});

test('T15/R3 key appears in no status, event or error across a failing and a succeeding poll', async () => {
  const KEY = 'SECRET-HERE-KEY-9f8e7d';
  let fail = true;
  const { fetch } = stubFetch([
    [
      'hereapi',
      () => (fail ? jsonResponse({ error: `bad key ${KEY}` }, 403) : jsonResponse({ results: [] })),
    ],
  ]);
  const leaky = fake('dgt', async () => {
    throw new Error(`GET https://x.test/?apiKey=${KEY} failed`);
  });
  let now = T0;
  const events: string[] = [];
  const poller = new Poller({
    providers: [new HereProvider({ limits: { perMinute: 100, perDay: 1000 }, pollSec: 1, ttlMs: 1, apiKey: KEY, fetch }), leaky],
    links: () => [EAST],
    redact: createRedactor([KEY]),
    now: () => now,
    onEvent: (e) => events.push(JSON.stringify(e)),
  });
  await poller.pollDue();
  const failing = JSON.stringify(poller.status());
  assert.match(failing, /credenciales rechazadas/);
  fail = false;
  now += MAX_BACKOFF_MS;
  await poller.pollDue();
  const ok = JSON.stringify(poller.status());
  for (const text of [failing, ok, ...events]) assert.ok(!text.includes(KEY), text);
  assert.equal(poller.status()[0].status, 'ok');
});

test('FEAT-008: GOOGLE_TRAFFIC_REFRESH_SEC=0 syncs Google once at start, then manual only; unset polls every 300 s', async () => {
  // Interval derivation: an explicit 0 in either variable wins; unset = 300 s.
  assert.equal(readLimits({ GOOGLE_TRAFFIC_REFRESH_SEC: '0' }, 'google').pollSec, 0);
  assert.equal(readLimits({ GOOGLE_TRAFFIC_REFRESH_SEC: '0', GOOGLE_POLL_SEC: '300' }, 'google').pollSec, 0);
  assert.equal(readLimits({ GOOGLE_POLL_SEC: '0' }, 'google').pollSec, 0);
  assert.equal(readLimits({}, 'google').pollSec, 300);

  const runFor = async (env: Record<string, string>) => {
    let now = T0;
    let calls = 0;
    const reg = createProviderRegistry(
      { GOOGLE_MAPS_API_KEY: 'g-key-000001', GOOGLE_MAX_PER_MIN: '1000', GOOGLE_MAX_PER_DAY: '100000', ...env },
      {
        now: () => now,
        googleFetchNetwork: async () => {
          calls++;
          const live = { delayFactor: 1.2, liveDurationSec: 120, staticDurationSec: 100, distanceMeters: 800, path: EAST.path, spans: [] };
          return { live: { [EAST.linkId]: live }, errors: [] };
        },
      }
    );
    const poller = new Poller({ providers: reg.providers, links: () => [EAST], redact: reg.redact, now: () => now });
    for (let minute = 0; minute <= 60; minute++) {
      await poller.pollDue();
      now += 60_000;
    }
    return { calls, pollSec: reg.providers[0].pollSec };
  };
  const once = await runFor({ GOOGLE_TRAFFIC_REFRESH_SEC: '0' });
  assert.equal(once.calls, 1, 'one sync at start, none after');
  assert.equal(once.pollSec, 0, 'reported as manual (0) to the engine');
  const every = await runFor({});
  assert.equal(every.pollSec, 300);
  assert.equal(every.calls, 13, 'every 300 s over one hour');
});
