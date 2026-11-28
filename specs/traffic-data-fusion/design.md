# Design — Multi-source live traffic fusion

> Technical decisions for FEAT-008. Refactors `server/googleRoutes.ts` (FEAT-001)
> into the first provider. Respects `DESIGN.md` principles *graceful
> degradation* and *secrets stay on the server*.

## Summary

A `ProviderRegistry` reads environment variables at startup and instantiates
only configured providers. A `Poller` schedules each one within its own quota
and backoff, and pushes observations into an `ObservationStore` (latest per
link per source, in memory). The `Fusion` step runs after each poll and before
each engine tick reads link factors: it drops stale observations, rejects
outliers, computes a weighted median and a confidence, and hands the engine a
`LinkLiveFactor` per link with its sources. Incidents become suggestions for
FEAT-004; weather sets a capacity factor.

Geometry snapping stays a Google-only feature (FEAT-001); other providers are
map-matched onto the link geometry (snapped when available, schematic
otherwise).

## Affected Files

| File | Action | Reason |
|------|--------|--------|
| `server/providers/types.ts` | create | Provider interface, observation/incident/weather types (R1) |
| `server/providers/registry.ts` | create | Env-driven enablement, quotas config (R2, R11) |
| `server/providers/google.ts` | create (move) | Wraps `googleRoutes.ts` as a provider |
| `server/providers/tomtom.ts` | create | Flow Segment Data + Incident Details (R4, R14) |
| `server/providers/here.ts` | create | Traffic API v7 flow (shape referencing) (R4) |
| `server/providers/dgt.ts` | create | DATEX II incidents (keyless, enable flag) (R14, Q1) |
| `server/providers/weather.ts` | create | Open-Meteo default, AEMET optional (R15, Q3) |
| `server/providers/mapMatch.ts` | create | Point/polyline → link within 30 m (R4) |
| `server/fusion/fusion.ts` | create | Freshness, MAD rejection, weighted median, confidence, disputes (R5–R10) |
| `server/fusion/poller.ts` | create | Per-provider schedule, quota windows, exponential backoff, timeouts (R11, R12) |
| `server/security/redact.ts` | create | Redacts keys from errors/logs/events (R3) |
| `server/trafficEngine.ts` | modify | Use fused factors; `simulation` fallback; rain capacity (R10, R15) |
| `server/index.ts` | modify | Replace ad-hoc Google sync with registry/poller; provider status in state (R13) |
| `shared/types.ts` | modify | `ProviderStatus`, `LinkLiveFactor`, `SuggestedIncident` |
| `client/src/components/DataSourcesPanel.tsx` | create | Provider status and per-link attribution (R13, R16) |
| `.env.example` | modify | One block per provider with limits |
| `server/providers/*.test.ts`, `server/fusion/*.test.ts` | create | Recorded-fixture tests per R |

## Signatures and Structures

```ts
interface LinkObservation { linkId: string; source: string; speedRatio: number /* live/freeflow, 0–1.5 */;
                            observedAt: number /* epoch ms */; providerConfidence?: number }
interface ProviderIncident { source: string; externalId: string; linkId: string; type: 'closure' | 'capacity';
                             capacityFactor: number; description: string; until?: number }
interface WeatherReading { source: string; precipitationMmH: number; observedAt: number }

interface Provider {
  id: 'google' | 'tomtom' | 'here' | 'dgt' | 'weather';
  ttlMs: number;
  limits: { perMinute: number; perDay: number };
  poll(links: LinkGeometry[], signal: AbortSignal): Promise<{
    observations?: LinkObservation[]; incidents?: ProviderIncident[]; weather?: WeatherReading }>;
}

interface LinkLiveFactor { linkId: string; speedRatio: number; confidence: number; disputed: boolean;
                           sources: string[]; source: 'fused' | 'simulation' }
function fuse(obs: LinkObservation[], now: number, ttl: (src: string) => number): LinkLiveFactor;

interface ProviderStatus { id: string; status: 'ok'|'degraded'|'down'|'quota-exhausted'|'disabled';
                           lastSuccessIso?: string; requestsToday: number; dailyLimit: number }
```

Environment (all optional): `GOOGLE_MAPS_API_KEY`, `TOMTOM_API_KEY`,
`HERE_API_KEY`, `DGT_DATEX_ENABLED=1`, `WEATHER_PROVIDER=open-meteo|aemet`,
`AEMET_API_KEY`, and per provider `<ID>_MAX_PER_MIN`, `<ID>_MAX_PER_DAY`,
`<ID>_POLL_SEC`.

## Algorithm / Flow

```
fuse(link):
  fresh = obs where now − observedAt ≤ ttl(source)                       (R9)
  if fresh empty → {source: 'simulation'}                               (R10)
  if |fresh| ≥ 3: m = median; mad = median(|x − m|); drop |x − m| > 3·max(mad, 0.02)   (R6)
  w_i = (providerConfidence ?? 0.7) × (1 − age_i / ttl_i)
  value = weighted median(x_i, w_i)                                     (R5)
  agreeing = count |x_i − value| ≤ 0.1
  confidence = min(1, 0.35 × agreeing) × mean(1 − age_i/ttl_i)          (R8)
  if |fresh| == 2 and |x1 − x2| > 0.3 → disputed, confidence ≤ 0.4      (R7)
engine: delay factor = 1 / max(0.2, value)   (replaces Google ratio for that link)

poller(provider): every POLL_SEC unless backoff/quota; timeout 10 s;
  on error/malformed → backoff = min(30 min, max(1 min, 2 × backoff))  (R12)
  counters per minute/day; at limit → status quota-exhausted until window resets (R11)
```

Google keeps the browser-key path of FEAT-001 only for Google and only when no
server key exists; the browser key is the user's own, so it is not a leak, but
the server still redacts it from every message (R3).

## Error Handling

| Condition | Response |
|-----------|----------|
| Provider HTTP 401/403 | Status `down`, event "credenciales rechazadas" (no key text), backoff 30 min |
| Provider 429 | Status `quota-exhausted` until the provider's reset or our window |
| Malformed payload | Discard, status `degraded`, backoff (R12) |
| No link within 30 m | Observation dropped, counted in debug stats (R4) |
| All providers down | Every link `simulation`; UI banner "Sin datos en vivo" (R10) |

## Discarded Alternative

**Kalman filter per link combining sources over time.** Optimal under Gaussian
noise and gives smooth estimates, but needs per-source noise models we cannot
calibrate yet and is fragile to the non-Gaussian errors typical of map-matched
probe data (a wrong-carriageway match is an outlier, not noise). A robust
weighted median with MAD rejection is simple, explainable and resistant to
exactly those outliers. A filter can wrap the fused value later.

## Risks and Edge Cases

- Cost: four paid providers polled every few minutes can be expensive;
  defaults are conservative (`POLL_SEC` 300, daily caps) and visible in status.
- Map-matching on dual carriageways can assign an observation to the opposite
  direction; adapters use heading when the provider gives it.
- Licensing (Q2): no persistence of provider data; attribution shown in the UI.
- Clock skew between providers: `observedAt` uses the provider's timestamp when
  present, else receive time.
