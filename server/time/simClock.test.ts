/** FEAT-005 T11, T12, T17 — simulated clock, day type, clock jump (R1, R2, R7). */
import assert from 'node:assert/strict';
import test from 'node:test';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import { holidayName } from './holidays.js';
import { parseSimIso, SimClock } from './simClock.js';

const fixedNow = () => Date.UTC(2026, 5, 17, 6, 0, 0);

test('T11/R1: the clock advances by exactly the tick seconds and prints Europe/Madrid ISO', () => {
  const clock = new SimClock('2026-06-17T08:15:00');
  assert.equal(clock.iso, '2026-06-17T08:15:00+02:00');
  const start = clock.ms;
  for (let i = 0; i < 90; i++) clock.advance(1);
  clock.advance(2.5);
  assert.equal(clock.ms - start, 92_500);
  assert.equal(clock.iso, '2026-06-17T08:16:32+02:00');
  assert.equal(clock.label, '08:16');
  clock.advance(-5);
  clock.advance(Number.NaN);
  assert.equal(clock.ms - start, 92_500, 'non-positive advances are ignored');
});

test('T11/R1: ISO output follows the spring-forward and fall-back DST changes', () => {
  const spring = new SimClock('2026-03-29T01:59:30');
  assert.equal(spring.iso, '2026-03-29T01:59:30+01:00');
  spring.advance(60);
  assert.equal(spring.iso, '2026-03-29T03:00:30+02:00', '02:00 CET jumps to 03:00 CEST');

  const autumn = new SimClock('2026-10-25T02:59:30+02:00');
  autumn.advance(60);
  assert.equal(autumn.iso, '2026-10-25T02:00:30+01:00', '03:00 CEST falls back to 02:00 CET');
  autumn.advance(3600);
  assert.equal(autumn.iso, '2026-10-25T03:00:30+01:00');
});

test('T11/R1: the engine clock advances with step() and is published in the state', () => {
  const engine = new PalmaTrafficEngine(false, { now: fixedNow, startIso: '2026-06-17T08:15:00' });
  const before = engine.getSimMs();
  for (let i = 0; i < 45; i++) engine.step(1);
  engine.step(3);
  assert.equal(engine.getSimMs() - before, 48_000);
  const state = engine.getState();
  assert.equal(state.simDateTime, '2026-06-17T08:15:48+02:00');
  assert.equal(state.simTimeLabel, '08:15');
});

test('T11/R1: parseSimIso accepts local, Z and offset forms and rejects invalid dates', () => {
  assert.equal(parseSimIso('2026-06-17T06:15:00Z'), parseSimIso('2026-06-17T08:15:00'));
  assert.equal(parseSimIso('2026-06-17T08:15:00+02:00'), parseSimIso('2026-06-17T08:15'));
  for (const bad of ['2026-02-30T10:00', '2026-13-01T10:00', 'tomorrow', 42, '2026-06-17 08:15']) {
    assert.ok(Number.isNaN(parseSimIso(bad)), String(bad));
  }
});

test('T12/R2: day type of a weekday, a Saturday, a Sunday and 1 March', () => {
  assert.equal(new SimClock('2026-06-17T12:00').dayType, 'weekday');
  assert.equal(new SimClock('2026-06-20T12:00').dayType, 'saturday');
  assert.equal(new SimClock('2026-06-21T12:00').dayType, 'sunday-holiday');
  // 1 March 2027 is a Monday: Dia de les Illes Balears.
  assert.equal(new SimClock('2027-03-01T12:00').dayType, 'sunday-holiday');
  assert.equal(holidayName('2027-03-01'), 'Dia de les Illes Balears');
  assert.equal(new SimClock('2026-01-20T09:00').dayType, 'sunday-holiday', 'Sant Sebastià in Palma');
  assert.equal(new SimClock('2026-04-03T09:00').dayType, 'sunday-holiday', 'Good Friday 2026');
  // Local date decides: 23:30 UTC on Friday is already Saturday in Madrid.
  assert.equal(new SimClock('2026-06-19T23:30:00Z').dayType, 'saturday');
  const engine = new PalmaTrafficEngine(false, { now: fixedNow, startIso: '2027-03-01T08:00' });
  assert.equal(engine.getState().dayType, 'sunday-holiday');
});

test('T17/R7: a clock jump keeps the vehicles in the network', () => {
  const engine = new PalmaTrafficEngine(false, { now: fixedNow });
  for (let i = 0; i < 120; i++) engine.step(1);
  const before = engine.getTotals();
  engine.setClock('2026-12-24T03:00:00');
  const after = engine.getTotals();
  assert.equal(after.inNetwork, before.inNetwork);
  assert.equal(after.entered, before.entered);
  assert.equal(after.exited, before.exited);
  assert.equal(engine.getState().simDateTime, '2026-12-24T03:00:00+01:00');
  assert.throws(() => engine.setClock('not-a-date'), RangeError);
  assert.equal(engine.getState().simDateTime, '2026-12-24T03:00:00+01:00', 'invalid jumps change nothing');
});
