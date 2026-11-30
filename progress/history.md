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

2026-11-28 — FEAT-006 action-planner done: per predicted bottleneck ≤ 8 candidates (max-pressure retime/flush/adaptive,
green wave, FEAT-004 plan + BFS/DFS road-vector redirections, gateway metering −20/−40 % via origin release cap), scored
on clones over 30 min (delay + 0.5 × origin queue, 5 % threshold, async with budget), applier with previous-value restore,
schedule/cancel, manual-change respect; autopilot refactored on top (rollback, limits), `/api/plans/*`, PlanComparison.
Morning peak: only adaptive beats do-nothing (−10.7 %). 28 new tests; see [impl_action-planner.md](impl_action-planner.md).

2026-11-28 — FEAT-001 palma-traffic-mvp done after the architect-qa closing review (R1–R16 traced; R2 now includes FEAT-003 ALL_RED).
Post-review: R12 strict `>` restored (load × link live factor); test hermeticity fixed (`createServer` takes `controlToken`/
`googleSyncCooldownSec` as explicit options); R15 forced labels placed first. Checks run in the review session: npm test 290/290,
typecheck, build, check.sh PASS. Weak points (R11 client side, R14 constant size, R16 Google radius) are in
[review_feat001-004.md](review_feat001-004.md).

2026-11-28 — FEAT-011 stress-detectors-v2 done (closes H7-1): entry-queue growth (R1), phase-queue growth incl. origin backlog (R2),
per-node / per-district gridlock with 1× baselines (R3–R5), crafted fail/pass runs on the reference network for all six detectors (R6),
report fields (R7). Full matrix now 36/36 FAIL (R2/R1 growth from ~32 min at 1.5×–3×; 1× peak also grows over 2 h); smoke stays green
(growth windows restart at 1×). One read-only engine accessor. See [impl_stress-detectors-v2.md](impl_stress-detectors-v2.md).

2026-11-28 — FEAT-010 legal-compliance done: ActuationGateway (simulation only, authorised connectors) + SHA-256 audit chain
on every REST command, autopilot/scheduled plan and PMV auto-balance (R1–R6); role tokens viewer/operator/supervisor replace the
interim guard, CONTROL_TOKEN = supervisor until OPERATOR_TOKENS (R16/R17); HSTS/CSP/nosniff from the provider register, also in
vercel.json (R18); minimised push with TTL (R8/R9); citizen consent, push notice, legal pages es/ca, axe 0 violations (R7, R10–R15);
vector/citizen maps without Google geometry (R12); drift tests (R19/R20). 350/350 tests. See [impl_legal-compliance.md](impl_legal-compliance.md).

2026-11-29 — FEAT-002 network-flow-model done: directed road graph with storage, OD/local demand, turning ratios, cohort
travel, spillback and origin queues; vehicle conservation every tick (R6), seeded determinism and clone() (R15/R16).
Calibration Q1 resolved by human decision (net local demand, ratio balancing, demandScale 0.8; see decisions.md).
Closing review PASS (review_feat001-004.md); transition run by the human. See [impl_network-flow-model.md](impl_network-flow-model.md).

2026-11-29 — FEAT-012 area-aware-diversion done: congested area (bottleneck + saturated nodes ≤ 2 links), Yen with node
exclusion, bypass to the rejoin node ≤ 1.5 × free-flow (else `no-area-bypass`), through-share and 80 % spare caps, upstream
panel ranking with gateways (R1–R6); area plan alone and with adaptive in the FEAT-006 generator, 3 % bar over the best
non-diversion plan, area/outside delay in evaluator and UI (R7–R9). R10: no recommended diversion on the reference network
(best +2.1 % vs adaptive at pm-manacor); crafted network +28 %. 401/401 tests. See [impl_area-aware-diversion.md](impl_area-aware-diversion.md).

2026-11-30 — FEAT-009 maritime-traffic done (self-closed by implementer): aisstream.io provider (server-only, bbox, backoff,
key redacted), validated per-MMSI store with 30-min expiry, Palma/Alcúdia monitor (arrivals, ETA, approach/anchorage,
CPA/TCPA, AtoN health), arrival bridge → FEAT-005 surges, re-forecast and pre-docking signal plans (R21), scheduled-calls
fallback without key; compliance: daily pseudonyms for pleasure craft, in-memory only, registers/docs, citizen arrivals,
audit actor `maritime`. 437/437 tests. See [impl_maritime-traffic.md](impl_maritime-traffic.md).
