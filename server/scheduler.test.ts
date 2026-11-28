/**
 * FEAT-007 scheduler tests: broadcasts ≤ 2/s at 5× with ticks keeping pace
 * (T19, fake clock) and backlog drop after a blocked event loop (T21).
 */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { WebSocket } from 'ws';
import { createServer } from './index.js';
import { Scheduler, type SchedulerClock } from './scheduler.js';
import { PalmaTrafficEngine } from './trafficEngine.js';

/** Virtual monotonic clock: `advance` fires due timers in order; `block` moves time without firing. */
class FakeClock implements SchedulerClock {
  private t = 1000;
  private seq = 0;
  private timers = new Map<number, { at: number; fn: () => void }>();
  now(): number {
    return this.t;
  }
  setTimeout(fn: () => void, ms: number): unknown {
    const id = ++this.seq;
    this.timers.set(id, { at: this.t + Math.max(0, ms), fn });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }
  /** Event loop stalled: time passes, nothing runs. */
  block(ms: number): void {
    this.t += ms;
  }
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | undefined;
      for (const entry of this.timers) if (entry[1].at <= end && (!next || entry[1].at < next[1].at)) next = entry;
      if (!next) break;
      this.timers.delete(next[0]);
      this.t = Math.max(this.t, next[1].at);
      next[1].fn();
    }
    this.t = end;
  }
}

test('R14: at 5× the engine keeps pace and broadcasts stay ≤ 2 per real second', () => {
  const clock = new FakeClock();
  const engine = new PalmaTrafficEngine(false, { now: () => 0 });
  engine.setSpeedMultiplier(5);
  const broadcastTimes: number[] = [];
  const scheduler = new Scheduler(
    () => {
      for (let i = 0; i < engine.getState().speedMultiplier; i++) engine.step(1);
    },
    { clock, broadcast: () => broadcastTimes.push(clock.now()) }
  );
  const start = engine.getState().tick;
  scheduler.start();
  clock.advance(60_000);
  scheduler.stop();

  assert.equal(engine.getState().tick - start, 300, '60 real seconds at 5× = 300 simulated seconds');
  assert.equal(scheduler.stats.ticks, 60);
  assert.ok(broadcastTimes.length <= 120, `${broadcastTimes.length} broadcasts in 60 s`);
  assert.ok(broadcastTimes.length >= 119, 'one broadcast every 500 ms');
  for (let i = 2; i < broadcastTimes.length; i++) {
    assert.ok(broadcastTimes[i] - broadcastTimes[i - 2] >= 1000, 'never 3 broadcasts within one second');
  }
});

test('R14: ticks are drift-corrected — late timers catch up without drifting', () => {
  const clock = new FakeClock();
  let ticks = 0;
  const scheduler = new Scheduler(() => ticks++, { clock });
  scheduler.start();
  // Timers only get to run every 1.25 s: each firing runs the ticks owed since the start,
  // so after 12.5 s exactly 12 ticks ran (a naive one-tick-per-firing loop would have 10).
  for (let s = 0; s < 10; s++) {
    clock.block(1250);
    clock.advance(0);
  }
  assert.equal(ticks, 12);
  scheduler.stop();
  clock.advance(5000);
  assert.equal(ticks, 12, 'stop() cancels the timers');
});

test('R16: a blocked event loop for 8 s drops the backlog, logs the lag and continues from now', () => {
  const clock = new FakeClock();
  let ticks = 0;
  const lags: Array<{ lagSec: number; dropped: number }> = [];
  const scheduler = new Scheduler(() => ticks++, { clock, onLag: (lagSec, dropped) => lags.push({ lagSec, dropped }) });
  scheduler.start();
  clock.advance(3000);
  assert.equal(ticks, 3);
  clock.block(8000);
  clock.advance(0);
  assert.equal(lags.length, 1, 'one lag event');
  assert.equal(lags[0].lagSec, 8);
  assert.equal(lags[0].dropped, 7);
  assert.equal(ticks, 4, 'only one tick run for the whole backlog');
  clock.advance(5000);
  assert.equal(ticks, 9, 'back to one tick per second from the current time');
  assert.equal(scheduler.stats.droppedTicks, 7);

  // A 4 s stall is within the 5 s budget: caught up, nothing dropped.
  clock.block(4000);
  clock.advance(0);
  assert.equal(ticks, 13);
  assert.equal(lags.length, 1);
  scheduler.stop();
});

test('R16: in the server, an 8 s stall logs a lag event in the engine and does not replay the backlog', async () => {
  const engine = new PalmaTrafficEngine(false, { now: () => 0 });
  const srv = createServer({ engine, tick: true });
  const warn = console.warn;
  const warnings: string[] = [];
  console.warn = (msg: string) => void warnings.push(String(msg));
  try {
    await new Promise((r) => setTimeout(r, 1100));
    const before = engine.getState().tick;
    const until = performance.now() + 8000;
    while (performance.now() < until) {
      // Busy-wait: the event loop is blocked.
    }
    await new Promise((r) => setTimeout(r, 300));
    const after = engine.getState().tick;
    assert.ok(after - before <= 2, `backlog dropped: advanced ${after - before} s, not 8`);
    const lagEvent = engine.getState().events.find((e) => /retrasada/.test(e.message));
    assert.ok(lagEvent, 'lag event in the engine log');
    assert.match(lagEvent.message, /\b[89] s\b/);
    assert.ok(warnings.some((w) => /retrasada/.test(w)), 'lag logged on the console');
    assert.equal(srv.scheduler?.stats.lagEvents, 1);
  } finally {
    console.warn = warn;
    await srv.close();
  }
});

test('R14: through the real server at 5×, a v2 client gets at most 2 messages per second', async () => {
  const engine = new PalmaTrafficEngine(false, { now: () => 0 });
  engine.setSpeedMultiplier(5);
  const srv = createServer({ engine, tick: true });
  await new Promise<void>((resolve) => srv.http.listen(0, '127.0.0.1', resolve));
  const { port } = srv.http.address() as AddressInfo;
  try {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?v=2`);
    const types: string[] = [];
    ws.on('message', (raw) => types.push((JSON.parse(String(raw)) as { type: string }).type));
    await new Promise((r) => ws.once('open', r));
    const startTick = engine.getState().tick;
    await new Promise((r) => setTimeout(r, 3000));
    const deltas = types.filter((t) => t === 'delta').length;
    assert.equal(types[0], 'init');
    assert.ok(deltas <= 6, `${deltas} deltas in 3 s`);
    assert.ok(deltas >= 2, 'deltas keep flowing');
    assert.ok(engine.getState().tick - startTick >= 10, 'engine advances 5 s per real second');
    ws.close();
  } finally {
    await srv.close();
  }
});
