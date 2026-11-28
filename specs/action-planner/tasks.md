# Tasks — Proactive action plans evaluated before they are applied

> Discrete steps in order. The implementer marks `[x]` upon completing each one.
> Each task references the R<n> it covers.

## Implementation

- [ ] **T1** — Origin release-rate cap in FEAT-002 flow for metering _(R2)_
- [ ] **T2** — `generators.ts`: four candidate kinds per predicted bottleneck, ≤ 8 total _(R1)_
- [ ] **T3** — `evaluator.ts`: shared snapshot, fixed seed, 30-min runs, score and metrics, ranking, 5 % threshold _(R3, R4, R5, R14)_
- [ ] **T4** — Evaluation budget guard with partial results _(R13)_
- [ ] **T5** — `applier.ts`: apply in one tick with event, schedule, cancel, expiry restore with manual-change check _(R7, R8, R9)_
- [ ] **T6** — `autopilot.ts`: opt-in, apply top plan, rate limits, manual-change respect, 10-min rollback check _(R10, R11, R12)_
- [ ] **T7** — REST endpoints and `AUTOPILOT_ALLOWED` guard _(R7, R8, R10)_
- [ ] **T8** — Client `PlanComparison`: candidates, metrics vs baseline, approve/schedule/cancel, autopilot switch _(R6)_

## Tests

- [ ] **T9** — Forecast with one bottleneck → at least one candidate of each applicable kind _(R1)_
- [ ] **T10** — Metering caps origin release; excess waits in origin queue, conserved _(R2)_
- [ ] **T11** — Evaluation leaves the live engine deep-equal; each run starts from the same snapshot _(R3)_
- [ ] **T12** — Score formula on a hand-built network _(R4)_
- [ ] **T13** — Candidates under 5 % improvement marked not-recommended; ranking order correct _(R5)_
- [ ] **T14** — Client renders actions, metrics and deltas for candidates _(R6)_
- [ ] **T15** — Approve applies all actions in one tick with one event _(R7)_
- [ ] **T16** — Scheduled plan applies at the first tick ≥ start; cancel before start prevents it _(R8)_
- [ ] **T17** — Expiry restores previous values; a manually changed setting is not restored _(R9)_
- [ ] **T18** — Autopilot applies the top recommended plan only when enabled _(R10)_
- [ ] **T19** — Forced model mismatch (demand doubled after apply) → rollback at +10 min with logged values _(R11)_
- [ ] **T20** — Autopilot respects 1 plan / 15 min per bottleneck and recent manual changes _(R12)_
- [ ] **T21** — 8 candidates + baseline × 30 min < 3 s on the reference network _(R13)_
- [ ] **T22** — Two evaluations from the same state give identical scores _(R14)_

## Closure

- [ ] **T23** — Document traceability `R<n> ↔ test` in `progress/impl_action-planner.md`
- [ ] **T24** — Run `./check.sh`, `npm test`, `npm run typecheck`, `npm run build`
- [ ] **T25** — Transition to `done` with `./.agents/bootstrap.sh workflow-transition`
- [ ] **T26** — Log a ≤5-line summary in `progress/history.md`
