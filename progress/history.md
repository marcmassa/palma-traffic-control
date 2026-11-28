# Session History

2026-11-28 — Reviewed Proxffic security and recorded the findings and production bundle check in [handoff.md](handoff.md).

2026-11-28 — FEAT-005 demand-forecast done: Europe/Madrid SimClock + Balearic holidays, 96-bin demand
profiles × capped surge calendar (7 types, `/api/calendar`, `/api/clock`), scenarios as presets, 60-min
clone forecast (bottlenecks, live-factor decay, accuracy per horizon, scheduler off the hot path,
`/api/forecast`) and ForecastTimeline + map markers. 29 tests; see [impl_demand-forecast.md](impl_demand-forecast.md).
Peak presets forecast near-total gridlock until the FEAT-002 Q1 demand calibration is decided.

2026-11-28 — FEAT-003 actuated-signals done: `server/signals/**` shared GREEN→AMBER 3 s→ALL_RED machine,
virtual detectors from FEAT-002 stop-line arrivals, `actuated` mode (hold, skip, gap-out, max-out, max red),
true max-pressure adaptive with full-link guard, cycle clock with offsets (manual + green wave), clamped
gap/all-red/max-red per node, reasons + red-wait in the inspector. 25 tests (2 h 1.5× starvation bound holds);
see [impl_actuated-signals.md](impl_actuated-signals.md). Operator overrides still switch without clearance.

2026-11-28 — FEAT-004 dynamic-rerouting done: `server/routing/**` Dijkstra + Yen k-shortest (≤ 80 % overlap,
live factor < 15 min else sim time, closed links excluded; k = 3 on a 10× grid ≈ 2–10 ms), incidents as
entry caps on links with sim-clock expiry, planner (upstream panels, 10 %/60 s gain, shared 80 % spare cap,
`AHORRA N MIN` messages), atomic apply/revert + auto-recompute on incidents, `/api/routes|plans|incidents`,
RoutePanel + route overlay on both maps. 30 tests; see [impl_dynamic-rerouting.md](impl_dynamic-rerouting.md).

2026-11-28 — FEAT-007 stress-resilience done: stress harness (`npm run stress`, 36 runs 1.5–3× × closures/gateway ×
4 modes, detectors for lost vehicles/unbounded queues/starvation/gridlock, JSON+MD reports; all pass, 6-run smoke in
`npm test`), zod schemas on every endpoint (400 + field paths) and 16 KB body limit (413), WS v2 init/delta/resync
with slow-client drop (14 KB/s per client vs ~315 KB/s legacy), drift-corrected scheduler with 500 ms broadcasts and
lag drop, 10× tick p95 ≈ 6 ms. 27 tests; see [impl_stress-resilience.md](impl_stress-resilience.md).

2026-11-28 — FEAT-008 traffic-data-fusion done: provider registry (Google wrap + moved googleRoutes, TomTom flow/incidents,
HERE v7, DGT DATEX II with Mallorca coverage confirmed, Open-Meteo/AEMET), 30 m heading-aware map-matching, MAD + weighted-
median fusion with confidence/disputes/TTL → engine factors or `simulation`, poller with quotas/10 s timeout/backoff,
key redaction, provider status, operator-confirmed incident suggestions, rain factor 0.85, DataSourcesPanel + map hover.
TomTom needs `TOMTOM_ENABLED=1`. 34 tests; see [impl_traffic-data-fusion.md](impl_traffic-data-fusion.md).
