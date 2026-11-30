# Design — Simulated clock, demand profiles and inflow forecast

> Technical decisions for FEAT-005. Requires FEAT-002 (`clone()`, OD demand,
> seeded RNG).

## Summary

A `SimClock` replaces the fixed `simTimeLabel`. Demand per origin becomes
`base × profile(dayType, time) × surges(time)`. A `Forecaster` clones the engine
and steps it 3 600 simulated seconds as fast as possible (no broadcasting, no
history), sampling node saturation every simulated minute; it extracts predicted
bottlenecks and stores the forecast with its creation time so accuracy can be
measured when the horizon arrives. Forecasting runs off the hot path: scheduled
after a broadcast with `setImmediate`, at most one run in flight.

## Affected Files

| File | Action | Reason |
|------|--------|--------|
| `server/time/simClock.ts` | create | Date/time, day type, Europe/Madrid formatting (R1, R2, R7) |
| `server/time/holidays.ts` | create | Balearic public holidays 2026–2027 (R2) |
| `server/demand/profiles.ts` | create | 96-bin curves per origin group and day type (R3) |
| `server/demand/calendar.ts` | create | Surge store, overlap product cap, sample calendar (R4, R5, R6) |
| `server/forecast/forecaster.ts` | create | Clone, fast-step, sampling, bottleneck extraction, blending, accuracy (R9–R14) |
| `server/palmaNetwork.ts` | modify | Scenarios become presets `{ start, dayType, surges }` (R8) |
| `server/trafficEngine.ts` | modify | Use clock + demand model; expose `forecast`, `forecastAccuracy` |
| `server/index.ts` | modify | `/api/clock`, `/api/calendar`, `/api/forecast`; scheduling (R6, R7, R10) |
| `shared/types.ts` | modify | `simDateTime`, `dayType`, `Forecast`, `Surge` (optional fields) |
| `client/src/components/ForecastTimeline.tsx` | create | Timeline + map markers (R15) |
| `server/**/*.test.ts` | create | Tests per R |

## Signatures and Structures

```ts
type DayType = 'weekday' | 'saturday' | 'sunday-holiday';
interface Surge { id: string; type: 'cruise'|'airport-wave'|'football'|'concert'|'market'|'rain'|'custom';
                  label: string; startIso: string; endIso: string; originIds: string[]; multiplier: number }
interface PredictedBottleneck { nodeId: string; onsetIso: string; peakSaturationPct: number; peakQueue: number }
interface Forecast { createdAtIso: string; horizonsMin: [15, 30, 60];
                     saturationByNode: Record<string, number[]>;   // one value per simulated minute (60)
                     bottlenecks: PredictedBottleneck[]; usedLiveData: boolean; wallMs: number }

class SimClock { constructor(startIso: string); advance(sec: number): void; get iso(): string;
                 get dayType(): DayType; get quarterHour(): number /* 0..95 */; set(iso: string): void }
function demandMultiplier(originId: string, clock: SimClock, calendar: Surge[]): number;
function runForecast(engine: PalmaTrafficEngine, live: LiveFactors, minutes = 60): Forecast;
```

REST: `GET/POST /api/clock {iso}`, `GET/POST/DELETE /api/calendar[/:id]`,
`GET /api/forecast` (latest), `POST /api/forecast` (run now).

## Algorithm / Flow

```
runForecast(engine):
  c = engine.clone({ events: false, history: false })
  if live factors fresh: c.setLinkFactors(f, decay = linear to 1 over 30 min)   (R13)
  for s in 1..3600: c.step(1); if s % 60 == 0: sample saturation per node
  bottlenecks: per node, first minute where saturation ≥ 72 for ≥ 60 s → onset
  store {forecast, createdAt}; schedule accuracy checks at +15/+30/+60 min (R14)

scheduler: after broadcast, if (now − lastRun ≥ 60 s or dirty) and none in flight → setImmediate(run)
```

Holidays: national + Balearic (1 Mar Dia de les Illes Balears) + Palma local
(20 Jan Sant Sebastià) for 2026–2027, as a static list.

## Error Handling

| Condition | Response |
|-----------|----------|
| Invalid ISO date / end before start / multiplier ≤ 0 or > 3 | 400 |
| Unknown origin in a surge | 400 naming the id |
| Forecast exceeds 1 s | Logged with `wallMs`; next run skipped once (backoff) |
| Clock jump backwards | Allowed; forecast and accuracy samples reset |

## Discarded Alternative

**Statistical forecast (ARIMA/Prophet per node on recorded history).** Needs
weeks of history we do not have, cannot react to an operator's action, and
cannot answer "what if" — which FEAT-006 requires. Simulation-ahead uses the
same model the operator controls and reacts instantly to commands; a statistical
correction on top is possible later using R14's error data.

## Risks and Edge Cases

- Forecast quality is bounded by synthetic profiles (Q2); R14 makes the error
  visible instead of hiding it.
- CPU: a 60-min forecast every 60 s costs ≤ 1 s of a core per minute; under
  FEAT-007 load tests the scheduler backs off.
- DST change days (last Sunday of March/October) have 92/100 quarter-hours;
  the clock uses wall time in Europe/Madrid, profiles index by local time.
