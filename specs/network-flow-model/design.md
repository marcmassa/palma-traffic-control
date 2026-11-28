# Design — Conserving city-wide flow model

> Technical decisions for FEAT-002. Aligns with `DESIGN.md` principles
> *deterministic engine* and *vehicle conservation*.

## Summary

Vehicles become a conserved quantity. Each tick: origins generate vehicles from
an OD table; vehicles travel along links as time-stamped cohorts; at the stop
line they join the queue of the link's target phase; green phases discharge into
their movements (outgoing links or the node's local exit), limited by saturation
flow and by downstream free storage. Corridor load, saturation, wait and
throughput are all computed from these vehicle counts.

The class `PalmaTrafficEngine` keeps its public API (R17); its internals move to
a small `server/network/` module so that FEAT-003…006 can reuse the graph,
routing and cloning.

## Affected Files

| File | Action | Reason |
|------|--------|--------|
| `server/network/graph.ts` | create | Types, index building, validation (R1, R2, R3) |
| `server/network/seed.ts` | create | Derives lengths, lanes, movements and OD from `palmaNetwork.ts` (R1, R4, R5) |
| `server/network/flow.ts` | create | Cohort links, discharge with spillback, origin queues (R6–R10) |
| `server/network/rng.ts` | create | Seeded PRNG (mulberry32) for the demand wave (R15) |
| `server/palmaNetwork.ts` | modify | Optional `lanes` per corridor and `exitShare` per phase overrides |
| `server/trafficEngine.ts` | modify | Delegate stepping to `flow.ts`; metrics from vehicles; `clone()` (R12–R17) |
| `shared/types.ts` | modify | Optional link fields and network totals (R9, R11) |
| `server/network/*.test.ts` | create | Tests for every R |
| `client/src/components/IntersectionInspector.tsx` | modify | Show link occupancy and origin queues (read-only) |

## Signatures and Structures

```ts
// shared/types.ts (additions, all optional for old clients)
interface CorridorSegment {
  lengthMeters?: number; lanes?: number; storageVeh?: number;
  vehiclesOnLink?: number; occupancyPct?: number;
  inflowPerMin?: number; outflowPerMin?: number;
}
interface NetworkTotals { entered: number; exited: number; inNetwork: number; originQueued: number }
interface SimulationState { totals?: NetworkTotals; originQueues?: Record<string, number> }

// server/network/graph.ts
interface Movement { toLinkId: string | null /* null = local exit */; ratio: number }
interface PhaseMovements { nodeId: string; phaseIndex: number; movements: Movement[] }
interface Origin { id: string; nodeId: string; phaseIndex: number; firstLinkId?: string }
interface OdDemand { originId: string; vehPerHour: number }   // destination = movement chain
interface RoadGraph {
  nodes: Map<string, IntersectionNode>; links: Map<string, LinkState>;
  movements: Map<string /* `${node}:${phase}` */, Movement[]>;
  outgoing: Map<string, string[]>; incoming: Map<string, string[]>;
}
function buildGraph(data: NetworkData): RoadGraph;           // throws on R2 violations

// server/network/flow.ts
interface Cohort { vehicles: number; readyAtTick: number }
interface LinkState { id: string; storageVeh: number; freeFlowSec: number; cohorts: Cohort[]; ... }
function stepFlow(graph: RoadGraph, ctx: FlowContext, dtSec: number): FlowStepResult;

// server/trafficEngine.ts
constructor(serverHasGoogleKey?: boolean, opts?: { seed?: number; network?: NetworkData });
clone(): PalmaTrafficEngine;   // deep copy of graph + counters + rng state (R16)
```

## Algorithm / Flow

```
per tick (dt = 1 s):
1. timers (unchanged FEAT-001 rules; FEAT-003 replaces them)
2. demand: for each origin, n = vehPerHour/3600 × scenario × wave(rng) × dt
           → push to origin queue; entered += n
3. origin release: move min(originQueue, free storage of first link) onto that link
   as a cohort ready at tick + freeFlowSec  (origins without a link feed the phase queue)
4. arrivals: cohorts with readyAtTick ≤ tick move from link to target phase queue
5. discharge: for each GREEN phase: cap = satFlow × dt × boosts
     for each movement m (ratio r, after PMV adjustment R13):
        want = min(queue, cap) × r
        if m.toLink: send = min(want, freeStorage(m.toLink)); push cohort
        else:        send = want; exited += send
     queue -= Σ send                                     (spillback: remainder stays, R8)
6. metrics: occupancy = vehicles/storage; load = 0.6×occupancy + 0.4×(outflow/capacity);
   saturation per node from queue/storage and demand/capacity; wait from queued veh-s
7. assert |entered − inNetwork − exited| < 1e-6 (dev/test builds throw; prod logs once)
```

**Seeding (Q1):** link length = haversine length of the schematic path; lanes = 2
(urban), 3 (Ma-xx), overridable; free-flow = length / (48 or 90 km/h).
Movements of a phase: each corridor leaving with that `fromPhaseIndex` gets an
equal share of `1 − exitShare`, `exitShare` = 0.35 urban / 0.15 gateway by
default. OD: current `inflowPerMin` per phase becomes that phase's local origin
demand, so the calibrated MVP volumes carry over.

## Error Handling

| Condition | Response |
|-----------|----------|
| Invalid network data | `buildGraph` throws `NetworkDataError(id, reason)` at startup |
| Conservation drift > 1e-6 | Throw in tests/dev; in production log once and add an event |
| Storage 0 (zero-length link) | Validation error (R2) |
| Movement to a closed link (FEAT-004) | Treated as free storage 0 → spillback |

## Discarded Alternatives

- **Full cell transmission model (CTM) with cells of ~100 m.** Better
  shockwave propagation, but needs per-cell parameters we do not have, multiplies
  state size by ~10 and the tick budget with it. Cohort links with storage give
  conservation and spillback at a fraction of the cost; CTM can replace
  `flow.ts` later behind the same interface.
- **External microsimulator (SUMO via TraCI).** Realistic, but a second
  process and a native dependency violate the *no new runtime service*
  constraint and break the offline demo.

## Risks and Edge Cases

- Heuristic ratios can create unrealistic gridlock loops (Q1). Mitigation:
  stress harness in FEAT-007; per-phase overrides in `palmaNetwork.ts`.
- Behaviour change: KPIs and saturation values shift; FEAT-001 numeric tests
  that assert specific values must be relaxed to relationships.
- Floating-point accumulation over hours: totals kept as `number`; tolerance
  1e-6 is checked per tick on deltas, plus a long-run test at 1e-3.
- Cohort arrays grow with dt × links; merge cohorts that share `readyAtTick`.
