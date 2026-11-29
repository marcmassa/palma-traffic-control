# Implementation — FEAT-001 palma-traffic-mvp

## Traceability R<n> ↔ test

| R | Test(s) |
|---|---------|
| R1 | `server/mvp.test.ts` — "R1: bundled network has 15 Palma signals…", "R1: every corridor and panel references…" |
| R2 | `server/mvp.test.ts` — "R2: GREEN reaching zero shows AMBER for 3 s…" |
| R3 | `server/mvp.test.ts` — "R3: an operator green time is clamped…" |
| R4 | `server/mvp.test.ts` — "R4: bottleneck flag ⇔ saturation ≥ 72 % or a phase queue ≥ 26" |
| R5 | `server/mvp.test.ts` — "R5: adaptive mode…", "R5: Optimizar Toda la Red…" |
| R6 | `server/mvp.test.ts` — "R6: green wave applies the preset offsets…" |
| R7 | `server/mvp.test.ts` — "R7: a PMV diversion moves load from the primary to the alternative corridor" |
| R8 | `server/mvp.test.ts` — "R8: recommended diversion is 0 under 66 %…" |
| R9 | `server/api.test.ts` — "R9: a WS client gets the state on connect and after an accepted command", "R9: the ticker broadcasts…" |
| R10 | `server/api.test.ts` — "R10: unknown ids → 404, invalid … → 400, state unchanged" |
| R11 | `server/api.test.ts` — "R11: without a key the sync answers 400 and ticks never call Google" |
| R12 | `server/api.test.ts` — "R12: Routes responses snap every corridor and clamp…", "R12: a heavier live/free-flow ratio…"; T1 live check; T23 browser check |
| R13 | `server/api.test.ts` — "R13: when every corridor fails, sync → 502…", "R13: an empty Routes response…" |
| R14 | `client/src/mapLayout.test.ts` — "R14: zoomAt keeps the anchor…", "R14: zoomAt clamps k…", "R14: one projection…" |
| R15 | `client/src/mapLayout.test.ts` — "R15: placeLabels never returns two overlapping labels…", "R15: placeLabels honours priority…" |
| R16 | `client/src/mapLayout.test.ts` — "R16: vector map clusters…", "R16: Google view radius…"; T23 browser check |

Tests are relational (bounds, monotonic effects), not exact numbers, so they hold
while FEAT-002 replaces the flow model.

## Notes

- T1: `seg-soller-valldemossa` vias moved onto the Ma-11 carriageway; a live sync
  with the `.env` key returned 40/40 corridors (13.1 km for this one).
- T2: `createServer({ engine, googleKey?, tick?, googleAutoSync?, googleRefreshSec?, serveClient?, env? })`
  → `{ app, http, wss, broadcastState(), close() }`. The default export is still the
  `http.Server` (Vercel `api/index.ts`); ticker/auto-sync/listen run only when the
  module is the process entry or on Vercel.
- T23 (2026-11-28, headless Chromium against the running `npm run dev`): Google view
  loads with the `.env` key, TrafficLayer visible (green Google traffic lines with
  corridors hidden), 40 corridors snapped to real roads, chip "Google Live 12:46:33",
  Palma signals drawn as one "15" cluster at island zoom on both maps.
  Screenshots: `progress/screenshots/feat001-google-mallorca.png`,
  `feat001-google-trafficlayer.png`, `feat001-vector-clusters.png`.
  Finding (not in FEAT-001 scope): Google view "Palma Ciutat" frames lng ≈ 2.867
  (Algaida) instead of Palma (≈ 2.65) — `GoogleMapsView` fitBounds/restriction.

## Post-review fixes

- **Defect (R12):** the live/free-flow ratio no longer influenced corridor load; the
  api.test.ts test "R12: a heavier live/free-flow ratio raises the corridor load" had
  been weakened to `>=`.
  **Cause:** FEAT-002 `linkLoadPct` derives load from occupancy and flow only; the
  factor only stretched travel time.
  **Change:** `linkLoadPct(occupancy, outflow, capacity, liveFactor = 1)` multiplies the
  load by the link's own clamped factor (FEAT-002 R12 holds: still occupancy and flow of
  the link, no node saturation; arity stays 3). The engine passes
  `seg.googleDelayFactor`.
  **Tests:** strict `>` restored in that api.test.ts test (it now steps 120 s after the
  sync, since links start empty and an empty link has 0 load at any ratio);
  flow.test.ts "FEAT-001 R12: the link live/free-flow ratio scales its load (no node input)".
