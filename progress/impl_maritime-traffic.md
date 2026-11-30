# FEAT-009 maritime-traffic — implementation notes

Implemented 2026-11-30 by `typescript-implementer` on `feat/live-traffic-deploy-roadmap`
(spec approved by MarcMassa the same day, compliance amendment R17–R22 included).

## What was built

- `server/maritime/`: `aisProvider.ts` (aisstream.io WebSocket, bbox, backoff 1→30 min,
  key redaction, receive-only), `decode.ts` (normalise + R4 validation), `store.ts`
  (per-MMSI state, 30-min expiry, 60-kn jump rule, pseudonymised keys), `privacy.ts`
  (daily HMAC pseudonyms, retention constants), `ports.ts` (Palma, Alcúdia: zones,
  capacities, AtoN registry, road origins/exits, approach routes), `monitor.ts`
  (arrivals, ETA, R8–R12 alerts, CPA/TCPA), `bridge.ts` (surges, re-forecast,
  signal preparation, audit as actor `maritime`), `schedule.ts` (bundled calls),
  `service.ts` (wiring, R15 fallback, citizen arrivals), `geo.ts` (flat-earth helpers).
- Server: `createServer({ aisProvider, maritime })`, bootstrap reads
  `AISSTREAM_API_KEY`/`AIS_PROVIDER`; `engine.setMaritime` publishes `state.maritime`
  (classified NOT_MIRRORED for the twin; surges reach the twin through `addSurge`).
- Planner (R21): `generateArrivalCandidates` (signal plans for a port exit, start 10 min
  before docking) and `ActionPlanner.prepareForArrival[Async]`; arrival groups carry
  `arrival` and stay listed until an hour after docking.
- Client: `maritimeLayout.ts` (LOD + greedy labels), `MaritimeSvgLayer` (vector map),
  Google map markers/polygons with the same rules, `MaritimePanel`, citizen
  `ArrivalsCard`, `aisstream` attribution.
- Compliance: provider `aisstream`, activity `maritime-ais`, personal-data fields
  (`Vessel.mmsi`, decode reports), drift sources, legal docs, `Actor` kind `maritime`.

## R ↔ test

| R | Tests |
|---|-------|
| R1 | `server/maritime/aisProvider.test.ts` T8 (no config → no provider/connection; bbox subscription on open), backoff test |
| R2 | `aisProvider.test.ts` T9 (key absent from `/api/state`, `/api/citizen/state`, WS, status, logs) |
| R3 | `server/maritime/store.test.ts` T10 (state fields, 30-min expiry), type mapping |
| R4 | `store.test.ts` T11 (invalid MMSI, out of range, not-available values, > 60 kn jump) |
| R5 | `client/src/maritimeLayout.test.ts` T12 (LOD thresholds, symbols per zoom, SVG render, label collision, Google labels) |
| R6 | `server/maritime/monitor.test.ts` T13 |
| R7 | `monitor.test.ts` T14 (fixture track ± 2 min), course-rule test |
| R8 | `monitor.test.ts` T15 (10 min → alert, 9 min → none) |
| R9 | `monitor.test.ts` T16 (81 % → alert, 80 % → none) |
| R10 | `monitor.test.ts` T17 (CPA 0.05 nm / TCPA 4 min → alert; diverging → none) |
| R11 | `monitor.test.ts` T18 |
| R12 | `monitor.test.ts` T19 (flag, 80 m > tolerance, 30 m ok) |
| R13 | `server/maritime/bridge.test.ts` T20 (origins, 10-min slices from docking, triangular shape, size ≈ expected vehicles) |
| R14 | `bridge.test.ts` T21 (12-min shift → forecast and surge moved; 6-min → none), T20 (creation → forecast) |
| R15 | `bridge.test.ts` T22 (9 min → AIS; 11 min → scheduled surges, `source: 'scheduled'`, arrivals recorded) |
| R16 | `aisProvider.test.ts` T23 (single socket write = subscription; no outbound requests), `compliance.test.ts` (no vessel endpoint) |
| R17 | `server/maritime/compliance.test.ts` T28 (pseudonym day stability/rotation; store; no ids in logs/audit/API/WS) |
| R18 | `compliance.test.ts` T29 (no persistence in the maritime layer; arrivals ≤ 30 days) |
| R19 | `compliance.test.ts` T30 (register, record, drift, CSP, no browser connection), T31 + `maritimeLayout.test.ts` (attribution); `server/compliance/compliance.test.ts` (docs mirror) |
| R20 | `compliance.test.ts` T31 (citizen payload keys, only ferry/cruise at Palma/Alcúdia), `maritimeLayout.test.ts` (ArrivalsCard) |
| R21 | `bridge.test.ts` T32 (prep under 45 min; planner signal-plan candidates start before docking, evaluated), `compliance.test.ts` (server lists the arrival group) |
| R22 | `compliance.test.ts` T33 (surge, forecast request, signal prep, plan candidates audited as `maritime` with port + ETA, no vessel ids) |

## Decisions and deviations (for review)

- Design file list extended with `service.ts` (orchestration), `geo.ts` and
  `fixtures/messages.ts` (test builders); `surgeForArrival` returns six 10-minute surges
  (the FEAT-005 calendar has rectangular windows, so the triangle is sliced).
- R4 "not available": position (91/181), SOG 102.3 and COG 360 discard the report;
  heading 511 is common on small craft and is kept as "no heading" (field optional).
- Ferries vs cruise ships: AIS type 60–69 split by length (≥ 250 m = cruise/passenger).
- Q2 stays open: vehicles by length table; cruise passengers × 0.25 used as road trips.
- Times shown for maritime data are on the simulated clock (wall offset from now), so
  surges, ETAs and arrivals line up with the calendar and the forecast.
- AtoN silence is judged only while the AIS feed delivers (no false alerts in fallback).
- Audit params carry no vessel identifiers at all (not even public ferry MMSIs).
- Port geometry, capacities and the AtoN registry (MMSIs 9922460xx) are sample values;
  official ones should come from Ports de Balears.
- `DESIGN.md` component table not updated (outside this role's files).
