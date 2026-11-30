/** FEAT-006 T18–T20 — autopilot opt-in, rollback on model mismatch, rate and manual limits (R10, R11, R12). */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { PlanGroup } from '../../shared/types.js';
import { formatMadridIso } from '../time/simClock.js';
import { PlanApplier } from './applier.js';
import { Autopilot } from './autopilot.js';
import { evaluate } from './evaluator.js';
import { group, panelPct, plan, smallEngine, stepN } from './testkit.js';

const divert = (id: string, panelId: string, pct: number, durationMin = 30) =>
  plan(id, [{ kind: 'diversion', planId: 'rv', panels: [{ panelId, diversionPct: pct }] }], { durationMin });
const meter = (id: string, maxVehPerMin: number, durationMin = 30) =>
  plan(id, [{ kind: 'metering', originId: 'local:s1:0', maxVehPerMin }], { durationMin });

test('T18/R10: enabled, the autopilot applies the top-ranked recommended plan and logs it as an autopilot action', () => {
  const engine = smallEngine();
  stepN(engine, 5);
  const now = engine.getState().tick;
  const g = group([divert('ok', 'pmv-s1', 20), divert('top', 'pmv-s2', 40), meter('weak', 10)], { ok: 92, top: 80, weak: 98 }, now);
  const applier = new PlanApplier();
  const pilot = new Autopilot({ enabled: true, applier, source: () => [g] });
  pilot.tick(engine);
  const active = applier.snapshot().active;
  assert.equal(active.length, 1);
  assert.equal(active[0].plan.id, 'top');
  assert.equal(active[0].source, 'autopilot');
  assert.equal(panelPct(engine, 'pmv-s2'), 40);
  assert.ok(engine.getState().events.some((e) => e.message.startsWith('Piloto automático: Plan top')));
  assert.equal(pilot.getStatus().applied, 1);
  assert.equal(pilot.getStatus().activePlans[0].id, 'top');
});

test('T18/R10: disabled, or with no recommended plan, the autopilot applies nothing', () => {
  const engine = smallEngine();
  const now = engine.getState().tick;
  const off = new Autopilot({ enabled: false, source: () => [group([divert('top', 'pmv-s2', 40)], { top: 50 }, now)] });
  stepN(engine, 120, () => off.tick(engine));
  assert.equal(off.getStatus().applied, 0);
  assert.equal(panelPct(engine, 'pmv-s2'), 0);

  const weak = new Autopilot({ enabled: true, source: () => [group([divert('w', 'pmv-s2', 40)], { w: 97 }, engine.getState().tick)] });
  weak.tick(engine);
  assert.equal(weak.getStatus().applied, 0);
  assert.match(weak.getStatus().lastDecision?.summary ?? '', /ningún plan mejora un 5 %/);
});

/** A real 10-minute evaluation of one metering plan, as the planner would publish it. */
function evaluatedGroup(engine: ReturnType<typeof smallEngine>, id: string): PlanGroup {
  const candidates = [meter(id, 30)];
  const r = evaluate(engine, candidates, 10, { minImprovement: -1 });
  return {
    bottleneckNodeId: 'x',
    evaluatedAtIso: engine.getSimDateTime(),
    evaluatedAtSimSec: engine.getState().tick,
    horizonMin: 10,
    candidates,
    baseline: r.baseline,
    results: r.results,
    wallMs: r.wallMs,
    truncated: r.truncated,
  };
}

test('T19/R11: demand doubled after apply → rollback at +10 min with measured and predicted logged', () => {
  const engine = smallEngine();
  stepN(engine, 60);
  const g = evaluatedGroup(engine, 'm');
  const applier = new PlanApplier();
  const pilot = new Autopilot({ enabled: true, applier, source: () => [g] });
  pilot.tick(engine);
  const [sp] = applier.snapshot().active;
  assert.equal(sp.plan.id, 'm');
  // Model mismatch: demand doubles right after the plan is applied.
  engine.addSurge({
    type: 'custom',
    label: 'Doble demanda',
    startIso: engine.getSimDateTime(),
    endIso: formatMadridIso(engine.getSimMs() + 3_600_000),
    originIds: ['s1', 's2'],
    multiplier: 2,
  });
  stepN(engine, 599, () => pilot.tick(engine));
  assert.equal(applier.get(sp.id)?.status, 'active', 'no rollback before 10 minutes');
  stepN(engine, 1, () => pilot.tick(engine));
  assert.equal(applier.get(sp.id)?.status, 'reverted');
  assert.deepEqual(engine.getMetering(), {}, 'metering removed');
  assert.equal(pilot.getStatus().rolledBack, 1);
  const msg = engine.getState().events.find((e) => e.message.includes('revierte'))?.message ?? '';
  const [, measured, predicted] = /medido ([\d.]+) veh·h vs previsto ([\d.]+) veh·h/.exec(msg) ?? [];
  assert.ok(measured && predicted, msg);
  assert.ok(Number(measured) > Number(predicted) * 1.15);
});

test('T19/R11: when the model matches, the plan is kept after the 10-minute check', () => {
  const engine = smallEngine();
  stepN(engine, 60);
  const g = evaluatedGroup(engine, 'm');
  const applier = new PlanApplier();
  const pilot = new Autopilot({ enabled: true, applier, source: () => [g] });
  pilot.tick(engine);
  const [sp] = applier.snapshot().active;
  stepN(engine, 600, () => pilot.tick(engine));
  assert.equal(applier.get(sp.id)?.status, 'active');
  assert.equal(pilot.getStatus().rolledBack, 0);
});

test('T20/R12: at most one plan per bottleneck in 15 simulated minutes', () => {
  const engine = smallEngine();
  const applier = new PlanApplier();
  // A fresh evaluation (new forecast, new plan ids) every decision.
  const source = () => {
    const t = engine.getState().tick;
    return [group([divert(`d~${t}`, 'pmv-s1', 30, 5)], { [`d~${t}`]: 80 }, t)];
  };
  const pilot = new Autopilot({ enabled: true, applier, source, decisionEverySec: 60 });
  pilot.tick(engine);
  assert.equal(pilot.getStatus().applied, 1);
  stepN(engine, 899, () => pilot.tick(engine));
  assert.equal(pilot.getStatus().applied, 1, 'none for 15 minutes');
  stepN(engine, 61, () => pilot.tick(engine));
  assert.equal(pilot.getStatus().applied, 2, 'allowed again after 15 minutes');
});

test('T20/R12: the autopilot never overrides a setting an operator changed in the last 15 minutes', () => {
  const engine = smallEngine();
  stepN(engine, 10);
  engine.updatePanel('pmv-s2', { diversionPct: 15 }); // operator
  const applier = new PlanApplier();
  const now = engine.getState().tick;
  const pilot = new Autopilot({
    enabled: true,
    applier,
    source: () => [group([divert('touches-s2', 'pmv-s2', 60), meter('meter', 20)], { 'touches-s2': 70, meter: 85 }, now)],
  });
  pilot.tick(engine);
  const [sp] = applier.snapshot().active;
  assert.equal(sp.plan.id, 'meter', 'the best plan touches the operator setting: the next one is used');
  assert.equal(panelPct(engine, 'pmv-s2'), 15);

  const only = new Autopilot({
    enabled: true,
    applier: new PlanApplier(),
    source: () => [group([divert('touches-s2b', 'pmv-s2', 60)], { 'touches-s2b': 70 }, engine.getState().tick)],
  });
  only.tick(engine);
  assert.equal(only.getStatus().applied, 0);
  assert.match(only.getStatus().lastDecision?.summary ?? '', /cambio manual/);
  assert.equal(panelPct(engine, 'pmv-s2'), 15);
});

test('T20/R12 (D6-1): the autopilot does not override a setting owned by an operator-approved or operator-scheduled plan', () => {
  const engine = smallEngine();
  stepN(engine, 10);
  const applier = new PlanApplier();
  // Operator approves a plan that sets pmv-s2 to 15 % (applied inside engine.asPlanner: no manual mark).
  applier.apply(engine, divert('op', 'pmv-s2', 15, 5), { operator: 'Ana', source: 'operator' });
  assert.equal(panelPct(engine, 'pmv-s2'), 15);
  assert.equal(engine.lastManualChange('panel:pmv-s2'), undefined, 'no manual mark at apply time (R9 restore)');
  stepN(engine, 60);
  const pilot = new Autopilot({
    enabled: true,
    applier,
    source: () => [group([divert('auto-s2', 'pmv-s2', 60)], { 'auto-s2': 70 }, engine.getState().tick)],
  });
  pilot.tick(engine);
  assert.equal(pilot.getStatus().applied, 0);
  assert.equal(panelPct(engine, 'pmv-s2'), 15, 'the operator plan keeps the panel');
  assert.match(pilot.getStatus().lastDecision?.summary ?? '', /cambio manual/);

  // R9 still holds: the operator plan expires and restores the original value.
  stepN(engine, 5 * 60, () => applier.tick(engine));
  assert.equal(panelPct(engine, 'pmv-s2'), 0);

  // Operator-scheduled plan, once applied, is protected too.
  const sched = new PlanApplier();
  sched.schedule(engine, divert('op-later', 'pmv-s1', 25, 30), formatMadridIso(engine.getSimMs() + 30_000), { source: 'operator' });
  stepN(engine, 31, () => sched.tick(engine));
  assert.equal(panelPct(engine, 'pmv-s1'), 25);
  const pilot2 = new Autopilot({
    enabled: true,
    applier: sched,
    source: () => [group([divert('auto-s1', 'pmv-s1', 70)], { 'auto-s1': 60 }, engine.getState().tick)],
  });
  pilot2.tick(engine);
  assert.equal(pilot2.getStatus().applied, 0);
  assert.equal(panelPct(engine, 'pmv-s1'), 25);
});
