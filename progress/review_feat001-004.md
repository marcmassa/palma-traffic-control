# Closing review — FEAT-001 … FEAT-004 (architect-qa, 2026-11-28)

## Re-review after the fixes (supersedes the verdicts below)

Checks rerun in this session with the real `.env` present: `npm test` **290/290 PASS**,
`npm run typecheck` PASS, `npm run build` PASS, `./check.sh --quiet` **PASS (31 checks)**.

- **D1 resolved.** `createServer` now takes `controlToken` and `googleSyncCooldownSec` as
  explicit options, off by default (server/index.ts:143-145, :190, :521). Only the default
  server reads them from `process.env` (server/index.ts:668-669). Every HTTP test that
  failed before now passes: FEAT-001 R9–R13, FEAT-002 R17, FEAT-003 R1/R12 and
  FEAT-004 R5/R8/R12. The interim guard moves to "needs human decision" (an
  operator-directed mitigation until FEAT-010); it is not a FEAT-001 defect.
- **M1 resolved.** `placeLabels` places forced labels first (client/src/mapLayout.ts). The new
  test mapLayout.test.ts:147 would fail with the old order, because the badge would be kept.

Final verdicts:
- **FEAT-001: PASS → `done`.** T25–T27 are marked, `workflow-transition --target done`
  succeeded, and the history entry is written. The WEAK items stay open as follow-ups:
  R11 client side, R14 constant size, R16 Google radius / zoom to members (M2).
- **FEAT-002: PASS.** It is still `in_progress` per `brief`, and its transition was not run
  by this review (out of mandate). The ratio balancing and `demandScale 0.8` still need the human's sign-off.
- **FEAT-003: PASS** (already `done`). Q1 assumption to confirm.
- **FEAT-004: PASS** (already `done`). Route-following share and Q1/Q2 need a human decision.

---

## Original review (before the fixes)

Independent `/done` review. Reviewer did not write this code and wrote no production
code. Evidence is from checks run in this session only.

## Checks run in this session

| Check | Result |
|---|---|
| `npm test` | **FAIL** — 289 tests, 272 pass, 17 fail (all HTTP 401) |
| `npm test` rerun via `./check.sh --quiet` | **FAIL** again (same 401s, deterministic, not the forecast timing test) |
| `npm run typecheck` | PASS |
| `npm run build` | PASS |
| `./check.sh --quiet` | **FAIL** — `npm-test (required): exit 1` (run twice) |
| Diagnostic only: `CONTROL_TOKEN= npm test` | 289/289 pass |
| Diagnostic only: `CONTROL_TOKEN= ./check.sh --quiet` | PASS (31 checks) |

The diagnostic runs show that D1 below is the only reason the suite is red. They are
not closure evidence: the gate is `./check.sh` as the repository runs it.

## D1 — blocking defect: HTTP tests break when `.env` sets `CONTROL_TOKEN`

- `server/index.ts:179` `const env = opts.env ?? process.env;` and `server/index.ts:1`
  `import 'dotenv/config'` → `server/index.ts:186` `controlTokenGuard(env.CONTROL_TOKEN)`.
  The local `.env` sets `CONTROL_TOKEN` (value not read), so every test that builds the
  app with `createServer()` and no `env` gets 401 on every POST.
- Failing tests (17): `server/api.test.ts` R9 (command), R10, R11, R12 ×2, R13 ×2
  (FEAT-001); `server/signals/engine.test.ts` R1, R12 (FEAT-003); `server/routing/http.test.ts`
  R5/R8/R12, R12 stale (FEAT-004); plus FEAT-005/006/008 HTTP tests
  (`forecast/api.test.ts`, demand calendar/clock, `fusion/integration.test.ts` T26,
  `planner/routes.test.ts`).
- FEAT-001 R9–R13, FEAT-002 R17 (T24 "FEAT-001 API tests pass unchanged"), FEAT-003
  R1/R12 and FEAT-004 R1/R5/R8/R12 therefore have **no passing evidence** in this session.
- Origin: `server/http/controlGuard.ts`, `controlGuard.test.ts`, `client/src/net/controlAuth.ts`
  are untracked, documented as "interim until FEAT-010", listed in no spec's Affected
  Files and in no `progress/` log. FEAT-010 is `spec_ready` (not approved).
- Suggested fix (for the guard's owner, not the reviewer): make tests hermetic — every
  test `start()/withServer()` passes `env: {}` (or an explicit `controlToken` option that
  defaults to none in `createServer`), or the `npm test` script runs with `CONTROL_TOKEN=`;
  then add a test that the guard is off when `env` has no token. The human should also
  decide whether the interim guard needs its own spec/approval before it stays.

## FEAT-001 palma-traffic-mvp — verdict: **RETURN** (blocked by D1)

| R | Test(s) | Verdict |
|---|---|---|
| R1 | mvp.test.ts:43, :52 | OK (counts + every reference resolved) |
| R2 | mvp.test.ts:81 | OK (AMBER 3 s, then ALL_RED 2 s per FEAT-003 R8, then next phase) |
| R3 | mvp.test.ts:106 | OK (every node, above/below/in range) |
| R4 | mvp.test.ts:126 | OK (⇔ over 5 scenarios, both classes present) |
| R5 | mvp.test.ts:180, :190 | OK (dominance → more green unless bound-blocked) |
| R6 | mvp.test.ts:201 | OK (offset + clamped favoured/other green per corridor node) |
| R7 | mvp.test.ts:222 | OK (primary ≤, alternative ≥, one strict, diverted KPI > 0) |
| R8 | mvp.test.ts:246 | OK (pressure = max(load, end saturation), matches trafficEngine.ts:1114) |
| R9 | api.test.ts:116, :138 | **FAILING (D1)** — :116 gets 401 on `/api/mode`; :138 passes |
| R10 | api.test.ts:151 | **FAILING (D1)** — 401 instead of 404 |
| R11 | api.test.ts:189 | **FAILING (D1)**; also WEAK: only the server half; client "vector map without key" (App.tsx:58-60) untested |
| R12 | api.test.ts:212, :274; flow.test.ts:241 | **FAILING (D1)**. Strict `>` restored at api.test.ts:303 (verified); flow.test.ts:241 passes |
| R13 | api.test.ts:306, :331 | **FAILING (D1)** |
| R14 | mapLayout.test.ts:30, :48, :64 | OK for zoomAt/clamp/projection; WEAK: "markers and labels keep a constant on-screen size" untested |
| R15 | mapLayout.test.ts:72, :95 | OK for `placeLabels`; see M1 |
| R16 | mapLayout.test.ts:121, :140; T23 manual | WEAK: :140 re-implements the Google radius formula instead of importing it (GoogleMapsView.tsx:458), so it would not fail if the component changed; "zooms to its members when activated" untested |

Spot checks: R4/R8 at trafficEngine.ts:1100-1125 match the spec. R12 load × factor is
`linkLoadPct(..., liveFactor)` flow.ts:229-233, clamped by the caller.

Minor (non-blocking):
- **M1 (R15)** `client/src/components/PalmaSimulationMap.tsx:303-313`: forced candidates
  are not placed first. The selected panel label is pushed after all node badges, so a
  badge kept earlier can overlap it (`placeLabels` keeps a forced label whatever is under
  it). Suggest: put forced candidates first in `placeLabels` (mapLayout.ts:107), plus a test
  with the forced label last.
- **M2 (R16)** export the Google cluster radius from `GoogleMapsView.tsx` and test that function.

Deviations: R2 now contains ALL_RED (FEAT-003 R8, approved later) — acceptable. The R12
fix gives `linkLoadPct` a 4th parameter (live factor of the link itself) — acceptable; it
keeps FEAT-002 R12 (no node saturation input).

Closure actions not taken: T25–T27 left `[ ]`, no transition, no history entry, because
`./check.sh` fails.

## FEAT-002 network-flow-model — verdict: **PASS on review; closure evidence blocked by D1 (R17)**

| R | Test(s) | Verdict |
|---|---|---|
| R1 | graph.test.ts:158, :187 | OK |
| R2 | graph.test.ts:84-146 (10 tests) | OK (each asserts the named id) |
| R3 | graph.test.ts:195; engine.test.ts:262 | OK (timing ratio; can be noisy under load, passed) |
| R4 | flow.test.ts:200; engine.test.ts:38 | OK (engine test integrates the time-varying multiplier) |
| R5 | flow.test.ts:103 | OK (1e-9) |
| R6 | engine.test.ts:21 | OK (every tick, 2 h, every scenario, strict mode) |
| R7 | flow.test.ts:114, :140 | OK |
| R8 | flow.test.ts:114, :131 | OK |
| R9 | flow.test.ts:152 | OK |
| R10 | flow.test.ts:178 | OK (also clamps a shorter travel time) |
| R11 | graph.test.ts:187; trafficEngine.test.ts:104, :262 | WEAK: segment `inflowPerMin`/`outflowPerMin` on the wire (trafficEngine.ts:1041-1042) are asserted by no test |
| R12 | flow.test.ts:233; engine.test.ts:55 | OK; engine.test.ts:67 assertion is near-tautological but :68 carries the requirement |
| R13 | flow.test.ts:217; engine.test.ts:78 | OK (the pure test is exact); engine test is weak (`>=`, `|| primaryBase === 0`) |
| R14 | engine.test.ts:162, :176 | OK (hand-built network, exact) |
| R15 | engine.test.ts:187 | OK |
| R16 | engine.test.ts:203 | OK (incl. RNG state) |
| R17 | engine.test.ts:271; api.test.ts | **api.test.ts failing (D1)**; engine.test.ts:271 passes |

Spot check `stepFlow` (flow.ts:103-221): demand → origin queue; release limited by free
storage; FIFO cohorts; discharge limited per movement by downstream free storage, with the
rest left in the queue; no deletion path. Conservation holds by construction.

Deviations:
- Q1 calibration, "remove double counting" (net local demand, `netLocalDemandPerMin`) —
  **approved by the human**, acceptable.
- **Needs human decision:** (a) *ratio balancing* — where corridor arrivals exceed
  (1 − 0.12) × inflow, the incoming turning ratios are scaled down and the removed share
  goes to the upstream local exit (seed.ts:158-210). This changes the seeded turning ratios,
  not only demand. (b) *`demandScale: 0.8`* on every MVP inflow. Both are outside the decision taken.
- Design said "OD = MVP inflow per phase"; now net demand. Recorded in the impl log; the
  approved spec was not edited — acceptable.
- Status mismatch: `brief` shows FEAT-002 **in_progress** (T27/T28 open), not `done`. Not
  changed by this review; the human must run the transition after D1 is fixed.

## FEAT-003 actuated-signals — verdict: **PASS on review; R1/R12 HTTP evidence blocked by D1**

| R | Test(s) | Verdict |
|---|---|---|
| R1 | signals/engine.test.ts:52; controller.test.ts:24 | **engine.test.ts:52 failing (D1)**; controller test OK |
| R2 | engine.test.ts:72; controller.test.ts:135 | OK |
| R3 | engine.test.ts:106; controller.test.ts:194, :204 | OK |
| R4 | controller.test.ts:31 (200 seeds) | OK |
| R5 | controller.test.ts:62, :79 | OK |
| R6 | controller.test.ts:85 | OK |
| R7 | controller.test.ts:95 | OK |
| R8 | controller.test.ts:119, :135, :158, :179; engine.test.ts:123, :279, :303 | OK — the operator path is verified below |
| R9 | maxPressure.test.ts:42, :52 | OK |
| R10 | maxPressure.test.ts:65, :84; controller.test.ts:211 | OK |
| R11 | engine.test.ts:152, :184 | OK (start times mod common cycle = offset) |
| R12 | engine.test.ts:208; controller.test.ts:223 | **engine.test.ts:208 failing (D1)**; clamp unit test OK |
| R13 | engine.test.ts:227 | OK (2 h, 1.5×, actuated + adaptive) |
| R14 | engine.test.ts:72 | OK (plus fixed-time contrast) |
| R15 | controller.test.ts:230 | OK |

R8 post-review fix verified: `startGreen` is only called from the end of ALL_RED in
`advanceSignal` (controller.ts:201). `requestPhase` (controller.ts:217-244) starts AMBER
for a different phase, only holds an active green, and retargets during clearance.
engine.test.ts:279 asserts the exact sequence AMBER → ALL_RED → requested GREEN, and :303
covers flush, green wave, optimise and planner actions.

Deviations: deviation 1 (instant operator switch) is withdrawn and fixed — resolved.
Manual signals start in step with their offset clock, the demand/empty/full thresholds,
and the green-wave common cycle choice are acceptable. Q1 (pedestrian phases never
skipped) is still an open question: it needs the human to confirm the assumption.

## FEAT-004 dynamic-rerouting — verdict: **PASS on review; HTTP evidence (R5/R8/R12) blocked by D1**

| R | Test(s) | Verdict |
|---|---|---|
| R1 | router.test.ts:31, :51; http.test.ts:34 | OK (http.test.ts:34 is a GET, passes) |
| R2 | router.test.ts:60, :77 | OK |
| R3 | router.test.ts:104, :124 | OK |
| R4 | router.test.ts:133 | OK |
| R5 | incidents.test.ts:62, :82; http.test.ts:51 | OK at unit level; **http.test.ts:51 failing (D1)** |
| R6 | incidents.test.ts:82, :100 | OK |
| R7 | engineRouting.test.ts:38, :68, :86 | OK |
| R8 | planner.test.ts:67, :87; http.test.ts:51 | OK; HTTP failing (D1) |
| R9/R11 | planner.test.ts:98 | OK (shared link binds both panels) |
| R10 | planner.test.ts:133 | OK (both the 60 s and the 10 % branch) |
| R12 | engineRouting.test.ts:98, :137; http.test.ts:93 | OK; **http.test.ts:93 failing (D1)** |
| R13 | planner.test.ts:158; engineRouting.test.ts:145 | OK |
| R14 | client/src/components/routeOverlay.test.ts (2) | WEAK: the Google map drawing (GoogleMapsView.tsx:406-446) is covered only through the shared `buildRouteOverlay` |
| R15 | engineRouting.test.ts:158, :189; planner.test.ts:172 | OK |
| R16 | router.test.ts:154 | OK |

Citizen advisory fix verified: `buildAdvisories` uses `routing.advertisedRoute()`
(trafficEngine.ts:1178, engineRouting.ts:168). citizenAdvisories.test.ts:350 checks the
road name, a segment on the route, the destination, a waypoint inside the route bounding
box, and the fixed alternative coming back after revert.

Deviations:
- **Needs human decision:** the design's "route-following share" is not implemented. The
  simulation diverts only at the panel's source phase onto the route's first link, and
  downstream movements do not follow the advertised route. R9/R11 hold for the plan
  numbers, but the simulated flow does not travel the advertised route beyond its first
  link. Accept this as an MVP limit or schedule it.
- Incident capacity as an entry cap, the planner demand definition, the 10× cost for a
  closed link when timing the primary, and plan ownership blocking auto-balance — all acceptable.
- Q1 (destinations) and Q2 (provider incidents only suggested) — the assumptions match the
  design; the human should confirm them.

## Diff scope

The working tree is shared by FEAT-001…008 (37 modified, 17 untracked files), so a diff
cannot be split per feature. Out-of-scope items: the untracked `server/http/controlGuard*.ts`
and `client/src/net/controlAuth.ts` (D1) belong to no approved spec.

## Items for the human

1. D1: fix test hermeticity, and decide whether the interim `CONTROL_TOKEN` guard needs a spec.
2. FEAT-002 calibration: ratio balancing and `demandScale 0.8` need sign-off.
3. FEAT-004 route-following share: accept as a limit, or schedule it.
4. FEAT-003 Q1, FEAT-004 Q1/Q2: confirm the assumptions.
5. FEAT-002 is still `in_progress` (brief): run its transition after D1.
6. After D1, rerun `/done` for FEAT-001 (T25–T27).
