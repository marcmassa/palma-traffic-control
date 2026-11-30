# Implementation — FEAT-006 action-planner

Code: `server/planner/{generators,evaluator,applier,autopilot,planner,routes,roadVectors}.ts`
(+ `testkit.ts` for tests). The existing rule-based autopilot was split into the files the
design names. `autopilot.ts` keeps its public API (`Autopilot`, `generateCandidates`,
`simulate`) and is now a policy on top of generators, evaluator and applier.
`roadVectors.ts` (BFS upstream layers, DFS alternatives, `promoteRedirections`) is unchanged
and is still a diversion generator, next to FEAT-004 `planForLink` on the worst inbound link.

Shared edits (small, additive):
- `server/network/flow.ts`: `FlowContext.releaseCapPerMin(origin)` caps origin release (R2).
- `server/trafficEngine.ts`: metering map, per-setting manual-change timestamps, recorded
  by the operator commands `updateIntersectionTiming`, `triggerBottleneckFlush`,
  `updatePanel`, `setMode`, `autoOverflowPanels`, `optimizeBottlenecks`, FEAT-004
  `applyPlan`/`revertPlan` and `setMetering`. Also `asPlanner(fn)` (no per-command events, no
  manual marks), `getRunSample()`, `getOrigins()`, `setPlannerState()`, plus `planner` and
  `metering` in the state.
- `shared/types.ts`: `PlanAction`, `CandidatePlan`, `RunMetrics`, `PlanEvaluation`,
  `PlanGroup`, `ScheduledPlan`, `PlannerState`; optional `planner`/`metering` in state.
- `server/http/schemas.ts`: `planApprove`, `planSchedule`, `planCancel`.
- `server/index.ts`: one `ActionPlanner` per server. The autopilot is attached to its applier
  and groups. Forecasts go to `planner.onForecast` (async). The ticker calls `planner.tick()`
  per step, and `registerPlannerRoutes`.
- `client/src/App.tsx`: renders `PlanComparison` and handles approve, schedule, cancel and
  the autopilot toggle.

REST: `GET /api/plans/candidates`, `POST /api/plans/:id/approve {operator?}`,
`POST /api/plans/:id/schedule {startIso, operator?}`, `DELETE /api/plans/scheduled/:id`,
`POST /api/autopilot {enabled}` (403 unless `AUTOPILOT_ALLOWED=1`, unchanged).
Operator name: from body `operator` or the `x-operator` header, default "operador".

## R ↔ test

| R | Test | Status |
|---|------|--------|
| R1 | generators.test.ts "T9/R1: one predicted bottleneck on the reference network → …", "T9/R1: FEAT-004 diversion plan and metering…" | done |
| R2 | metering.test.ts "T10/R2: metering caps the origin release rate…", "T10/R2: engine metering holds vehicles…" | done |
| R3 | evaluator.test.ts "T11/R3: evaluation leaves the live engine deep-equal…"; routes.test.ts "T3/R3: a new forecast triggers an asynchronous planner refresh" | done |
| R4 | evaluator.test.ts "T12/R4: score = delay veh·h + 0.5 × origin-queue…", "T12/R4: the per-step delay counts…" | done |
| R5 | evaluator.test.ts "T13/R5: ranking by improvement…; under 5 % is not recommended" | done |
| R6 | client/src/components/planComparison.test.ts (2 tests: rows/deltas, SSR render) | done |
| R7 | applier.test.ts "T15/R7: approving applies every action in the same tick…", "T15/R7: a FEAT-004 diversion action…"; routes.test.ts "T7/R7, R8" | done |
| R8 | applier.test.ts "T16/R8: a scheduled plan applies at the first tick…"; routes.test.ts "T7/R7, R8" | done |
| R9 | applier.test.ts "T17/R9: expiry restores… except one the operator changed", "T17/R9: two plans on one setting…" | done |
| R10 | autopilotPolicy.test.ts "T18/R10" (2 tests); routes.test.ts "T7/R10: … 403 unless AUTOPILOT_ALLOWED=1"; autopilot.test.ts (existing) | done |
| R11 | autopilotPolicy.test.ts "T19/R11: demand doubled after apply → rollback…", "T19/R11: when the model matches…"; autopilot.test.ts (existing rollback) | done |
| R12 | autopilotPolicy.test.ts "T20/R12: at most one plan per bottleneck in 15…", "T20/R12: … never overrides a setting an operator changed…" | done |
| R13 | evaluator.test.ts "T21/R13: 8 candidates + baseline over 30 minutes… < 3 s" (best of 3), "T4/R13: an evaluation over budget returns…truncated" | done |
| R14 | evaluator.test.ts "T22/R14: two evaluations from the same state…", "T22/R14: the asynchronous evaluation gives the same scores…" | done |

## Notes / deviations
- Action type is `PlanAction` in `shared/types.ts`, not `Action`, to avoid a generic name in
  shared types. `autopilot.ts` re-exports it as `Action`. Optional extras: `signal-plan.flush`
  (quick discharge), `diversion.targetLinkId` (FEAT-004 plans go stale after 60 s, so a fresh
  plan for that link is computed when applied), and `diversion.panels` (BFS/DFS road-vector
  redirections). `CandidatePlan` also carries `kind`.
- Candidates per bottleneck, interleaved by kind and capped at 8: signal plan (max-pressure
  retime, flush, adaptive mode), green wave (corridor through the node, else the nearest),
  diversion (FEAT-004 plan for the worst inbound link with at least one panel > 0 %, and
  road-vector redirection, alone or with a flush), metering of the most-feeding upstream
  origin (−20 %, −40 %). A FEAT-004 plan whose panels all stay at 0 % is not a candidate.
- Delay = Σ (stop-line queued vehicles + moving × (1 − freeFlow/actual travel)) × dt. The
  moving term only counts when a live delay factor is set (simulated links run at free
  flow). Average wait = stop-line queue veh·s / vehicles discharged.
- Planner evaluates up to 3 predicted bottlenecks per forecast (`MAX_BOTTLENECKS_PER_FORECAST`,
  see Post-review fixes 2026-11-29): the ones evaluated longest ago first, then the most severe,
  skipping those with a plan in force. On the server it runs `evaluateGroupsAsync`, which
  yields every 300 simulated seconds so ticks and WS broadcasts keep flowing; the budget counts
  compute time. A synchronous ~2 s evaluation starved the WS in api.test.ts R11.
- Manual changes: per setting in the engine (R9/R12). The existing global hold after any
  operator command (`noteManualChange`) is kept as it was.
- Autopilot: without a source it evaluates by itself, on predicted bottlenecks or, with
  no forecast, live ones (the existing tests). With the planner attached it uses the
  planner's fresh groups (≤ 300 sim-s old). Default horizon is 1800 s (R3), was 900 s.
- T21 under the parallel full suite measures 2.7–2.9 s (1.3–1.8 s alone), so it is
  best-of-3. Engine step cost (FEAT-002/003: `phaseQueue`, window `sum`s in
  `recomputeMetrics`) dominates. It was not optimised here.
- Morning peak (seed 1, 08:20, real FEAT-005 forecast): baseline 3907 veh·h over 30 min.
  Only adaptive mode is recommended (−10.7 %). Green wave scores −2.2 %, flush, retime and
  metering under 1 %. FEAT-004 plans have no gain (panels 0 %, not generated), and
  road-vector redirections score −0.4 %. This follows from the known demand calibration
  gridlock (human decision pending).

## Post-review fixes (2026-11-28, review_feat005-008)

- D6-1 (R12): operator approve/schedule runs inside `engine.asPlanner`, so no manual mark was recorded and the autopilot could override the plan at once. `PlanApplier` now records when an operator-sourced plan applies each setting (`operatorAppliedAt`), and `isOperatorHeld(key, nowSec, withinSec)` returns true while an active operator plan owns the key or one applied it less than 15 min ago. `Autopilot.decide` skips plans that touch such keys. No manual marks are written, so R9 expiry-restore still works. Test: `server/planner/autopilotPolicy.test.ts` "T20/R12 (D6-1)" (approved and scheduled plans; it failed before the fix with the panel at 60 %).

- **Up to 3 bottlenecks per forecast (decision 2026-11-29 (b), H6-1 / R1).** Before, the planner
  evaluated 1 bottleneck per forecast and rotated through them.
  **Change:** `ActionPlanner` defaults to `MAX_BOTTLENECKS_PER_FORECAST = 3`. It generates every
  group from the same engine state, then `evaluateGroups` / `evaluateGroupsAsync` (evaluator.ts)
  take one snapshot and run one baseline that every group shares (same state and seed, so the
  do-nothing run is identical). Candidates run round-robin across groups (the 1st of each, then
  the 2nd, and so on) under one R13 budget of 3 s. The truncation guard is unchanged: it stops
  before a run that would not fit, and each group whose candidates were not all run is marked
  `truncated`. `evaluate` / `evaluateAsync` are single-group wrappers, so their results are
  unchanged. The autopilot already consumes several groups, so its behaviour is otherwise
  unchanged.
  **Tests:** `server/planner/multiBottleneck.test.ts`: "R1/R13: a forecast with 4 bottlenecks
  yields evaluated candidate groups for 3 of them within the 3 s budget" (reference network,
  best of 3, shared baseline; full suite: 2.9 s, 3/3/3 results); "R1/R14: shared-baseline group
  evaluation gives each group the same scores as evaluating it alone"; "R13: a budget cut keeps
  partial, round-robin results for every group and marks them truncated". T21 still passes
  (2.7 s in the full suite).
  **Measured (seed 1, morning peak, 08:20, real forecast, budget unlimited):** bottlenecks are
  PM-Espanya and PM-Reina. Only adaptive mode is recommended (+17.5 %). No diversion candidate
  is generated (no FEAT-004 panel > 0 %, no road-vector redirection promoted), so none passes
  5 %, with or without a closure. See impl_dynamic-rerouting.md for the forced FEAT-004 runs.
