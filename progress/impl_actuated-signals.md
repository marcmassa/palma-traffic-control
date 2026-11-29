# Implementation — FEAT-003 actuated-signals

Code: `server/signals/{controller,detectors,actuated,maxPressure,fixedTime,index}.ts`
(+ `testkit.ts` test helper). `PalmaTrafficEngine.advanceSignals()` now calls
`advanceSignal()` (GREEN → AMBER 3 s → ALL_RED `allRedSec` → GREEN) with
`controllerFor(mode)`; virtual detectors are fed after each flow step from stop-line
arrivals (queue growth + phase discharge, whole-vehicle counts). Wire: `ControlMode`
`'actuated'`, `SignalColor` `'ALL_RED'`, optional node fields `actuation`,
`lastSwitchReason`, `lastSwitchAtSec`, `redWaitSeconds`, `greenElapsedSeconds`.
Timing endpoint (and FEAT-007 zod schema) accepts `gapSec`, `allRedSec`, `maxRedSec`.
UI: "Actuado" mode button; inspector shows last switch reason, red-wait bars, ALL_RED
bulb and parameter sliders. Engine hook `onSignalTransition(listener)`.

## R ↔ test

| R | Test |
|---|------|
| R1 | engine.test.ts "R1: POST /api/mode {mode:"actuated"} …"; controller.test.ts "R1: controllerFor …" |
| R2 | engine.test.ts "R2 + R14: …"; controller.test.ts "R8 + R2: a held green inserts no clearance" |
| R3 | engine.test.ts "R3: three-phase node …"; controller.test.ts "R3: actuated skips …", "R3/Q1: pedestrian …" |
| R4 | controller.test.ts "R4: … 200 random seeds" |
| R5 | controller.test.ts "R5: arrivals stop → …", "R5: no gap-out while the queue is not empty" |
| R6 | controller.test.ts "R6: continuous arrivals …" |
| R7 | controller.test.ts "R7: a phase that waited max red …" (actuated + adaptive) |
| R8 | controller.test.ts "R8: clearance is AMBER 3 s then ALL_RED …"; engine.test.ts "R8: … in every mode"; mvp.test.ts / trafficEngine.test.ts amber tests (now expect ALL_RED) |
| R9 | maxPressure.test.ts "R9: pressure = …", "R9: adaptive gives the next green …" |
| R10 | maxPressure.test.ts "R10: …" (2 tests); controller.test.ts "R10: actuated does not select …" |
| R11 | engine.test.ts "R11: green wave — …" (3 corridors), "R11/T5: manual fixed time … cycleOffsetSeconds" |
| R12 | engine.test.ts "R12: timing endpoint clamps …"; controller.test.ts "R12: clampActuation …" |
| R13 | engine.test.ts "R13: 2 h morning-peak at 1.5× …" (actuated + adaptive) |
| R14 | engine.test.ts "R2 + R14: …" |
| R15 | controller.test.ts "R15: each switch carries the expected reason" (+ reason asserts in R5–R7, R3) |

## Decisions / deviations

- Operator overrides (phase priority, flush, green-wave activation, global optimisation)
  still switch instantly, as FEAT-001 requires; R8 clearance applies to every
  controller-driven change. They hold green for the forced time (`forcedGreenSec`).
- Manual signals start in step with their own offset cycle at t = 0 (initial phase,
  colour and remaining time come from the clock, not from the seed data).
- Demand threshold 0.5 veh; queue "empty" for gap-out below 1 veh; link "full" with
  less than 1 veh of free storage. Pedestrian phases (name/direction "Vianants",
  "Peatonal") always count as demand (Q1: never skipped).
- Green-wave common cycle = reference cycle, raised only if a node cannot fit its min
  greens; the favoured green takes the slack.
- FEAT-001 amber tests in `server/mvp.test.ts` and `server/trafficEngine.test.ts` now
  expect the 2 s ALL_RED (R8) before the next green.

## Post-review fixes

- **Defect (R8):** operator commands (manual phase priority `activePhaseIndex`,
  `triggerBottleneckFlush`, `setMode('green-wave')`, `optimizeBottlenecks`, and the
  FEAT-006 planner/autopilot actions that call them) switched green instantly
  (deviation 1 above, now withdrawn).
  **Cause:** `forceGreen` called `startGreen` directly, bypassing the clearance.
  **Change:** new `requestPhase` in `server/signals/controller.ts`: a different green
  starts AMBER 3 s at once and the requested phase is served when ALL_RED ends
  (`NodeSignalState.requested`, held for the command's hold time); the active green is
  only held; a request during clearance retargets it. `forceGreen` uses it and returns
  the clearance left, which is added to the flush boost window so it still covers 20 s
  (12 s for optimise) of green. Wire: optional `IntersectionNode.requestedPhaseIndex`.
  Adaptive green start keeps the hold countdown.
  **Tests:** controller.test.ts "R8: an operator phase request runs AMBER 3 s → ALL_RED →
  requested green, then holds it", "R8: requesting the active green holds it without
  clearance; a request during clearance retargets it"; engine.test.ts "R8: operator
  priority goes AMBER 3 s → ALL_RED → requested green and holds it", "R8: flush, green
  wave, global optimisation and planner actions never switch a green instantly" (both
  fail with the old `startGreen` path). Updated FEAT-001 tests in
  `server/trafficEngine.test.ts` ("manual timing update …", "green-wave mode …") now
  assert the clearance, then the target phase.
