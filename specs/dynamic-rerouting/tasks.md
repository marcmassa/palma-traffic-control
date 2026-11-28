# Tasks — City-wide route guidance and diversion plans

> Discrete steps in order. The implementer marks `[x]` upon completing each one.
> Each task references the R<n> it covers.

## Implementation

- [ ] **T1** — `router.ts`: link cost with live/sim fallback, Dijkstra, Yen k-shortest, 80 % overlap filter _(R1, R2, R3, R4)_
- [ ] **T2** — `incidents.ts`: create/remove/expire on simulated clock; capacity factor applied in FEAT-002 flow _(R5, R6)_
- [ ] **T3** — `planner.ts`: panels upstream of a link, alternatives, gain threshold, spare-capacity cap shared across panels _(R8, R9, R10, R11)_
- [ ] **T4** — Panel messages from advertised route and saving; default plan from existing primary/alternative ids _(R13, R15)_
- [ ] **T5** — Engine: apply/revert plans atomically with one event; recompute affected plans on incident change _(R7, R12)_
- [ ] **T6** — REST endpoints `/api/routes`, `/api/plans`, `/api/incidents` with validation _(R1, R5, R8, R12)_
- [ ] **T7** — Client: `RoutePanel` (OD query, plans, incidents) and route overlay in both maps _(R14)_

## Tests

- [ ] **T8** — Grid test graph: k = 3 routes in cost order, loopless, with correct totals _(R1)_
- [ ] **T9** — No two returned routes overlap > 80 % _(R2)_
- [ ] **T10** — Live factor changes route order; stale (> 15 min) live data ignored _(R3)_
- [ ] **T11** — Closed link never appears in routes _(R4)_
- [ ] **T12** — Incident halves capacity → outflow halves; expiry restores it at the right sim time _(R5, R6)_
- [ ] **T13** — Creating a closure recomputes the plan of an affected panel within 1 tick _(R7)_
- [ ] **T14** — Plan for a congested link lists the upstream panels with routes _(R8)_
- [ ] **T15** — Extra diverted flow on every alternative link ≤ 80 % of spare capacity, also with two panels sharing a link _(R9, R11)_
- [ ] **T16** — Alternative saving below 10 % or 60 s → diversion 0 _(R10)_
- [ ] **T17** — Apply then revert restores every panel exactly; one event each _(R12)_
- [ ] **T18** — Message contains route name and whole-minute saving _(R13)_
- [ ] **T19** — Client unit test: overlay renders primary and alternatives with times (React Testing Library or DOM snapshot) _(R14)_
- [ ] **T20** — Without plans, panels behave as in FEAT-002 (regression) _(R15)_
- [ ] **T21** — k = 3 on a 10× network < 50 ms (median of 20) _(R16)_

## Closure

- [ ] **T22** — Document traceability `R<n> ↔ test` in `progress/impl_dynamic-rerouting.md`
- [ ] **T23** — Run `./check.sh`, `npm test`, `npm run typecheck`, `npm run build`
- [ ] **T24** — Transition to `done` with `./.agents/bootstrap.sh workflow-transition`
- [ ] **T25** — Log a ≤5-line summary in `progress/history.md`
