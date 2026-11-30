/** FEAT-005 T13, T14, T15, T18 — demand profiles, surge calendar, scenario presets (R3, R4, R5, R8). */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Surge, TrafficScenarioId } from '../../shared/types.js';
import { SCENARIO_PRESETS } from '../palmaNetwork.js';
import { SimClock } from '../time/simClock.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import {
  compileCalendar,
  demandMultiplier,
  SAMPLE_CALENDAR,
  SURGE_TYPES,
  surgeMultiplier,
  SurgeValidationError,
  validateSurge,
} from './calendar.js';
import { DAY_TYPES, DEMAND_PROFILES, profileMultiplier, profileValue } from './profiles.js';

const fixedNow = () => Date.UTC(2026, 5, 17, 6, 0, 0);

test('T13/R3: every group and day type has 96 positive quarter-hour bins', () => {
  for (const [group, byDay] of Object.entries(DEMAND_PROFILES)) {
    for (const day of DAY_TYPES) {
      const bins = byDay[day];
      assert.equal(bins.length, 96, `${group}/${day}`);
      assert.ok(bins.every((v) => v > 0 && v < 3), `${group}/${day} within (0, 3)`);
    }
  }
  const weekday = DEMAND_PROFILES.urban.weekday;
  assert.ok(weekday[8 * 4 + 1] > weekday[3 * 4] * 3, 'weekday 08:15 peak ≫ 03:00 night');
});

test('T13/R3: the multiplier interpolates linearly between quarter-hours', () => {
  const bins = DEMAND_PROFILES.urban.weekday;
  const q = 8 * 4; // 08:00
  assert.equal(profileValue(bins, 8 * 60), bins[q]);
  assert.equal(profileValue(bins, 8 * 60 + 15), bins[q + 1]);
  const mid = profileValue(bins, 8 * 60 + 7.5);
  assert.ok(Math.abs(mid - (bins[q] + bins[q + 1]) / 2) < 1e-12);
  const third = profileValue(bins, 8 * 60 + 5);
  assert.ok(Math.abs(third - (bins[q] + (bins[q + 1] - bins[q]) / 3)) < 1e-12);
  // 23:52:30 interpolates toward 00:00 (wrap).
  assert.ok(Math.abs(profileValue(bins, 23 * 60 + 52.5) - (bins[95] + bins[0]) / 2) < 1e-12);

  // Through the clock: 08:07:30 on a weekday, no surges.
  const clock = new SimClock('2026-06-17T08:07:30');
  const value = demandMultiplier('local:pm-espanya:0', clock, []);
  assert.ok(Math.abs(value - (bins[q] + bins[q + 1]) / 2) < 1e-12);
  assert.equal(value, profileMultiplier('pm-espanya', 'weekday', 8 * 60 + 7.5));
});

test('T13/R3: the engine multiplies base demand by the profile of its day type and time', () => {
  const engine = new PalmaTrafficEngine(false, { now: fixedNow, startIso: '2026-06-17T03:00:00' });
  const night = engine.getDemandMultiplier('local:pm-espanya:0');
  assert.equal(night, profileMultiplier('pm-espanya', 'weekday', 180));
  engine.setClock('2026-06-17T08:15:00');
  const peak = engine.getDemandMultiplier('local:pm-espanya:0');
  assert.equal(peak, profileMultiplier('pm-espanya', 'weekday', 495));
  assert.ok(peak > night * 3);

  // Generated vehicles follow the profile: same seed, 10 minutes at 03:00 vs 08:15.
  const gen = (iso: string) => {
    const e = new PalmaTrafficEngine(false, { now: fixedNow, startIso: iso, seed: 9 });
    const start = e.getTotals().entered;
    for (let i = 0; i < 600; i++) e.step(1);
    return e.getTotals().entered - start;
  };
  assert.ok(gen('2026-06-17T08:15:00') > gen('2026-06-17T03:00:00') * 3);
});

const surge = (over: Partial<Surge>): Surge => ({
  id: 's',
  type: 'custom',
  label: 's',
  startIso: '2026-06-17T10:00:00',
  endIso: '2026-06-17T11:00:00',
  originIds: ['pm-espanya'],
  multiplier: 1.5,
  ...over,
});

test('T14/R4: a surge applies only inside its window; overlaps multiply and cap at 3', () => {
  const at = (hhmm: string) => new SimClock(`2026-06-17T${hhmm}:00`).ms;
  const one = compileCalendar([surge({})]);
  assert.equal(surgeMultiplier(one, 'local:pm-espanya:0', 'pm-espanya', at('09:59')), 1);
  assert.equal(surgeMultiplier(one, 'local:pm-espanya:0', 'pm-espanya', at('10:00')), 1.5);
  assert.equal(surgeMultiplier(one, 'local:pm-espanya:0', 'pm-espanya', at('10:59')), 1.5);
  assert.equal(surgeMultiplier(one, 'local:pm-espanya:0', 'pm-espanya', at('11:00')), 1, 'end is exclusive');
  assert.equal(surgeMultiplier(one, 'local:pm-arago:0', 'pm-arago', at('10:30')), 1, 'other origins untouched');

  const two = compileCalendar([surge({ id: 'a' }), surge({ id: 'b', multiplier: 1.6, originIds: ['local:pm-espanya:0'] })]);
  assert.ok(Math.abs(surgeMultiplier(two, 'local:pm-espanya:0', 'pm-espanya', at('10:30')) - 2.4) < 1e-12);
  assert.equal(surgeMultiplier(two, 'local:pm-espanya:1', 'pm-espanya', at('10:30')), 1.5, 'origin id targets one phase');

  const three = compileCalendar([surge({ id: 'a', multiplier: 2 }), surge({ id: 'b', multiplier: 2 }), surge({ id: 'c', multiplier: 1.2 })]);
  assert.equal(surgeMultiplier(three, 'local:pm-espanya:0', 'pm-espanya', at('10:30')), 3, 'product capped at 3');

  const clock = new SimClock('2026-06-17T10:30:00');
  const base = demandMultiplier('local:pm-espanya:0', clock, []);
  assert.ok(Math.abs(demandMultiplier('local:pm-espanya:0', clock, [surge({})]) - base * 1.5) < 1e-12);
});

test('T15/R5: the calendar accepts each of the 7 types and rejects an unknown type', () => {
  const known = new Set(['pm-espanya', 'local:pm-espanya:0']);
  assert.deepEqual([...SURGE_TYPES].sort(), ['airport-wave', 'concert', 'cruise', 'custom', 'football', 'market', 'rain']);
  for (const type of SURGE_TYPES) {
    const ok = validateSurge({ ...surge({}), type, id: `id-${type}` }, known);
    assert.equal(ok.type, type);
  }
  assert.throws(() => validateSurge({ ...surge({}), type: 'parade' }, known), SurgeValidationError);
  assert.throws(() => validateSurge({ ...surge({}), multiplier: 0 }, known), SurgeValidationError);
  assert.throws(() => validateSurge({ ...surge({}), multiplier: 3.5 }, known), SurgeValidationError);
  assert.throws(() => validateSurge({ ...surge({}), endIso: '2026-06-17T09:00:00' }, known), SurgeValidationError);
  assert.throws(() => validateSurge({ ...surge({}), startIso: 'soon' }, known), SurgeValidationError);
  assert.throws(() => validateSurge({ ...surge({}), originIds: ['pm-nowhere'] }, known), /pm-nowhere/);

  // The bundled sample calendar covers every type and validates against the Palma network.
  const engine = new PalmaTrafficEngine(false, { now: fixedNow });
  assert.deepEqual(new Set(SAMPLE_CALENDAR.map((s) => s.type)), new Set(SURGE_TYPES));
  for (const s of SAMPLE_CALENDAR) assert.doesNotThrow(() => validateSurge(s, engine.getSurgeTargetIds()), s.id);
});

test('T18/R8: each scenario preset sets the expected clock, day type and surges', () => {
  const expected: Record<TrafficScenarioId, { time: string; dayType: string; surgeTypes: string[] }> = {
    'morning-peak': { time: '08:15', dayType: 'weekday', surgeTypes: [] },
    'cruise-port': { time: '11:30', dayType: 'weekday', surgeTypes: ['cruise', 'airport-wave'] },
    'rain-incident': { time: '18:10', dayType: 'weekday', surgeTypes: ['rain'] },
    'weekend-beaches': { time: '10:30', dayType: 'saturday', surgeTypes: ['custom'] },
    'night-flow': { time: '22:45', dayType: 'weekday', surgeTypes: [] },
  };
  const engine = new PalmaTrafficEngine(false, { now: fixedNow });
  for (let i = 0; i < 30; i++) engine.step(1);
  for (const [scenario, want] of Object.entries(expected) as Array<[TrafficScenarioId, (typeof expected)[TrafficScenarioId]]>) {
    const vehicles = engine.getTotals().inNetwork;
    engine.setScenario(scenario);
    const state = engine.getState();
    const preset = SCENARIO_PRESETS[scenario];
    assert.equal(state.simTimeLabel, want.time, scenario);
    assert.equal(state.simDateTime, new SimClock(preset.startIso).iso, scenario);
    assert.equal(state.dayType, want.dayType, scenario);
    assert.equal(preset.dayType, want.dayType, `${scenario}: preset day type matches its date`);
    const presetSurges = state.calendar!.filter((s) => s.id.startsWith('preset-'));
    assert.deepEqual(presetSurges.map((s) => s.type), want.surgeTypes, scenario);
    assert.equal(engine.getTotals().inNetwork, vehicles, `${scenario}: vehicles kept`);
    // Preset surges are active at the preset's start time.
    for (const s of presetSurges) {
      const id = s.originIds[0];
      const withSurge = engine.getDemandMultiplier(id);
      const local = new SimClock(preset.startIso).local.minuteOfDay;
      const withoutSurge = profileMultiplier(id, preset.dayType, local);
      assert.ok(withSurge > withoutSurge, `${scenario}/${s.id}: ${withSurge} > ${withoutSurge}`);
    }
  }
  // Night demand is far below the morning peak.
  engine.setScenario('night-flow');
  const night = engine.getDemandMultiplier('local:pm-espanya:0');
  engine.setScenario('morning-peak');
  assert.ok(engine.getDemandMultiplier('local:pm-espanya:0') > night * 2);
});
