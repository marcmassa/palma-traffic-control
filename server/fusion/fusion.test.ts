import assert from 'node:assert/strict';
import test from 'node:test';
import type { LinkObservation } from '../providers/types.js';
import { fuse, fuseAll, ObservationStore, ttlFromProviders, weightedMedian } from './fusion.js';

const NOW = 1_800_000_000_000;
const TTL = 15 * 60_000;
const ttl = () => TTL;
const obs = (source: string, speedRatio: number, ageMs = 0, providerConfidence?: number): LinkObservation => ({
  linkId: 'L',
  source,
  speedRatio,
  observedAt: NOW - ageMs,
  ...(providerConfidence !== undefined ? { providerConfidence } : {}),
});

// T17 (R5)
test('T17/R5 weighted median of known inputs', () => {
  assert.equal(weightedMedian([{ x: 0.2, w: 1 }, { x: 0.5, w: 1 }, { x: 0.9, w: 1 }]), 0.5);
  // A heavy weight pulls the median to its value.
  assert.equal(weightedMedian([{ x: 0.2, w: 5 }, { x: 0.5, w: 1 }, { x: 0.9, w: 1 }]), 0.2);
  assert.equal(weightedMedian([{ x: 0.4, w: 1 }, { x: 0.6, w: 1 }]), 0.5);
  assert.equal(weightedMedian([{ x: 0.3, w: 0 }, { x: 0.7, w: 0 }]), 0.5, 'all-zero weights fall back to uniform');
});

test('T17/R5 fused value is the confidence- and freshness-weighted median of fresh observations', () => {
  // tomtom: confidence 1, fresh; here: 0.9, fresh; google: default 0.7 but 12 min old (freshness 0.2).
  const f = fuse([obs('tomtom', 0.6, 0, 1), obs('here', 0.62, 0, 0.9), obs('google', 0.66, 12 * 60_000)], NOW, ttl);
  assert.equal(f.source, 'fused');
  // weights: 0.6→1, 0.62→0.9, 0.66→0.14; total 2.04, half 1.02 → reached at 0.62.
  assert.equal(f.speedRatio, 0.62);
  assert.deepEqual(f.sources, ['google', 'here', 'tomtom']);
  assert.equal(f.disputed, false);
  // Single source: value is its ratio.
  assert.equal(fuse([obs('here', 0.42)], NOW, ttl).speedRatio, 0.42);
});

// T18 (R6)
test('T18/R6 with 3+ sources an injected outlier is rejected', () => {
  const f = fuse([obs('google', 0.8), obs('tomtom', 0.82), obs('here', 0.78), obs('wrongway', 0.2, 0, 1)], NOW, ttl);
  assert.ok(!f.sources.includes('wrongway'));
  assert.deepEqual(f.sources, ['google', 'here', 'tomtom']);
  assert.ok(f.speedRatio >= 0.78 && f.speedRatio <= 0.82);
  // Without rejection the heavy outlier would have dragged it down.
  const three = fuse([obs('google', 0.8), obs('tomtom', 0.81), obs('here', 0.3, 0, 1)], NOW, ttl);
  assert.deepEqual(three.sources, ['google', 'tomtom']);
  // Values within 3·MAD survive.
  assert.equal(fuse([obs('a', 0.5), obs('b', 0.55), obs('c', 0.6)], NOW, ttl).sources.length, 3);
});

// T19 (R7)
test('T19/R7 two sources 0.4 apart → disputed, confidence ≤ 0.4', () => {
  const f = fuse([obs('google', 0.9, 0, 1), obs('tomtom', 0.5, 0, 1)], NOW, ttl);
  assert.equal(f.disputed, true);
  assert.ok(f.confidence <= 0.4);
  const close = fuse([obs('google', 0.7, 0, 1), obs('tomtom', 0.75, 0, 1)], NOW, ttl);
  assert.equal(close.disputed, false);
  assert.ok(close.confidence > 0.4);
  // Exactly 0.3 apart is not a dispute (> 0.3 is).
  assert.equal(fuse([obs('a', 0.8), obs('b', 0.5)], NOW, ttl).disputed, false);
});

// T20 (R8)
test('T20/R8 confidence grows with agreeing sources and falls with age', () => {
  const one = fuse([obs('a', 0.7)], NOW, ttl).confidence;
  const two = fuse([obs('a', 0.7), obs('b', 0.72)], NOW, ttl).confidence;
  const three = fuse([obs('a', 0.7), obs('b', 0.72), obs('c', 0.69)], NOW, ttl).confidence;
  assert.ok(one < two && two < three, `${one} < ${two} < ${three}`);
  assert.ok(three <= 1);

  const fresh = fuse([obs('a', 0.7, 0)], NOW, ttl).confidence;
  const older = fuse([obs('a', 0.7, 5 * 60_000)], NOW, ttl).confidence;
  const oldest = fuse([obs('a', 0.7, 14 * 60_000)], NOW, ttl).confidence;
  assert.ok(fresh > older && older > oldest && oldest >= 0);
  for (const c of [one, two, three, fresh, older, oldest]) assert.ok(c >= 0 && c <= 1);
});

// T21 (R9)
test('T21/R9 observation past TTL is excluded', () => {
  const f = fuse([obs('google', 0.3, TTL + 1), obs('tomtom', 0.8, 60_000)], NOW, ttl);
  assert.deepEqual(f.sources, ['tomtom']);
  assert.equal(f.speedRatio, 0.8);
  const all = fuse([obs('google', 0.3, TTL + 1)], NOW, ttl, 'L');
  assert.equal(all.source, 'simulation');
  assert.equal(all.confidence, 0);
  assert.deepEqual(all.sources, []);
  // Per-provider TTL.
  const perSource = ttlFromProviders([{ id: 'dgt', ttlMs: 60_000 }]);
  assert.equal(fuse([obs('dgt', 0.5, 61_000)], NOW, perSource).source, 'simulation');
  assert.equal(fuse([obs('google', 0.5, 61_000)], NOW, perSource).source, 'fused');
});

test('R10 (unit) store + fuseAll: links without fresh data are marked simulation', () => {
  const store = new ObservationStore();
  store.upsert([obs('google', 0.5), { ...obs('google', 0.9), observedAt: NOW - 1000 }]);
  store.upsert([{ ...obs('here', 0.6), linkId: 'M', observedAt: NOW - TTL - 1 }]);
  const out = fuseAll(store, ['L', 'M', 'N'], NOW, ttl);
  assert.equal(out.get('L')?.speedRatio, 0.5, 'latest per source wins');
  assert.equal(out.get('M')?.source, 'simulation');
  assert.equal(out.get('N')?.source, 'simulation');
  store.prune(NOW, ttl);
  assert.deepEqual(store.forLink('M'), []);
});
