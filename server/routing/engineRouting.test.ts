import assert from 'node:assert/strict';
import test from 'node:test';
import type { DynamicMessagePanel, SimulationState } from '../../shared/types.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import { createRoutingState, effectivePanels } from './engineRouting.js';
import { twoPanelSeed } from './testNetworks.js';

const fixedNow = () => Date.UTC(2026, 10, 28, 8, 0, 0);

function engineOf(autoBalance: boolean, warmupSec = 300): PalmaTrafficEngine {
  const engine = new PalmaTrafficEngine(false, {
    now: fixedNow,
    network: twoPanelSeed(autoBalance),
    strictConservation: true,
  });
  for (let t = 0; t < warmupSec; t++) engine.step(1);
  return engine;
}

function eventSeq(state: SimulationState): number {
  return Math.max(0, ...state.events.map((e) => Number(e.id.replace('evt-', ''))));
}

function newEvents(state: SimulationState, after: number) {
  return state.events.filter((e) => Number(e.id.replace('evt-', '')) > after);
}

const panelFields = (p: DynamicMessagePanel) => ({
  id: p.id,
  diversionPct: p.diversionPct,
  autoBalance: p.autoBalance,
  activeMessage: p.activeMessage,
  primarySegmentId: p.primarySegmentId,
  alternativeSegmentId: p.alternativeSegmentId,
});

// T13 — R7
test('R7: creating a closure recomputes and applies the plan of an affected auto panel within 1 tick', () => {
  const engine = engineOf(true);
  const tick = engine.getState().tick;
  engine.createIncident({ linkId: 'x-t', type: 'closure', capacityFactor: 0 });

  for (const panelId of ['pmv-s1', 'pmv-s2']) {
    const entry = engine.getPanelPlan(panelId);
    assert.ok(entry, `${panelId} has a recomputed plan`);
    assert.ok(entry.atSimSec - tick <= 1);
  }
  const state = engine.getState();
  assert.equal(state.activePlans?.length, 1);
  const plan = state.activePlans![0];
  assert.equal(plan.targetLinkId, 'x-t');
  for (const s of plan.settings) {
    assert.ok(s.diversionPct > 0, `${s.panelId} diverts`);
    const route = plan.alternatives.find((r) => r.id === s.advertisedRouteId)!;
    assert.ok(!route.linkIds.includes('x-t'));
    assert.equal(state.panels.find((p) => p.id === s.panelId)!.diversionPct, s.diversionPct);
  }

  // The panels' flow now follows the plan; the closed link receives nothing.
  for (let t = 0; t < 90; t++) engine.step(1);
  const after = engine.getState();
  assert.ok(after.kpis.divertedVehiclesPerHour > 0);
  assert.equal(after.segments.find((s) => s.id === 'x-t')!.inflowPerMin, 0);
  // Auto-balance does not override the plan while it is applied.
  assert.equal(after.panels.find((p) => p.id === 'pmv-s1')!.diversionPct, plan.settings[0].diversionPct);
});

test('R7: an incident on a link of an applied plan primary route recomputes that plan within 1 tick', () => {
  const engine = engineOf(false);
  engine.createIncident({ linkId: 'x-t', type: 'closure', capacityFactor: 0 });
  const plan = engine.createPlan('x-t');
  assert.equal(engine.applyPlan(plan.id), 'ok');
  const tick = engine.getState().tick;
  engine.createIncident({ linkId: 's1-x', type: 'capacity', capacityFactor: 0.5 });
  const active = engine.getState().activePlans!;
  assert.equal(active.length, 1);
  assert.notEqual(active[0].id, plan.id, 'plan replaced by a fresh computation');
  assert.equal(active[0].targetLinkId, 'x-t');
  assert.ok(engine.getPanelPlan('pmv-s1')!.atSimSec - tick <= 1);
  // Removing the incident recomputes again.
  const incidentId = engine.getIncidents().find((i) => i.linkId === 's1-x')!.id;
  engine.removeIncident(incidentId);
  assert.notEqual(engine.getState().activePlans?.[0]?.id ?? 'none', active[0].id);
});

test('R7: operator-owned panels get a suggestion, not an automatic diversion', () => {
  const engine = engineOf(false);
  const before = engine.getState();
  const seq = eventSeq(before);
  engine.createIncident({ linkId: 'x-t', type: 'closure', capacityFactor: 0 });
  const state = engine.getState();
  assert.equal(state.activePlans?.length, 0);
  assert.deepEqual(state.panels.map(panelFields), before.panels.map(panelFields));
  assert.ok(newEvents(state, seq).some((e) => e.message.startsWith('Plan sugerido')));
});

// T17 — R12
test('R12: apply then revert sets and restores every panel in the same tick with one event each', () => {
  const engine = engineOf(false);
  engine.createIncident({ linkId: 'x-t', type: 'closure', capacityFactor: 0 });
  const plan = engine.createPlan('x-t');
  assert.equal(plan.settings.length, 2);
  assert.ok(plan.settings.every((s) => s.diversionPct > 0));

  const before = engine.getState();
  const tick = before.tick;
  let seq = eventSeq(before);
  assert.equal(engine.applyPlan(plan.id), 'ok');
  const applied = engine.getState();
  assert.equal(applied.tick, tick);
  const applyEvents = newEvents(applied, seq);
  assert.equal(applyEvents.length, 1);
  assert.ok(applyEvents[0].message.includes(plan.id));
  for (const s of plan.settings) {
    const panel = applied.panels.find((p) => p.id === s.panelId)!;
    assert.equal(panel.diversionPct, s.diversionPct);
    assert.equal(panel.activeMessage, s.message);
  }
  assert.deepEqual(
    applied.activePlans?.map((p) => p.id),
    [plan.id]
  );

  seq = eventSeq(applied);
  assert.equal(engine.revertPlan(plan.id), 'ok');
  const reverted = engine.getState();
  assert.equal(reverted.tick, tick);
  const revertEvents = newEvents(reverted, seq);
  assert.equal(revertEvents.length, 1);
  assert.ok(revertEvents[0].message.includes(plan.id));
  assert.deepEqual(reverted.panels.map(panelFields), before.panels.map(panelFields));
  assert.deepEqual(reverted.activePlans, []);
  assert.equal(engine.revertPlan(plan.id), 'not-applied');
  assert.equal(engine.applyPlan('plan-missing'), 'not-found');
});

test('R12: a plan applied more than 60 s after it was computed is stale', () => {
  const engine = engineOf(false);
  const plan = engine.createPlan('x-t');
  for (let t = 0; t < 61; t++) engine.step(1);
  assert.equal(engine.applyPlan(plan.id), 'stale');
  assert.deepEqual(engine.getState().activePlans, []);
});

test('R13: an applied plan puts the route name and minutes saved on the panel', () => {
  const engine = engineOf(false);
  engine.createIncident({ linkId: 'x-t', type: 'closure', capacityFactor: 0 });
  const plan = engine.createPlan('x-t');
  engine.applyPlan(plan.id);
  const panel = engine.getState().panels.find((p) => p.id === 'pmv-s1')!;
  const setting = plan.settings.find((s) => s.panelId === 'pmv-s1')!;
  const route = plan.alternatives.find((r) => r.id === setting.advertisedRouteId)!;
  assert.equal(panel.activeMessage, `${route.name.toUpperCase()} · AHORRA ${Math.round(setting.savingSec! / 60)} MIN`);
  assert.match(panel.activeMessage, /· AHORRA \d+ MIN$/);
});

// T20 — R15
test('R15: without plans, panels keep their own primary/alternative pair and behave as in FEAT-002', () => {
  const state = createRoutingState();
  const panels = twoPanelSeed(true).panels!;
  assert.equal(effectivePanels(state, panels), panels);

  // Applying and reverting a plan leaves the simulation exactly as an engine that never had one.
  const plain = new PalmaTrafficEngine(false, { now: fixedNow, strictConservation: true });
  const touched = new PalmaTrafficEngine(false, { now: fixedNow, strictConservation: true });
  for (let t = 0; t < 120; t++) {
    plain.step(1);
    touched.step(1);
  }
  const busiest = touched.getState().segments.reduce((a, b) => (b.currentLoadPct > a.currentLoadPct ? b : a));
  const plan = touched.createPlan(busiest.id);
  assert.equal(touched.applyPlan(plan.id), 'ok');
  assert.equal(touched.revertPlan(plan.id), 'ok');
  for (let t = 0; t < 120; t++) {
    plain.step(1);
    touched.step(1);
  }
  const a = plain.getState();
  const b = touched.getState();
  assert.deepEqual(b.totals, a.totals);
  assert.deepEqual(b.panels, a.panels);
  assert.deepEqual(
    b.segments.map((s) => [s.id, s.vehiclesOnLink, s.currentLoadPct]),
    a.segments.map((s) => [s.id, s.vehiclesOnLink, s.currentLoadPct])
  );
  assert.deepEqual(b.incidents, []);
});

test('R15: engine clone copies routing state independently', () => {
  const engine = engineOf(false, 30);
  engine.createIncident({ linkId: 'x-t', type: 'closure', capacityFactor: 0 });
  const copy = engine.clone();
  copy.removeIncident(engine.getIncidents()[0].id);
  assert.equal(engine.getIncidents().length, 1);
  assert.equal(copy.getIncidents().length, 0);
});
