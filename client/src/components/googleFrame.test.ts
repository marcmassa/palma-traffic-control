import assert from 'node:assert/strict';
import test from 'node:test';
import { frameFor } from './GoogleMapsView';

test('Palma Ciutat frames on Palma (not on the island centre)', () => {
  const f = frameFor({ north: 39.598, south: 39.548, east: 2.695, west: 2.612 }, 1200, 800);
  assert.ok(Math.abs(f.center.lng - 2.6535) < 1e-6);
  assert.ok(Math.abs(f.center.lat - 39.573) < 1e-6);
  assert.ok(f.zoom >= 13 && f.zoom <= 15, `zoom ${f.zoom}`);
});

test('Tota Mallorca frames the island at a lower zoom', () => {
  const f = frameFor({ north: 39.97, south: 39.26, east: 3.48, west: 2.33 }, 1200, 800);
  assert.ok(f.zoom >= 9 && f.zoom <= 10, `zoom ${f.zoom}`);
});
