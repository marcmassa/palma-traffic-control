# Current Session State — 2026-11-28

## Active Task

Map scaling + Google live traffic + extended Palma network (direct user request,
outside the SDD flow; FEAT-001 is still `pending` with no spec).

## Progress

- [x] Vector map: single island→street projection, cursor-anchored zoom (×0.8–×90),
      clustering of Palma signals, label collision avoidance, street names at deep zoom
- [x] Google Maps view: zoom LOD, clusters, fit per scope, live Routes spans drawn
- [x] `server/googleRoutes.ts`: Routes API (TRAFFIC_ON_POLYLINE) → real road geometry,
      speed spans, delay factor; server auto-refresh (`GOOGLE_TRAFFIC_REFRESH_SEC`)
- [x] Network: 25 nodes (15 urban), 40 corridors, 7 PMV (+PMV-07 Marítim → Joan Miró)
- [x] Tests 12/12, typecheck, build, check.sh pass; screenshots verified vector map

- [x] Deployed to Vercel production: https://proxffic.vercel.app (project `proxffic`,
      `api/index.ts` + `vercel.json`; API, `/ws` and Google live sync verified). Server keys
      (`GOOGLE_MAPS_API_KEY`, `TOMTOM_API_KEY`) set as production env vars; no browser key.

## Pending

- Vercel: simulation state lives in one function instance (resets on idle, not shared
  between instances); control endpoints are public. Browser Maps key not deployed.

- Routes sync verified with a real key in `.env`: 39/40 corridors live.
  `seg-soller-valldemossa` gets an empty Routes response (no route for its vias): fix the path.
- Maps JavaScript API not verified in a browser yet (open the Google Maps view)
- Roadmap FEAT-002…FEAT-008 added as `pending`; state payload is ~272 KB/s per client
  once corridors are snapped (input for FEAT-007)
- FEAT-001 spec (`/spec`) and human approval to formalise the work

## Blockers

- None

## Next Step

Run with a real `GOOGLE_MAPS_API_KEY` (Maps JS + Routes API enabled) and check
snapped corridors / live chip; then `/spec` FEAT-001.
