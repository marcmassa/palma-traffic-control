import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildRoutesRequest,
  decodePolyline,
  parseRoutesResponse,
  simplifyPath,
} from './providers/googleRoutes.js';
import { PalmaTrafficEngine } from './trafficEngine.js';

test('initializes Mallorca island-wide network with 25 nodes, 40 corridors, and 7 PMV panels', () => {
  const engine = new PalmaTrafficEngine(false);
  const state = engine.getState();

  assert.equal(state.intersections.length, 25);
  assert.equal(state.segments.length, 40);
  assert.equal(state.panels.length, 7);
  assert.ok(state.kpis.activeBottlenecks >= 1);
  assert.equal(state.mode, 'manual');
  assert.equal(state.scenario, 'morning-peak');
});

test('advances signal state from GREEN to AMBER and next phase on step()', () => {
  const engine = new PalmaTrafficEngine(false);
  const initialNode = engine.getState().intersections[0];
  const initialPhase = initialNode.activePhaseIndex;
  const remaining = initialNode.remainingSeconds;

  for (let i = 0; i < remaining; i++) {
    engine.step(1);
  }

  const atAmber = engine.getState().intersections[0];
  assert.equal(atAmber.signalColor, 'AMBER');
  assert.equal(atAmber.remainingSeconds, 3);

  engine.step(3);
  // FEAT-003 R8: AMBER 3 s is followed by ALL_RED (default 2 s) before the next green.
  assert.equal(engine.getState().intersections[0].signalColor, 'ALL_RED');
  engine.step(2);
  const nextPhaseNode = engine.getState().intersections[0];
  assert.equal(nextPhaseNode.signalColor, 'GREEN');
  assert.equal(nextPhaseNode.activePhaseIndex, (initialPhase + 1) % initialNode.phases.length);
});

test('manual timing update clamps green seconds and switches active phase when requested', () => {
  const engine = new PalmaTrafficEngine(false);
  const start = engine.getState().intersections.find((n) => n.id === 'pm-arago')!;
  // Ask for the phase that is not green, so the switch needs a clearance (FEAT-003 R8).
  const target = start.signalColor === 'GREEN' ? (start.activePhaseIndex + 1) % start.phases.length : 1;
  const updated = engine.updateIntersectionTiming('pm-arago', {
    phaseDurations: { 'ara-in': 54, 'ara-ring': 5 },
    cycleOffsetSeconds: 18,
    activePhaseIndex: target,
  });

  assert.ok(updated);
  assert.equal(updated.phases[0].greenSeconds, 54);
  assert.equal(updated.phases[1].greenSeconds, updated.phases[1].minGreenSeconds);
  assert.equal(updated.cycleOffsetSeconds, 18);
  // R8: AMBER 3 s → ALL_RED → requested green, never an instant switch.
  assert.equal(updated.requestedPhaseIndex, target);
  const seen: string[] = [];
  for (let i = 0; i < 8; i++) {
    const node = engine.getState().intersections.find((n) => n.id === 'pm-arago')!;
    seen.push(node.signalColor);
    if (node.signalColor === 'GREEN') {
      assert.equal(node.activePhaseIndex, target);
      break;
    }
    engine.step(1);
  }
  if (start.signalColor === 'GREEN') {
    assert.equal(seen[0], 'AMBER');
    assert.ok(seen.includes('ALL_RED'));
  }
  assert.equal(seen[seen.length - 1], 'GREEN');
});

test('PMV diversion shifts load from primary Aragó entry toward Ma-30 alternative corridor', () => {
  const noDiversion = new PalmaTrafficEngine(false);
  const withDiversion = new PalmaTrafficEngine(false);

  withDiversion.updatePanel('pmv-ma13-marratxi', { diversionPct: 60 });

  for (let i = 0; i < 40; i++) {
    noDiversion.step(1);
    withDiversion.step(1);
  }

  const s0 = noDiversion.getState();
  const s1 = withDiversion.getState();

  const aragoNoDiv = s0.intersections.find((n) => n.id === 'pm-arago')!;
  const aragoWithDiv = s1.intersections.find((n) => n.id === 'pm-arago')!;
  const primarySeg0 = s0.segments.find((s) => s.id === 'seg-marratxi-arago')!;
  const primarySeg1 = s1.segments.find((s) => s.id === 'seg-marratxi-arago')!;

  const altSeg0 = s0.segments.find((s) => s.id === 'seg-marratxi-ma30-llevant')!;
  const altSeg1 = s1.segments.find((s) => s.id === 'seg-marratxi-ma30-llevant')!;

  // FEAT-002: load comes from vehicles on the link, so compare vehicles first.
  assert.ok(s1.kpis.divertedVehiclesPerHour > 0);
  assert.ok(primarySeg1.vehiclesOnLink! < primarySeg0.vehiclesOnLink!);
  assert.ok(altSeg1.vehiclesOnLink! > altSeg0.vehiclesOnLink!);
  assert.ok(primarySeg1.currentLoadPct <= primarySeg0.currentLoadPct);
  assert.ok(aragoWithDiv.totalQueue <= aragoNoDiv.totalQueue);
});

test('autoOverflowPanels activates recommended diversion and optimizeBottlenecks regulates network', () => {
  const engine = new PalmaTrafficEngine(false);
  // FEAT-002 Q1 calibration: the centre needs a few minutes of peak demand to congest.
  for (let i = 0; i < 10; i++) engine.step(60);
  const res = engine.autoOverflowPanels();
  const afterOverflow = engine.getState();

  assert.ok(res.updatedCount >= 1);
  assert.ok(afterOverflow.panels.some((p) => p.diversionPct > 0 && p.autoBalance));

  const opt = engine.optimizeBottlenecks();
  assert.ok(opt.updatedCount >= 1);
  assert.equal(engine.getState().mode, 'adaptive');
});

test('green-wave mode synchronizes corridor offsets and favors corridor phases', () => {
  const engine = new PalmaTrafficEngine(false);
  engine.setMode('green-wave', 'maritim-llevant');
  const state = engine.getState();

  assert.equal(state.mode, 'green-wave');
  assert.equal(state.greenWaveCorridor, 'maritim-llevant');

  const portoPi = state.intersections.find((n) => n.id === 'pm-porto-pi');
  const auditorium = state.intersections.find((n) => n.id === 'pm-auditorium');
  assert.ok(portoPi && auditorium);
  assert.equal(portoPi.cycleOffsetSeconds, 0);
  assert.equal(auditorium.cycleOffsetSeconds, 14);
  // R8: the favoured phase is requested; a different green clears first, then phase 0 is green.
  if (auditorium.signalColor === 'GREEN') assert.equal(auditorium.activePhaseIndex, 0);
  else assert.equal(auditorium.requestedPhaseIndex, 0);
  for (let i = 0; i < 6; i++) engine.step(1);
  const later = engine.getState().intersections.find((n) => n.id === 'pm-auditorium')!;
  assert.equal(later.signalColor, 'GREEN');
  assert.equal(later.activePhaseIndex, 0);
});

test('every corridor and panel references existing nodes, phases and segments', () => {
  const state = new PalmaTrafficEngine(false).getState();
  const nodes = new Map(state.intersections.map((n) => [n.id, n]));
  const segIds = new Set(state.segments.map((s) => s.id));

  assert.equal(nodes.size, state.intersections.length, 'node ids are unique');
  assert.equal(segIds.size, state.segments.length, 'segment ids are unique');
  for (const seg of state.segments) {
    const from = nodes.get(seg.fromId);
    const to = nodes.get(seg.toId);
    assert.ok(from && to, `${seg.id} endpoints exist`);
    assert.ok(seg.fromPhaseIndex < from.phases.length, `${seg.id} from phase exists`);
    assert.ok(seg.toPhaseIndex < to.phases.length, `${seg.id} to phase exists`);
    assert.ok(seg.path.length >= 2);
  }
  for (const panel of state.panels) {
    assert.ok(nodes.has(panel.sourceNodeId));
    assert.ok(segIds.has(panel.primarySegmentId) && segIds.has(panel.alternativeSegmentId));
  }
});

test('Porto Pi PMV diverts Passeig Marítim traffic toward Av. Joan Miró', () => {
  const base = new PalmaTrafficEngine(false);
  const diverted = new PalmaTrafficEngine(false);
  diverted.updatePanel('pmv-maritim-portopi', { diversionPct: 50 });
  for (let i = 0; i < 60; i++) {
    base.step(1);
    diverted.step(1);
  }
  // FEAT-002: diverted vehicles travel along Joan Miró before they queue at Gomila.
  const toGomila0 = base.getState().segments.find((s) => s.id === 'seg-portopi-gomila')!;
  const toGomila1 = diverted.getState().segments.find((s) => s.id === 'seg-portopi-gomila')!;
  const maritim0 = base.getState().segments.find((s) => s.id === 'seg-portopi-auditorium')!;
  const maritim1 = diverted.getState().segments.find((s) => s.id === 'seg-portopi-auditorium')!;
  assert.ok(toGomila1.vehiclesOnLink! > toGomila0.vehiclesOnLink!);
  assert.ok(maritim1.vehiclesOnLink! < maritim0.vehiclesOnLink!);
});

test('decodePolyline decodes the reference Google polyline', () => {
  const pts = decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
  assert.deepEqual(pts, [
    { lat: 38.5, lng: -120.2 },
    { lat: 40.7, lng: -120.95 },
    { lat: 43.252, lng: -126.453 },
  ]);
});

test('simplifyPath drops collinear points but keeps corners', () => {
  const straight = [
    { lat: 39.57, lng: 2.64 },
    { lat: 39.57, lng: 2.641 },
    { lat: 39.57, lng: 2.642 },
  ];
  assert.equal(simplifyPath(straight).length, 2);
  const corner = [...straight, { lat: 39.575, lng: 2.642 }];
  assert.equal(simplifyPath(corner).length, 3);
});

test('buildRoutesRequest asks for live traffic on polyline with interior vias', () => {
  const body = buildRoutesRequest([
    { lat: 39.55, lng: 2.62 },
    { lat: 39.56, lng: 2.63 },
    { lat: 39.57, lng: 2.64 },
  ]) as { intermediates: Array<{ via?: boolean }>; extraComputations: string[]; routingPreference: string };
  assert.equal(body.intermediates.length, 1);
  assert.equal(body.intermediates[0].via, true);
  assert.deepEqual(body.extraComputations, ['TRAFFIC_ON_POLYLINE']);
  assert.equal(body.routingPreference, 'TRAFFIC_AWARE_OPTIMAL');
});

test('Google live data snaps corridors to real roads and raises load on jams', () => {
  const live = parseRoutesResponse({
    routes: [
      {
        duration: '300s',
        staticDuration: '150s',
        distanceMeters: 2100,
        polyline: { encodedPolyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@' },
        travelAdvisory: {
          speedReadingIntervals: [
            { endPolylinePointIndex: 1, speed: 'NORMAL' },
            { startPolylinePointIndex: 1, endPolylinePointIndex: 2, speed: 'TRAFFIC_JAM' },
          ],
        },
      },
    ],
  });
  assert.ok(live);
  assert.equal(live.delayFactor, 2);
  assert.deepEqual(
    live.spans.map((s) => s.speed),
    ['NORMAL', 'TRAFFIC_JAM']
  );
  assert.equal(parseRoutesResponse({ routes: [{}] }), null);

  const engine = new PalmaTrafficEngine(false);
  const reference = new PalmaTrafficEngine(false);
  const before = engine.getState().segments.find((s) => s.id === 'seg-arago-espanya')!;
  const applied = engine.applyGoogleLiveData({ 'seg-arago-espanya': live });
  const state = engine.getState();
  const after = state.segments.find((s) => s.id === 'seg-arago-espanya')!;

  assert.equal(applied, 1);
  assert.equal(state.googleLiveSegments, 1);
  assert.ok(state.googleTrafficSyncedAt);
  assert.equal(after.snappedToRoad, true);
  assert.equal(after.liveSpans?.length, 2);
  // FEAT-002: a jam slows the link at once; the load rises as vehicles stay on it longer.
  assert.ok(after.travelTimeSec > before.travelTimeSec);
  for (let i = 0; i < 300; i++) {
    engine.step(1);
    reference.step(1);
  }
  const jammed = engine.getState().segments.find((s) => s.id === 'seg-arago-espanya')!;
  const free = reference.getState().segments.find((s) => s.id === 'seg-arago-espanya')!;
  assert.ok(jammed.vehiclesOnLink! > free.vehiclesOnLink!);
  assert.ok(jammed.occupancyPct! > free.occupancyPct!);
  // Schematic path is kept for the next Google request
  assert.deepEqual(engine.getSchematicPaths().get('seg-arago-espanya'), before.path);
});
