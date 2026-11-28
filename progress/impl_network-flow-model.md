# Implementation — FEAT-002 network-flow-model (IN PROGRESS)

Code: `server/network/{graph,seed,rng,flow,diversion}.ts`; `PalmaTrafficEngine` now steps
through `stepFlow()` (1-s substeps), metrics from a 60-s vehicle window, `clone()`,
`EngineOptions { seed, network, now, strictConservation }` (2nd ctor arg also accepts a
`now` function, kept for the citizen-advisories code). Optional wire fields in
`shared/types.ts` (link fields, `totals`, `originQueues`). Overrides:
`NETWORK_FLOW_OVERRIDES` in `server/palmaNetwork.ts`.

## R ↔ test

| R | Test | Status |
|---|------|--------|
| R1 | graph.test.ts "R1: every link has … storage = lanes × length / 7", "R1: link geometry … wire state" | done |
| R2 | graph.test.ts "R2: …" (9 tests) | done |
| R3 | graph.test.ts "R3: indexes resolve …" (index only; T23 timing test missing) | partial |
| R4–R16 | T12–T23 not written yet (code implemented; conservation checked live in every step, strict outside production) | missing |
| R17 | trafficEngine.test.ts (12, 3 relaxed to relationships) + api.test.ts unchanged | done |

## Remaining
- T9 inspector UI (link occupancy, origin queues); types part done.
- T12–T23 tests; T25 final table; T26 `./check.sh`; T27/T28.
- Q1 finding: MVP `inflowPerMin` already includes corridor arrivals, so seeding it as local
  demand double counts; peak scenarios oversaturate (pm-espanya local demand/capacity up to
  2.06) and centre gridlocks with growing origin queues. Needs calibration (FEAT-008) or a
  human decision. Conservation drift after 2 h ≈ 1e-10; step ≈ 0.11 ms.
