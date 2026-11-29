# Design — Stress detectors that can fail on this network

> Technical decisions for FEAT-011. Extends `server/stress/**` (FEAT-007); no
> engine behaviour changes.

## Summary

Detectors are online, constant-memory trackers fed once per simulated second
from engine snapshots. Growth detectors keep a 30-minute window of per-minute
samples and test "keeps growing" as a least-squares slope over the window of
more than 0.5 vehicles per minute plus a last-sample ≥ first-sample check, so a
queue that filled and stays flat is not growth (amended 2026-11-29, human
decision). The CI smoke subset uses demand the network copes with (1× and 1.2×)
and fails on growth again. Gridlock detectors track zero or
low discharge windows and arm a recovery timer when the harness drops demand
back to 1×. Districts come from `IntersectionNode.district` (urban) and
`island` (gateways); baselines are measured on a 1× warm-up clone.

## Affected Files

| File | Action | Reason |
|------|--------|--------|
| `server/stress/detectors.ts` | modify | Entry-queue and phase-queue growth, node and district gridlock (R1–R4) |
| `server/stress/districts.ts` | create | Node → district map, 1× baselines (R4, R5) |
| `server/stress/runner.ts` | modify | Feed new detectors; per-node discharge from engine; recovery window (R3, R4) |
| `server/stress/report.ts` | modify | New report fields (R7) |
| `server/stress/scenarios.ts` | create | Crafted failing scenarios on the reference network (R6) |
| `server/stress/detectorsV2.test.ts` | create | Fail/pass pairs per detector (R6) |
| `server/trafficEngine.ts` | modify (read-only accessor) | Expose per-node discharge per tick if not already available |
| `progress/impl_stress-detectors-v2.md` | create | Traceability and matrix verdicts (R8) |

## Signatures and Structures

```ts
interface GrowthWindow { push(minuteSample: number): void; growing(): boolean } // 30 samples
interface NodeGridlockTracker { tick(discharged: number, queued: number, demandIs1x: boolean): Failure | null }
interface DistrictTracker { tick(dischargeByDistrict: Map<string, number>, demandIs1x: boolean): Failure | null }
function districtsOf(state: SimulationState): Map<string /* nodeId */, string /* district */>;
type FailureKind = 'lost' | 'unbounded' | 'unbounded-entry' | 'starvation' | 'gridlock' | 'gridlock-node' | 'gridlock-district';
```

Crafted scenarios (R6): entry growth = close the only link of a gateway origin
at 2× demand; phase growth = force a phase's green to its minimum with 3× demand
on that approach; node gridlock = close every outgoing link of one node;
district gridlock = close all links leaving a district for 15 min; healthy =
night preset 1×.

## Error Handling

| Condition | Response |
|-----------|----------|
| Node without `district` | Grouped under `unassigned` and reported as a warning |
| Baseline 0 for a district | District excluded from R4 with a warning |

## Discarded Alternative

**Lower FEAT-007's thresholds instead of adding detectors.** Cheaper, but it
would still miss entry queues (not sampled at all) and network-wide throughput
never reaches zero on this network, so a lower threshold either never fires or
fires on healthy peaks. Dedicated detectors match how this network actually
fails.

## Risks and Edge Cases

- False positives during long but bounded peaks: the 30-min window plus a
  "holds more than 5 min of demand" floor avoids flagging normal rush hours.
- Matrix runtime grows slightly (more trackers); still seconds with workers.
