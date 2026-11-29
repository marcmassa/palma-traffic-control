/** FEAT-003 controller unit tests: state machine and actuated / max-pressure decisions. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { SeededRng } from '../network/rng.js';
import { actuatedController } from './actuated.js';
import {
  ACTUATION_LIMITS,
  advanceSignal,
  AMBER_SEC,
  clampActuation,
  createSignalState,
  DEFAULT_ACTUATION,
  type PhaseDemand,
  requestPhase,
  type SignalTransition,
} from './controller.js';
import { controllerFor } from './index.js';
import { maxPressureController } from './maxPressure.js';
import { makeNode, runNode } from './testkit.js';

const endOf = (transitions: SignalTransition[]) => transitions.find((t) => t.kind === 'end-green');
const greenOf = (transitions: SignalTransition[]) => transitions.find((t) => t.kind === 'green');

test('R1: controllerFor maps every mode to its controller', () => {
  assert.equal(controllerFor('actuated'), actuatedController);
  assert.equal(controllerFor('adaptive'), maxPressureController);
  assert.ok(controllerFor('manual'));
  assert.ok(controllerFor('green-wave'));
});

test('R4: an actuated or adaptive green never ends before min green (200 random seeds)', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const rng = new SeededRng(seed);
    for (const controller of [actuatedController, maxPressureController]) {
      const n = 2 + Math.floor(rng.next() * 2);
      const phases = Array.from({ length: n }, () => {
        const min = 5 + Math.floor(rng.next() * 15);
        return { min, max: min + 5 + Math.floor(rng.next() * 40), green: min + Math.floor(rng.next() * 10) };
      });
      const node = makeNode(`n${seed}`, phases);
      node.actuation = clampActuation({ gapSec: 1 + rng.next() * 9, maxRedSec: 30 + rng.next() * 100 });
      const { transitions, timeline } = runNode(
        node,
        controller,
        () => ({
          queue: rng.next() < 0.4 ? 0 : rng.next() * 20,
          secondsSinceArrival: rng.next() < 0.5 ? 0 : rng.next() * 12,
          downstreamFull: rng.next() < 0.1,
          pressure: rng.next() * 30 - 5,
        }),
        400
      );
      for (const tr of transitions.filter((t) => t.kind === 'end-green')) {
        const elapsed = timeline[tr.atSec - 1].elapsed;
        const min = node.phases[tr.fromPhase].minGreenSeconds;
        assert.ok(elapsed >= min, `seed ${seed}: phase ${tr.fromPhase} ended after ${elapsed}s < min ${min}s`);
      }
    }
  }
});

test('R5: arrivals stop → green gaps out at min green + gap when the other phase has demand', () => {
  const node = makeNode('gap', [{ min: 10, max: 60 }, { min: 10, max: 60 }]);
  const lastArrival = 10;
  const { transitions } = runNode(
    node,
    actuatedController,
    (t, i) => (i === 0 ? { queue: 0, secondsSinceArrival: t <= lastArrival ? 0 : t - lastArrival } : { queue: 6 }),
    80
  );
  const end = endOf(transitions);
  assert.ok(end);
  assert.equal(end.reason, 'gap-out');
  assert.equal(end.atSec, lastArrival + DEFAULT_ACTUATION.gapSec);
  assert.equal(greenOf(transitions)?.reason, 'gap-out', 'R15: the switch records gap-out');
  assert.equal(node.lastSwitchReason, 'gap-out');
});

test('R5: no gap-out while the queue is not empty', () => {
  const node = makeNode('gapq', [{ min: 10, max: 60 }, { min: 10, max: 60 }]);
  const { transitions } = runNode(node, actuatedController, (_t, i) => ({ queue: i === 0 ? 4 : 6 }), 80);
  assert.equal(endOf(transitions)?.reason, 'max-out');
});

test('R6: continuous arrivals on both sides → green ends at max green (max-out)', () => {
  const node = makeNode('max', [{ min: 10, max: 45 }, { min: 10, max: 40 }]);
  const { transitions } = runNode(node, actuatedController, () => ({ queue: 8, secondsSinceArrival: 0 }), 200);
  const end = endOf(transitions);
  assert.ok(end);
  assert.equal(end.reason, 'max-out');
  assert.equal(end.atSec, 45);
  assert.equal(greenOf(transitions)?.reason, 'max-out');
});

test('R7: a phase that waited max red is served next even with lower demand (actuated and adaptive)', () => {
  for (const controller of [actuatedController, maxPressureController]) {
    const node = makeNode('red', [{ min: 10, max: 200, green: 200 }, { min: 10, max: 60 }, { min: 10, max: 60 }]);
    node.actuation = clampActuation({ maxRedSec: 30 });
    const { transitions } = runNode(
      node,
      controller,
      (t, i) => {
        if (i === 0) return { queue: 10, secondsSinceArrival: 0, pressure: 100 };
        if (i === 1) return t > 20 ? { queue: 50, secondsSinceArrival: 0, pressure: 50 } : { queue: 0 };
        return { queue: 1, secondsSinceArrival: 0, pressure: 1 };
      },
      120,
      (tr) => tr.kind === 'green'
    );
    const end = endOf(transitions);
    const green = greenOf(transitions);
    assert.equal(end?.reason, 'max-red');
    assert.equal(end?.atSec, 30, 'green ends as soon as phase 2 reaches 30 s of red');
    assert.equal(green?.toPhase, 2, 'phase 2 (lower demand, longest wait) is next');
    assert.equal(green?.reason, 'max-red');
  }
});

test('R8: clearance is AMBER 3 s then ALL_RED allRedSec; zero all-red goes straight to green', () => {
  for (const allRedSec of [2, 4, 0]) {
    const node = makeNode('clr', [{ min: 10, max: 30 }, { min: 10, max: 30 }]);
    node.actuation = clampActuation({ allRedSec });
    const { timeline, transitions } = runNode(node, actuatedController, () => ({ queue: 5, secondsSinceArrival: 0 }), 80);
    const end = endOf(transitions)!;
    const colors = timeline.slice(end.atSec - 1, end.atSec - 1 + AMBER_SEC + allRedSec + 1).map((s) => s.color);
    assert.deepEqual(colors, [
      ...Array(AMBER_SEC).fill('AMBER'),
      ...Array(allRedSec).fill('ALL_RED'),
      'GREEN',
    ]);
    assert.equal(timeline[end.atSec - 1 + AMBER_SEC + allRedSec].phase, 1);
  }
});

test('R8 + R2: a held green inserts no clearance', () => {
  const node = makeNode('hold', [{ min: 10, max: 30 }, { min: 10, max: 30 }]);
  const { timeline, transitions } = runNode(
    node,
    actuatedController,
    (_t, i) => (i === 0 ? { queue: 2, secondsSinceArrival: 0 } : { queue: 0 }),
    300
  );
  assert.equal(transitions.length, 0);
  assert.ok(timeline.every((s) => s.color === 'GREEN' && s.phase === 0));
  assert.ok(timeline[timeline.length - 1].elapsed > 30, 'held past max green');
});

const noDemand = (n: number): PhaseDemand[] =>
  Array.from({ length: n }, () => ({
    queue: 0,
    secondsSinceArrival: 1e6,
    redWaitSec: 0,
    downstreamFull: false,
    pressure: 0,
    hasDemand: false,
  }));

test('R8: an operator phase request runs AMBER 3 s → ALL_RED → requested green, then holds it', () => {
  for (const controller of [actuatedController, maxPressureController, controllerFor('manual')]) {
    const node = makeNode('req', [{ min: 10, max: 30 }, { min: 10, max: 30 }, { min: 10, max: 30 }]);
    const state = createSignalState(node);
    const first = requestPhase(node, state, 2, 25, 'manual', 0);
    assert.equal(first?.kind, 'end-green');
    assert.equal(node.signalColor, 'AMBER', 'no instant switch');
    assert.equal(node.activePhaseIndex, 0);
    assert.equal(node.requestedPhaseIndex, 2);
    const colors: string[] = [];
    for (let t = 1; t <= AMBER_SEC + 2 + 24; t++) {
      advanceSignal(node, state, controller, noDemand(3), 1, t);
      colors.push(`${node.signalColor}:${node.activePhaseIndex}`);
    }
    assert.deepEqual(colors.slice(0, AMBER_SEC + 2), ['AMBER:0', 'AMBER:0', 'ALL_RED:0', 'ALL_RED:0', 'GREEN:2']);
    assert.ok(colors.slice(AMBER_SEC + 1).every((c) => c === 'GREEN:2'), 'requested green held for its hold time');
    assert.equal(node.lastSwitchReason, 'manual');
    assert.equal(node.requestedPhaseIndex, undefined);
  }
});

test('R8: requesting the active green holds it without clearance; a request during clearance retargets it', () => {
  const node = makeNode('same', [{ min: 10, max: 30 }, { min: 10, max: 30 }, { min: 10, max: 30 }]);
  const state = createSignalState(node);
  assert.equal(requestPhase(node, state, 0, 40, 'manual', 0), null);
  assert.equal(node.signalColor, 'GREEN');
  assert.equal(state.forcedGreenSec, 40);
  requestPhase(node, state, 1, 0, 'manual', 0);
  advanceSignal(node, state, actuatedController, noDemand(3), 1, 1);
  requestPhase(node, state, 2, 0, 'fixed', 1);
  assert.equal(node.signalColor, 'AMBER', 'clearance keeps running');
  for (let t = 2; t <= AMBER_SEC + 2; t++) advanceSignal(node, state, actuatedController, noDemand(3), 1, t);
  assert.equal(node.signalColor, 'GREEN');
  assert.equal(node.activePhaseIndex, 2);
});

test('R3: actuated skips the empty middle phase and records skip', () => {
  const node = makeNode('skip', [{ min: 10, max: 30 }, { min: 10, max: 30 }, { min: 10, max: 30 }]);
  const { transitions } = runNode(node, actuatedController, (_t, i) => ({ queue: i === 1 ? 0 : 5, secondsSinceArrival: 0 }), 200);
  const greens = transitions.filter((t) => t.kind === 'green');
  assert.ok(greens.length >= 3);
  assert.ok(greens.every((g) => g.toPhase !== 1), 'phase 1 never gets green');
  assert.equal(greens[0].toPhase, 2);
  assert.equal(greens[0].reason, 'skip');
});

test('R3/Q1: a pedestrian phase is never skipped (detectors report it as a call)', async () => {
  const { isPedestrianPhase } = await import('./detectors.js');
  const node = makeNode('ped', [{ min: 10, max: 30 }, { min: 8, max: 20, name: 'Vianants / Bus EMT' }]);
  assert.equal(isPedestrianPhase(node.phases[1]), true);
  assert.equal(isPedestrianPhase(node.phases[0]), false);
});

test('R10: actuated does not select a phase whose downstream links are all full', () => {
  const node = makeNode('full', [{ min: 10, max: 30 }, { min: 10, max: 30 }, { min: 10, max: 30 }]);
  const { transitions } = runNode(
    node,
    actuatedController,
    (_t, i) => ({ queue: 5, secondsSinceArrival: 0, downstreamFull: i === 1 }),
    35,
    (t) => t.kind === 'green'
  );
  assert.equal(greenOf(transitions)?.toPhase, 2);
});

test('R12: clampActuation clamps to gap 1–10, all-red 0–5, max red 30–300 and ignores non-numbers', () => {
  assert.deepEqual(clampActuation({ gapSec: 99, allRedSec: -3, maxRedSec: 1000 }), { gapSec: 10, allRedSec: 0, maxRedSec: 300 });
  assert.deepEqual(clampActuation({ gapSec: 0.2, allRedSec: 9, maxRedSec: 5 }), { gapSec: 1, allRedSec: 5, maxRedSec: 30 });
  assert.deepEqual(clampActuation({ gapSec: 'x', allRedSec: Number.NaN }), DEFAULT_ACTUATION);
  assert.deepEqual(ACTUATION_LIMITS.gapSec, [1, 10]);
});

test('R15: each switch carries the expected reason', () => {
  const cases: Array<{ name: string; expect: string; run: () => string | undefined }> = [
    {
      name: 'gap-out',
      expect: 'gap-out',
      run: () => {
        const node = makeNode('r1', [{ min: 10, max: 60 }, { min: 10, max: 60 }]);
        runNode(node, actuatedController, (_t, i) => (i === 0 ? { queue: 0 } : { queue: 3 }), 40, (t) => t.kind === 'green');
        return node.lastSwitchReason;
      },
    },
    {
      name: 'max-out',
      expect: 'max-out',
      run: () => {
        const node = makeNode('r2', [{ min: 10, max: 20 }, { min: 10, max: 20 }]);
        runNode(node, actuatedController, () => ({ queue: 9, secondsSinceArrival: 0 }), 40, (t) => t.kind === 'green');
        return node.lastSwitchReason;
      },
    },
    {
      name: 'skip',
      expect: 'skip',
      run: () => {
        const node = makeNode('r3', [{ min: 10, max: 20 }, { min: 10, max: 20 }, { min: 10, max: 20 }]);
        runNode(node, actuatedController, (_t, i) => ({ queue: i === 1 ? 0 : 9, secondsSinceArrival: 0 }), 40, (t) => t.kind === 'green');
        return node.lastSwitchReason;
      },
    },
    {
      name: 'max-red',
      expect: 'max-red',
      run: () => {
        const node = makeNode('r4', [{ min: 10, max: 200 }, { min: 10, max: 20 }]);
        node.actuation = clampActuation({ maxRedSec: 30 });
        runNode(node, actuatedController, () => ({ queue: 9, secondsSinceArrival: 0 }), 60, (t) => t.kind === 'green');
        return node.lastSwitchReason;
      },
    },
    {
      name: 'pressure',
      expect: 'pressure',
      run: () => {
        const node = makeNode('r5', [{ min: 10, max: 60, green: 15 }, { min: 10, max: 60 }]);
        runNode(node, maxPressureController, (_t, i) => ({ queue: 5, pressure: i === 0 ? 1 : 20 }), 40, (t) => t.kind === 'green');
        return node.lastSwitchReason;
      },
    },
  ];
  for (const c of cases) assert.equal(c.run(), c.expect, c.name);
});
