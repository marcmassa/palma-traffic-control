# Tasks — Simulated clock, demand profiles and inflow forecast

> Discrete steps in order. The implementer marks `[x]` upon completing each one.
> Each task references the R<n> it covers.

## Implementation

- [ ] **T1** — `simClock.ts` + `holidays.ts`: advance, set, ISO Europe/Madrid, day type _(R1, R2, R7)_
- [ ] **T2** — `profiles.ts`: synthetic 96-bin curves per origin group and day type, linear interpolation _(R3)_
- [ ] **T3** — `calendar.ts`: surge types, window check, product capped at 3, bundled sample calendar _(R4, R5)_
- [ ] **T4** — Engine demand = base × profile × surges; clock in state _(R1, R3, R4)_
- [ ] **T5** — Scenarios become presets setting clock, day type and surges _(R8)_
- [ ] **T6** — `forecaster.ts`: clone, fast-step 60 min, per-minute samples, bottleneck extraction _(R9, R11)_
- [ ] **T7** — Live factor blending with 30-min linear decay _(R13)_
- [ ] **T8** — Accuracy tracking per horizon over the last 24 simulated hours _(R14)_
- [ ] **T9** — Server scheduler (60 s, dirty on commands, one in flight) and REST `/api/clock`, `/api/calendar`, `/api/forecast` _(R6, R7, R10)_
- [ ] **T10** — Client: clock display, calendar editor, `ForecastTimeline` and map markers _(R15)_

## Tests

- [ ] **T11** — Clock advances exactly by tick seconds; ISO output in Europe/Madrid across a DST change _(R1)_
- [ ] **T12** — Day type for a weekday, a Saturday, a Sunday and 1 March _(R2)_
- [ ] **T13** — Demand multiplier interpolates between quarter-hours _(R3)_
- [ ] **T14** — Surge applies only inside its window; overlapping surges multiply and cap at 3 _(R4)_
- [ ] **T15** — Calendar accepts each of the 7 types; rejects unknown type _(R5)_
- [ ] **T16** — Adding a surge via API changes demand on the next tick _(R6)_
- [ ] **T17** — Clock jump keeps `inNetwork` vehicle count unchanged _(R7)_
- [ ] **T18** — Each scenario preset sets the expected clock and surges _(R8)_
- [ ] **T19** — Forecast leaves the live engine deep-equal to before _(R9)_
- [ ] **T20** — Scheduler runs within 60 s and immediately after a panel command (fake timers) _(R10)_
- [ ] **T21** — A demand step on one origin yields a predicted bottleneck with onset at the expected minute ± 2 _(R11)_
- [ ] **T22** — 60-min forecast on the reference network < 1 s (median of 5) _(R12)_
- [ ] **T23** — Fresh live factor used at minute 0, half-decayed at 15, gone at 30; stale ignored _(R13)_
- [ ] **T24** — Accuracy error recorded when horizons pass _(R14)_
- [ ] **T25** — Client renders timeline entries for given bottlenecks _(R15)_

## Closure

- [ ] **T26** — Document traceability `R<n> ↔ test` in `progress/impl_demand-forecast.md`
- [ ] **T27** — Run `./check.sh`, `npm test`, `npm run typecheck`, `npm run build`
- [ ] **T28** — Transition to `done` with `./.agents/bootstrap.sh workflow-transition`
- [ ] **T29** — Log a ≤5-line summary in `progress/history.md`
