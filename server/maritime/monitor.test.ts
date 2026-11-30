/** FEAT-009 T13–T19 (R6–R12): arrivals, ETA, approach/anchorage, close quarters, AtoN health. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { LatLng, Vessel } from '../../shared/types.js';
import { decodeAisStream } from './decode.js';
import { atonReport, position, shipStatic, T0 } from './fixtures/messages.js';
import { centroid, distanceM, KN_MS, offsetNm, pointInPolygon } from './geo.js';
import { cpa, etaSeconds, inPortZone, PortMonitor, routeDistanceM } from './monitor.js';
import { PORTS, type PortDefinition } from './ports.js';
import { MaritimeService } from './service.js';
import { MaritimeStore } from './store.js';

const MIN = 60_000;
const PALMA = PORTS.find((p) => p.id === 'palma')!;

function vessel(id: string, at: LatLng, extra: Partial<Vessel> = {}): Vessel {
  return { mmsi: id, type: 'cargo', lat: at.lat, lng: at.lng, cogDeg: 0, sogKn: 0, lastSeen: T0, navStatus: 'underway', aisClass: 'A', ...extra };
}

function fakeEngine() {
  return {
    getSimMs: () => T0,
    setMaritime: () => undefined,
    addSurge: (s: unknown) => s as never,
    removeSurge: () => true,
    getOrigins: () => [],
  };
}

/** Point `distM` metres along a polyline. */
function along(path: LatLng[], distM: number): LatLng {
  let left = distM;
  for (let i = 0; i < path.length - 1; i++) {
    const seg = distanceM(path[i], path[i + 1]);
    if (left <= seg) {
      const f = left / seg;
      return { lat: path[i].lat + (path[i + 1].lat - path[i].lat) * f, lng: path[i].lng + (path[i + 1].lng - path[i].lng) * f };
    }
    left -= seg;
  }
  return path[path.length - 1];
}

test('T13/R6: a ferry in a berth under 1 kn for 3 minutes is recorded as an arrival, once', () => {
  const monitor = new PortMonitor();
  const berth = PALMA.route[PALMA.route.length - 1];
  assert.ok(pointInPolygon(berth, PALMA.berths));
  const ferry = vessel('224123450', berth, { type: 'ferry', name: 'CIUTAT DE PALMA', sogKn: 0.4 });
  const cargo = vessel('247000009', offsetNm(berth, 0.02, 0), { type: 'cargo', sogKn: 0.2 });
  for (const t of [0, 1, 2, 2.9]) {
    const out = monitor.evaluate({ vessels: [ferry, cargo], atons: [], nowMs: T0 + t * MIN });
    assert.equal(out.newArrivals.length, 0, `no arrival at ${t} min`);
  }
  const out = monitor.evaluate({ vessels: [ferry, cargo], atons: [], nowMs: T0 + 3 * MIN });
  assert.equal(out.newArrivals.length, 1);
  assert.equal(out.newArrivals[0].portId, 'palma');
  assert.equal(out.newArrivals[0].vesselKind, 'ferry');
  assert.ok(out.newArrivals[0].atIso.startsWith('2026-06-17T08:03'));
  assert.equal(monitor.evaluate({ vessels: [ferry], atons: [], nowMs: T0 + 5 * MIN }).newArrivals.length, 0, 'recorded once per visit');
  assert.equal(monitor.recordedArrivals().length, 1, 'cargo vessels do not count');

  // Speed back over 1 kn restarts the 3 minutes.
  const m2 = new PortMonitor();
  m2.evaluate({ vessels: [ferry], atons: [], nowMs: T0 });
  m2.evaluate({ vessels: [{ ...ferry, sogKn: 2 }], atons: [], nowMs: T0 + 2 * MIN });
  assert.equal(m2.evaluate({ vessels: [ferry], atons: [], nowMs: T0 + 3 * MIN }).newArrivals.length, 0);
  assert.equal(m2.evaluate({ vessels: [ferry], atons: [], nowMs: T0 + 6 * MIN }).newArrivals.length, 1);
});

test('T14/R7: ETA from distance along the approach route and recent average speed (± 2 min) on a fixture track', () => {
  const svc = new MaritimeService({ engine: fakeEngine(), now: () => T0 });
  const speedKn = 15;
  svc.ingest(shipStatic({ mmsi: 224123450, type: 60, lengthM: 186, name: 'CIUTAT DE PALMA', destination: 'ESBCN>ESPMI', atMs: T0 }), T0);
  // Ten one-minute reports along the route, reported speed jittering ±1 kn around 15 kn.
  let last: LatLng = PALMA.route[0];
  for (let i = 0; i <= 10; i++) {
    const at = T0 + i * MIN;
    last = along(PALMA.route, speedKn * KN_MS * 60 * i);
    svc.ingest(position({ mmsi: 224123450, ...last, sog: speedKn + (i % 2 ? 1 : -1), cog: 325, atMs: at }), at);
  }
  const nowMs = T0 + 10 * MIN;
  const state = svc.evaluate(nowMs);
  const expectedSec = routeDistanceM(last, PALMA) / (speedKn * KN_MS);
  const v = state.vessels.find((x) => x.mmsi === '224123450')!;
  assert.ok(v.etaByPort?.palma, 'ETA published on the vessel');
  const etaMs = Date.parse(v.etaByPort.palma);
  assert.ok(Math.abs((etaMs - (T0 + expectedSec * 1000)) / 1000) <= 120, `ETA ${v.etaByPort.palma} vs expected +${Math.round(expectedSec / 60)} min`);
  const direct = etaSeconds(svc.store.vessel('224123450')!, PALMA, svc.store.averageSpeedKn('224123450'))!;
  assert.ok(Math.abs(direct - expectedSec) <= 120);
});

test('R7: without a destination, the course must point within 20° of the port', () => {
  const monitor = new PortMonitor();
  const at = PALMA.route[0];
  const toward = vessel('224000010', at, { type: 'ferry', sogKn: 15, cogDeg: 320 });
  const away = vessel('224000011', offsetNm(at, 0.3, 0), { type: 'ferry', sogKn: 15, cogDeg: 140 });
  const out = monitor.evaluate({ vessels: [toward, away], atons: [], nowMs: T0 });
  assert.ok(out.etas.get('224000010')?.palma, 'heading to Palma');
  assert.equal(out.etas.get('224000011'), undefined, 'heading away: no ETA');
});

function approachVessels(n: number): Vessel[] {
  const c = centroid(PALMA.approach);
  return Array.from({ length: n }, (_, i) => vessel(`24700010${i}`, offsetNm(c, (i - n / 2) * 0.06, -(i - n / 2) * 0.1), { sogKn: 4, cogDeg: 0 }));
}

test('T15/R8: approach over capacity for 10 minutes raises an alert; for 9 minutes it does not', () => {
  const vs = approachVessels(PALMA.approachCapacity + 1);
  for (const v of vs) assert.ok(pointInPolygon(v, PALMA.approach), 'fixture inside the approach channel');
  const monitor = new PortMonitor();
  for (let t = 0; t <= 9; t++) {
    const alerts = monitor.evaluate({ vessels: vs, atons: [], nowMs: T0 + t * MIN }).alerts;
    assert.ok(!alerts.some((a) => a.kind === 'approach-congestion'), `no alert at ${t} min`);
  }
  const alerts = monitor.evaluate({ vessels: vs, atons: [], nowMs: T0 + 10 * MIN }).alerts;
  const a = alerts.find((x) => x.kind === 'approach-congestion');
  assert.ok(a);
  assert.equal(a.portId, 'palma');
  // At capacity it clears and the persistence restarts.
  assert.ok(!monitor.evaluate({ vessels: vs.slice(1), atons: [], nowMs: T0 + 11 * MIN }).alerts.some((x) => x.kind === 'approach-congestion'));
});

function anchoredIn(port: PortDefinition, n: number): Vessel[] {
  const c = centroid(port.anchorage);
  return Array.from({ length: n }, (_, i) =>
    vessel(`2470020${String(i).padStart(2, '0')}`, offsetNm(c, ((i % 10) - 4.5) * 0.08, (Math.floor(i / 10) - 4.5) * 0.08), { navStatus: 'anchored', sogKn: 0 })
  );
}

test('T16/R9: anchorage at 81 % of capacity raises an occupancy alert; at 80 % it does not', () => {
  const big: PortDefinition = { ...PALMA, anchorageCapacity: 100 };
  const at81 = anchoredIn(big, 81);
  for (const v of at81) assert.ok(pointInPolygon(v, big.anchorage));
  const m = new PortMonitor({ ports: [big] });
  assert.ok(m.evaluate({ vessels: at81, atons: [], nowMs: T0 }).alerts.some((a) => a.kind === 'anchorage-occupancy'));
  const m2 = new PortMonitor({ ports: [big] });
  assert.ok(!m2.evaluate({ vessels: at81.slice(1), atons: [], nowMs: T0 }).alerts.some((a) => a.kind === 'anchorage-occupancy'));
  // Bundled Palma capacity (10): 9 anchored → alert.
  const m3 = new PortMonitor();
  assert.ok(m3.evaluate({ vessels: anchoredIn(PALMA, 9), atons: [], nowMs: T0 }).alerts.some((a) => a.kind === 'anchorage-occupancy' && a.portId === 'palma'));
});

test('T17/R10: converging pair with CPA 0.05 nm at TCPA 4 min raises a close-quarters alert; diverging pair does not', () => {
  const c = centroid(PALMA.approach);
  const a = vessel('247000301', offsetNm(c, 0, -0.4), { sogKn: 6, cogDeg: 0, lengthM: 120 });
  const b = vessel('247000302', offsetNm(c, 0.05, 0.4), { sogKn: 6, cogDeg: 180, lengthM: 90, name: 'NORTH STAR' });
  assert.ok(inPortZone(a, PALMA) && inPortZone(b, PALMA));
  const r = cpa(a, b);
  assert.ok(Math.abs(r.cpaNm - 0.05) < 0.005, `cpa ${r.cpaNm}`);
  assert.ok(Math.abs(r.tcpaMin - 4) < 0.1, `tcpa ${r.tcpaMin}`);
  const alerts = new PortMonitor().evaluate({ vessels: [a, b], atons: [], nowMs: T0 }).alerts;
  const cq = alerts.find((x) => x.kind === 'close-quarters');
  assert.ok(cq, 'alert raised');
  assert.deepEqual(cq.subjectIds, ['247000301', '247000302'], 'names both vessels');
  assert.ok(cq.message?.includes('NORTH STAR'));

  const da = { ...a, cogDeg: 180 };
  const db = { ...b, cogDeg: 0 };
  assert.ok(cpa(da, db).tcpaMin < 0);
  assert.ok(!new PortMonitor().evaluate({ vessels: [da, db], atons: [], nowMs: T0 }).alerts.some((x) => x.kind === 'close-quarters'));
});

function storeWithAton(lat: number, lng: number, offPosition = false): MaritimeStore {
  const store = new MaritimeStore();
  const d = decodeAisStream(atonReport({ id: 992246001, lat, lng, offPosition, atMs: T0 }), T0);
  assert.ok(d.ok);
  for (const r of d.reports) store.apply(r, T0);
  return store;
}

test('T18/R11: a registered AtoN silent for three reporting intervals raises a beacon-silent alert', () => {
  const reg = PALMA.atons[0];
  const store = storeWithAton(reg.chartedLat, reg.chartedLng);
  const monitor = new PortMonitor();
  const at = (ms: number) => monitor.evaluate({ vessels: [], atons: store.atons(), nowMs: ms, feedLiveSinceMs: T0 }).alerts;
  const limit = 3 * reg.expectedIntervalSec * 1000;
  assert.ok(!at(T0 + limit).some((a) => a.kind === 'beacon-silent' && a.subjectIds[0] === reg.id), 'not at exactly 3 intervals');
  const alerts = at(T0 + limit + 1000);
  assert.ok(alerts.some((a) => a.kind === 'beacon-silent' && a.subjectIds[0] === reg.id));
  // Not judged while no AIS feed is delivering (scheduled fallback).
  assert.ok(!new PortMonitor().evaluate({ vessels: [], atons: store.atons(), nowMs: T0 + 10 * limit }).alerts.some((a) => a.kind === 'beacon-silent'));
});

test('T19/R12: off-position flag, or a position beyond tolerance, raises a beacon-off-position alert', () => {
  const reg = PALMA.atons[0];
  const offAlert = (store: MaritimeStore) =>
    new PortMonitor().evaluate({ vessels: [], atons: store.atons(), nowMs: T0, feedLiveSinceMs: T0 }).alerts.some(
      (a) => a.kind === 'beacon-off-position' && a.subjectIds[0] === reg.id
    );
  assert.ok(offAlert(storeWithAton(reg.chartedLat, reg.chartedLng, true)), 'off-position flag');
  const moved = offsetNm({ lat: reg.chartedLat, lng: reg.chartedLng }, 80 / 1852, 0);
  assert.ok(distanceM(moved, { lat: reg.chartedLat, lng: reg.chartedLng }) > reg.toleranceM);
  assert.ok(offAlert(storeWithAton(moved.lat, moved.lng)), '80 m from the charted position');
  const close = offsetNm({ lat: reg.chartedLat, lng: reg.chartedLng }, 30 / 1852, 0);
  assert.ok(!offAlert(storeWithAton(close.lat, close.lng)), '30 m is within tolerance');
});
