# Implementation — FEAT-008 traffic-data-fusion

Status: all tasks T1–T30 done; T31 (transition) / T32 (history) at closure.
Tests: covered by `npm test` (`server/**/*.test.ts`, `client/src/**/*.test.ts`); fixtures only, `fetch` stubbed.

## R ↔ test

| R | Test(s) | File |
|---|---------|------|
| R1 | T13: every adapter (Google, TomTom flow + incidents, HERE, DGT, Open-Meteo, AEMET) parses its fixture into typed items with source + timestamp | server/providers/providers.test.ts |
| R2 | T14: empty env → 0 providers, stubbed fetch counts 0, all `disabled`; env enables each; T25 bootstrap guard `TOMTOM_ENABLED` | providers.test.ts, server/fusion/integration.test.ts |
| R3 | T15: redactor unit; failing (403 echoing key, thrown URL with key) + succeeding poll: no key in status/events/errors; T25: no key in full state | server/security/redact.test.ts, server/fusion/poller.test.ts, integration.test.ts |
| R4 | T16: 25 m matches / 40 m dropped; heading separates carriageways; adapters drop unmatched | providers.test.ts |
| R5 | T17: weighted median of known inputs; confidence × freshness weights | server/fusion/fusion.test.ts |
| R6 | T18: outlier beyond 3·MAD rejected with ≥ 3 sources | fusion.test.ts |
| R7 | T19: two sources 0.4 apart → disputed, confidence ≤ 0.4 | fusion.test.ts |
| R8 | T20: confidence rises with agreeing sources, falls with age | fusion.test.ts |
| R9 | T21: past-TTL excluded; per-provider TTL | fusion.test.ts |
| R10 | T22: poll → fused link uses 1/ratio, others `simulation`; stale → back to simulation; simulation links advance exactly like an engine without live data | integration.test.ts, fusion.test.ts |
| R11 | T23: per-minute / per-day limits stop polling, `quota-exhausted`, windows reset; env limits | poller.test.ts, providers.test.ts |
| R12 | T24: timeout / 500 / malformed isolated, others fused; backoff 1,2,4,8,16,30,30 min | poller.test.ts |
| R13 | T25: status per provider (`ok`/`down`/`disabled`…, requestsToday, dailyLimit), no keys; `GET /api/providers` | integration.test.ts |
| R14 | T26: provider incidents → `suggestedIncidents`, none applied; confirm via HTTP → FEAT-004 incident with provider source; dismiss; handled not re-suggested; bad id → 400 | integration.test.ts |
| R15 | T27: ≥ 1 mm/h → factor 0.85 and lower throughput; 0.4 mm/h → 1; 1 mm/h edge; parser thresholds | integration.test.ts, providers.test.ts |
| R16 | T28: attribution text (sources, confidence, disputed) and `DataSourcesPanel` render; both maps show it on hover | client/src/components/dataSources.test.ts |

## Integration (phase 2)

- `server/providers/googleRoutes.ts` (moved from `server/`), wrapped by `providers/google.ts`; imports updated.
- `server/fusion/liveData.ts`: registry → `Poller` → `fuseAll` → `engine.applyLiveFactors`, plus status,
  suggestions (`fusion/suggestions.ts`) and weather; routes `GET /api/providers`,
  `POST /api/incident-suggestions/:id/{confirm,dismiss}` (schema `incidentSuggestion`).
- `server/index.ts`: `liveProviders` option; Google auto-sync now goes through the poller (geometry snapping kept);
  the manual `/api/google-traffic-sync` feeds the fusion too; errors are redacted. `export const app` / default kept.
- Engine: `applyLiveFactors`, `setProviderStatus`, `setWeather` (rain factor on discharge), suggestion methods.
- `shared/types.ts`: `LinkLiveFactor`, `ProviderStatus(Kind)`, `SuggestedIncident`, `WeatherState`; segment
  `liveSource/liveSources/liveConfidence/liveDisputed`; state `providers/suggestedIncidents/weather`.
- Client: `DataSourcesPanel` (status, per-link attribution, "Sin datos en vivo", confirm/dismiss); hover text in both maps.

## Decisions / notes

- Cost guard: the server bootstrap requires `TOMTOM_ENABLED=1` besides `TOMTOM_API_KEY` (the registry itself
  follows R2 as written; the guard is a bootstrap option `requireEnableFlag`).
- `GOOGLE_TRAFFIC_REFRESH_SEC=0` ("only once at start") now falls back to the 300 s default poll.
- Q1: DGT DATEX II v3.7 national feed includes Illes Balears (verified 2026-11-28); adapter behind `DGT_DATEX_ENABLED=1`.
- Fixtures: TomTom recorded from 3 one-off calls (key stripped); DGT a real trimmed extract; Open-Meteo real (rain edited);
  HERE and AEMET handwritten from public docs.

## Post-review fixes

- **Defect:** `GOOGLE_TRAFFIC_REFRESH_SEC=0` polled Google every 300 s instead of "sync
  once at start, then manual only" (deviation listed above, now withdrawn).
  **Cause:** `readLimits` parsed the interval with `positiveInt`, so 0 fell back to the
  default; `createServer` also forwards `googleRefreshSec` as `GOOGLE_POLL_SEC`.
  **Change:** `server/providers/registry.ts` derives the Google interval with
  `googlePollSec`: an explicit 0 in `GOOGLE_POLL_SEC` or `GOOGLE_TRAFFIC_REFRESH_SEC`
  gives `pollSec = 0` and the provider gets `pollOnce: true` (new optional `Provider`
  field); unset/invalid → 300 s. `Poller.accept` sets `nextDueAt = ∞` for a once-only
  provider (manual `/api/google-traffic-sync` still works; the engine reports
  `googleAutoRefreshSec = 0`). Other providers unchanged.
  **Test:** poller.test.ts "FEAT-008: GOOGLE_TRAFFIC_REFRESH_SEC=0 syncs Google once at
  start, then manual only; unset polls every 300 s".
