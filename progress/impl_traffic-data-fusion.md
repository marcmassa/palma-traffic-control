# Implementation — FEAT-008 traffic-data-fusion (phase 1: standalone layer)

Status: `in_progress`. Done: T1–T8, T12, T13–T21, T23, T24. Left (phase 2, integration):
T9, T10, T11, T22, T25–T28, closure T29–T32.

Run: `npx tsx --test server/providers/*.test.ts server/fusion/*.test.ts server/security/*.test.ts`
(26 tests, all pass; fixtures only, `fetch` stubbed, no network). Not yet in `npm test` (package.json not owned).

## R ↔ test

| R | Test(s) | File |
|---|---------|------|
| R1 | T13 Google/TomTom flow+incidents/HERE/DGT/Open-Meteo/AEMET fixtures → typed items with source + timestamp | server/providers/providers.test.ts |
| R2 | T14 empty env → 0 providers, stubbed fetch counts 0, all `disabled`; env enables each | providers.test.ts |
| R3 | T15 redactor unit test; poller failing (403 echoing key, thrown URL with key) + succeeding poll: key absent from status/events/errors | server/security/redact.test.ts, server/fusion/poller.test.ts |
| R4 | T16 25 m matches / 40 m dropped; heading separates carriageways; TomTom/HERE/DGT drop unmatched | providers.test.ts |
| R5 | T17 weighted median of known inputs; confidence × freshness weighting | server/fusion/fusion.test.ts |
| R6 | T18 outlier beyond 3·MAD rejected with ≥ 3 sources | fusion.test.ts |
| R7 | T19 two sources 0.4 apart → disputed, confidence ≤ 0.4 | fusion.test.ts |
| R8 | T20 confidence rises with agreeing sources, falls with age, stays in [0,1] | fusion.test.ts |
| R9 | T21 past-TTL excluded, per-provider TTL | fusion.test.ts |
| R10 | unit only: `fuseAll` marks links with no fresh data `simulation` (engine part = T22, phase 2) | fusion.test.ts |
| R11 | T23 per-minute and per-day limits stop polling, `quota-exhausted`, windows reset; env limits parsing | poller.test.ts, providers.test.ts |
| R12 | T24 timeout/500/malformed isolate; others fused; backoff 1,2,4,8,16,30,30 min | poller.test.ts |
| R13 | partial: `Poller.status()` shape exercised in T15/T23 (T25 in phase 2) | poller.test.ts |
| R14 | parsing only: TomTom + DGT incidents matched to links (suggestion flow = T26, phase 2) | providers.test.ts |
| R15 | parsing + `rainCapacityFactor` threshold 1 mm/h (engine application = T27, phase 2) | providers.test.ts |
| R16 | — (T28, phase 2) | — |

## Notes

- `server/providers/google.ts` wraps `server/googleRoutes.ts` (still imported by index.ts/engine). Phase 2: move its
  contents under `server/providers/` once index.ts uses the registry.
- Types to move to `shared/types.ts` in phase 2: `LinkLiveFactor`, `ProviderStatus`, `ProviderStatusKind`, plus a `SuggestedIncident`.
- Q1: the DGT DATEX II v3.7 national feed includes Illes Balears (100 Balearic location entries / 22 situations in the
  live file on 2026-11-28, incl. Palma Ma-11 and Ma-15). Adapter is behind `DGT_DATEX_ENABLED=1`, pre-filters to Mallorca.
- Fixtures: TomTom flow/incidents recorded with 3 one-off live calls (key stripped); DGT is a trimmed real extract;
  Open-Meteo dry fixture is real (rain variant edited); HERE and AEMET are handwritten from public docs.
