import assert from 'node:assert/strict';
import test from 'node:test';
import { PalmaTrafficEngine } from './trafficEngine.js';

test('initializes Palma de Mallorca network with 8 intersections and 12 corridors', () => {
  const engine = new PalmaTrafficEngine(false);
  const state = engine.getState();

  assert.equal(state.intersections.length, 8);
  assert.equal(state.segments.length, 12);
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
  const nextPhaseNode = engine.getState().intersections[0];
  assert.equal(nextPhaseNode.signalColor, 'GREEN');
  assert.equal(nextPhaseNode.activePhaseIndex, (initialPhase + 1) % initialNode.phases.length);
});

test('manual timing update clamps green seconds and switches active phase when requested', () => {
  const engine = new PalmaTrafficEngine(false);
  const updated = engine.updateIntersectionTiming('pm-arago', {
    phaseDurations: { 'ara-in': 54, 'ara-ring': 5 },
    cycleOffsetSeconds: 18,
    activePhaseIndex: 1,
  });

  assert.ok(updated);
  assert.equal(updated.phases[0].greenSeconds, 54);
  assert.equal(updated.phases[1].greenSeconds, updated.phases[1].minGreenSeconds);
  assert.equal(updated.cycleOffsetSeconds, 18);
  assert.equal(updated.activePhaseIndex, 1);
  assert.equal(updated.signalColor, 'GREEN');
});

test('bottleneck flush and optimize reduce queue pressure over simulation window', () => {
  const baselineEngine = new PalmaTrafficEngine(false);
  const optimizedEngine = new PalmaTrafficEngine(false);

  optimizedEngine.optimizeBottlenecks();
  optimizedEngine.triggerBottleneckFlush('pm-arago');

  for (let i = 0; i < 60; i++) {
    baselineEngine.step(1);
    optimizedEngine.step(1);
  }

  const baseState = baselineEngine.getState();
  const optState = optimizedEngine.getState();

  assert.equal(optState.mode, 'adaptive');
  assert.ok(
    optState.kpis.totalQueuedVehicles <= baseState.kpis.totalQueuedVehicles,
    `Expected optimized queue (${optState.kpis.totalQueuedVehicles}) <= baseline (${baseState.kpis.totalQueuedVehicles})`
  );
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
  assert.equal(auditorium.activePhaseIndex, 0);
});
