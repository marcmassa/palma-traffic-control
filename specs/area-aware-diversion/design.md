# Design — Diversions that bypass the whole congested area

> Technical decisions for FEAT-012. Extends `server/routing/planner.ts`
> (FEAT-004) and `server/planner/generators.ts` / `evaluator.ts` (FEAT-006);
> no change to the flow model.

## Summary

For each bottleneck the planner first builds its congested area with a
two-hop BFS over the road graph filtered by saturation. The router runs Yen
k-shortest with every area node removed (cost ∞) to find bypass routes from
each upstream panel's source node to rejoin nodes beyond the area (nodes on the
primary route after the area). Diverted flow per panel is the minimum of: the
panel's maximum diversion, the primary flow's through share, and the 80 %
spare-capacity budget along the bypass up to the rejoin link, shared across
panels like FEAT-004 R11. Candidates are added to the FEAT-006 generator, and
the evaluator compares them against both do-nothing and the best non-diversion
candidate.

## Affected Files

| File | Action | Reason |
|------|--------|--------|
| `server/routing/area.ts` | create | Congested area BFS, rejoin nodes, through share (R1, R4) |
| `server/routing/planner.ts` | modify | `planAroundArea()`: bypass routes, capacity to rejoin, upstream panel ranking (R2, R3, R5, R6) |
| `server/routing/router.ts` | modify | Optional node exclusion set for Yen (R2) |
| `server/planner/generators.ts` | modify | Area diversion alone and combined with best signal plan (R7) |
| `server/planner/evaluator.ts` | modify | Best-non-diversion comparison, area/outside delay (R8, R9) |
| `shared/types.ts` | modify | Optional `areaNodeIds`, `areaDelayVehH`, `outsideDelayVehH`, `reason` fields |
| `client/src/components/PlanComparison.tsx` | modify | Show area vs outside delay (R9) |
| `server/routing/area.test.ts`, `server/planner/areaDiversion.test.ts` | create | Tests per R |
| `progress/impl_area-aware-diversion.md` | create | R10 evidence |

## Signatures and Structures

```ts
interface CongestedArea { bottleneckId: string; nodeIds: Set<string>; rejoinNodeIds: string[] }
function congestedArea(state: SimulationState, g: RoadGraph, bottleneckId: string, satThreshold = 72, hops = 2): CongestedArea;
function throughShare(g: RoadGraph, primaryLinkIds: string[], area: CongestedArea): number; // 0..1
function planAroundArea(g: RoadGraph, state: FlowSnapshot, area: CongestedArea): DiversionPlan | { reason: 'no-area-bypass' };
kShortestRoutes(g, from, to, k, cost, opts?: { excludeNodeIds?: Set<string> });
```

## Algorithm / Flow

```
area = bottleneck ∪ {n : dist(n, bottleneck) ≤ 2, sat(n) ≥ 72}
for panel p within 4 links upstream (BFS on incoming links), ranked by through-flow:
   primary = route from p.source through the area to the first node after it
   rejoins = nodes of primary after the area
   bypass  = best Yen route p.source → any rejoin with area nodes excluded
             and time ≤ 1.5 × primary free-flow             (else reason no-area-bypass)
   divert_p = min(maxDiversion_p · flow_p, throughShare · flow_p)
budget: for each link e on bypasses up to the rejoin link: Σ divert ≤ 0.8 · spare(e)  (scale proportionally)
candidate = panel settings with advertised bypass routes (route following, FEAT-004)
evaluator: recommended iff score ≤ 0.95 · doNothing AND score ≤ 0.97 · bestNonDiversion
metrics: areaDelay = Σ delay on links whose target ∈ area; outsideDelay = rest
```

## Error Handling

| Condition | Response |
|-----------|----------|
| Area contains a gateway origin's only link | That origin is excluded from diversion (cannot bypass) |
| No upstream panel within 4 links | `no-area-bypass` with reason detail `no-panel` |
| Budget scales a panel below 5 % | Panel dropped from the plan |

## Discarded Alternative

**Add per-vehicle destinations (OD routing) to the flow model.** It would make
"through traffic" exact and allow true route choice, but it changes FEAT-002's
core model, multiplies state, and needs OD data we do not have. The local-exit
proxy (Q1) keeps the model and is replaceable later.

## Risks and Edge Cases

- Palma's ring roads may lack bypass capacity at peak; R10 may show no
  recommended diversion, which is still useful operator information (Q2).
- Area recomputed per planning cycle; a plan advertised at one cycle may cross a
  node that joins the area later — the next cycle's evaluation replaces it.
