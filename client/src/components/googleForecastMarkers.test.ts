/** FEAT-005 R15 (D5-1): predicted bottlenecks on the Google map, with the same level of detail as the nodes. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { IntersectionNode } from '../../../shared/types';
import { forecastMarkerSpecs } from './GoogleMapsView';

const node = (id: string, kind: IntersectionNode['kind']) =>
  ({ id, code: id.toUpperCase(), name: `Nodo ${id}`, kind, lat: 39.57, lng: 2.65 }) as IntersectionNode;

const nodes = [node('u1', 'urban-signal'), node('u2', 'urban-signal'), node('g1', 'island-gateway')];

test('R15 (D5-1): one Google marker per predicted bottleneck, onset in the title', () => {
  const specs = forecastMarkerSpecs(nodes, new Map([['u1', 12], ['g1', 40]]), 14);
  assert.deepEqual(
    specs.map((s) => s.nodeId),
    ['u1', 'g1']
  );
  assert.match(specs[0].title, /U1 .*\+12 min/);
  assert.deepEqual(specs[0].position, { lat: 39.57, lng: 2.65 });
  assert.ok(specs.every((s) => s.visible));
  assert.deepEqual(forecastMarkerSpecs(nodes, undefined, 14), []);
  assert.deepEqual(forecastMarkerSpecs(nodes, new Map(), 14), []);
});

test('R15 (D5-1): at island zoom urban rings hide (clustered), gateways and the selected node stay', () => {
  const specs = forecastMarkerSpecs(nodes, new Map([['u1', 5], ['u2', 8], ['g1', 20]]), 10, 'u2');
  const vis = Object.fromEntries(specs.map((s) => [s.nodeId, s.visible]));
  assert.deepEqual(vis, { u1: false, u2: true, g1: true });
});
