/** FEAT-006 T9 — a forecast with one bottleneck yields a candidate of each applicable kind (R1). */
import assert from 'node:assert/strict';
import test from 'node:test';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import { generateCandidates, MAX_CANDIDATES } from './generators.js';
import { buildRoadVectors, promoteRedirections } from './roadVectors.js';
import { fixedNow, forecastFor, smallEngine, stepN } from './testkit.js';

test('T9/R1: one predicted bottleneck on the reference network → signal plan, green wave, diversion and metering', () => {
  const engine = new PalmaTrafficEngine(false, { seed: 1, now: fixedNow });
  stepN(engine, 120);
  const before = JSON.stringify(engine.getState());
  const nodeId = 'pm-espanya';
  const candidates = generateCandidates(engine, forecastFor([nodeId]));
  assert.equal(JSON.stringify(engine.getState()), before, 'generation does not change the live engine');
  assert.ok(candidates.length > 0 && candidates.length <= MAX_CANDIDATES);
  const kinds = new Set(candidates.map((c) => c.kind));
  for (const kind of ['signal-plan', 'green-wave', 'metering'] as const) assert.ok(kinds.has(kind), `${kind} candidate`);
  // Diversion is applicable when road vectors promote a redirection or FEAT-004 finds a plan with a gain.
  const s = engine.getState();
  const node = s.intersections.find((n) => n.id === nodeId)!;
  const redirections = promoteRedirections(buildRoadVectors(s.segments), nodeId, s.panels, 3, node.saturationPct);
  const preview = engine.clone({ events: false });
  const fe4 = s.segments.filter((x) => x.toId === nodeId).some((x) => preview.createPlan(x.id).settings.some((st) => st.diversionPct > 0));
  if (redirections.length > 0 || fe4) assert.ok(kinds.has('diversion'), 'diversion candidate');
  for (const c of candidates) {
    assert.equal(c.bottleneckNodeId, nodeId);
    assert.equal(c.durationMin, 30);
    assert.equal(c.startIso, engine.getSimDateTime());
    assert.ok(c.actions.length > 0);
  }
  assert.equal(new Set(candidates.map((c) => c.id)).size, candidates.length, 'unique ids');
});

test('T9/R1: FEAT-004 diversion plan and metering of the feeding origin on a network with panels', () => {
  const engine = smallEngine();
  // Bottleneck at T: its inbound X → T is closed, the bypass through B saves time.
  engine.createIncident({ linkId: 'x-t', type: 'closure', capacityFactor: 0, source: 'operator' });
  stepN(engine, 90);
  const candidates = generateCandidates(engine, forecastFor(['t']));
  const kinds = new Set(candidates.map((c) => c.kind));
  assert.ok(kinds.has('signal-plan'));
  assert.ok(kinds.has('metering'));
  assert.ok(kinds.has('diversion'));
  const div = candidates.find((c) => c.kind === 'diversion' && c.actions.some((a) => a.kind === 'diversion' && a.targetLinkId));
  assert.ok(div, 'FEAT-004 plan for an inbound link');
  const meters = candidates.filter((c) => c.kind === 'metering');
  assert.equal(meters.length, 2, '−20 % and −40 %');
  const [m20, m40] = meters.map((m) => (m.actions[0] as { maxVehPerMin: number }).maxVehPerMin);
  assert.ok(m40 < m20);
  // Upstream origin (s1 or s2) is metered, not the bottleneck's own streets.
  assert.match((meters[0].actions[0] as { originId: string }).originId, /^local:s[12]:0$/);
  assert.equal(generateCandidates(engine, forecastFor([])).length, 0, 'no bottleneck, no candidates');
});
