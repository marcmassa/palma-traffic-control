# Implementation — FEAT-005 demand-forecast

Code: `server/time/{simClock,holidays}.ts`, `server/demand/{profiles,calendar}.ts`,
`server/forecast/{forecaster,scheduler,routes}.ts`, `client/src/components/ForecastTimeline.tsx`.
Shared edits: `SCENARIO_PRESETS` in `server/palmaNetwork.ts`; engine clock, demand model
(`base × profile × surges`), calendar, `clone({events:false, history:false})`, forecast
publication in `server/trafficEngine.ts`; optional `simDateTime`, `dayType`, `calendar`,
`forecast`, `forecastAccuracy` in `shared/types.ts`; scheduler + routes + dirty middleware
in `server/index.ts`; timeline + calendar editor in `client/src/App.tsx`; dashed
forecast ring in `PalmaSimulationMap.tsx` (optional `predictedBottlenecks` prop).

## R ↔ test

| R | Test |
|---|------|
| R1 | `server/time/simClock.test.ts` "T11/R1" ×4 (exact advance, DST spring/autumn, engine state, ISO parsing) |
| R2 | `simClock.test.ts` "T12/R2" (weekday, Saturday, Sunday, 1 March 2027, Sant Sebastià, Good Friday) |
| R3 | `server/demand/demand.test.ts` "T13/R3" ×3 (96 bins, interpolation, engine demand) |
| R4 | `demand.test.ts` "T14/R4" (window, product, cap 3) |
| R5 | `demand.test.ts` "T15/R5"; `server/forecast/api.test.ts` "R5/R6 … 400" |
| R6 | `api.test.ts` "T16/R6" (POST/DELETE `/api/calendar`, next tick) |
| R7 | `simClock.test.ts` "T17/R7"; `api.test.ts` "R7: /api/clock …" |
| R8 | `demand.test.ts` "T18/R8" (5 presets: clock, day type, surges, vehicles kept) |
| R9 | `server/forecast/forecaster.test.ts` "T19/R9" ×2; `api.test.ts` "R9: GET/POST /api/forecast" |
| R10 | `api.test.ts` "T20/R10" ×3 (fake timers 60 s + dirty, budget backoff, panel command via HTTP) |
| R11 | `forecaster.test.ts` "T21/R11" (single node, demand step, onset ± 2 min of the analytic value) |
| R12 | `forecaster.test.ts` "T22/R12" (median of 5 < 1 s; measured ≈ 0.4–0.6 s) |
| R13 | `forecaster.test.ts` "T23/R13" (minute 0 / 15 / 30, stale ignored) |
| R14 | `forecaster.test.ts` "T24/R14" ×2 (tracker per horizon, 24 h window, reset; live engine) |
| R15 | `client/src/components/forecastTimeline.test.ts` "T25/R15" ×3 |

## Notes / deviations

- Surge `originIds` accept origin ids (`local:<node>:<phase>`) or node ids (all origins of the node).
- Scenario `inflowMultipliers` no longer drive demand (R3/R8); `outflowMultiplier` still applies.
  FEAT-002's engine-level R4 test was adapted to integrate the time-varying multiplier.
- Dirty marking (R10) is an Express middleware: any successful non-GET `/api/*` command
  except `/api/forecast`, `/api/sim/control`, `/api/citizen*`, `/api/autopilot`.
- Scheduler runs only with `tick` (or `forecast: true`); `POST /api/forecast` always works.
- Under the FEAT-002 Q1 calibration issue peak presets forecast 18–21 of 25 nodes as
  bottlenecks within 60 min (night: 2). With the same seed and no live data the clone
  replays the live run exactly, so R14 error is ~0 unless commands/autopilot/live data diverge.

## Post-review fixes (2026-11-28, review_feat005-008)

- D5-1 (R15): `GoogleMapsView` (the default map when a key is set) now takes an optional `predictedBottlenecks` prop (passed from `App.tsx`) and draws a violet hollow ring per predicted bottleneck, with the onset in the title. Pure helper `forecastMarkerSpecs` follows the node LOD (urban from zoom 12, gateways and the selected node always). Test: `client/src/components/googleForecastMarkers.test.ts` "R15 (D5-1)" ×2.
- D5-2 (R14): `POST /api/clock` (`server/forecast/routes.ts`) now resets forecast accuracy and pending forecasts on any clock jump, not only backwards ones. Test: `server/forecast/api.test.ts` "R14 (D5-2): a forward clock jump discards pending forecasts and accuracy samples".
