# Design — Demand-actuated signals that do not stop a clear road

> Technical decisions for FEAT-003. Requires FEAT-002 (`RoadGraph`, arrivals,
> link occupancy).

## Summary

Signal timing moves out of `PalmaTrafficEngine.step()` into a controller
per intersection, chosen by mode. All controllers share one state machine
(`GREEN → AMBER → ALL_RED → GREEN`) and differ only in *when to end a green*
and *which phase comes next*. The actuated controller reads virtual detectors
fed by FEAT-002 arrivals; max-pressure reads queues and downstream occupancy.
Fixed-time and green-wave use a cycle clock with offsets, so
`cycleOffsetSeconds` finally has an effect.

## Affected Files

| File | Action | Reason |
|------|--------|--------|
| `server/signals/controller.ts` | create | Shared state machine, clearance, decision hook (R4, R8) |
| `server/signals/actuated.ts` | create | Detectors, hold, skip, gap-out, max-out, max red (R2–R7) |
| `server/signals/maxPressure.ts` | create | Pressure and full-link guard (R9, R10) |
| `server/signals/fixedTime.ts` | create | Cycle clock with offsets for manual and green wave (R11) |
| `server/trafficEngine.ts` | modify | Delegate timers to the controller of the current mode; record reasons (R1, R15) |
| `server/index.ts` | modify | Accept `actuated`; extend timing payload validation (R1, R12) |
| `shared/types.ts` | modify | `ControlMode` adds `'actuated'`; `SignalColor` adds `'ALL_RED'`; optional `lastSwitchReason`, `redWaitSeconds[]`, actuation params |
| `client/src/App.tsx`, `IntersectionInspector.tsx` | modify | Mode button, parameters, reason and red-wait display |
| `server/signals/*.test.ts` | create | Tests per R |

## Signatures and Structures

```ts
type SwitchReason = 'fixed' | 'gap-out' | 'max-out' | 'skip' | 'max-red' | 'pressure' | 'manual';

interface ActuationParams { gapSec: number; allRedSec: number; maxRedSec: number } // defaults 3, 2, 120

interface PhaseDemand { queue: number; secondsSinceArrival: number; redWaitSec: number;
                        downstreamFull: boolean; pressure: number }

interface SignalController {
  /** Called on GREEN each tick; true = start clearance now. */
  shouldEndGreen(node: IntersectionNode, demand: PhaseDemand[], elapsedGreenSec: number): SwitchReason | null;
  /** Called when clearance ends; returns the next phase index. */
  nextPhase(node: IntersectionNode, demand: PhaseDemand[]): { index: number; reason: SwitchReason };
}

function controllerFor(mode: ControlMode): SignalController;
```

`POST /api/intersections/:id/timing` body gains optional
`{ gapSec?, allRedSec?, maxRedSec? }`.

## Algorithm / Flow

```
per tick, per node:
  update demand[] from FEAT-002 (queue, arrivals this tick, red wait += dt for non-green)
  if GREEN:
     elapsed += dt
     reason = controller.shouldEndGreen(...)
       actuated: if elapsed < minGreen → null
                 if no conflicting demand → null (hold, R2)
                 if any phase redWait ≥ maxRed → 'max-red'
                 if elapsed ≥ maxGreen → 'max-out'
                 if queue == 0 and gap ≥ gapSec → 'gap-out'
       adaptive: elapsed ≥ greenSeconds (rebalanced) or max-red
     if reason → AMBER 3 s → ALL_RED allRedSec
  on end of ALL_RED: {index, reason} = controller.nextPhase(...)
       actuated: first phase (cyclic) with max-red pending, else next with demand (skip, R3)
       adaptive: argmax pressure among phases not blocked by R10; max-red overrides
  GREEN(index); lastSwitchReason = reason; redWait[index] = 0
```

Green-wave cycle clock: `t_local = (tick − offset) mod C`, `C` = Σ greens +
clearances of the reference intersection; favoured phase green starts at
`t_local = 0`.

## Error Handling

| Condition | Response |
|-----------|----------|
| Parameters out of range | Clamp (R12); 400 only for non-numeric values |
| All phases blocked by full links | Keep current phase red-clear; select by max red (R7) to avoid deadlock |
| Mode switch mid-green | Finish current green under the new controller's rules; no instant switch |

## Discarded Alternative

**Reinforcement-learning signal agents.** Potentially better at scale, but needs
training infrastructure and gives no guarantee on min green or starvation, which
operators require. Actuated + max-pressure are standard, explainable (R15) and
have known stability properties.

## Risks and Edge Cases

- Holding green indefinitely (R2) can starve a phase whose detector misses
  demand; R7 caps it regardless of detection.
- Max-pressure is known to oscillate with short decision intervals; decisions
  happen only after min green.
- `ALL_RED` is a new `SignalColor`; old clients must render it as red
  (`signalHex` default branch already does).
- Q1 pedestrian phases: never skipped, so cycle length still includes them.
