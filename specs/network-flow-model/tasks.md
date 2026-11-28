# Tasks — Conserving city-wide flow model

> Discrete steps in order. The implementer marks `[x]` upon completing each one.
> Each task references the R<n> it covers.

## Implementation

- [x] **T1** — `server/network/graph.ts`: types, `buildGraph()` with id indexes and `NetworkDataError` validation _(R1, R2, R3)_
- [x] **T2** — `server/network/seed.ts`: lengths, lanes, storage, free-flow time, movements and OD from `palmaNetwork.ts` with overrides _(R1, R4, R5)_
- [x] **T3** — `server/network/rng.ts`: seeded PRNG; replace `Math.sin(tick)` wave and any `Date` use inside `step()` _(R15)_
- [x] **T4** — `server/network/flow.ts`: demand, origin queues, cohort travel, arrivals, discharge with spillback, exits _(R4–R10)_
- [x] **T5** — PMV diversion as a movement-ratio shift on the panel's source phase _(R13)_
- [x] **T6** — Rewire `PalmaTrafficEngine.step()` to `flow.ts`; remove the 0.42/0.44 splits and the 85-vehicle clamp _(R6, R7, R17)_
- [x] **T7** — Metrics from vehicles: corridor load, node saturation, wait, throughput; totals and origin queues in state _(R9, R11, R12, R14)_
- [x] **T8** — `clone()` deep-copying graph, counters and RNG state _(R16)_
- [x] **T9** — Optional new fields in `shared/types.ts`; inspector shows link occupancy and origin queues _(R11)_

## Tests

- [x] **T10** — Validation throws naming the id for unknown references and ratio sums ≠ 1 _(R2)_
- [x] **T11** — Storage = lanes × length / 7 and free-flow time per link _(R1)_
- [x] **T12** — Conservation holds every tick for 2 simulated hours in every scenario _(R6)_
- [x] **T13** — A blocked downstream link (storage forced to 0) never loses vehicles: they stay in the phase queue _(R7, R8)_
- [x] **T14** — Full first link → origin queue grows and is reported _(R9)_
- [x] **T15** — A vehicle injected on an empty link reaches the stop line no earlier than free-flow time _(R10)_
- [x] **T16** — Discharge split matches movement ratios within 1e-9 _(R5)_
- [x] **T17** — OD demand × scenario multiplier = generated vehicles over 1 h within 1 % _(R4)_
- [x] **T18** — Corridor load rises with link occupancy and does not change when only end-node saturation changes _(R12)_
- [x] **T19** — PMV at 50 % shifts half of the primary movement ratio to the alternative _(R13)_
- [x] **T20** — Throughput equals exits per hour; wait formula on a hand-built 2-node network _(R14)_
- [x] **T21** — Same seed + same commands → deep-equal states after 600 ticks; different seed → different _(R15)_
- [x] **T22** — Stepping a clone 300 ticks leaves the original unchanged _(R16)_
- [x] **T23** — 10× replicated network: `step()` time ≤ 12× reference (median of 50 runs) _(R3)_
- [x] **T24** — Existing FEAT-001 API tests pass unchanged (shapes and status codes) _(R17)_

## Closure

- [x] **T25** — Document traceability `R<n> ↔ test` in `progress/impl_network-flow-model.md`
- [x] **T26** — Run `./check.sh`, `npm test`, `npm run typecheck`, `npm run build`
- [ ] **T27** — Transition to `done` with `./.agents/bootstrap.sh workflow-transition`
- [ ] **T28** — Log a ≤5-line summary in `progress/history.md`
