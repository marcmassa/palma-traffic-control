# Implementation — FEAT-002 network-flow-model

Code: `server/network/{graph,seed,rng,flow,diversion}.ts`; `PalmaTrafficEngine` steps through
`stepFlow()` in 1-s substeps, metrics from a 60-s vehicle window, `clone()`,
`EngineOptions { seed, network, now, strictConservation }` (2nd ctor arg also accepts a `now`
function). Optional wire fields in `shared/types.ts` (link fields, `totals`, `originQueues`);
inspector shows link occupancy and entry queues. Overrides: `NETWORK_FLOW_OVERRIDES`.

## R ↔ test

| R | Test (file: name prefix) |
|---|------|
| R1 | network/graph.test.ts: "R1: every link has …", "R1: link geometry … wire state" |
| R2 | network/graph.test.ts: "R2: …" (10 tests: unknown node/phase/link/origin/demand, ratio sum, zero storage) |
| R3 | network/graph.test.ts "R3: indexes …"; network/engine.test.ts "R3: … 10× replicated network …" |
| R4 | network/flow.test.ts "R4: …"; network/engine.test.ts "R4: … Σ OD demand × scenario multiplier" |
| R5 | network/flow.test.ts "R5: discharge splits …" |
| R6 | network/engine.test.ts "R6: entered = inNetwork + exited … 2 h in every scenario" |
| R7 | network/flow.test.ts "R7/R8: blocked downstream link …", "R7: full local phase queue …" |
| R8 | network/flow.test.ts "R7/R8 …", "R8: … only what fits" |
| R9 | network/flow.test.ts "R9: … origin queue" |
| R10 | network/flow.test.ts "R10: … no earlier than free-flow time" |
| R11 | network/graph.test.ts "R1: link geometry … wire state"; trafficEngine.test.ts PMV/Google tests (vehiclesOnLink, occupancyPct) |
| R12 | network/flow.test.ts "R12: …"; network/engine.test.ts "R12: … ignores end-node saturation" |
| R13 | network/flow.test.ts "R13: a 50 % diversion …"; network/engine.test.ts "R13: …" |
| R14 | network/engine.test.ts "R14: throughput …", "R14: average wait …" (hand-built 2-node network) |
| R15 | network/engine.test.ts "R15: same seed …" |
| R16 | network/engine.test.ts "R16: stepping a clone …" |
| R17 | network/engine.test.ts "R17: …"; trafficEngine.test.ts (3 FEAT-001 numeric tests relaxed to relationships); api.test.ts unchanged |

## Validation
`npm test` 125/125, `npm run typecheck`, `npm run build`, `./check.sh --quiet` PASS.

## Open (Q1, pending human decision)
MVP `inflowPerMin` already includes corridor arrivals, so seeding it as local demand double
counts; peak scenarios oversaturate (pm-espanya local demand/capacity up to 2.06) and the centre
gridlocks with growing origin queues. Calibration left to FEAT-008 / human decision.
