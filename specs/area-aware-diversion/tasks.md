# Tasks — Diversions that bypass the whole congested area

> Discrete steps in order. The implementer marks `[x]` upon completing each one.
> Each task references the R<n> it covers.

## Implementation

- [ ] **T1** — `area.ts`: congested area BFS, rejoin nodes, through share _(R1, R4)_
- [ ] **T2** — Router node-exclusion option for Yen _(R2)_
- [ ] **T3** — `planAroundArea()`: bypass search, 1.5× free-flow limit, `no-area-bypass` reason _(R2, R6)_
- [ ] **T4** — Diverted flow caps: through share, max diversion, 80 % spare budget up to the rejoin link shared across panels _(R3, R4)_
- [ ] **T5** — Upstream panel ranking up to 4 links, gateways included _(R5)_
- [ ] **T6** — Generator: area diversion alone and with the best signal plan _(R7)_
- [ ] **T7** — Evaluator: best-non-diversion bar, area/outside delay; UI columns _(R8, R9)_

## Tests

- [ ] **T8** — Area contains the bottleneck and saturated neighbours within 2 links only _(R1)_
- [ ] **T9** — No returned alternative enters an area node _(R2)_
- [ ] **T10** — Added flow ≤ 80 % spare on every bypass link up to the rejoin link, two panels sharing a link _(R3)_
- [ ] **T11** — Diverted flow never exceeds the through share _(R4)_
- [ ] **T12** — Panel ranking prefers larger divertable through-flow; gateway panel included when it qualifies _(R5)_
- [ ] **T13** — No bypass within 1.5× → no diversion, reason recorded _(R6)_
- [ ] **T14** — Generator emits alone and combined candidates _(R7)_
- [ ] **T15** — A diversion beating do-nothing but not the best non-diversion plan by 3 % is not recommended _(R8)_
- [ ] **T16** — Area and outside delay reported and sum to total delay _(R9)_
- [ ] **T17** — Crafted network where the area bypass is recommended; reference-network evidence recorded _(R8, R10)_

## Closure

- [ ] **T18** — Document traceability `R<n> ↔ test` in `progress/impl_area-aware-diversion.md`
- [ ] **T19** — Run `./check.sh`, `npm test`, `npm run typecheck`, `npm run build`
- [ ] **T20** — Transition to `done` with `./.agents/bootstrap.sh workflow-transition`
- [ ] **T21** — Log a ≤5-line summary in `progress/history.md`
