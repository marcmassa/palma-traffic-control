/** FEAT-009 T10 (R3), T11 (R4): vessel state, 30-minute expiry and report validation. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeAisStream, isValidVesselMmsi, vesselTypeOf } from './decode.js';
import { position, sample, shipStatic, T0 } from './fixtures/messages.js';
import { offsetNm } from './geo.js';
import { MaritimeService } from './service.js';
import { MaritimeStore, VESSEL_TTL_MS } from './store.js';

const MIN = 60_000;

function ingestAll(store: MaritimeStore, msgs: unknown[], nowMs: number): void {
  for (const m of msgs) {
    const d = decodeAisStream(m, nowMs);
    if (d.ok) for (const r of d.reports) store.apply(r, nowMs);
  }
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

test('T10/R3: per MMSI the latest position, COG, SOG, heading, type, name, length and destination are kept', () => {
  const store = new MaritimeStore();
  ingestAll(store, [sample('ferryStatic'), sample('ferryPosition')], T0);
  const v = store.vessel('224123450');
  assert.ok(v, 'commercial vessel keyed by its public MMSI');
  assert.equal(v.name, 'CIUTAT DE PALMA');
  assert.equal(v.type, 'ferry');
  assert.equal(v.lengthM, 186);
  assert.equal(v.destination, 'BARCELONA>PALMA');
  assert.equal(v.lat, 39.45);
  assert.equal(v.lng, 2.75);
  assert.equal(v.cogDeg, 315.2);
  assert.equal(v.sogKn, 18.4);
  assert.equal(v.headingDeg, 316);
  assert.equal(v.navStatus, 'underway');
  // A newer report replaces the position (same vessel, one entry).
  const next = offsetNm({ lat: 39.45, lng: 2.75 }, -0.2, 0.2);
  ingestAll(store, [position({ mmsi: 224123450, ...next, sog: 18, cog: 316, heading: 317, atMs: T0 + MIN })], T0 + MIN);
  const v2 = store.vessel('224123450')!;
  assert.equal(store.size, 1);
  assert.equal(v2.lat, next.lat);
  assert.equal(v2.sogKn, 18);
  assert.equal(v2.headingDeg, 317);
  assert.equal(v2.name, 'CIUTAT DE PALMA', 'static data kept across position reports');
});

test('T10/R3: a vessel not heard for 30 minutes is dropped', () => {
  const store = new MaritimeStore();
  ingestAll(store, [sample('ferryStatic'), sample('ferryPosition')], T0);
  assert.equal(store.expire(T0 + VESSEL_TTL_MS), 0, 'kept at exactly 30 min');
  assert.equal(store.size, 1);
  assert.equal(store.expire(T0 + VESSEL_TTL_MS + 1000), 1);
  assert.equal(store.size, 0);
});

test('T11/R4: invalid MMSI, out-of-range positions and AIS not-available values are discarded', () => {
  const base = { lat: 39.5, lng: 2.6, sog: 10, cog: 90, atMs: T0 };
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ['short MMSI', position({ ...base, mmsi: 12345 }), 'invalid-mmsi'],
    ['ten digits', position({ ...base, mmsi: 2241234501 }), 'invalid-mmsi'],
    ['MID 000', position({ ...base, mmsi: 12345678 }), 'invalid-mmsi'],
    ['latitude > 90', position({ ...base, mmsi: 224000001, lat: 95 }), 'out-of-range'],
    ['longitude < -180', position({ ...base, mmsi: 224000001, lng: -190 }), 'out-of-range'],
    ['lat not available (91)', position({ ...base, mmsi: 224000001, lat: 91 }), 'not-available'],
    ['lng not available (181)', position({ ...base, mmsi: 224000001, lng: 181 }), 'not-available'],
    ['SOG not available (102.3)', position({ ...base, mmsi: 224000001, sog: 102.3 }), 'not-available'],
    ['COG not available (360)', position({ ...base, mmsi: 224000001, cog: 360 }), 'not-available'],
  ];
  for (const [name, msg, reason] of cases) {
    const d = decodeAisStream(msg, T0);
    assert.equal(d.ok, false, name);
    if (!d.ok) assert.equal(d.reason, reason, name);
  }
  assert.equal(isValidVesselMmsi('224123450'), true);
  // Heading 511 (no sensor) is not a discard: the report is kept without a heading.
  const ok = decodeAisStream(position({ ...base, mmsi: 224000001, heading: 511 }), T0);
  assert.ok(ok.ok && ok.reports[0].kind === 'position' && ok.reports[0].headingDeg === undefined);

  // The service counts every discarded report.
  const svc = new MaritimeService({ engine: fakeEngine(), now: () => T0 });
  for (const [, msg] of cases) svc.ingest(msg, T0);
  assert.equal(svc.store.discarded, cases.length);
  assert.equal(svc.store.size, 0);
});

test('T11/R4: a jump implying more than 60 knots since the previous report is discarded', () => {
  const store = new MaritimeStore();
  const a = { lat: 39.5, lng: 2.6 };
  ingestAll(store, [position({ mmsi: 224000002, ...a, sog: 12, cog: 0, atMs: T0 })], T0);
  // 2 nm in one minute = 120 kn: discarded, previous position kept.
  const far = offsetNm(a, 0, 2);
  ingestAll(store, [position({ mmsi: 224000002, ...far, sog: 12, cog: 0, atMs: T0 + MIN })], T0 + MIN);
  assert.equal(store.discarded, 1);
  assert.equal(store.vessels()[0].lat, a.lat);
  // 0.9 nm in 3 minutes = 18 kn: accepted.
  const near = offsetNm(a, 0, 0.9);
  ingestAll(store, [position({ mmsi: 224000002, ...near, sog: 18, cog: 0, atMs: T0 + 3 * MIN })], T0 + 3 * MIN);
  assert.equal(store.discarded, 1);
  assert.ok(Math.abs(store.vessels()[0].lat - near.lat) < 1e-9);
  // Just over 60 kn (1.05 nm in 1 min = 63 kn) is discarded too.
  const over = offsetNm(near, 0, 1.05);
  ingestAll(store, [position({ mmsi: 224000002, ...over, sog: 18, cog: 0, atMs: T0 + 4 * MIN })], T0 + 4 * MIN);
  assert.equal(store.discarded, 2);
});

test('R3: AIS ship type codes map to the vessel types', () => {
  assert.equal(vesselTypeOf(60, 186), 'ferry');
  assert.equal(vesselTypeOf(69, 300), 'passenger');
  assert.equal(vesselTypeOf(70, 200), 'cargo');
  assert.equal(vesselTypeOf(80, 200), 'tanker');
  assert.equal(vesselTypeOf(37, 10), 'pleasure');
  assert.equal(vesselTypeOf(36, 10), 'pleasure');
  assert.equal(vesselTypeOf(30, 20), 'other');
  assert.equal(vesselTypeOf(undefined, 20), 'other');
  const store = new MaritimeStore();
  ingestAll(store, [shipStatic({ mmsi: 247000001, type: 61, lengthM: 300, name: 'BIG CRUISE', atMs: T0 }), position({ mmsi: 247000001, lat: 39.4, lng: 2.6, sog: 14, cog: 10, atMs: T0 })], T0);
  assert.equal(store.vessel('247000001')?.type, 'passenger');
});
