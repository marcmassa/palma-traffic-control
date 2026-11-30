/**
 * FEAT-009 T20 (R13), T21 (R14), T22 (R15) and the bridge side of T32 (R21):
 * predicted arrivals become calendar surges on the port's road origins, ETA shifts
 * re-forecast, scheduled calls take over without AIS, and signals are prepared
 * under 45 minutes.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { ActionPlanner } from '../planner/planner.js';
import { formatMadridIso, parseSimIso } from '../time/simClock.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import type { AisProvider } from './aisProvider.js';
import {
  ArrivalBridge,
  type ArrivalCandidate,
  expectedVehicles,
  SLICE_MIN,
  type SignalPrepRequest,
  triangularWeights,
} from './bridge.js';
import { position, T0 } from './fixtures/messages.js';
import { PORTS } from './ports.js';
import { FALLBACK_AFTER_MS, MaritimeService } from './service.js';

const MIN = 60_000;
const PALMA = PORTS.find((p) => p.id === 'palma')!;

function engineAt(iso: string): PalmaTrafficEngine {
  const engine = new PalmaTrafficEngine(false, { seed: 1 });
  engine.setClock(iso);
  return engine;
}

function ferry(simNowMs: number, etaMin: number, key = 'ais:224123450'): ArrivalCandidate {
  return { key, portId: 'palma', vesselKind: 'ferry', label: 'CIUTAT DE PALMA', etaSimMs: simNowMs + etaMin * MIN, source: 'ais', lengthM: 186 };
}

test('T20/R13: an ETA under 90 min creates a surge on the port road origins with the expected size and shape', () => {
  const engine = engineAt('2026-06-17T07:00:00');
  const now = engine.getSimMs();
  const forecasts: number[] = [];
  const bridge = new ArrivalBridge({ engine, requestForecast: () => forecasts.push(1) });
  const before = engine.getCalendar().length;
  assert.equal(bridge.update([ferry(now, 95)], now)[0].surgeIds, undefined, 'ETA 95 min: no surge yet');
  assert.equal(engine.getCalendar().length, before);

  const expected = bridge.update([ferry(now, 80)], now);
  const surges = engine.getCalendar().filter((s) => s.id.startsWith('mar-palma-'));
  assert.equal(expected[0].surgeIds?.length, surges.length);
  assert.ok(surges.length >= 5, `${surges.length} slices`);
  const docking = now + 80 * MIN;
  surges.forEach((s, i) => {
    assert.deepEqual(s.originIds, PALMA.roadOriginIds, 'on the port road origins');
    assert.equal(parseSimIso(s.startIso), docking + i * SLICE_MIN * MIN, 'consecutive 10-min slices from docking');
    assert.equal(parseSimIso(s.endIso) - parseSimIso(s.startIso), SLICE_MIN * MIN);
  });
  assert.equal(parseSimIso(surges.at(-1)!.endIso) - docking <= 60 * MIN, true, 'within the hour after docking');
  // Shape: triangular (rises to the second slice, then falls).
  const m = surges.map((s) => s.multiplier);
  assert.ok(m[1] > m[0] && m[1] >= m[2] && m[2] > m[3] && m[3] > m[4], m.join(','));
  // Size: extra trips over the hour ≈ expected vehicles of a 186 m ferry.
  const vehicles = expectedVehicles('ferry', 186);
  assert.equal(expected[0].expectedVehicles, vehicles);
  const targets = new Set(PALMA.roadOriginIds);
  const base = engine.getOrigins().filter((o) => targets.has(o.nodeId)).reduce((s, o) => s + o.vehPerHour, 0);
  const extra = m.reduce((s, x) => s + (x - 1) * base * (SLICE_MIN / 60), 0);
  assert.ok(Math.abs(extra - vehicles) / vehicles < 0.05, `extra ${extra.toFixed(0)} vs ${vehicles}`);
  const w = triangularWeights();
  assert.ok(Math.abs(w.reduce((a, b) => a + b, 0) - 1) < 1e-9);
  assert.equal(forecasts.length, 1, 'creating the surge requests a forecast (R14)');
});

test('T21/R14: an ETA shift over 10 minutes moves the surge and requests a new forecast; a smaller one does not', () => {
  const engine = engineAt('2026-06-17T07:00:00');
  const now = engine.getSimMs();
  let forecasts = 0;
  const bridge = new ArrivalBridge({ engine, requestForecast: () => forecasts++ });
  bridge.update([ferry(now, 70)], now);
  assert.equal(forecasts, 1);
  bridge.update([ferry(now, 76)], now);
  assert.equal(forecasts, 1, '6 min shift: no new forecast');
  bridge.update([ferry(now, 82)], now);
  assert.equal(forecasts, 2, '12 min shift: new forecast');
  const first = engine.getCalendar().find((s) => s.id === 'mar-palma-1-1')!;
  assert.equal(parseSimIso(first.startIso), now + 82 * MIN, 'the surge moved with the ETA');
  assert.equal(engine.getCalendar().filter((s) => s.id.startsWith('mar-palma-')).length, 6, 'no duplicate slices');
});

test('T22/R15: with no AIS data for 10 minutes the scheduled calls drive the surges and data is marked scheduled', () => {
  // Wednesday 2026-06-17 05:45 local: the 06:30 Barcelona ferry and 07:00 València ferry are < 90 min away.
  const engine = engineAt('2026-06-17T05:45:00');
  let wall = T0;
  const provider: AisProvider = { id: 'stub', start: () => undefined, stop: () => undefined, status: () => ({ status: 'ok', connected: true }) };
  const svc = new MaritimeService({ engine, provider, now: () => wall });
  svc.start(3_600_000);
  try {
    svc.ingest(position({ mmsi: 247000777, lat: 39.4, lng: 2.6, sog: 10, cog: 0, atMs: wall }), wall);
    wall += FALLBACK_AFTER_MS - MIN;
    assert.equal(svc.evaluate(wall).source, 'ais', '9 min without data: still AIS');
    assert.ok(!engine.getCalendar().some((s) => s.id.startsWith('mar-')), 'no scheduled surges while AIS drives');
    wall += 2 * MIN;
    const state = svc.evaluate(wall);
    assert.equal(state.source, 'scheduled');
    const sched = state.expected.filter((e) => e.source === 'scheduled');
    assert.ok(sched.some((e) => e.etaIso.includes('T06:30') && e.portId === 'palma' && e.surgeIds?.length), JSON.stringify(sched));
    assert.ok(engine.getCalendar().some((s) => s.id.startsWith('mar-palma-')));
    // A scheduled call whose time has passed is recorded as an arrival.
    engine.setClock('2026-06-17T06:31:00');
    const after = svc.evaluate(wall + MIN);
    assert.ok(after.arrivals.some((a) => a.source === 'scheduled' && a.atIso.includes('T06:30')));
  } finally {
    svc.stop();
  }
  // Without any provider the scheduled calls run immediately.
  const engine2 = engineAt('2026-06-17T05:45:00');
  assert.equal(new MaritimeService({ engine: engine2, now: () => T0 }).evaluate(T0).source, 'scheduled');
});

test('T32/R21: under 45 minutes the bridge asks the planner to prepare the port exits', () => {
  const engine = engineAt('2026-06-17T07:00:00');
  const now = engine.getSimMs();
  const preps: SignalPrepRequest[] = [];
  const bridge = new ArrivalBridge({ engine, requestForecast: () => undefined, prepareSignals: (r) => preps.push(r) });
  bridge.update([ferry(now, 60)], now);
  assert.equal(preps.length, 0, 'ETA 60 min: surge only');
  bridge.update([ferry(now, 44)], now);
  assert.equal(preps.length, 1);
  assert.deepEqual(preps[0].nodeIds, PALMA.exitNodeIds);
  assert.equal(preps[0].dockingIso, formatMadridIso(now + 44 * MIN));
  bridge.update([ferry(now, 40)], now);
  assert.equal(preps.length, 1, 'prepared once while the ETA holds');
});

test('T32/R21: the planner evaluates signal-plan candidates for the exits that start before the docking', () => {
  const engine = engineAt('2026-06-17T07:00:00');
  const now = engine.getSimMs();
  // Generous budget: this checks coverage, not speed (the server keeps the 3 s budget).
  const planner = new ActionPlanner({ engine, budgetMs: 60_000 });
  const dockingIso = formatMadridIso(now + 5 * MIN);
  const groups = planner.prepareForArrival({ portId: 'palma', nodeIds: PALMA.exitNodeIds, dockingIso, vesselKind: 'ferry' });
  assert.equal(groups.length, PALMA.exitNodeIds.length);
  for (const g of groups) {
    assert.deepEqual(g.arrival, { portId: 'palma', dockingIso, vesselKind: 'ferry' });
    assert.ok(g.horizonMin >= 5 + 30, 'the evaluation runs past the docking');
    assert.ok(g.candidates.length > 0 && g.candidates.every((c) => c.kind === 'signal-plan'));
    assert.ok(g.candidates.every((c) => parseSimIso(c.startIso) < parseSimIso(dockingIso)), 'plans start before docking');
    assert.equal(g.truncated, false);
    assert.equal(g.results.length, g.candidates.length, 'every candidate evaluated');
  }
  // Listed for the operator, and schedulable at its start (before the docking).
  assert.ok(planner.getGroups().some((g) => g.arrival?.portId === 'palma'));
  const c = groups[0].candidates[0];
  const sp = planner.schedule(c.id, c.startIso, 'test');
  assert.ok(parseSimIso(sp.startIso) < parseSimIso(dockingIso));
});
