# Implementation — FEAT-012 area-aware-diversion

Code: `server/routing/area.ts` (congested area BFS, rejoin nodes, through share),
`server/routing/router.ts` (`kShortestRoutes(..., { excludeNodeIds })`),
`server/routing/planner.ts` (`rankAreaPanels`, `planAroundArea`, `AreaBypassMissing`),
`server/routing/engineRouting.ts` (`areaOf`, `computeAreaPlan`; area plans are recomputed
around their area on an incident, also when it hits a bypass link), `server/trafficEngine.ts`
(`createAreaPlan` — mirrored to the citizen twin, `CREATES_ID`; `getCongestedArea` — not
mirrored, read; `getRunSample(areas?)` splits the delay by area),
`server/planner/{generators,evaluator,applier,planner}.ts`, `shared/types.ts` (optional
fields only), `client/src/components/PlanComparison.tsx` (column "Área / fuera veh·h", gain
over the best non-diversion plan, area size and `no-area-bypass` note per group).

Control path: a candidate holds `{ kind: 'diversion', planId, areaBottleneckId }`. The applier
computes a fresh area plan (`engine.createAreaPlan`) and applies it with `engine.applyPlan`,
the same FEAT-004 path (and FEAT-010 gateway/audit observer) as link plans. Diverted
vehicles follow the advertised bypass through the FEAT-004 route-following override.

## R ↔ test

| R | Test | Status |
|---|------|--------|
| R1 | `server/routing/area.test.ts` "T8/R1: the area holds the bottleneck and saturated nodes within 2 links…"; `areaDiversion.test.ts` T14 (report area) | done |
| R2 | `area.test.ts` "T9/R2: no alternative returned for an area enters an area node…"; `areaDiversion.test.ts` "T14/R2, R6: an incident on an applied area plan recomputes it…" | done |
| R3 | `area.test.ts` "T10/R3: added flow ≤ 80 % of spare on every bypass link up to the rejoin link, two panels sharing B → R" | done |
| R4 | `area.test.ts` "T11/R4: the diverted flow never exceeds the through share…" | done |
| R5 | `area.test.ts` "T12/R5: panels up to 4 links upstream rank by divertable through-flow; a gateway panel further up is included" | done |
| R6 | `area.test.ts` "T13/R6: no bypass within 1.5 ×… reason no-area-bypass"; `areaDiversion.test.ts` T14 (closed bypass → no area candidate, reason recorded) | done |
| R7 | `server/planner/areaDiversion.test.ts` "T14/R7: the generator emits the area diversion alone and combined with the best signal plan" | done |
| R8 | `areaDiversion.test.ts` "T15/R8: a diversion beating do-nothing but not the best non-diversion plan by 3 % is not recommended", "T17/R8, R10" | done |
| R9 | `areaDiversion.test.ts` "T16/R9: each evaluated plan reports delay inside and outside the area, summing to its total delay"; `client/src/components/planComparisonArea.test.ts` "T16/R9: rows carry the area and outside delay…" | done |
| R10 | `areaDiversion.test.ts` "T17/R8, R10: on a crafted network the area bypass is recommended…" + evidence below | done |

Existing budget/determinism tests still cover the new candidates: `evaluator.test.ts` T21/R13
and T22/R14, `multiBottleneck.test.ts` (R1/R13, R1/R14), `simulationKpis` mirror test.

## R10 evidence (reference network)

Setup: `PalmaTrafficEngine(seed 1)`, morning-peak preset, stepped to 08:20; closures created
on a clone and stepped 60 s more; panels manual at 0 %. Candidates from `generateCandidates`
for each bottleneck, evaluated over 30 min with no budget cut. Bottlenecks: without closure,
the two most saturated nodes (PM-Espanya 54 %, PM-Reina 48 %; FEAT-005 ranks the same two);
with a closure, both ends of the closed link. "Best non-diversion" is the best candidate without
any diversion (adaptive mode in every case). Score in veh·h; % = improvement (positive = better).

| Case | Bottleneck (area) | Area outcome | Do nothing | Best non-diversion | Area alone: vs do-nothing / vs best | Area + adaptive: vs do-nothing / vs best | Recommended |
|---|---|---|---|---|---|---|---|
| no closure | pm-espanya (1 node) | PMV-05 Sóller 13 % | 309.9 | 255.5 (+17.5 %) | −0.2 % / −21.5 % | +17.7 % / +0.1 % | no |
| no closure | pm-reina (1 node) | PMV-07 Porto Pi 8 % | 309.9 | 255.5 (+17.5 %) | −0.5 % / −21.9 % | +17.0 % / −0.7 % | no |
| seg-arago-espanya | pm-arago | no-area-bypass (no-route) | 344.1 | 297.9 (+13.4 %) | — | — | no |
| seg-arago-espanya | pm-espanya | PMV-05 Sóller 13 % | 344.1 | 297.9 (+13.4 %) | −0.5 % / −16.1 % | +13.1 % / −0.3 % | no |
| seg-marratxi-arago | isl-marratxi | no-area-bypass (no-route) | 313.0 | 249.5 (+20.3 %) | — | — | no |
| seg-marratxi-arago | pm-arago | no-area-bypass (no-route) | 313.0 | 249.5 (+20.3 %) | — | — | no |
| seg-aeroport-portacamp | isl-aeroport | no-area-bypass (no-route) | 330.0 | 264.1 (+20.0 %) | — | — | no |
| seg-aeroport-portacamp | pm-porta-camp | plan sets no panel (no-through-traffic) | 330.0 | 264.1 (+20.0 %) | — | — | no |
| seg-algaida-manacor | isl-algaida | no-area-bypass (no-panel) | 335.8 | 275.2 (+18.1 %) | — | — | no |
| seg-algaida-manacor | pm-manacor | PMV-03 Son Ferriol 26 % | 335.8 | 275.2 (+18.1 %) | +1.9 % / −19.7 % | +19.8 % / +2.1 % | no (2.1 % < 3 %) |

Result (Q2): **no recommended area-aware diversion on the reference network** in any of the five
cases. At 08:20 no neighbour of a bottleneck reaches 72 %, so every area is the bottleneck alone;
the bypasses carry under 1 veh/min (through-flow and turning ratios are small) and alone change
the score by −0.5 … +1.9 %. Combined with adaptive mode they score within ±2.1 % of adaptive
alone, below the 3 % bar. The −40 % case of FEAT-004 (`seg-arago-espanya`) is not reproduced: no
route around PM-Aragó is within 1.5 × the primary's free-flow time, so no diversion is produced
there. On the crafted network (`areaBypassSeed`, T17) the area diversion scores +28 % over do
nothing and +28 % over the best non-diversion plan and is recommended.

## Notes / deviations

- **Best signal plan (R7):** the generator cannot run candidates, so "best" is a fixed prior
  (`SIGNAL_PLAN_PRIORITY`: adaptive, then max-pressure retime, then flush) among the signal
  plans generated — adaptive is the one the FEAT-006 measurements recommend.
- **Primary route of a panel:** of the loopless paths (≤ 8 links) from the panel's source into
  the area, the one carrying most flow (first-link demand × turning ratios), then the dominant
  open turn inside the area until the first node outside (the rejoin node); if the phase's only
  through turn is closed, the cheapest open link out. "Flow on the panel's primary route" (R4)
  is that route flow; divertable = min(max diversion × first-link flow, through share × route flow).
- **Upstream depth (R5):** measured from the area (BFS on incoming links). Panels ≤ 4 links
  are preferred; gateway panels (`island-gateway` source) qualify up to 8 links and rank after.
  Budget sharing is proportional per bypass link (design), ranking sets the settings order.
- **Bypass time (R6):** the bypass's current link cost (live/simulated) ≤ 1.5 × the primary's
  free-flow time. Panels whose source is inside the area are skipped (they cannot bypass it).
- **Diverted size:** as the design says, the plan diverts the full capped amount (no "need"
  target as FEAT-004); the evaluator decides. Only diverting panels (≥ 5 %) get a setting.
- **R8** applies to every candidate containing a diversion (also FEAT-004 and road-vector
  ones), against the best non-diversion candidate that was run in the same group.
- **R9 fields:** on `PlanEvaluation` (`areaDelayVehH`, `outsideDelayVehH`, `vsBestNonDiversionPct`)
  and `PlanGroup.baselineArea`, not on `RunMetrics`, so the shared baseline stays identical across
  groups (FEAT-006 test) and `runPlan` is unchanged. `PlanGroup.areaDiversionReason` holds the
  design's `reason` (`ok`, `no-area-bypass:no-route|no-panel`, `no-spare-capacity`,
  `no-through-traffic`); `CandidatePlan.areaNodeIds` carries the area to the evaluator.
- **Incidents:** an applied area plan is recomputed around its area (never replaced by a link
  plan) when an incident hits its primaries or its bypasses; without a bypass it is retired.
- **Budget (R13):** the area candidates take diversion slots under the cap of 8; each run costs
  as before (~180–215 ms per 30-min run alone). T21 alone 1.7–1.8 s; in the parallel full suite
  2.6–2.7 s (best of 3, one run truncated before passing), as tight as before this feature.
