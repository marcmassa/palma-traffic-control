# Design — Palma traffic and mobility MVP

> Technical decisions for FEAT-001. The architecture is the one described in
> `DESIGN.md`; this file records the MVP's concrete contracts and the gaps the
> tasks close.

## Summary

A single Node process owns an in-memory `PalmaTrafficEngine` that advances one
simulated second per tick (× speed multiplier) and broadcasts the full
`SimulationState` over WebSocket. Operators act through REST commands (timing,
flush, mode, scenario, PMV, optimise). The React client renders either the
Google basemap or an offline SVG map with level-of-detail rules. Google Routes
API, when keyed, snaps corridors to the real road and feeds a delay factor into
the load model.

The MVP model is deliberately simple (phase queues plus a fixed downstream
split). Its known limits are listed under *Risks* and are the scope of
FEAT-002…FEAT-007; this spec does not fix them.

## Affected Files

| File | Action | Reason |
|------|--------|--------|
| `server/palmaNetwork.ts` | modify | Fix `seg-soller-valldemossa` schematic vias so Routes API returns a route (R12) |
| `server/index.ts` | modify | Return 502 with the first provider error (R13); reject unknown ids/modes (R10) |
| `server/trafficEngine.test.ts` | modify | Tests for R2–R8, R12 |
| `server/api.test.ts` | create | HTTP + WS tests against an ephemeral server (R9, R10, R11, R13) |
| `server/index.ts` | modify | Export `createServer()` so tests start the app on port 0 without the ticker |
| `client/src/mapClustering.ts` | keep | Clustering used by both maps (R16) |
| `client/src/mapLayout.ts` | create | Extract projection, zoom-at-point and label placement as pure functions (R14, R15) |
| `client/src/components/PalmaSimulationMap.tsx` | modify | Use `mapLayout.ts` |
| `client/src/mapLayout.test.ts` | create | Tests for R14–R16 (run by `npm test`) |
| `package.json` | modify | `npm test` runs every `*.test.ts` |

## Signatures and Structures

```ts
// server/index.ts
export function createServer(opts: { engine: PalmaTrafficEngine; googleKey?: string; tick?: boolean })
  : { http: http.Server; close(): Promise<void> };

// client/src/mapLayout.ts
export function project(pt: LatLng): { x: number; y: number };
export function zoomAt(view: View, factor: number, anchor: Point): View;   // clamps k to [0.8, 90]
export function placeLabels(markers: Rect[], candidates: LabelCandidate[]): Set<string>;
//   candidates sorted by priority; `force` = selected element
```

REST contract (unchanged): `POST /api/intersections/:id/timing|flush`,
`/api/mode`, `/api/scenario`, `/api/sim/control`, `/api/optimize`,
`/api/panels/:id`, `/api/panels/auto-overflow`, `/api/google-traffic-sync`;
`GET /api/state`, `/api/health`; WS `/ws` → `{ type: 'state', data }`.

## Algorithm / Flow

```
tick: timers (GREEN→AMBER 3 s→next phase) → PMV auto-balance (±5 %/tick)
    → per phase: ambient inflow; if green, discharge ≤ outflow×boosts
    → discharged × 0.44 split primary/alternative by PMV %, else × 0.42 over outgoing corridors
    → recompute saturation, bottleneck flag, corridor load × Google factor × PMV modifier
    → KPIs + history every 2 ticks
```

## Error Handling

| Condition | Response |
|-----------|----------|
| Unknown intersection / panel id | 404 `{ error }`, state unchanged |
| Invalid mode / scenario | 400 `{ error }`, state unchanged |
| No Google key on sync | 400 `{ error }` |
| Routes API fails for all corridors | 502 `{ error: first provider message }`, previous data kept |
| Maps JS key rejected in browser | Inline error with a button back to the vector map |

## Discarded Alternative

**Render the map with a tiled library (Leaflet/MapLibre + OSM) instead of a
hand-made SVG map for the offline mode.** It would give real streets offline,
but it needs tile hosting or an internet tile server (so it is not really
offline), adds a dependency, and duplicates what the Google view already gives
when online. The SVG map keeps the demo self-contained; real streets come from
Google when a key exists.

## Risks and Edge Cases

- The MVP model loses vehicles (fixed split, 85-vehicle clamp) and many nodes
  saturate at 99 % in morning peak; accepted for the MVP, fixed by FEAT-002.
- `cycleOffsetSeconds` is stored but not applied to timers, so the green wave is
  only a green-time preset; fixed by FEAT-003.
- Full-state broadcast is ~272 KB/s per client once snapped; FEAT-007.
- A browser key restricted by HTTP referrer fails on server-side Routes calls;
  the UI shows the provider error.
- Routes API may return no route when a via sits on the wrong side of a
  dual carriageway (seen on `seg-soller-valldemossa`); vias must sit on the
  carriageway in the corridor's direction.
