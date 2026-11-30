# Tasks — Diversions that bypass the whole congested area

> Discrete steps in order. The implementer marks `[x]` upon completing each one.
> Each task references the R<n> it covers.

## Implementation

- [x] **T1** — `area.ts`: congested area BFS, rejoin nodes, through share _(R1, R4)_
- [x] **T2** — Router node-exclusion option for Yen _(R2)_
- [x] **T3** — `planAroundArea()`: bypass search, 1.5× free-flow limit, `no-area-bypass` reason _(R2, R6)_
- [x] **T4** — Diverted flow caps: through share, max diversion, 80 % spare budget up to the rejoin link shared across panels _(R3, R4)_
- [x] **T5** — Upstream panel ranking up to 4 links, gateways included _(R5)_
- [x] **T6** — Generator: area diversion alone and with the best signal plan _(R7)_
- [x] **T7** — Evaluator: best-non-diversion bar, area/outside delay; UI columns _(R8, R9)_

## Tests

- [x] **T8** — Area contains the bottleneck and saturated neighbours within 2 links only _(R1)_
- [x] **T9** — No returned alternative enters an area node _(R2)_
- [x] **T10** — Added flow ≤ 80 % spare on every bypass link up to the rejoin link, two panels sharing a link _(R3)_
- [x] **T11** — Diverted flow never exceeds the through share _(R4)_
- [x] **T12** — Panel ranking prefers larger divertable through-flow; gateway panel included when it qualifies _(R5)_
- [x] **T13** — No bypass within 1.5× → no diversion, reason recorded _(R6)_
- [x] **T14** — Generator emits alone and combined candidates _(R7)_
- [x] **T15** — A diversion beating do-nothing but not the best non-diversion plan by 3 % is not recommended _(R8)_
- [x] **T16** — Area and outside delay reported and sum to total delay _(R9)_
- [x] **T17** — Crafted network where the area bypass is recommended; reference-network evidence recorded _(R8, R10)_

## Closure

- [x] **T18** — Document traceability `R<n> ↔ test` in `progress/impl_area-aware-diversion.md`
- [x] **T19** — Run `./check.sh`, `npm test`, `npm run typecheck`, `npm run build`
- [x] **T20** — Transition to `done` with `./.agents/bootstrap.sh workflow-transition`
- [x] **T21** — Log a ≤5-line summary in `progress/history.md`
