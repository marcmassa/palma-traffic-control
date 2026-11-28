import assert from 'node:assert/strict';
import test from 'node:test';
import type { GoogleSegmentLive } from '../googleRoutes.js';
import { parseDatexSituations, DgtProvider } from './dgt.js';
import {
  EAST,
  jsonFixture,
  jsonResponse,
  linkFromTomTomFlow,
  NORTH,
  readFixture,
  shiftNorth,
  stubFetch,
  TEST_LINKS,
  WEST,
} from './fixtures/links.js';
import { GoogleProvider } from './google.js';
import { HereProvider, parseHereFlow } from './here.js';
import { matchPoint, matchPolyline } from './mapMatch.js';
import { createProviderRegistry, PROVIDER_DEFAULTS, readLimits } from './registry.js';
import { parseTomTomFlow, parseTomTomIncidents, TomTomProvider } from './tomtom.js';
import { type LinkGeometry, PROVIDER_IDS, ProviderError } from './types.js';
import { parseAemetObservations, parseOpenMeteo, rainCapacityFactor, WeatherProvider } from './weather.js';

const NOW = Date.parse('2026-11-28T11:45:00Z');
const signal = new AbortController().signal;
const limits = { perMinute: 100, perDay: 1000 };
const base = { limits, pollSec: 300, ttlMs: 900_000, now: () => NOW };

function assertObservationShape(o: { source: string; observedAt: number; speedRatio: number; linkId: string }, source: string) {
  assert.equal(o.source, source);
  assert.ok(Number.isFinite(o.observedAt) && o.observedAt > 0, 'timestamp');
  assert.ok(o.speedRatio >= 0 && o.speedRatio <= 1.5, 'ratio in range');
  assert.ok(o.linkId);
}

// ---------------------------------------------------------------- T13 (R1)

test('T13/R1 Google provider wraps googleRoutes results into observations with source and timestamp', async () => {
  const live: GoogleSegmentLive = {
    delayFactor: 1.25,
    liveDurationSec: 125,
    staticDurationSec: 100,
    distanceMeters: 860,
    path: EAST.path,
    spans: [{ speed: 'SLOW', path: EAST.path }],
  };
  let receivedKey = '';
  const provider = new GoogleProvider({
    ...base,
    apiKey: 'GOOGLE-TEST-KEY-123',
    fetchNetwork: async (key, segments, paths) => {
      receivedKey = key;
      assert.deepEqual(segments.map((s) => s.id), ['seg-east', 'seg-west']);
      assert.ok(paths.get('seg-east'));
      return { live: { 'seg-east': live }, errors: ['seg-west: Respuesta sin polilínea ni duración'] };
    },
  });
  const res = await provider.poll([EAST, WEST], signal);
  assert.equal(receivedKey, 'GOOGLE-TEST-KEY-123');
  assert.equal(res.observations?.length, 1);
  const o = res.observations![0];
  assertObservationShape(o, 'google');
  assert.equal(o.linkId, 'seg-east');
  assert.equal(o.speedRatio, 0.8);
  assert.equal(o.observedAt, NOW);
  assert.equal(res.unmatched, 1);
  assert.equal(provider.latestLive()['seg-east'], live);
  assert.equal(provider.requestCost([EAST, WEST, { linkId: 'x', path: [] }]), 2);
});

test('T13/R12 Google provider maps an all-failed sync to typed errors', async () => {
  const mk = (errors: string[]) =>
    new GoogleProvider({ ...base, apiKey: 'k', fetchNetwork: async () => ({ live: {}, errors }) });
  await assert.rejects(mk(['a: API key not valid. Please pass a valid API key.']).poll([EAST], signal), (e: ProviderError) => e.kind === 'auth');
  await assert.rejects(mk(['a: HTTP 429']).poll([EAST], signal), (e: ProviderError) => e.kind === 'quota');
  await assert.rejects(mk(['a: HTTP 500']).poll([EAST], signal), (e: ProviderError) => e.kind === 'http');
});

test('T13/R1/R4 TomTom flow fixtures (recorded in Palma) parse into observations on the queried link', () => {
  const l1 = linkFromTomTomFlow('tomtom-flow-1.json', 'seg-1');
  const o1 = parseTomTomFlow(jsonFixture('tomtom-flow-1.json'), l1, NOW);
  assert.ok(o1);
  assertObservationShape(o1, 'tomtom');
  assert.equal(o1.speedRatio, 18 / 24);
  assert.ok(o1.providerConfidence! > 0.99);

  const l2 = linkFromTomTomFlow('tomtom-flow-2.json', 'seg-2');
  const o2 = parseTomTomFlow(jsonFixture('tomtom-flow-2.json'), l2, NOW);
  assert.equal(o2?.speedRatio, 1);

  // R4: the segment TomTom returned is not within 30 m of an unrelated link → dropped.
  assert.equal(parseTomTomFlow(jsonFixture('tomtom-flow-1.json'), { linkId: 'far', path: shiftNorth(l1.path, 200) }, NOW), null);
  assert.throws(() => parseTomTomFlow({} as never, l1, NOW), (e: ProviderError) => e.kind === 'malformed');
});

test('T13/R1/R14 TomTom incident fixture parses into link incidents with source and timestamp', () => {
  const data = jsonFixture<{ incidents: Array<{ properties: { iconCategory: number }; geometry: { coordinates: number[][] } }> }>(
    'tomtom-incidents.json'
  );
  const closedIdx = data.incidents.findIndex((i) => i.properties.iconCategory === 8);
  const jamIdx = data.incidents.findIndex((i) => i.properties.iconCategory === 6);
  const along = (idx: number, id: string): LinkGeometry => ({
    linkId: id,
    path: data.incidents[idx].geometry.coordinates.map(([lng, lat]) => ({ lat, lng })),
  });
  const links = [along(closedIdx, 'seg-closed'), along(jamIdx, 'seg-jam'), NORTH];
  const { incidents } = parseTomTomIncidents(data as never, links, NOW);
  const closed = incidents.filter((i) => i.linkId === 'seg-closed' && i.type === 'closure');
  assert.ok(closed.length >= 1);
  assert.equal(closed[0].source, 'tomtom');
  assert.equal(closed[0].capacityFactor, 0);
  assert.match(closed[0].description, /Cerrado/);
  assert.equal(closed[0].observedAt, NOW);
  // Jams (iconCategory 6) are flow, not incidents.
  assert.ok(!incidents.some((i) => i.description.startsWith('Tráfico')));
  assert.throws(() => parseTomTomIncidents({} as never, links, NOW), (e: ProviderError) => e.kind === 'malformed');
});

test('T13/R1 TomTom provider polls flow per link plus one incidents request', async () => {
  const l1 = linkFromTomTomFlow('tomtom-flow-1.json', 'seg-1');
  const { fetch, calls } = stubFetch([
    ['flowSegmentData', () => jsonResponse(readFixture('tomtom-flow-1.json'))],
    ['incidentDetails', () => jsonResponse(readFixture('tomtom-incidents.json'))],
  ]);
  const p = new TomTomProvider({ ...base, apiKey: 'TT-KEY-XYZ', fetch });
  const res = await p.poll([l1], signal);
  assert.equal(calls.length, 2);
  assert.equal(p.requestCost([l1]), 2);
  assert.equal(res.observations?.[0].linkId, 'seg-1');
  assert.ok(Array.isArray(res.incidents));
});

test('T13/R1/R4 HERE flow fixture parses with heading-aware matching', () => {
  const { observations, unmatched } = parseHereFlow(jsonFixture('here-flow.json'), TEST_LINKS, NOW);
  const byLink = new Map(observations.map((o) => [o.linkId, o]));
  for (const o of observations) assertObservationShape(o, 'here');
  // Eastbound shape → eastbound link; westbound shape 15 m away → westbound link.
  assert.ok(Math.abs(byLink.get('seg-east')!.speedRatio - 8.3 / 13.9) < 1e-9);
  assert.ok(Math.abs(byLink.get('seg-west')!.speedRatio - 12.5 / 13.9) < 1e-9);
  assert.equal(byLink.get('seg-north')!.speedRatio, 0, 'closed traversability');
  assert.equal(byLink.get('seg-east')!.observedAt, Date.parse('2026-11-28T11:40:12Z'));
  assert.equal(byLink.get('seg-east')!.providerConfidence, 0.92);
  assert.equal(unmatched, 1, 'far-away road dropped');
});

test('T13 HERE provider sends one bbox request', async () => {
  const { fetch, calls } = stubFetch([['data.traffic.hereapi.com', () => jsonResponse(readFixture('here-flow.json'))]]);
  const res = await new HereProvider({ ...base, apiKey: 'HERE-KEY-1', fetch }).poll(TEST_LINKS, signal);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /in=bbox:/);
  assert.equal(res.observations?.length, 3);
});

test('T13/R14 DGT DATEX II fixture (real v3.7 extract) yields Mallorca incidents only, direction-aware', () => {
  const xml = readFixture('dgt-datex-v37.xml');
  const ma11North: LinkGeometry = {
    linkId: 'seg-ma11-n',
    path: [
      { lat: 39.6, lng: 2.6555562 },
      { lat: 39.615, lng: 2.6555562 },
    ],
  };
  const ma15: LinkGeometry = {
    linkId: 'seg-ma15',
    path: [
      { lat: 39.604004, lng: 3.2923753 },
      { lat: 39.6092, lng: 3.2984407 },
    ],
  };
  const { incidents } = parseDatexSituations(xml, [ma11North, ma15, EAST], NOW);
  const ma11 = incidents.filter((i) => i.linkId === 'seg-ma11-n');
  // Two records at the same point: northBound matches, southWestBound does not.
  assert.equal(ma11.length, 1);
  assert.equal(ma11[0].externalId, '27194565');
  assert.equal(ma11[0].type, 'capacity');
  assert.equal(ma11[0].capacityFactor, 0.8);
  assert.match(ma11[0].description, /Carriles estrechos por obras en Ma-11 km 4.45/);
  assert.equal(ma11[0].until, Date.parse('2027-06-04T12:00:00.000+02:00'));
  assert.equal(ma11[0].source, 'dgt');
  const closures = incidents.filter((i) => i.linkId === 'seg-ma15');
  assert.ok(closures.length >= 1);
  assert.ok(closures.every((c) => c.type === 'closure' && c.capacityFactor === 0));
  // Ibiza and Valencia records never become incidents.
  assert.ok(incidents.every((i) => i.linkId !== 'seg-east'));
  assert.throws(() => parseDatexSituations('<html/>', [], NOW), (e: ProviderError) => e.kind === 'malformed');
});

test('T13 DGT provider fetches the keyless feed', async () => {
  const { fetch, calls } = stubFetch([['nap.dgt.es', () => new Response(readFixture('dgt-datex-v37.xml'))]]);
  const res = await new DgtProvider({ ...base, fetch }).poll([EAST], signal);
  assert.equal(calls.length, 1);
  assert.deepEqual(res.incidents, []);
});

test('T13/R15 Open-Meteo and AEMET fixtures parse into weather readings', async () => {
  const dry = parseOpenMeteo(jsonFixture('open-meteo.json'), NOW);
  assert.equal(dry.source, 'open-meteo');
  assert.equal(dry.precipitationMmH, 0);
  assert.equal(dry.observedAt, Date.parse('2026-11-28T11:30:00Z'));
  const wet = parseOpenMeteo(jsonFixture('open-meteo-rain.json'), NOW);
  assert.ok(Math.abs(wet.precipitationMmH - 1.2) < 1e-9, '0.3 mm in 15 min = 1.2 mm/h');
  assert.equal(rainCapacityFactor(wet), 0.85);
  assert.equal(rainCapacityFactor(dry), 1);
  assert.equal(rainCapacityFactor({ ...wet, precipitationMmH: 0.99 }), 1);
  assert.equal(rainCapacityFactor({ ...wet, precipitationMmH: 1 }), 0.85);
  assert.equal(rainCapacityFactor(undefined), 1);

  const aemet = parseAemetObservations(jsonFixture('aemet-data.json'), NOW);
  assert.equal(aemet.source, 'aemet');
  assert.equal(aemet.precipitationMmH, 2.4);
  assert.equal(aemet.observedAt, Date.parse('2026-11-28T11:00:00Z'));
  assert.throws(() => parseOpenMeteo({}, NOW), (e: ProviderError) => e.kind === 'malformed');

  const { fetch, calls } = stubFetch([
    ['/opendata/api/', () => jsonResponse(readFixture('aemet-meta.json'))],
    ['/opendata/sh/', () => jsonResponse(readFixture('aemet-data.json'))],
  ]);
  const p = new WeatherProvider({ ...base, kind: 'aemet', aemetApiKey: 'AEMET-KEY-1', fetch });
  const res = await p.poll([], signal);
  assert.equal(calls.length, 2);
  assert.equal(p.requestCost(), 2);
  assert.equal(res.weather?.precipitationMmH, 2.4);
});

// ---------------------------------------------------------------- T16 (R4)

test('T16/R4 observation 25 m from a link matches; 40 m is dropped', () => {
  const at = (m: number) => ({ lat: 39.57 + m / 111_320, lng: 2.655 });
  assert.equal(matchPoint(at(25), [EAST]), 'seg-east');
  assert.equal(matchPoint(at(40), [EAST]), null);
  assert.equal(matchPolyline(shiftNorth(EAST.path, 25), [EAST]), 'seg-east');
  assert.equal(matchPolyline(shiftNorth(EAST.path, 40), [EAST]), null);
});

test('T16/R4 heading keeps dual carriageways apart', () => {
  const p = { lat: 39.57 - 8 / 111_320, lng: 2.655 }; // between both carriageways
  assert.equal(matchPoint(p, [EAST, WEST], { headingDeg: 90 }), 'seg-east');
  assert.equal(matchPoint(p, [EAST, WEST], { headingDeg: 270 }), 'seg-west');
  assert.equal(matchPolyline([...EAST.path].reverse(), [EAST, WEST], { useLineHeading: true }), 'seg-west');
});

// ---------------------------------------------------------------- T14 (R2) + registry (R11)

test('T14/R2 unconfigured providers are never instantiated or called', async () => {
  const original = globalThis.fetch;
  let count = 0;
  globalThis.fetch = (async () => {
    count++;
    return new Response('{}');
  }) as typeof fetch;
  try {
    const reg = createProviderRegistry({});
    assert.equal(reg.providers.length, 0);
    assert.deepEqual(reg.disabled, [...PROVIDER_IDS]);
    const { Poller } = await import('../fusion/poller.js');
    const poller = new Poller({ providers: reg.providers, disabled: reg.disabled, links: () => TEST_LINKS, redact: reg.redact });
    await poller.pollDue();
    assert.equal(count, 0);
    assert.ok(poller.status().every((s) => s.status === 'disabled'));
    // A keyless source needs its flag; AEMET needs its key.
    assert.equal(createProviderRegistry({ DGT_DATEX_ENABLED: '0', WEATHER_PROVIDER: 'aemet' }).providers.length, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test('T14/R2 configured providers are enabled from env', () => {
  const reg = createProviderRegistry({
    GOOGLE_MAPS_API_KEY: 'g-key-000001',
    TOMTOM_API_KEY: 't-key-000001',
    HERE_API_KEY: 'h-key-000001',
    DGT_DATEX_ENABLED: '1',
    WEATHER_PROVIDER: 'open-meteo',
  });
  assert.deepEqual(reg.providers.map((p) => p.id), ['google', 'tomtom', 'here', 'dgt', 'weather']);
  assert.deepEqual(reg.disabled, []);
});

test('R11 limits and poll interval are read per provider from env with defaults', () => {
  assert.deepEqual(readLimits({ TOMTOM_MAX_PER_MIN: '5', TOMTOM_MAX_PER_DAY: '50', TOMTOM_POLL_SEC: '60' }, 'tomtom'), {
    perMinute: 5,
    perDay: 50,
    pollSec: 60,
  });
  assert.deepEqual(readLimits({ HERE_MAX_PER_DAY: 'nope' }, 'here'), PROVIDER_DEFAULTS.here);
  assert.equal(readLimits({ GOOGLE_TRAFFIC_REFRESH_SEC: '120' }, 'google').pollSec, 120);
  const reg = createProviderRegistry({ HERE_API_KEY: 'h-key-000001', HERE_MAX_PER_MIN: '3' });
  assert.equal(reg.providers[0].limits.perMinute, 3);
});
