# Requirements — Multi-source live traffic fusion

> Feature FEAT-008 from `feature_list.json`. Generalises FEAT-001's Google
> Routes sync. Feeds FEAT-004 (incidents, live link costs) and FEAT-005
> (forecast start state).
>
> A provider interface where each source (Google Routes, TomTom Traffic Flow and
> Incidents, HERE Traffic, DGT DATEX II incidents, weather) is optional and
> enabled by its own server-side configuration. Per-link fusion produces one
> speed ratio with a confidence score, rejects outliers when sources disagree,
> handles stale data and falls back to the simulation when no source answers.
> Keys stay on the server; each provider has a quota and request budget.
>
> Terms: **observation** = one provider's speed ratio (live speed / free-flow
> speed, or free-flow time / live time) for one link at one time; **fused value**
> = the per-link result used by the engine; **TTL** = age after which an
> observation no longer counts (default 15 min).
>
> Each requirement is written in strict EARS and is verifiable by at least one test.

## Requirements

### R1 — Provider interface
- **Pattern:** Ubiquitous
- Every live data source SHALL implement one provider interface that returns link observations, incidents or weather, each with a source id, a timestamp and the provider's own confidence when it gives one.

### R2 — Enabled by configuration
- **Pattern:** Optional
- WHERE a provider's server-side environment configuration (key, or enable flag for keyless sources) is present, the server SHALL poll that provider; WHERE it is absent, the server SHALL NOT call it.

### R3 — Keys never leave the server
- **Pattern:** Ubiquitous
- The server SHALL NOT include any provider key, or any URL containing one, in an HTTP response, WebSocket message, event text or client-visible error.

### R4 — Map-matching to links
- **Pattern:** Ubiquitous
- Each provider adapter SHALL map its observations onto network links and SHALL discard observations that match no link within 30 m of its geometry.

### R5 — Fused value
- **Pattern:** Event
- WHEN at least one fresh observation exists for a link, the fusion SHALL compute the link's fused speed ratio as the confidence- and freshness-weighted median of the non-rejected observations.

### R6 — Outlier rejection
- **Pattern:** Unwanted
- IF three or more fresh observations exist for a link, THEN the fusion SHALL reject every observation farther than 3 median absolute deviations from their median before fusing.

### R7 — Disagreement flag
- **Pattern:** Unwanted
- IF exactly two fresh observations exist for a link and their speed ratios differ by more than 0.3, THEN the fusion SHALL mark the link `disputed` and SHALL cap its confidence at 0.4.

### R8 — Confidence score
- **Pattern:** Ubiquitous
- The fusion SHALL publish for every link a confidence in [0, 1] that increases with the number of agreeing sources and decreases with observation age.

### R9 — Staleness
- **Pattern:** Unwanted
- IF an observation is older than its provider's TTL, THEN the fusion SHALL exclude it.

### R10 — Simulation fallback
- **Pattern:** Unwanted
- IF no fresh observation exists for a link, THEN the engine SHALL use the simulated value for that link and SHALL mark its source as `simulation`.

### R11 — Quota and budget
- **Pattern:** Ubiquitous
- The server SHALL enforce for each provider a configurable maximum of requests per minute and per day, and SHALL stop polling that provider for the rest of the window once a limit is reached.

### R12 — Provider failure isolation
- **Pattern:** Unwanted
- IF a provider times out (10 s), errors or returns malformed data, THEN the server SHALL keep fusing the other providers and SHALL back off that provider exponentially from 1 to 30 minutes.

### R13 — Provider status
- **Pattern:** Ubiquitous
- The state SHALL report for each configured provider its status (`ok`, `degraded`, `down`, `quota-exhausted`, `disabled`), last success time and requests used today, without the key.

### R14 — Incidents to FEAT-004
- **Pattern:** Event
- WHEN a provider reports an incident that matches a link, the server SHALL create a suggested incident for operator confirmation and SHALL NOT apply it automatically.

### R15 — Weather to demand and capacity
- **Pattern:** State
- WHILE the weather provider reports precipitation of at least 1 mm/h over Palma, the engine SHALL apply the `rain` capacity factor (default 0.85) to every link.

### R16 — Source attribution in the UI
- **Pattern:** State
- WHILE fused data exists, the client SHALL show per link the sources used, the confidence and whether it is disputed.

## Open questions

- Q1: DGT DATEX II coverage of Mallorca roads (managed by Consell de
  Mallorca) is uncertain; confirm the feed has Balearic incidents before T6.
- Q2: Licensing: TomTom and HERE terms may forbid storing or redistributing
  flow data; design keeps only the latest values in memory and shows
  attribution.
- Q3: Weather: AEMET OpenData (key) or Open-Meteo (keyless)? Design supports
  both behind one adapter; default Open-Meteo.

## Traceability with Acceptance Criteria

| Acceptance Criterion | Covered by |
|----------------------|------------|
| Provider interface, each optional with its own server-side key | R1, R2 |
| Per-segment fusion with confidence | R4, R5, R8 |
| Outlier rejection when sources disagree | R6, R7 |
| Staleness and fallback to simulation | R9, R10 |
| Keys only on the server | R3, R13 |
| Per-provider quota and request budget | R11, R12, R13 |
| Feeds FEAT-004 incidents and FEAT-005 forecast | R14, R15, R16 |
