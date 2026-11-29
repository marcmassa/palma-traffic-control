import assert from 'node:assert/strict';
import test from 'node:test';
import { clusterNodes } from './mapClustering';
import {
  fitView,
  groupUrbanSignals,
  K_URBAN,
  type LabelCandidate,
  MAX_K,
  MIN_K,
  overlaps,
  placeLabels,
  project,
  type Rect,
  toScreen,
  type View,
  zoomAt,
} from './mapLayout';

// A handful of real Palma signal positions (subset of the bundled network)
const PALMA_SIGNALS = [
  { id: 'pm-arago', lat: 39.5856, lng: 2.6605 },
  { id: 'pm-espanya', lat: 39.5765, lng: 2.6545 },
  { id: 'pm-avingudes', lat: 39.5735, lng: 2.6505 },
  { id: 'pm-auditorium', lat: 39.5659, lng: 2.6365 },
  { id: 'pm-porto-pi', lat: 39.5596, lng: 2.6268 },
  { id: 'pm-gomila', lat: 39.5637, lng: 2.6331 },
];

test('R14: zoomAt keeps the anchor point fixed on screen', () => {
  const view: View = { k: 3, tx: -120, ty: 40 };
  const anchor = { x: 640, y: 210 };
  const pt = { lat: 39.5765, lng: 2.6545 };
  // Pick the world point currently under the anchor and check it stays there
  const before = toScreen(view, pt);
  const next = zoomAt(view, 2.5, before);
  const after = toScreen(next, pt);
  assert.ok(Math.abs(after.x - before.x) < 1e-9);
  assert.ok(Math.abs(after.y - before.y) < 1e-9);
  assert.equal(next.k, 7.5);

  // The invariant also holds for an arbitrary anchor (world point under it unchanged)
  const z = zoomAt(view, 0.5, anchor);
  const worldX = (anchor.x - view.tx) / view.k;
  assert.ok(Math.abs((anchor.x - z.tx) / z.k - worldX) < 1e-9);
});

test('R14: zoomAt clamps k to [0.8, 90] and still keeps the anchor fixed', () => {
  const anchor = { x: 500, y: 340 };
  const island = fitView('mallorca');
  const out = zoomAt(island, 1e-6, anchor);
  assert.equal(out.k, MIN_K);
  assert.equal(MIN_K, 0.8);
  const deep = zoomAt(island, 1e6, anchor);
  assert.equal(deep.k, MAX_K);
  assert.equal(MAX_K, 90);
  const worldX = (anchor.x - island.tx) / island.k;
  assert.ok(Math.abs((anchor.x - deep.tx) / deep.k - worldX) < 1e-6);
  // Island to street level is reachable continuously: Palma fit lies inside the range
  const palma = fitView('palma');
  assert.ok(palma.k > island.k && palma.k < MAX_K);
});

test('R14: one projection for island and street (monotonic, east is right, north is up)', () => {
  const a = project({ lat: 39.57, lng: 2.65 });
  const east = project({ lat: 39.57, lng: 2.66 });
  const north = project({ lat: 39.58, lng: 2.65 });
  assert.ok(east.x > a.x && Math.abs(east.y - a.y) < 1e-9);
  assert.ok(north.y < a.y && Math.abs(north.x - a.x) < 1e-9);
});

test('R15: placeLabels never returns two overlapping labels or a label over a marker', () => {
  const markers: Rect[] = [{ x: 100, y: 100, w: 20, h: 20 }];
  const candidates: LabelCandidate[] = [];
  // Dense pseudo-random grid of labels that heavily overlap each other
  let seed = 7;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let i = 0; i < 200; i++) {
    candidates.push({ id: `l${i}`, rect: { x: rnd() * 300, y: rnd() * 300, w: 60, h: 16 } });
  }
  const kept = placeLabels(markers, candidates);
  assert.ok(kept.size > 0 && kept.size < candidates.length);
  const rects = candidates.filter((c) => kept.has(c.id)).map((c) => c.rect);
  for (let i = 0; i < rects.length; i++) {
    assert.ok(!overlaps(rects[i], markers[0]), 'label over a marker');
    for (let j = i + 1; j < rects.length; j++) {
      assert.ok(!overlaps(rects[i], rects[j]), 'two labels overlap');
    }
  }
});

test('R15: placeLabels honours priority order and always keeps the forced (selected) label', () => {
  const marker: Rect = { x: 0, y: 0, w: 50, h: 50 };
  const kept = placeLabels(
    [marker],
    [
      { id: 'high', rect: { x: 60, y: 0, w: 40, h: 10 } },
      { id: 'low', rect: { x: 70, y: 5, w: 40, h: 10 } },
      { id: 'onMarker', rect: { x: 10, y: 10, w: 10, h: 10 } },
      { id: 'selected', rect: { x: 10, y: 10, w: 10, h: 10 }, force: true },
    ]
  );
  assert.ok(kept.has('high'));
  assert.ok(!kept.has('low'), 'lower priority loses the overlap');
  assert.ok(!kept.has('onMarker'));
  assert.ok(kept.has('selected'), 'selected is drawn even over a marker');
  // A forced label also reserves its space for the labels after it
  const after = placeLabels(
    [],
    [
      { id: 'sel', rect: { x: 0, y: 0, w: 10, h: 10 }, force: true },
      { id: 'other', rect: { x: 5, y: 5, w: 10, h: 10 } },
    ]
  );
  assert.deepEqual([...after], ['sel']);
});

test('R16: vector map clusters Palma signals below the urban threshold and splits them above', () => {
  const island = fitView('mallorca');
  assert.ok(island.k < K_URBAN);
  const clustered = groupUrbanSignals(PALMA_SIGNALS, island.k);
  assert.ok(clustered.length < PALMA_SIGNALS.length, 'signals merge at island zoom');
  const multi = clustered.find((c) => c.members.length > 1);
  assert.ok(multi, 'there is a cluster marker');
  assert.ok(multi.id.startsWith('cluster:'));
  // Every signal is in exactly one group, so the count shown equals the members
  assert.equal(
    clustered.reduce((acc, c) => acc + c.members.length, 0),
    PALMA_SIGNALS.length
  );

  const urban = groupUrbanSignals(PALMA_SIGNALS, K_URBAN);
  assert.equal(urban.length, PALMA_SIGNALS.length, 'one marker per signal at urban zoom');
  assert.ok(urban.every((g) => g.members.length === 1 && g.id === g.members[0].id));
});

test('R16: Google view radius (≈70 px cells) merges at zoom 10 and not at zoom 16', () => {
  // Same radius formula GoogleMapsView uses below ZOOM_URBAN_NODES (12)
  const radiusAt = (zoom: number) => (360 / (256 * 2 ** zoom)) * 70;
  assert.ok(clusterNodes(PALMA_SIGNALS, radiusAt(10)).length < PALMA_SIGNALS.length);
  assert.equal(clusterNodes(PALMA_SIGNALS, radiusAt(16)).length, PALMA_SIGNALS.length);
});

test('R15: a forced (selected) label placed after others still wins its space; nothing overlaps it', () => {
  const rect = (x: number) => ({ x, y: 0, w: 40, h: 10 });
  const kept = placeLabels(
    [],
    [
      { id: 'badge', rect: rect(0) },
      { id: 'selected-panel', rect: rect(20), force: true },
    ]
  );
  assert.ok(kept.has('selected-panel'));
  assert.ok(!kept.has('badge'), 'overlapping lower-priority label is dropped');
});
