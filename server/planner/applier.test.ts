/** FEAT-006 T15–T17 — approve in one tick, scheduling, expiry restore (R7, R8, R9). */
import assert from 'node:assert/strict';
import test from 'node:test';
import { formatMadridIso } from '../time/simClock.js';
import { PlanApplier, PlanError } from './applier.js';
import { greensOf, panelPct, plan, smallEngine, stepN } from './testkit.js';

test('T15/R7: approving applies every action in the same tick with one event naming plan and operator', () => {
  const engine = smallEngine();
  stepN(engine, 30);
  const applier = new PlanApplier();
  const tick = engine.getState().tick;
  const eventsBefore = engine.getState().events.map((e) => e.id);
  const p = plan('combo', [
    { kind: 'signal-plan', nodeId: 'x', greens: { 'x-p0': 45 } },
    { kind: 'diversion', planId: 'rv:x', panels: [{ panelId: 'pmv-s1', diversionPct: 30 }] },
    { kind: 'metering', originId: 'local:s2:0', maxVehPerMin: 5 },
  ]);
  const sp = applier.apply(engine, p, { operator: 'Marc' });

  const s = engine.getState();
  assert.equal(s.tick, tick, 'no step in between');
  assert.equal(sp.status, 'active');
  assert.equal(greensOf(engine, 'x')['x-p0'], 45);
  assert.equal(panelPct(engine, 'pmv-s1'), 30);
  assert.deepEqual(engine.getMetering(), { 'local:s2:0': 5 });
  const fresh = s.events.filter((e) => !eventsBefore.includes(e.id));
  assert.equal(fresh.length, 1, 'exactly one event');
  assert.match(fresh[0].message, /Plan combo/);
  assert.match(fresh[0].message, /Marc/);
  // The planner's own commands are not operator changes.
  assert.equal(engine.lastManualChange('panel:pmv-s1'), undefined);
  assert.throws(() => applier.apply(engine, p), (err: unknown) => err instanceof PlanError && err.status === 409);
});

test('T15/R7: a FEAT-004 diversion action applies a fresh plan for its link', () => {
  const engine = smallEngine();
  stepN(engine, 60);
  const applier = new PlanApplier();
  applier.apply(engine, plan('div', [{ kind: 'diversion', planId: 'preview', targetLinkId: 'x-t' }]));
  assert.equal(engine.getState().activePlans?.length, 1);
  assert.equal(engine.getState().activePlans?.[0].targetLinkId, 'x-t');
});

test('T16/R8: a scheduled plan applies at the first tick at or after its start; cancel prevents it', () => {
  const engine = smallEngine();
  const applier = new PlanApplier();
  const startMs = engine.getSimMs() + 120_000;
  const startIso = formatMadridIso(startMs);
  const a = applier.schedule(engine, plan('later', [{ kind: 'metering', originId: 'local:s1:0', maxVehPerMin: 4 }]), startIso, { operator: 'Ana' });
  const b = applier.schedule(engine, plan('cancelled', [{ kind: 'signal-plan', nodeId: 'x', greens: { 'x-p0': 20 } }]), startIso);
  assert.equal(a.status, 'scheduled');
  applier.cancel(engine, b.id);
  assert.throws(() => applier.cancel(engine, b.id), (err: unknown) => err instanceof PlanError && err.status === 404);

  stepN(engine, 119, () => applier.tick(engine));
  assert.equal(applier.get(a.id)?.status, 'scheduled', 'not before the start');
  assert.deepEqual(engine.getMetering(), {});
  stepN(engine, 1, () => applier.tick(engine));
  const applied = applier.get(a.id);
  assert.equal(applied?.status, 'active');
  assert.ok(engine.getSimMs() >= startMs);
  assert.equal(applied?.appliedAtIso, formatMadridIso(startMs));
  assert.deepEqual(engine.getMetering(), { 'local:s1:0': 4 });

  stepN(engine, 60, () => applier.tick(engine));
  assert.equal(applier.get(b.id)?.status, 'cancelled');
  assert.notEqual(greensOf(engine, 'x')['x-p0'], 20, 'the cancelled plan never ran');
  assert.throws(
    () => applier.schedule(engine, plan('past', []), formatMadridIso(engine.getSimMs() - 60_000)),
    (err: unknown) => err instanceof PlanError && err.status === 400
  );
});

test('T17/R9: expiry restores the replaced settings, except one the operator changed since', () => {
  const engine = smallEngine();
  stepN(engine, 10);
  const applier = new PlanApplier();
  const greens = greensOf(engine, 'x');
  const p = plan(
    'short',
    [
      { kind: 'signal-plan', nodeId: 'x', greens: { 'x-p0': 50 } },
      { kind: 'diversion', planId: 'rv:x', panels: [{ panelId: 'pmv-s1', diversionPct: 40 }] },
      { kind: 'metering', originId: 'local:s1:0', maxVehPerMin: 3 },
    ],
    { durationMin: 2 }
  );
  const sp = applier.apply(engine, p);
  stepN(engine, 30);
  engine.updatePanel('pmv-s1', { diversionPct: 10 }); // operator, after the plan
  stepN(engine, 89, () => applier.tick(engine));
  assert.equal(applier.get(sp.id)?.status, 'active');
  stepN(engine, 1, () => applier.tick(engine));

  assert.equal(applier.get(sp.id)?.status, 'expired');
  assert.deepEqual(greensOf(engine, 'x'), greens, 'signal timing restored');
  assert.deepEqual(engine.getMetering(), {}, 'metering released');
  assert.equal(panelPct(engine, 'pmv-s1'), 10, 'operator setting kept');
  assert.ok(engine.getState().events.some((e) => /finalizado: 2 ajustes restaurados, 1 conservados/.test(e.message)));
});

test('T17/R9: two plans on one setting — the later wins and the earlier restore skips it', () => {
  const engine = smallEngine();
  const applier = new PlanApplier();
  const original = panelPct(engine, 'pmv-s2');
  const a = applier.apply(engine, plan('a', [{ kind: 'diversion', planId: 'rv', panels: [{ panelId: 'pmv-s2', diversionPct: 20 }] }], { durationMin: 1 }));
  const b = applier.apply(engine, plan('b', [{ kind: 'diversion', planId: 'rv', panels: [{ panelId: 'pmv-s2', diversionPct: 50 }] }], { durationMin: 2 }));
  stepN(engine, 60, () => applier.tick(engine));
  assert.equal(applier.get(a.id)?.status, 'expired');
  assert.equal(panelPct(engine, 'pmv-s2'), 50, 'later plan still in force');
  stepN(engine, 60, () => applier.tick(engine));
  assert.equal(applier.get(b.id)?.status, 'expired');
  assert.equal(panelPct(engine, 'pmv-s2'), original, 'back to the value before both plans');
});
