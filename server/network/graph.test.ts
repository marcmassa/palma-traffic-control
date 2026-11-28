import assert from 'node:assert/strict';
import test from 'node:test';
import type { IntersectionNode } from '../../shared/types.js';
import { NETWORK_FLOW_OVERRIDES, createInitialIntersections, createInitialPanels, createInitialSegments } from '../palmaNetwork.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import { buildGraph, linkStorage, NetworkDataError, type NetworkData } from './graph.js';
import {
  HIGHWAY_FREE_FLOW_KMH,
  HIGHWAY_LANES,
  pathLengthMeters,
  seedNetwork,
  URBAN_FREE_FLOW_KMH,
  URBAN_LANES,
} from './seed.js';

function node(id: string, phaseCount = 1): IntersectionNode {
  return {
    id,
    code: id.toUpperCase(),
    name: id,
    district: 'test',
    description: '',
    kind: 'urban-signal',
    lat: 39.57,
    lng: 2.65,
    isBottleneck: false,
    saturationPct: 0,
    avgWaitSeconds: 0,
    totalQueue: 0,
    activePhaseIndex: 0,
    signalColor: 'GREEN',
    remainingSeconds: 30,
    cycleOffsetSeconds: 0,
    flushRemainingSeconds: 0,
    phases: Array.from({ length: phaseCount }, (_, i) => ({
      id: `${id}-p${i}`,
      name: `P${i}`,
      directionLabel: '',
      greenSeconds: 30,
      minGreenSeconds: 10,
      maxGreenSeconds: 60,
      queueVehicles: 0,
      inflowPerMin: 10,
      outflowPerMin: 40,
    })),
  };
}

function validData(): NetworkData {
  return {
    nodes: [node('a'), node('b')],
    links: [
      {
        id: 'ab',
        fromId: 'a',
        toId: 'b',
        fromPhaseIndex: 0,
        toPhaseIndex: 0,
        lengthMeters: 700,
        lanes: 2,
        freeFlowSec: 50,
        capacityVehPerMin: 30,
      },
    ],
    movements: [
      { nodeId: 'a', phaseIndex: 0, movements: [{ toLinkId: 'ab', ratio: 0.7 }, { toLinkId: null, ratio: 0.3 }] },
      { nodeId: 'b', phaseIndex: 0, movements: [{ toLinkId: null, ratio: 1 }] },
    ],
    origins: [{ id: 'oa', nodeId: 'a', phaseIndex: 0, firstLinkId: 'ab' }],
    demand: [{ originId: 'oa', vehPerHour: 600 }],
  };
}

function assertThrowsNaming(data: NetworkData, id: string): void {
  assert.throws(
    () => buildGraph(data),
    (err: unknown) => err instanceof NetworkDataError && err.id === id && err.message.includes(id)
  );
}

// T10 — R2
test('R2: valid hand-built network data builds', () => {
  const graph = buildGraph(validData());
  assert.equal(graph.links.size, 1);
  assert.equal(graph.origins.get('oa')?.vehPerHour, 600);
});

test('R2: a link to an unknown node throws naming the link', () => {
  const data = validData();
  data.links[0].toId = 'ghost';
  assertThrowsNaming(data, 'ab');
});

test('R2: a link to an unknown phase throws naming the link', () => {
  const data = validData();
  data.links[0].toPhaseIndex = 3;
  assertThrowsNaming(data, 'ab');
});

test('R2: a movement onto an unknown link throws naming that link', () => {
  const data = validData();
  data.movements[0].movements[0].toLinkId = 'missing-link';
  assertThrowsNaming(data, 'missing-link');
});

test('R2: a movement at an unknown node throws naming the node', () => {
  const data = validData();
  data.movements.push({ nodeId: 'nowhere', phaseIndex: 0, movements: [{ toLinkId: null, ratio: 1 }] });
  assertThrowsNaming(data, 'nowhere');
});

test('R2: an origin at an unknown node or entering an unknown link throws naming it', () => {
  const atNode = validData();
  atNode.origins[0].nodeId = 'nowhere';
  assertThrowsNaming(atNode, 'oa');

  const onLink = validData();
  onLink.origins[0].firstLinkId = 'no-such-link';
  assertThrowsNaming(onLink, 'no-such-link');
});

test('R2: demand for an unknown origin (destination of the OD row) throws naming it', () => {
  const data = validData();
  data.demand.push({ originId: 'ghost-origin', vehPerHour: 10 });
  assertThrowsNaming(data, 'ghost-origin');
});

test('R2: movement ratios that do not sum to 1 ± 1e-6 throw naming the phase', () => {
  const data = validData();
  data.movements[0].movements[1].ratio = 0.31;
  assertThrowsNaming(data, 'a:0');

  const withinTolerance = validData();
  withinTolerance.movements[0].movements[1].ratio = 0.3 + 5e-7;
  assert.doesNotThrow(() => buildGraph(withinTolerance));
});

test('R2: a zero-length link (storage 0) is a validation error', () => {
  const data = validData();
  data.links[0].lengthMeters = 0;
  assertThrowsNaming(data, 'ab');
});

test('R2: the bundled Palma network validates and the engine builds on it', () => {
  const data = seedNetwork({
    intersections: createInitialIntersections(),
    segments: createInitialSegments(),
    panels: createInitialPanels(),
    overrides: NETWORK_FLOW_OVERRIDES,
  });
  assert.doesNotThrow(() => buildGraph(data));
  assert.doesNotThrow(() => new PalmaTrafficEngine(false));
});

// T11 — R1
test('R1: every link has endpoints, target phase, length, lanes, storage = lanes × length / 7 and free-flow time', () => {
  const segments = createInitialSegments();
  const data = seedNetwork({
    intersections: createInitialIntersections(),
    segments,
    panels: createInitialPanels(),
    overrides: NETWORK_FLOW_OVERRIDES,
  });
  const graph = buildGraph(data);
  assert.equal(graph.links.size, segments.length);

  for (const seg of segments) {
    const link = graph.links.get(seg.id)!;
    assert.equal(link.fromId, seg.fromId);
    assert.equal(link.toId, seg.toId);
    assert.equal(link.toPhaseIndex, seg.toPhaseIndex);
    const length = pathLengthMeters(seg.path);
    assert.ok(Math.abs(link.lengthMeters - length) < 1e-9);
    const highway = Boolean(seg.highwayCode) || seg.scope === 'island';
    const expectedLanes = NETWORK_FLOW_OVERRIDES.lanes[seg.id] ?? (highway ? HIGHWAY_LANES : URBAN_LANES);
    assert.equal(link.lanes, expectedLanes);
    assert.ok(Math.abs(link.storageVeh - (link.lanes * link.lengthMeters) / 7) < 1e-9);
    const speedMs = ((highway ? HIGHWAY_FREE_FLOW_KMH : URBAN_FREE_FLOW_KMH) * 1000) / 3600;
    assert.ok(Math.abs(link.freeFlowSec - link.lengthMeters / speedMs) < 1e-9);
    assert.ok(link.storageVeh > 0 && link.freeFlowSec > 0);
  }
  assert.equal(linkStorage(2, 700), 200);
});

test('R1: link geometry and storage reach the wire state', () => {
  const state = new PalmaTrafficEngine(false).getState();
  for (const seg of state.segments) {
    assert.ok(seg.lengthMeters! > 0 && seg.lanes! >= 1);
    assert.equal(seg.storageVeh, Math.round((seg.lanes! * pathLengthMeters(seg.path)) / 7));
  }
});

test('R3: indexes resolve nodes, links, movements and incidence by id', () => {
  const graph = buildGraph(validData());
  assert.equal(graph.nodes.get('a')?.id, 'a');
  assert.equal(graph.links.get('ab')?.toId, 'b');
  assert.deepEqual(graph.outgoing.get('a'), ['ab']);
  assert.deepEqual(graph.incoming.get('b'), ['ab']);
  assert.deepEqual(graph.phaseIncoming.get('b:0'), ['ab']);
  assert.equal(graph.movements.get('a:0')?.length, 2);
});
