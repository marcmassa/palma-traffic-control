# Tasks — Multi-source live traffic fusion

> Discrete steps in order. The implementer marks `[x]` upon completing each one.
> Each task references the R<n> it covers. Provider tests use recorded fixtures,
> never live calls.

## Implementation

- [x] **T1** — `providers/types.ts` and `registry.ts`: interface, env-driven enablement, limits _(R1, R2, R11)_
- [x] **T2** — `security/redact.ts`: redact configured keys from errors, logs, events and responses _(R3)_
- [x] **T3** — `providers/mapMatch.ts`: point/polyline to link within 30 m, heading-aware _(R4)_
- [x] **T4** — `providers/google.ts`: move `googleRoutes.ts` behind the interface _(R1, R4)_
- [x] **T5** — `providers/tomtom.ts` (flow + incidents) and `providers/here.ts` (flow) _(R1, R4, R14)_
- [x] **T6** — `providers/dgt.ts` after confirming Mallorca coverage (Q1) and `providers/weather.ts` _(R14, R15)_
- [x] **T7** — `fusion/fusion.ts`: TTL, MAD rejection, weighted median, confidence, disputed _(R5, R6, R7, R8, R9)_
- [x] **T8** — `fusion/poller.ts`: schedule, quota windows, 10 s timeout, exponential backoff _(R11, R12)_
- [ ] **T9** — Engine consumes fused factors, `simulation` fallback, rain capacity factor _(R10, R15)_
- [ ] **T10** — Provider status and suggested incidents in state; FEAT-004 confirmation flow _(R13, R14)_
- [ ] **T11** — Client `DataSourcesPanel` and per-link attribution in both maps _(R16)_
- [x] **T12** — `.env.example` blocks for each provider _(R2, R11)_

## Tests

- [x] **T13** — Each adapter parses its recorded fixture into observations/incidents/weather with source and timestamp _(R1)_
- [x] **T14** — Unconfigured provider is never called (stubbed `fetch` counts 0) _(R2)_
- [x] **T15** — Key string appears in no response, WS message, event or error across a failing and a succeeding poll _(R3)_
- [x] **T16** — Observation 25 m from a link matches; 40 m is dropped _(R4)_
- [x] **T17** — Weighted median of known inputs _(R5)_
- [x] **T18** — With 3+ sources, an injected outlier is rejected _(R6)_
- [x] **T19** — Two sources 0.4 apart → disputed, confidence ≤ 0.4 _(R7)_
- [x] **T20** — Confidence grows with agreeing sources and falls with age _(R8)_
- [x] **T21** — Observation past TTL excluded _(R9)_
- [ ] **T22** — No fresh data → link source `simulation` and engine uses simulated value _(R10)_
- [x] **T23** — Per-minute and per-day limits stop polling and set `quota-exhausted` (fake timers) _(R11)_
- [x] **T24** — Timeout/500/malformed → other providers still fused; backoff 1→2→4… capped at 30 min _(R12)_
- [ ] **T25** — Status shape per provider without keys _(R13)_
- [ ] **T26** — Provider incident becomes a suggestion, not an applied incident _(R14)_
- [ ] **T27** — Precipitation ≥ 1 mm/h applies the rain capacity factor; below it does not _(R15)_
- [ ] **T28** — Client shows sources, confidence and disputed flag for a link _(R16)_

## Closure

- [ ] **T29** — Document traceability `R<n> ↔ test` in `progress/impl_traffic-data-fusion.md`
- [ ] **T30** — Run `./check.sh`, `npm test`, `npm run typecheck`, `npm run build`
- [ ] **T31** — Transition to `done` with `./.agents/bootstrap.sh workflow-transition`
- [ ] **T32** — Log a ≤5-line summary in `progress/history.md`
