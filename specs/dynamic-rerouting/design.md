# Design — City-wide route guidance and diversion plans

> Technical decisions for FEAT-004. Builds on the FEAT-002 `RoadGraph`.

## Summary

A router computes k loopless shortest paths (Yen's algorithm over Dijkstra)
with live link costs. A planner turns a congested link into a diversion plan:
it finds the panels whose source phase feeds traffic onto that link, asks the
router for alternatives that avoid it, and sizes each panel's diversion so the
combined extra flow on every alternative link stays under 80 % of its spare
capacity. Incidents reduce or zero a link's capacity, trigger the planner for
affected panels, and expire on the simulated clock. Panels keep their current
fixed pair as the fallback plan.

PMV diversion in FEAT-002 is a movement-ratio shift at the source phase. A route
with several links is approximated by diverting at the first divergence point
(the panel's source phase) and adding the extra flow to downstream movements on
the advertised route proportionally (*route-following share*).

## Affected Files

| File | Action | Reason |
|------|--------|--------|
| `server/routing/router.ts` | create | Dijkstra + Yen k-shortest, diversity filter, costs (R1–R4, R16) |
| `server/routing/planner.ts` | create | Plans, spare-capacity cap, gain threshold, messages (R8–R11, R13, R15) |
| `server/routing/incidents.ts` | create | Incident store, expiry on sim clock, capacity factors (R5, R6) |
| `server/trafficEngine.ts` | modify | Incident capacity in flow, plan apply/revert, recompute on incident (R7, R12) |
| `server/index.ts` | modify | New endpoints (below) |
| `shared/types.ts` | modify | `Route`, `DiversionPlan`, `Incident`; optional `incidents`, `activePlans` in state |
| `client/src/components/*Map*.tsx` | modify | Route overlay with times and savings (R14) |
| `client/src/components/RoutePanel.tsx` | create | OD query, plan list, apply/revert, incident form |
| `server/routing/*.test.ts` | create | Tests per R |

## Signatures and Structures

```ts
interface Route { id: string; linkIds: string[]; liveSec: number; freeFlowSec: number; lengthM: number; name: string }
interface Incident { id: string; linkId: string; type: 'closure' | 'capacity'; capacityFactor: number;
                     createdAtSimSec: number; endsAtSimSec?: number; source: 'operator' | string }
interface PanelSetting { panelId: string; diversionPct: number; advertisedRouteId: string; message: string }
interface DiversionPlan { id: string; targetLinkId: string; primary: Route; alternatives: Route[];
                          settings: PanelSetting[]; expectedSavingSec: number; reason: string }

function kShortestRoutes(g: RoadGraph, from: string, to: string, k: number, cost: (linkId: string) => number): Route[];
function planForLink(g: RoadGraph, linkId: string, state: FlowSnapshot): DiversionPlan;
```

REST:
```
GET    /api/routes?from=<nodeId>&to=<nodeId>&k=3       → Route[]
POST   /api/plans  { targetLinkId }                       → DiversionPlan (not applied)
POST   /api/plans/:id/apply | /revert                     → state
POST   /api/incidents { linkId, type, capacityFactor, durationMin? } → Incident
DELETE /api/incidents/:id                                 → state
```

## Algorithm / Flow

```
cost(link) = closed ? ∞ : freeFlowSec × (liveFactor if age < 15 min else simFactor)
Yen(k): shortest by Dijkstra; spur paths from each node of the previous route,
        removing used edges; keep candidates in a heap; skip if overlap > 80 % (R2)

planForLink(L):
  panels = those whose source phase has a movement onto L or onto a link whose route reaches L
  for each panel p: primary = route through L; alts = kShortest avoiding L
     best = first alt with saving ≥ max(10 %, 60 s) else diversion 0 (R10)
  desired_p = flow_on_L_from_p × min(maxDiversion_p, share needed to bring L to 85 % load)
  for each link e on any chosen alt: budget_e = 0.8 × spare(e)              (R9)
  scale all desired_p on links sharing e so Σ ≤ budget_e (proportional, R11)
  message_p = `${alt.name} · AHORRA ${round(saving/60)} MIN`                 (R13)
```

Incidents: on create/remove → set link capacity factor → `planForLink` for
every link whose plans include it → apply automatically only to panels in
`autoBalance` (operator-owned panels get a suggestion event).

## Error Handling

| Condition | Response |
|-----------|----------|
| Unknown node/link id | 404 |
| `k` outside 1–5, factor outside 0–1, negative duration | 400 |
| No route (disconnected or all closed) | 200 with `[]`; plan with all diversions 0 and reason `no-alternative` |
| Plan stale (applied after state changed > 60 s) | 409 `plan-stale`; client re-requests |

## Discarded Alternative

**Dynamic user equilibrium assignment (Frank-Wolfe) every tick.** Gives
system-optimal splits but is iterative, slower than the tick budget on a 10×
network, and hard to explain to an operator. Yen + capacity cap gives
explainable "this panel, this route, this many minutes" decisions and meets the
budget. Equilibrium can be evaluated offline in FEAT-006.

## Risks and Edge Cases

- Oscillation: diverting everyone makes the alternative the new jam. The 80 %
  spare cap and the 10 % / 60 s gain threshold damp it; FEAT-006 evaluates plans
  before applying.
- Route-following share is an approximation of path-based routing; documented
  in the inspector.
- Closing a gateway's only link: vehicles accumulate in the origin queue
  (FEAT-002 R9), visible as such, never lost.
