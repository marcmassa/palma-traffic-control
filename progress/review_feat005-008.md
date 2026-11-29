# Closing review: FEAT-005 to FEAT-008 (architect-qa)

> **Fixes applied (2026-11-28, typescript-implementer):** D5-1 (forecast rings on `GoogleMapsView`, test
> `googleForecastMarkers.test.ts`), D5-2 (accuracy reset on any clock jump, `forecast/api.test.ts`),
> D6-1 (autopilot skips settings held by operator-approved/scheduled plans, `autopilotPolicy.test.ts`).
> Details are under "Post-review fixes" in `impl_demand-forecast.md` and `impl_action-planner.md`. Checks pass: test, typecheck, build, check.sh.

Date: 2026-11-28. Reviewer role: `architect-qa`, working independently. I did not write any of this code.
Scope: demand-forecast (005), action-planner (006), stress-resilience (007),
traffic-data-fusion (008), plus the interim control guard (no spec).
All four are already `done`. I did not change any status, code, spec or `.env`.

## Checks run in this session

| Check | First run (tree as found) | Final run (after the concurrent `server/index.ts` fix) |
|---|---|---|
| `npm test` | **FAIL**: 17 of 289 failed with 401 | PASS: 290/290 |
| `npm run typecheck` | PASS | PASS |
| `npm run build` | PASS | PASS |
| `./check.sh --quiet` | **FAIL** (the same 17 tests) | PASS (31 checks; WARN: no CLI adapter generated in the repo root) |

Why the first run failed: `.env` sets `CONTROL_TOKEN`, and `server/index.ts` loads `dotenv/config`.
`createServer` then read `env.CONTROL_TOKEN` from `process.env`, so every HTTP test without a bearer token got 401.
The suite depended on the developer's `.env`.
With `CONTROL_TOKEN=` set to empty, the suite passed (289/289) and so did `check.sh` (31 checks).
While I was reviewing, someone else changed `server/index.ts` (15:33). The token now comes from the explicit
`opts.controlToken` option, and only the default server reads it from `process.env`. That fixes the problem.
The new test in `controlGuard.test.ts` covers it ("even if .env sets CONTROL_TOKEN").

Extra evidence I produced (scratch scripts outside the repo; I wrote nothing into the repo except this file):
- Full stress matrix `scripts/stress.ts --out <scratch>`: 36 runs of 2 h plus 15 min, 0 failed, 7 s.
- An isolated 60-minute forecast takes 355–402 ms. In the parallel suite, 5 runs take 3.4–5.3 s in total.
- In the parallel suite, the R13 evaluation took 2496–2959 ms. One run needed its second attempt because the first was truncated.

## FEAT-005 demand-forecast: **RETURN** (one minor defect)

| R | Test | Verdict |
|---|---|---|
| R1 | simClock.test.ts T11/R1 ×4 (exact advance, both DST changes, engine state, parsing) | OK |
| R2 | simClock.test.ts T12/R2 (weekday, Saturday, Sunday, 1 March, Sant Sebastià, Good Friday) | OK |
| R3 | demand.test.ts T13/R3 ×3 (bins, interpolation, engine demand) | OK |
| R4 | demand.test.ts T14/R4 (window, product, cap 3) | OK |
| R5 | demand.test.ts T15/R5; api.test.ts R5/R6 400 | OK |
| R6 | api.test.ts T16/R6 (POST/DELETE, effect on the next tick) | OK |
| R7 | simClock.test.ts T17/R7; api.test.ts R7 | OK |
| R8 | demand.test.ts T18/R8 (5 presets) | OK |
| R9 | forecaster.test.ts T19/R9 ×2: deep-equal of the engine, plus RNG continuity after the forecast | OK (strong) |
| R10 | api.test.ts T20/R10 ×3 (fake timers, dirty flag, backoff, panel command over HTTP) | OK |
| R11 | forecaster.test.ts T21/R11 (onset within ±2 min of an analytic value) | OK (strong) |
| R12 | forecaster.test.ts T22/R12, median of 5 < 1 s | WEAK: about 0.36 s isolated, but close to 1 s in the parallel suite. Flaky risk under load; it did not fail in 4 runs here |
| R13 | forecaster.test.ts T23/R13 (minutes 0/15/30, stale data ignored) | OK |
| R14 | forecaster.test.ts T24/R14: unit test with synthetic errors (4/2 → 3, means per horizon, 24 h window, reset) + live-engine test | OK. The unit test would fail if the error maths broke. The live-engine test (error = 0, same seed) is a wiring check only: it passes by construction and proves nothing about accuracy |
| R15 | forecastTimeline.test.ts T25/R15 ×3 (timeline, marker map helper) | WEAK: see D5-1 |

Spot checks: the 60 s hold uses `s − start + 1 ≥ 60` (correct). Accuracy reads index `h−1`, which is the sample at minute h (correct).
Live blending uses the fused factors from FEAT-008, through `applyLiveFactors` → `liveFactorsAtMs`.

Defects:
- **D5-1 (R15, minor)**: `client/src/App.tsx:671-685` passes `predictedBottlenecks` only to `PalmaSimulationMap`.
  `GoogleMapsView` has no forecast markers, and Google is the default map whenever a key is configured (`App.tsx:58-60`).
  So the predicted bottlenecks are not shown "on the map" in the default production setup.
  Fix: render the forecast ring/markers in `GoogleMapsView` too, and add a test like the FEAT-008 R16 hover test.
- D5-2 (R14, low; I am not using it to return the feature): `server/forecast/routes.ts:55` resets accuracy only when the clock jumps backwards.
  After a forward jump, every pending horizon is "reached" at once and is compared with saturation at the wrong instant.
  That pollutes the 24 h mean. Fix: reset the tracker (or drop pending forecasts) on any manual clock jump.

Deviations: surge `originIds` also accept node ids, and scenario `inflowMultipliers` no longer drive demand. Both acceptable.
The impl note on 18–21 of 25 bottlenecks is out of date after the FEAT-002 Q1 calibration (night now gives 0 bottlenecks, morning-peak about 4–5 urban).

## FEAT-006 action-planner: **RETURN** (one defect)

| R | Test | Verdict |
|---|---|---|
| R1 | generators.test.ts T9/R1 ×2 | OK (see decision H6-1) |
| R2 | metering.test.ts T10/R2 ×2 | OK |
| R3 | evaluator.test.ts T11/R3 (live engine unchanged, shared snapshot, no leaks); routes.test.ts T3/R3 | OK |
| R4 | evaluator.test.ts T12/R4 ×2 (exact arithmetic; per-step delay with live factors) | OK |
| R5 | evaluator.test.ts T13/R5 (edge at exactly 5 % included) | OK |
| R6 | planComparison.test.ts ×2 | OK |
| R7 | applier.test.ts T15/R7 ×2; routes.test.ts | OK |
| R8 | applier.test.ts T16/R8; routes.test.ts | OK |
| R9 | applier.test.ts T17/R9 ×2 (operator change kept, two plans on one setting) | OK |
| R10 | autopilotPolicy.test.ts T18/R10 ×2; routes.test.ts 403 | OK |
| R11 | autopilotPolicy.test.ts T19/R11 ×2 (demand doubled → rollback at exactly +600 s, measured/predicted parsed from the event; when the model matches, the plan is kept) | OK (strong) |
| R12 | autopilotPolicy.test.ts T20/R12 ×2 | WEAK: covers direct operator commands only, see D6-1 |
| R13 | evaluator.test.ts T21/R13 (best of 3, < 3 s, not truncated); T4/R13 truncation | WEAK: 2.5–2.96 s in the parallel suite, so the margin is ≤ 17 %. Best-of-3 hides real overruns under load. The requirement holds when run alone (1.3–1.8 s per impl notes) |
| R14 | evaluator.test.ts T22/R14 ×2 (sync and async give identical results) | OK |

Spot checks:
- The autopilot acts only through engine commands. The applier calls `setMode`, `triggerBottleneckFlush` (it now goes through
  `requestPhase` → AMBER → ALL_RED clearance, `signals/controller.ts`), `updateIntersectionTiming`, `updatePanel`,
  `createPlan`/`applyPlan`/`revertPlan` and `setMetering`, all inside `engine.asPlanner`. It never mutates engine state directly. OK.
- Rollback: the predicted value comes from `scoreByMinute[9]` for the same 10-minute window. It measures with a `RunAccumulator`
  on `getRunSample()` × dt, compares with a 15 % tolerance, reverts through `applier.revert`, which restores saved values
  unless an operator changed them, and logs both values. OK.
- Rate limit: one plan per bottleneck per 900 s (`eligible`), including after a rollback. OK. Units are consistent:
  `tick` is simulated seconds.

Defects:
- **D6-1 (R12, autopilot overrides an operator decision)**: approving or scheduling a plan as an operator
  (`server/planner/routes.ts:40`, `planner.ts:176`) applies its actions inside `engine.asPlanner`
  (`server/planner/applier.ts:322`). That records no manual change, and the routes do not call `noteManualChange` either.
  Result: the autopilot (`autopilot.ts:212`) treats those settings as untouched and can override them at once.
  Reproduced: an operator-approved plan sets `pmv-s2` to 15 %. One minute later the autopilot applies a plan for the same panel and it reads 60 %.
  R12 says the autopilot SHALL NOT override a setting an operator changed in the last 15 minutes, and an approval is an operator change.
  Fix: do not mark the keys manual at apply time, because that would break R9 restore (`manualAt >= appliedAt`).
  Instead, let the autopilot skip keys owned by an active `source: 'operator'` instance, or applied by one in the last 15 min.
  Or call `noteManual` from the approve/schedule routes. Add a test for it.

Needs human decision:
- H6-1 (R1): `ActionPlanner` evaluates only 1 bottleneck per forecast (`planner.ts:48`, `maxBottlenecks ?? 1`) and rotates across forecasts.
  R1 says "WHEN a forecast lists a predicted bottleneck… SHALL generate". Accept the rotation (budget-driven) or require it for every listed bottleneck?
- H6-2 (principle): the autopilot is **on by default** (`server/index.ts:662`, `AUTOPILOT_ENABLED !== '0'`).
  DESIGN.md §2 says automatic actions are opt-in. Only the toggle is gated by `AUTOPILOT_ALLOWED`. Confirm or flip the default.
- Q2 (weight 0.5) is still open in the spec.

Deviations: `PlanAction` instead of `Action`, plus the extra optional fields `flush`, `targetLinkId`, `panels`. Acceptable.
The extra files `planner.ts`, `routes.ts`, `testkit.ts`, `roadVectors.ts` are in `server/planner/`. Acceptable.
The `signals/controller.ts` clearance change belongs to FEAT-003 territory. Acceptable, and the other reviewer should see it.
FEAT-006 code is entirely **uncommitted** (untracked files), so I could not separate its diff scope from the other work in the tree.

## FEAT-007 stress-resilience: **PASS** (human decisions recorded)

| R | Test | Verdict |
|---|---|---|
| R1 | stress.test.ts R1 matrix shape + smoke 6 × 30 min | OK. I also ran the full 2 h matrix: 36/36 pass. The spec's "48" is an arithmetic slip; 3×3×4 = 36 |
| R2 | detector unit + monitor | OK |
| R3 | detector unit test | WEAK, **vacuous in practice**: see H7-1 |
| R4 | detector unit test | OK as a unit test. No runner-level failing test, although `StressOptions.maxRedWaitSec` exists for one |
| R5 | detector unit test (fails at exactly +900 s, recovery, empty network, run ends gridlocked) | WEAK, **cannot fire on this network**: see H7-1 |
| R6 | CLI JSON+MD, exit 1 on failure, exception becomes a verdict | OK |
| R7 | validation.test.ts (31 cases incl. FEAT-004/005/006 routes) | OK |
| R8 | validation.test.ts 413 | OK |
| R9 | ws.test.ts ×2 | OK |
| R10 | ws.test.ts: 300 ticks with random commands, applied patch deep-equals the full state | OK. I also probed it myself, including all meta keys (autopilot, calendar, incidents) |
| R11 | resync.test.ts ×2 (real client `StateStore`) | OK |
| R12 | ws.test.ts: 14.4 KB/s with init included | OK. The fixture has no forecast/planner payload in meta; those add only about one object per 60 s |
| R13 | ws.test.ts | OK |
| R14 | scheduler.test.ts ×3 (incl. the real server at 5×) | OK |
| R15 | tickBudget.test.ts p95 < 50 ms on 10× | OK |
| R16 | scheduler.test.ts ×2 (fake clock + real 8 s stall) | OK |

Spot checks: WS delta. Entities are diffed field by field and `null` is the tombstone for a removed field (`ws/protocol.ts:24`).
Today no field is legitimately null at the top level, so this is only a latent risk. Patch JSON is cached per base, and a slow client keeps its old base.
Citizen API on Vercel: `vercel.json` rewrites `/api/(.*)` and `/ws` to `/api`. `api/index.ts` re-exports the `http.Server`;
it has not changed since 408a853, and `api/` is outside `tsconfig.server.json`, so no typecheck or test covers it.
Locally with `VERCEL=1`, the default export answers `GET /api/citizen` 200 and `GET /api/citizen/state` 200.
I could not verify that the real Vercel runtime accepts an `http.Server` export.

Needs human decision:
- **H7-1 (R3, R5 do not catch real failures)**: links never exceed their storage, because admission is capped at `storageVeh`.
  Over a 3× run, max(link veh − storage) = 0.000, while the R3 check is `queue > storage` (`stress/detectors.ts:72`).
  The vehicles pile up in origin queues instead, and `runner.ts:191` does not sample those: 20.6k → 45k → 69k → **91.8k** veh over 2 h at 3×.
  Throughput never reaches zero, so R5 cannot fire either. The harness reports PASS on obviously unbounded growth.
  The spec is met as written, but not its purpose ("fail on unbounded queues, gridlock").
  Decide: extend R3 to origin/entry queues (and local streets), and define R5 on per-node or per-district throughput. Or accept and document.
- Q1 (full matrix nightly): there is no CI, so nothing runs the 2 h matrix automatically.

Deviations: 36 runs instead of 48 (acceptable). The impl note's "worst queue > 2 000 veh at 1.5×" is out of date: it is now 547–1 095 veh.

## FEAT-008 traffic-data-fusion: **PASS** (human decision on R2)

| R | Test | Verdict |
|---|---|---|
| R1 | providers.test.ts T13 (every adapter on fixtures) | OK |
| R2 | providers.test.ts T14 (empty env → 0 calls); integration T25 | OK for the registry. The bootstrap deviates, see H8-1 |
| R3 | redact.test.ts; poller.test.ts (403 echoing the key, thrown URL with the key); integration (full state) | OK |
| R4 | providers.test.ts T16 (25 m kept, 40 m dropped, heading) | OK |
| R5 | fusion.test.ts T17 | OK |
| R6 | fusion.test.ts T18 (3 and 4 sources, survivors within 3·MAD) | OK |
| R7 | fusion.test.ts T19 (0.4 apart; exactly 0.3 is not a dispute, a float edge handled) | OK |
| R8 | fusion.test.ts T20 | OK |
| R9 | fusion.test.ts T21 | OK |
| R10 | integration + fusion tests (simulation links behave exactly like an engine with no live data) | OK |
| R11 | poller.test.ts T23 | OK |
| R12 | poller.test.ts T24 (backoff 1,2,4,8,16,30,30 min) | OK |
| R13 | integration T25 | OK |
| R14 | integration T26 (suggested, never auto-applied; confirm/dismiss) | OK |
| R15 | integration T27 (1 mm/h edge) | OK |
| R16 | dataSources.test.ts ×2 | OK |

R3 output paths I checked:
- Poller error and status messages go through `redactError` + the registry redactor, which is built from every env var ending in `_KEY`, `_TOKEN` or `_SECRET`, plus URL params and headers.
- Live-data events are redacted (`fusion/liveData.ts:100`).
- Both `/api/google-traffic-sync` error branches strip the header key and the server key and then redact.
- Engine events and console logs carry no provider text.
- Note: `VITE_GOOGLE_MAPS_API_KEY` is shipped in the client bundle by design (Maps JS), and the server uses it as a fallback Routes key when `GOOGLE_MAPS_API_KEY` is unset (`server/index.ts`, `GOOGLE_SERVER_KEY`). The design accepts this. Recommend a separate server key in production.

`GOOGLE_TRAFFIC_REFRESH_SEC=0` (post-review fix) is verified in code. `googlePollSec` returns 0 → `pollOnce`, and the poller sets `nextDueAt = ∞`, but only after a success. A failing first sync keeps backing off and retrying until one succeeds, which is acceptable. The engine reports `googleAutoRefreshSec = 0`. There is a test for it.

Needs human decision:
- **H8-1 (R2 deviation)**: the server bootstrap needs `TOMTOM_ENABLED=1` in addition to `TOMTOM_API_KEY` (`server/index.ts:678`, `requireEnableFlag: ['tomtom']`).
  R2 says the presence of the key alone SHALL enable polling. This is a reasonable cost guard (free tier about 2 500 requests/day) and it is documented in `.env.example:30-32`.
  The spec cannot be edited after approval, so the human must accept it as a recorded decision (`progress/decisions.md`) or remove the guard.

## Interim control guard (`server/http/controlGuard.ts`, `client/src/net/controlAuth.ts`; no spec)

- **G-1 (hole, reproduced)**: Express routing is case-insensitive, but the guard checks `req.path.startsWith('/api/')` case-sensitively (`controlGuard.ts:28`).
  With `CONTROL_TOKEN` set: `POST /API/mode` without a token → **200**, and the mode changed. `POST /Api/sim/control` → 200 and the sim paused.
  This is reachable on the standalone server (`npm start`, Docker, etc.). On Vercel the rewrite `/api/(.*)` is probably case-sensitive, so it is likely not reachable there (not verified).
  Fix: compare `req.path.toLowerCase()`, or invert the logic: guard every non-safe method and allow-list `/api/citizen` lowercased. Or set `app.set('case sensitive routing', true)`. Add a test.
- Placement is fine: the guard is mounted before `express.json` and before every route. Only `cors()` comes earlier, and OPTIONS passes through.
- WebSocket: the hub accepts only `resync` (`ws/hub.ts` `handleMessage`) and counts or closes on anything else, so WS is read-only. No bypass.
- CORS `*` is acceptable because the credential is a bearer header, not a cookie. The token compare is constant-time over SHA-256.
- The token is unset by default, so a public deployment stays fully open unless the operator sets it. This is documented in `.env.example`.
- Google sync: an internal 60 s result cache (`index.ts` `GOOGLE_SYNC_COOLDOWN_MS`) only covers *successful* syncs.
  The optional `cooldownGuard` is off by default (`GOOGLE_SYNC_COOLDOWN_SEC=0`). Its slot is consumed even by requests that then fail validation.
  That is harmless now because only token holders reach it. Without a token, repeated *failing* syncs are not rate-limited.
- The client keeps the token in `localStorage`, prompts on 401 and sends it only to same-origin, non-citizen `/api/*` calls. Acceptable for an interim measure.
- Earlier problem with test hermeticity: fixed during this review (see Checks).

## Summary

| Feature | Verdict | Blocking items |
|---|---|---|
| FEAT-005 | RETURN | D5-1 (forecast markers missing on the default Google map) |
| FEAT-006 | RETURN | D6-1 (autopilot can override an operator-approved plan, R12) |
| FEAT-007 | PASS | H7-1 (R3/R5 cannot fire on this network) for a human decision |
| FEAT-008 | PASS | H8-1 (`TOMTOM_ENABLED` guard vs R2) for a human decision |

The statuses stay `done` as instructed. The human decides whether to reopen FEAT-005 and FEAT-006.
