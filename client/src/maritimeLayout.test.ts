/**
 * FEAT-009 T12 (R5): the maritime layer per zoom level on both maps (same LOD
 * thresholds and label collision as the road elements); R19 attribution and the
 * R20 citizen arrivals card.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { CitizenArrival, MaritimeState, Vessel } from '../../shared/types';
import { operatorAttributionIds } from './compliance/operatorAttributions';
import { fitView, K_LABELS, K_URBAN, placeLabels, type Rect, toScreen } from './mapLayout';
import {
  googleMaritimeLabels,
  lodForK,
  lodForZoom,
  maritimeLabelCandidates,
  maritimeLayer,
  VESSEL_COLORS,
  ZOOM_DETAIL,
  ZOOM_HARBOUR,
} from './maritimeLayout';

const ZONE = (lat: number, lng: number) => [
  { lat, lng },
  { lat: lat + 0.005, lng },
  { lat: lat + 0.005, lng: lng + 0.005 },
  { lat, lng: lng + 0.005 },
];

function v(id: string, type: Vessel['type'], lat: number, lng: number, extra: Partial<Vessel> = {}): Vessel {
  return { mmsi: id, type, lat, lng, cogDeg: 45, sogKn: 10, lastSeen: 1, ...extra };
}

const STATE: MaritimeState = {
  source: 'ais',
  feedStatus: 'ok',
  ports: [
    {
      id: 'palma',
      name: 'Port de Palma',
      approach: ZONE(39.53, 2.64),
      anchorage: ZONE(39.51, 2.6),
      berths: ZONE(39.555, 2.628),
      approachCapacity: 4,
      anchorageCapacity: 10,
      roadOriginIds: ['pm-porto-pi'],
    },
  ],
  vessels: [
    v('224123450', 'ferry', 39.54, 2.645, { name: 'CIUTAT DE PALMA', headingDeg: 320 }),
    v('247000001', 'cargo', 39.52, 2.66, { name: 'CARGO ONE' }),
    v('anon-0123456789ab', 'pleasure', 39.545, 2.6),
  ],
  atons: [
    { id: '992246001', name: "Dic de l'Oest", lat: 39.5508, lng: 2.629, chartedLat: 39.5508, chartedLng: 2.629, toleranceM: 50, expectedIntervalSec: 180, offPosition: false, lastSeen: 1, registered: true, status: 'ok' },
    { id: '992246002', name: 'Boia', lat: 39.54, lng: 2.64, chartedLat: 39.54, chartedLng: 2.64, toleranceM: 100, expectedIntervalSec: 180, offPosition: false, lastSeen: 1, registered: true, status: 'silent' },
  ],
  alerts: [{ id: 'x', kind: 'beacon-silent', portId: 'palma', subjectIds: ['992246002'], raisedAtIso: '2026-06-17T08:00:00+02:00' }],
  expected: [],
  arrivals: [],
  discarded: 0,
};

test('T12/R5: the LOD thresholds are the road ones on both maps', () => {
  assert.equal(lodForK(K_URBAN - 0.01), 'island');
  assert.equal(lodForK(K_URBAN), 'harbour');
  assert.equal(lodForK(K_LABELS), 'detail');
  assert.equal(lodForZoom(ZOOM_HARBOUR - 1), 'island');
  assert.equal(lodForZoom(ZOOM_HARBOUR), 'harbour');
  assert.equal(lodForZoom(ZOOM_DETAIL), 'detail');
  assert.equal(ZOOM_HARBOUR, 12, 'GoogleMapsView ZOOM_URBAN_NODES');
  assert.equal(ZOOM_DETAIL, 15, 'GoogleMapsView ZOOM_FULL_LABELS');
});

test('T12/R5: symbols per zoom level: ports + commercial vessels on the island, zones, all vessels and beacons in the harbour, labels in detail', () => {
  assert.deepEqual(maritimeLayer(undefined, 'detail').vessels, []);
  const island = maritimeLayer(STATE, 'island');
  assert.equal(island.ports.length, 1);
  assert.equal(island.ports[0].alerts, 1);
  assert.equal(island.zones.length, 0);
  assert.equal(island.atons.length, 0);
  assert.deepEqual(island.vessels.map((x) => x.type).sort(), ['cargo', 'ferry'], 'pleasure craft hidden at island level');
  assert.ok(island.vessels.every((x) => x.small));
  assert.equal(island.showLabels, false);

  const harbour = maritimeLayer(STATE, 'harbour');
  assert.equal(harbour.ports.length, 0);
  assert.deepEqual(harbour.zones.map((z) => z.kind), ['approach', 'anchorage', 'berths']);
  assert.equal(harbour.vessels.length, 3);
  const ferry = harbour.vessels.find((x) => x.type === 'ferry')!;
  assert.equal(ferry.rotationDeg, 320, 'heading-oriented');
  assert.equal(harbour.vessels.find((x) => x.type === 'cargo')!.rotationDeg, 45, 'course when no heading');
  assert.equal(ferry.color, VESSEL_COLORS.ferry, 'colour by type');
  assert.deepEqual(harbour.atons.map((a) => a.status), ['ok', 'silent'], 'beacons by status');
  assert.equal(harbour.showLabels, false);
  const pleasure = harbour.vessels.find((x) => x.type === 'pleasure')!;
  assert.ok(!pleasure.label.includes('anon-') && !pleasure.title.includes('anon-'), 'pseudonyms are never displayed');

  assert.equal(maritimeLayer(STATE, 'detail').showLabels, true);
});

test('T12/R5: the vector map renders the symbols of each zoom level', async () => {
  const React = await import('react');
  (globalThis as Record<string, unknown>).React = React;
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { MaritimeSvgLayer } = await import('./components/MaritimeSvgLayer');
  const count = (html: string, kind: string) => (html.match(new RegExp(`data-maritime="${kind}"`, 'g')) ?? []).length;
  const render = (k: number) => {
    const view = { ...fitView('palma'), k };
    const layer = maritimeLayer(STATE, lodForK(k));
    const { markers, candidates } = maritimeLabelCandidates(layer, (p) => toScreen(view, p));
    const kept = placeLabels(markers, candidates);
    return renderToStaticMarkup(
      React.createElement('svg', null, React.createElement(MaritimeSvgLayer, { layer, toScreen: (p) => toScreen(view, p), keptLabels: kept }))
    );
  };
  const island = render(2);
  assert.equal(count(island, 'port'), 1);
  assert.equal(count(island, 'vessel'), 2);
  assert.equal(count(island, 'zone') + count(island, 'aton'), 0);
  const harbour = render(K_URBAN + 1);
  assert.equal(count(harbour, 'zone'), 3);
  assert.equal(count(harbour, 'vessel'), 3);
  assert.equal(count(harbour, 'aton'), 2);
  assert.ok(!harbour.includes('CIUTAT DE PALMA</text>'), 'no labels below K_LABELS');
  const detail = render(K_LABELS + 20);
  assert.ok(detail.includes('CIUTAT DE PALMA</text>'), 'ferry label at detail level');
  assert.ok(/rotate\(320\)/.test(detail), 'ship symbol rotated by heading');
});

test('T12/R5: maritime labels follow the greedy collision rule after road labels', () => {
  const layer = maritimeLayer(STATE, 'detail');
  const view = { ...fitView('palma'), k: K_LABELS + 20 };
  const { markers, candidates } = maritimeLabelCandidates(layer, (p) => toScreen(view, p));
  assert.equal(markers.length, 5, 'every vessel and beacon reserves its marker');
  assert.equal(candidates[0].id, 'vessel:224123450', 'ferries first');
  // A road label already covering the ferry label wins.
  const ferryRect = candidates[0].rect;
  const road: Rect = { ...ferryRect };
  const kept = placeLabels([...markers, road], candidates);
  assert.ok(!kept.has('vessel:224123450'));
  // Two vessels at the same spot: only one label.
  const crowdedState = { ...STATE, vessels: [STATE.vessels[0], { ...STATE.vessels[1], lat: STATE.vessels[0].lat, lng: STATE.vessels[0].lng }] };
  const labels = googleMaritimeLabels(maritimeLayer(crowdedState, lodForZoom(16)), 16);
  assert.equal([...labels].filter((id) => id.startsWith('vessel:')).length, 1);
  assert.equal(googleMaritimeLabels(maritimeLayer(crowdedState, lodForZoom(13)), 13).size, 0, 'no labels below the detail zoom');
});

test('R19: the operator page shows the AIS attribution while AIS data is on the maps', () => {
  const base = { providers: [], segments: [], googleLiveSegments: 0 };
  assert.ok(operatorAttributionIds({ ...base, maritime: STATE }, false).includes('aisstream'));
  assert.ok(!operatorAttributionIds({ ...base, maritime: { ...STATE, source: 'scheduled', vessels: [] } }, false).includes('aisstream'));
  assert.ok(!operatorAttributionIds(base, false).includes('aisstream'));
});

test('R20: the citizen arrivals card shows time, port and road impact only', async () => {
  const React = await import('react');
  (globalThis as Record<string, unknown>).React = React;
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { ArrivalsCard } = await import('./citizen/ArrivalsCard');
  const arrivals: CitizenArrival[] = [
    { portId: 'palma', portName: 'Port de Palma', vesselKind: 'ferry', etaIso: '2026-06-17T06:30:00+02:00', roads: ['Ma-1 Ponent (Porto Pi)'], impact: 'moderate', expectedVehicles: 320 },
    { portId: 'alcudia', portName: "Port d'Alcúdia", vesselKind: 'cruise', etaIso: '2026-06-17T10:30:00+02:00', roads: ['Ma-13 Nord (Alcúdia)'], impact: 'high', expectedVehicles: 800 },
  ];
  const html = renderToStaticMarkup(React.createElement(ArrivalsCard, { arrivals }));
  assert.ok(html.includes('Ferry a Port de Palma · 06:30'));
  assert.ok(html.includes('impacto moderado en Ma-1 Ponent (Porto Pi)'));
  assert.ok(html.includes('Crucero a Port d&#x27;Alcúdia · 10:30'));
  assert.equal(renderToStaticMarkup(React.createElement(ArrivalsCard, { arrivals: [] })), '');
});
