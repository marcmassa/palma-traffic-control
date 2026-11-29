# Tasks — Stress detectors that can fail on this network

> Discrete steps in order. The implementer marks `[x]` upon completing each one.
> Each task references the R<n> it covers.

## Implementation

- [x] **T1** — `districts.ts`: node → district map and 1× district baselines from a warm-up clone _(R4, R5)_
- [x] **T2** — Growth windows for origin entry queues and phase queues _(R1, R2)_
- [x] **T3** — Node and district gridlock trackers with recovery windows _(R3, R4)_
- [x] **T4** — Runner feeds the new detectors; per-node discharge accessor if needed _(R1–R4)_
- [x] **T5** — `scenarios.ts`: crafted failing scenarios and a healthy run on the reference network _(R6)_
- [x] **T6** — Report fields: worst entry queue, worst phase queue, slowest-recovering district _(R7)_

## Tests

- [x] **T7** — Entry-queue growth fails on the closed-gateway scenario and passes on the healthy run _(R1)_
- [x] **T8** — Phase-queue growth fails on the starved-approach scenario and passes on the healthy run _(R2)_
- [x] **T9** — Node gridlock fails when all exits of a node are closed and recovers detection works _(R3)_
- [x] **T10** — District gridlock fails on the closed-district scenario; healthy run passes _(R4)_
- [x] **T11** — Every urban node maps to exactly one district; gateways map to `island` _(R5)_
- [x] **T12** — FEAT-007 starvation and conservation detectors each fail on a crafted reference-network run _(R6)_
- [x] **T13** — Report files contain the new fields _(R7)_
- [x] **T14** — Run `npm run stress`; record verdicts in `progress/impl_stress-detectors-v2.md` _(R8)_

## Closure

- [x] **T15** — Document traceability `R<n> ↔ test` in `progress/impl_stress-detectors-v2.md`
- [x] **T16** — Run `./check.sh`, `npm test`, `npm run typecheck`, `npm run build`
- [x] **T17** — Transition to `done` with `./.agents/bootstrap.sh workflow-transition`
- [x] **T18** — Log a ≤5-line summary in `progress/history.md`
