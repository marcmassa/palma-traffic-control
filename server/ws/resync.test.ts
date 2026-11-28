/**
 * FEAT-007 R11 (T16): the client store detects a dropped delta, asks for a
 * resync, ignores deltas until the new init and recovers to the full state.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { StateStore } from '../../client/src/net/stateStore.js';
import type { SimulationState } from '../../shared/types.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import { Hub, type HubSocket } from './hub.js';
import { composeState, splitState } from './protocol.js';

const roundTrip = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

test('R11: a dropped delta → resync request, deltas ignored until init, then the full state again', () => {
  const engine = new PalmaTrafficEngine(false, { now: () => 0 });
  const hub = new Hub({ snapshot: () => engine.getState() });
  const states: SimulationState[] = [];
  const toServer: string[] = [];
  let dropNext = false;
  let dropped = 0;

  // Server → client link that can lose one message; client → server goes through the hub.
  const socket: HubSocket = {
    readyState: 1,
    bufferedAmount: 0,
    send: (data) => {
      if (dropNext) {
        dropNext = false;
        dropped++;
        return;
      }
      store.handleMessage(data);
    },
    close: () => {},
  };
  const store = new StateStore({
    send: (data) => {
      toServer.push(data);
      hub.handleMessage(socket, data);
    },
    onState: (s) => states.push(s),
  });

  hub.add(socket, true);
  assert.equal(store.stats.inits, 1);
  for (let i = 0; i < 3; i++) {
    engine.step(1);
    hub.broadcast();
  }
  assert.equal(store.stats.deltas, 3);

  // Lose one delta: the next one has a gap, the store asks for a resync and the hub answers init.
  engine.step(1);
  dropNext = true;
  hub.broadcast();
  assert.equal(dropped, 1);
  engine.step(1);
  hub.broadcast();
  assert.deepEqual(toServer, ['{"type":"resync"}'], 'exactly one resync request');
  assert.equal(store.stats.resyncRequests, 1);
  assert.equal(store.stats.inits, 2, 'the hub answered with a new init');
  assert.equal(store.waitingForInit, false);

  for (let i = 0; i < 3; i++) {
    engine.step(1);
    hub.broadcast();
  }
  const expected = splitState(engine.getState());
  assert.deepEqual(roundTrip(store.state), roundTrip(composeState(expected.network, expected.dynamic)), 'recovered to the full state');
  assert.equal(states.at(-1), store.state);
});

test('R11: while waiting for init every delta is ignored', () => {
  const sent: string[] = [];
  const store = new StateStore({ send: (d) => sent.push(d), onState: () => {} });
  const engine = new PalmaTrafficEngine(false, { now: () => 0 });
  const { network, dynamic } = splitState(engine.getState());
  store.handleMessage(JSON.stringify({ type: 'delta', seq: 1, patch: {} }));
  assert.equal(store.state, null, 'a delta before any init is ignored');
  store.handleMessage(JSON.stringify({ type: 'init', seq: 5, network, state: dynamic }));
  assert.equal(store.state?.tick, engine.getState().tick);
  store.handleMessage(JSON.stringify({ type: 'delta', seq: 8, patch: { meta: { tick: 99 } } }));
  assert.equal(sent.length, 1, 'gap → resync');
  store.handleMessage(JSON.stringify({ type: 'delta', seq: 6, patch: { meta: { tick: 42 } } }));
  store.handleMessage(JSON.stringify({ type: 'delta', seq: 7, patch: { meta: { tick: 43 } } }));
  assert.notEqual(store.state?.tick, 42, 'deltas ignored until the new init');
  assert.equal(sent.length, 1, 'no repeated resync while waiting');
  store.handleMessage(JSON.stringify({ type: 'init', seq: 9, network, state: dynamic }));
  store.handleMessage(JSON.stringify({ type: 'delta', seq: 10, patch: { meta: { tick: 44 } } }));
  assert.equal(store.state?.tick, 44);
  store.handleMessage('garbage');
  assert.equal(store.stats.ignored, 5, 'pre-init, gap, two while waiting, malformed');
});
