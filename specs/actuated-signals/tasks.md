# Tasks — Demand-actuated signals that do not stop a clear road

> Discrete steps in order. The implementer marks `[x]` upon completing each one.
> Each task references the R<n> it covers.

## Implementation

- [x] **T1** — `controller.ts`: shared GREEN/AMBER/ALL_RED machine, red-wait tracking, reason recording _(R4, R8, R15)_
- [x] **T2** — Virtual detectors from FEAT-002 arrivals: queue, seconds since arrival, downstream-full flag _(R2, R5, R10)_
- [x] **T3** — `actuated.ts`: hold, skip, gap-out, max-out, max red _(R2, R3, R5, R6, R7)_
- [x] **T4** — `maxPressure.ts`: pressure per phase and full-link guard; replace `rebalanceAdaptiveNode` decision _(R9, R10)_
- [x] **T5** — `fixedTime.ts`: cycle clock with offsets for manual and green wave _(R11)_
- [x] **T6** — Engine delegates timers to `controllerFor(mode)`; `actuated` in `ControlMode`, `ALL_RED` in `SignalColor` _(R1, R8)_
- [x] **T7** — Timing endpoint accepts and clamps `gapSec`, `allRedSec`, `maxRedSec` _(R12)_
- [x] **T8** — UI: mode button "Actuado", parameter inputs, last switch reason and red-wait bars in the inspector _(R1, R12, R15)_

## Tests

- [x] **T9** — `POST /api/mode {mode:"actuated"}` → state mode actuated _(R1)_
- [x] **T10** — Demand on one approach only: green held past max green, zero stops after first green _(R2, R14)_
- [x] **T11** — Three-phase node with an empty middle phase: middle phase skipped _(R3)_
- [x] **T12** — Green never ends before min green under any demand pattern (property test, 200 random seeds) _(R4)_
- [x] **T13** — Arrivals stop → green ends at min green + gap when the other phase has demand _(R5)_
- [x] **T14** — Continuous arrivals both sides → green ends at max green _(R6)_
- [x] **T15** — Phase waiting ≥ max red is served next even with lower demand _(R7)_
- [x] **T16** — Every phase change passes AMBER 3 s then ALL_RED; holds have none _(R8)_
- [x] **T17** — Adaptive picks highest pressure; never picks a phase whose links are all full when another can discharge _(R9, R10)_
- [x] **T18** — Green wave: favoured green start times differ by the preset offsets _(R11)_
- [x] **T19** — Parameter clamping and 400 on non-numeric _(R12)_
- [x] **T20** — 2 h `morning-peak` at 1.5× demand: max red wait bound holds in actuated and adaptive _(R13)_
- [x] **T21** — Each switch carries the expected reason _(R15)_

## Closure

- [x] **T22** — Document traceability `R<n> ↔ test` in `progress/impl_actuated-signals.md`
- [x] **T23** — Run `./check.sh`, `npm test`, `npm run typecheck`, `npm run build`
- [x] **T24** — Transition to `done` with `./.agents/bootstrap.sh workflow-transition`
- [x] **T25** — Log a ≤5-line summary in `progress/history.md`
