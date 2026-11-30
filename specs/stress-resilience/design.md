# Design — Traffic stress tests and server load hardening

> Technical decisions for FEAT-007. Changes the wire protocol (WS) in a
> backward-compatible way for one release: the server keeps answering
> `GET /api/state` with the full state.

## Summary

**Stress harness** (`scripts/stress.ts`): builds engines with a demand factor,
incident set and mode, steps 7 200 s, and evaluates four invariants per tick
with cheap online detectors. Runs are independent and can use
`worker_threads`. A smoke subset runs in `npm test`.

**Server hardening**: `zod` schemas per endpoint; `express.json({ limit:
'16kb' })`; WS protocol `init` / `delta` / `resync` with per-client sequence
numbers; static network split from dynamic state; backpressure via
`ws.bufferedAmount`; a scheduler that runs ticks against a monotonic clock and
broadcasts on a separate 500 ms timer.

## Affected Files

| File | Action | Reason |
|------|--------|--------|
| `scripts/stress.ts` | create | Matrix runner, detectors, reports (R1–R6) |
| `server/stress/detectors.ts` | create | Conservation, unbounded growth, starvation, gridlock detectors (R2–R5) |
| `server/stress/stress.test.ts` | create | Smoke subset + detector unit tests |
| `server/http/schemas.ts` | create | zod schema per endpoint (R7) |
| `server/http/validate.ts` | create | Middleware → 400 with field paths (R7) |
| `server/ws/protocol.ts` | create | Static/dynamic split, diff, sequence, resync (R9–R11) |
| `server/ws/hub.ts` | create | Client registry, backpressure, broadcast timer (R13, R14) |
| `server/scheduler.ts` | create | Drift-corrected ticking, lag drop (R14, R16) |
| `server/index.ts` | modify | Wire the above; body limit (R8) |
| `shared/types.ts` | modify | `WsMessage` union, `StaticNetwork`, `DynamicState` |
| `client/src/net/stateStore.ts` | create | Apply init/deltas, detect gaps, request resync (R11) |
| `client/src/App.tsx` | modify | Use the store instead of replacing state per message |
| `server/perf/tickBudget.test.ts` | create | 10× network p95 test (R15) |
| `package.json` | modify | `zod` dependency; `stress` script |

## Signatures and Structures

```ts
type WsMessage =
  | { type: 'init'; seq: number; network: StaticNetwork; state: DynamicState }
  | { type: 'delta'; seq: number; patch: DeltaPatch }
  | { type: 'resync' }                                   // client → server
  | { type: 'state'; data: SimulationState };            // legacy, sent only to clients that do not speak v2

interface DeltaPatch {                                   // only changed entries
  intersections?: Record<string, Partial<DynamicNode>>;
  segments?: Record<string, Partial<DynamicLink>>;
  panels?: Record<string, Partial<DynamicMessagePanel>>;
  kpis?: Partial<NetworkKPIs>; events?: TrafficEvent[];  // new events only
  meta?: Partial<SimMeta>;
}

function diff(prev: DynamicState, next: DynamicState): DeltaPatch;   // shallow per entity, numbers compared exactly
class Hub { add(ws): void; broadcast(next: DynamicState): void /* per-client seq, backpressure */ }
class Scheduler { constructor(stepFn, opts: { hz: 1; maxLagSec: 5 }); start(); stop() }

interface StressRun { demand: 1.5 | 2 | 3; incidents: 'none' | 'two-closures' | 'gateway-closed'; mode: ControlMode }
interface StressVerdict { run: StressRun; ok: boolean; failure?: { kind: 'lost'|'unbounded'|'starvation'|'gridlock'; at: number; id?: string };
                          worstQueue: number; worstRedWaitSec: number; throughputVehH: number }
```

Protocol negotiation: client connects to `/ws?v=2`; without `v=2` the server
keeps sending legacy `state` (one-release compatibility).

## Algorithm / Flow

```
scheduler (speed = simulated seconds per real tick, as today):
  every 1000 ms real (monotonic): due = floor((now − t0)/1000) − done
  if due > 5 → log lag event, done += due − 1 (R16)
  repeat due: engine.step(speedMultiplier)
broadcast timer (500 ms): snapshot dynamic state → for each client:
  if bufferedAmount > 1 MB → skipped++ ; if skipped ≥ 10 → close(1013)
  else send delta(seq+1, diff(client.lastSent, snapshot)); client.lastSent = snapshot
detectors (per tick): conservation delta; per link growth slope over 30-min window
  while above storage; per phase red wait vs bound; network throughput zero-window
```

## Error Handling

| Condition | Response |
|-----------|----------|
| Schema mismatch | 400 `{ error, issues: [{ path, message }] }` |
| Body > 16 KB | 413 |
| Client sends unknown WS message | Ignored, counted; close after 20 |
| Client gap in seq | Client sends `resync`; server replies `init` |
| Stress run throws | Verdict `ok: false` with stack; harness continues other runs |

## Discarded Alternative

**JSON Patch (RFC 6902) or a binary protocol (MessagePack/protobuf) for
deltas.** JSON Patch is verbose for many numeric field changes and needs a
library on both sides; binary encoding saves more bytes but complicates
debugging in the browser. Entity-keyed partial objects meet the 30 KB/s target
with plain JSON. Compression (`permessage-deflate`) is a further option kept off
by default because it costs CPU per client.

## Risks and Edge Cases

- Two clients of different versions during rollout: legacy path kept one release.
- Float noise makes every number "changed" each tick; round dynamic numbers to
  the precision shown in the UI before diffing (queues 0.1, % 1, seconds 1).
- Full stress matrix is slow (48 × 7 200 ticks); smoke subset in CI, full nightly (Q1).
- 10× network for R15 is synthetic (reference replicated and stitched); it
  measures scaling, not realism.
