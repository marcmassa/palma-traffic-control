/**
 * FEAT-008 phase 2: poller → fusion → engine, provider status, suggested
 * incidents and weather (T9, T10, T22, T25–T27). Fake providers and stubbed
 * fetch only: no network.
 */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { SimulationState } from '../../shared/types.js';
import { createServer } from '../index.js';
import { createProviderRegistry, type ProviderRegistry } from '../providers/registry.js';
import type { PollResult, Provider, ProviderId } from '../providers/types.js';
import { createRedactor } from '../security/redact.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import { createLiveData } from './liveData.js';

const realFetch = globalThis.fetch;

function fakeProvider(id: ProviderId, result: () => PollResult): Provider {
  return { id, ttlMs: 15 * 60_000, limits: { perMinute: 100, perDay: 1000 }, pollSec: 300, poll: async () => result() };
}

function registryOf(providers: Provider[], secrets: string[] = []): ProviderRegistry {
  return { providers, disabled: [], redact: createRedactor(secrets) };
}

test('T9/T22/R10 fused links use 1/ratio; links with no fresh data fall back to simulation', async () => {
  const engine = new PalmaTrafficEngine(false);
  const [a, b] = engine.getState().segments;
  const now = Date.now();
  const live = createLiveData({
    engine,
    registry: registryOf([
      fakeProvider('here', () => ({
        observations: [{ linkId: a.id, source: 'here', speedRatio: 0.5, observedAt: now, providerConfidence: 0.9 }],
      })),
    ]),
  });
  await live.poller.pollDue();
  let st = engine.getState();
  const sa = st.segments.find((s) => s.id === a.id)!;
  const sb = st.segments.find((s) => s.id === b.id)!;
  assert.equal(sa.liveSource, 'fused');
  assert.deepEqual(sa.liveSources, ['here']);
  assert.equal(sa.googleDelayFactor, 2, '1 / 0.5');
  assert.ok(sa.liveConfidence! > 0);
  assert.equal(sb.liveSource, 'simulation');
  assert.equal(sb.googleDelayFactor, undefined, 'engine keeps its simulated value');

  // Once the observation is past its TTL the link drops back to simulation.
  live.store.clear();
  live.refresh();
  st = engine.getState();
  const after = st.segments.find((s) => s.id === a.id)!;
  assert.equal(after.liveSource, 'simulation');
  assert.equal(after.googleDelayFactor, undefined);
  assert.deepEqual(after.liveSources, []);
});

test('T22/R10 a link marked simulation advances exactly like an engine without live data', () => {
  const plain = new PalmaTrafficEngine(false, () => 0);
  const withLive = new PalmaTrafficEngine(false, () => 0);
  const ids = withLive.getState().segments.map((s) => s.id);
  withLive.applyLiveFactors(ids.map((linkId) => ({ linkId, speedRatio: 1, confidence: 0, disputed: false, sources: [], source: 'simulation' as const })));
  for (let i = 0; i < 60; i++) {
    plain.step(1);
    withLive.step(1);
  }
  const p = plain.getState().segments;
  const w = withLive.getState().segments;
  for (let i = 0; i < p.length; i++) {
    assert.equal(w[i].liveSource, 'simulation');
    assert.equal(w[i].travelTimeSec, p[i].travelTimeSec, p[i].id);
    assert.equal(w[i].currentLoadPct, p[i].currentLoadPct, p[i].id);
  }
});

test('T25/R13 provider status per provider has the documented shape and no keys', async () => {
  const KEY = 'TOMTOM-SECRET-abc123456';
  const HKEY = 'HERE-SECRET-def7890123';
  globalThis.fetch = (async () => new Response('denied', { status: 403 })) as typeof fetch;
  try {
    const registry = createProviderRegistry({ TOMTOM_API_KEY: KEY, HERE_API_KEY: HKEY, DGT_DATEX_ENABLED: '1' });
    const engine = new PalmaTrafficEngine(false);
    const live = createLiveData({ engine, registry });
    await live.poller.pollDue();
    const status = engine.getState().providers!;
    assert.deepEqual(status.map((s) => s.id).sort(), ['dgt', 'google', 'here', 'tomtom', 'weather']);
    for (const s of status) {
      assert.ok(['ok', 'degraded', 'down', 'quota-exhausted', 'disabled'].includes(s.status));
      assert.equal(typeof s.requestsToday, 'number');
      assert.equal(typeof s.dailyLimit, 'number');
    }
    const byId = Object.fromEntries(status.map((s) => [s.id, s]));
    assert.equal(byId.google.status, 'disabled');
    assert.equal(byId.weather.status, 'disabled');
    assert.equal(byId.tomtom.status, 'down', '403 → credenciales rechazadas');
    assert.equal(byId.here.status, 'down');
    assert.ok(byId.here.requestsToday >= 1);
    const everything = JSON.stringify(engine.getState());
    assert.ok(!everything.includes(KEY) && !everything.includes(HKEY), 'no key in state or events');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('T25/R2 bootstrap guard: TomTom needs TOMTOM_ENABLED=1 besides its key', () => {
  const env = { TOMTOM_API_KEY: 'tt-key-000001' };
  assert.equal(createProviderRegistry(env, { requireEnableFlag: ['tomtom'] }).providers.length, 0);
  assert.equal(createProviderRegistry({ ...env, TOMTOM_ENABLED: '1' }, { requireEnableFlag: ['tomtom'] }).providers[0].id, 'tomtom');
});

async function startServer(registry: ProviderRegistry) {
  const engine = new PalmaTrafficEngine(false);
  const srv = createServer({ engine, liveProviders: registry });
  await new Promise<void>((resolve) => srv.http.listen(0, '127.0.0.1', resolve));
  const { port } = srv.http.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  const call = async (method: string, path: string) => {
    const res = await realFetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };
  return { engine, call, close: () => srv.close() };
}

test('T26/R14 a provider incident becomes a suggestion, never an applied incident, until confirmed', async () => {
  const engine0 = new PalmaTrafficEngine(false);
  const linkId = engine0.getState().segments[0].id;
  const incident = {
    source: 'dgt',
    externalId: '27194565',
    linkId,
    type: 'capacity' as const,
    capacityFactor: 0.8,
    description: 'Carriles estrechos por obras',
    observedAt: Date.now(),
  };
  const registry = registryOf([fakeProvider('dgt', () => ({ incidents: [incident, { ...incident, externalId: 'x2', type: 'closure', capacityFactor: 0 }] }))]);
  const srv = await startServer(registry);
  try {
    const live = createLiveData({ engine: srv.engine, registry });
    await live.poller.pollDue();
    let st: SimulationState = srv.engine.getState();
    assert.equal(st.suggestedIncidents?.length, 2);
    assert.equal(st.incidents?.length ?? 0, 0, 'nothing applied automatically');

    const [first, second] = st.suggestedIncidents!;
    const ok = await srv.call('POST', `/api/incident-suggestions/${first.id}/confirm`);
    assert.equal(ok.status, 201);
    st = srv.engine.getState();
    assert.equal(st.incidents?.length, 1);
    assert.equal(st.incidents![0].source, 'dgt');
    assert.equal(st.incidents![0].linkId, linkId);

    const gone = await srv.call('POST', `/api/incident-suggestions/${second.id}/dismiss`);
    assert.equal(gone.status, 200);
    assert.equal((await srv.call('POST', `/api/incident-suggestions/${second.id}/confirm`)).status, 404);
    // Next poll returns the same items: handled ones are not suggested again.
    await live.poller.pollDue();
    assert.equal(srv.engine.getState().suggestedIncidents?.length, 0);
    assert.equal((await srv.call('POST', '/api/incident-suggestions/bad$id/confirm')).status, 400);
    const providers = await srv.call('GET', '/api/providers');
    assert.ok(Array.isArray(providers.json.providers));
  } finally {
    await srv.close();
  }
});

test('T27/R15 precipitation ≥ 1 mm/h applies the rain capacity factor; below it does not', async () => {
  const run = async (mmH: number) => {
    const engine = new PalmaTrafficEngine(false, () => 0);
    const live = createLiveData({
      engine,
      registry: registryOf([fakeProvider('weather', () => ({ weather: { source: 'open-meteo', precipitationMmH: mmH, observedAt: 0 } }))]),
      now: () => 0,
    });
    await live.poller.pollDue();
    for (let i = 0; i < 300; i++) engine.step(1);
    return { engine, exited: engine.getTotals().exited };
  };
  const wet = await run(1.2);
  const dry = await run(0.4);
  assert.equal(wet.engine.getRainCapacityFactor(), 0.85);
  assert.equal(wet.engine.getState().weather?.raining, true);
  assert.equal(wet.engine.getState().weather?.capacityFactor, 0.85);
  assert.equal(dry.engine.getRainCapacityFactor(), 1);
  assert.equal(dry.engine.getState().weather?.raining, false);
  assert.ok(wet.exited < dry.exited, `rain lowers throughput (${wet.exited} < ${dry.exited})`);
  const edge = await run(1);
  assert.equal(edge.engine.getRainCapacityFactor(), 0.85);
});
