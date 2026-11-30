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

## Calibration (Q1 resolved)

Human decision (MarcMassa): remove the double counting by reducing seeded local demand.
`NETWORK_FLOW_OVERRIDES` sets `inflowIncludesCorridors: true` and `demandScale: 0.8`;
`seedNetwork` then calls `netLocalDemandPerMin` (`server/network/seed.ts`). Hand-built
networks without the flag keep `inflowPerMin` as local demand.

- I_p = MVP `inflowPerMin` × `demandScale` (total arrival rate of phase p).
- Steady-state corridor arrivals: A_p = Σ_{links l → p} I_from(l) · r(from(l) → l).
- If A_p > (1 − f) · I_p (f = `LOCAL_DEMAND_FLOOR_SHARE` = 0.12), the incoming movement
  ratios are scaled by k_p = (1 − f) · I_p / A_p and the removed share goes to the upstream
  phase's local exit (ratio sums stay 1). Needed at merges, e.g. five corridors × 0.65
  into Porta des Camp:1 gave A = 52 veh/min against I = 24.
- Seeded local demand d_p = I_p − k_p · A_p ≥ f · I_p. Total seeded base demand ≈ 50 %
  of Σ MVP inflow (825 veh/min).
- `demandScale 0.8`: the MVP inflows are a peak snapshot (minor approaches at v/c ≈
  0.9–1.0 of their fixed greens), and FEAT-005 profiles multiply the base by up to 1.4
  at 08:00. Without it the Q1 fix alone still left 11/15 urban bottlenecks at 30 min.

Seed 1, manual mode (urban bottlenecks / 15, network mean wait, origin queue):

| Preset @ min | Before | After |
|---|---|---|
| morning-peak @30 | 15, 525 s, 6 742 | 4, 60 s, 0 |
| morning-peak @120 | 15, 1 003 s, 41 810 | 5, 139 s, 350 |
| night-flow @60 | 2, 213 s, 400 | 0, 13 s, 0 |
| rain-incident @60 | 15, 885 s, 26 703 | 14, 267 s, 1 280 |

Actuated/adaptive morning-peak @60: 2–3 bottlenecks, 53–72 s wait. Tests: graph.test.ts
"Q1: …" ×3, engine.test.ts "Q1: morning-peak after 30 sim-min …"; R4 engine test now
integrates the seeded per-origin demand; two PMV auto-overflow tests warm up 10 min.
