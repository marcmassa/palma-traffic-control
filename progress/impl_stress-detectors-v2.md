# Implementation — FEAT-011 stress-detectors-v2

Code: `server/stress/{detectors,districts,runner,report,scenarios}.ts`, tests in
`server/stress/detectorsV2.test.ts`, `scripts/stress.ts` (error verdict fields). Engine: one
read-only accessor `PalmaTrafficEngine.getLastStepDischargeByNode()` (reads the metrics window).

## Decisions / deviations

- ~~**R2 phase queue** = stop-line queue + entry queues of the origins at that phase; floor =
  storage of the approach.~~ Superseded by the amendment 2026-11-29 (below): stop line only,
  floor 80 % of approach storage.
- **Growth window** = 31 per-minute samples (30 one-minute intervals), LS slope > 0 and last ≥
  first (design). Windows **restart when the harness returns demand to 1×** (R1's floor changes
  with demand; growth is judged under one demand regime). Without this a queue that grew 28 min
  and then shrank 2 min into the tail fails, and every 30-min smoke run failed.
- R1 floor = 5 min of current demand (vehPerHour × factor × engine multiplier).
- R3 / R4 fail at finish if still locked (same as FEAT-007 R5). R4 evaluates per-minute buckets.
- Districts: on the reference network every urban node has its own district (15 one-node
  districts) + `island` (10 gateways). Node gridlock therefore also trips its district.
- Crafted runs = healthy run (night preset, 1×, manual) + one perturbation. Closing a node's
  corridors alone cannot stop it (local exits always drain), so "every exit closed" also sets
  its local-exit movement ratios to 0 (restored on lift). The district run cuts corridors to
  1 % (capacity incident) so the node trickles: only R4 fires. Starvation = stuck controller
  re-requesting phase 0 every second; conservation = 5 veh deleted from a stop line at 600 s.
- Monitor keeps every detector's first failure (`failures`); `collectAll` keeps running after
  the first (tests). Report R7: worst entry queue, worst phase queue, slowest-recovering district
  (time after 1× until a full minute ≥ 50 % of baseline; null = not recovered).

## R ↔ test (`server/stress/detectorsV2.test.ts`)

| R | Test |
|---|---|
| R1 | "R1: growth window …", "R1: entry growth only counts above 5 min …", "R1: closed-gateway scenario …" |
| R2 | see "R ↔ test (amendment)" below |
| R3 | "R3: node gridlock unit …", "R3: every exit of a node closed …" (fail + reopened twin) |
| R4 | "R4: district unit …", "R4: district cut off …" (fail + 15-min twin), "R4: baselines …" |
| R5 | "R5: every urban node maps to exactly one district …" |
| R6 | the R1–R4 scenario tests, "R6: the healthy run …", "R6: FEAT-007 starvation …", "R6: FEAT-007 conservation …" |
| R7 | "R7: JSON and Markdown reports carry …" |
| R8 | this file, matrix below |

FEAT-007 tests (`stress.test.ts`) unchanged and passing, incl. the 6-run smoke subset.

## Full matrix (R8), 2026-11-28: superseded

36/36 FAIL; each run stopped at its first failure (1 920–2 580 s), so the other detectors were
never evaluated to the end (review H11-3). Replaced by the amendment run below.

## Amendment 2026-11-29 (R2 reworded, R9, R10: T19–T23)

Human decision `progress/decisions.md` 2026-11-29, review H11-1..H11-3.

- **R2 (T19):** the sample is the phase's stop-line queue only (`phaseQueue`: local street +
  queued part of the incoming links); origin entry queues are no longer added. Floor =
  `PHASE_FLOOR_SHARE` (0.8) × approach storage (`approachStorage()`: incoming links + local
  streets). R1 is unchanged and keeps the entry backlog. Failure detail now reads
  `stop-line queue of phase …` (kind stays `unbounded`, as in the design's `FailureKind`).
- **R2 still fires on the reference network.** The crafted scenario where the stop line
  really grows: `stopLineGrowthScenario` = night preset at 2.5× (healthy otherwise), `pm-reina:1`
  (a corridor phase with no origin of its own, storage 209.8 veh) at min green, the node's other
  phases at max green, 70 min. Its queue stays above 167.8 veh and grows (≈ 0.6 veh/min) for
  30 min: R2 fails at 3 720 s naming `pm-reina:1`, and it is the only failure of the run.
  Deviation from the design text ("3× demand on that approach"): 2.5× on the whole night
  network, because 3× already makes `pm-coll-rabassa:1` fail on its own.
  The earlier scenario (`phaseGrowthScenario`, local phase `pm-reina:2` at min green, 3× origin
  demand) is kept as the "backlog is not counted" proof. R2 reports 85.0 veh (= storage) while its
  origin holds ≈ 70 veh of backlog. R1 reports the backlog on `local:pm-reina:2`.
- **R2 passes when only the entry backlog grows:** `entryBacklogOnlyScenario` meters the busiest
  gateway origin (`local:isl-andratx:0`) to 10 % of its demand (FEAT-006 release cap). R1 fails
  at 2 160 s naming it, and there is no R2 failure anywhere in the run.
- **R9 (T20):** `runStress` evaluates every detector to the end by default (`collectAll` now
  defaults to `true`; `false` keeps the old stop-at-first behaviour). The CLI sets it explicitly.
  Each detector's `check`/`sample`/`finish` takes an optional `all` array that receives every
  failure of the call. `StressMonitor.failures` keeps the first failure of every
  **(detector, element)** pair, in order; the same element failing again later is not repeated.
  The report table shows the first failure plus `+N more`, and the "Failures" section lists every
  failure (`also <kind> at <t> s (<id>): …`). The CLI prints the same list.
- **R10 (T21):** `SMOKE_DURATION_SEC` = 45 min (+15 min recovery). The growth windows still restart
  at 1× (H11-2 option (b), not (c)). 6 runs take ≈ 5 s in-process, so no workers are needed.
- **Smoke outcome (needs a human decision).** At 45 min, **all 6 smoke runs legitimately fail R1/R2**,
  including 1.5×/none/manual (first R2 `pm-auditorium:1` @ 2 280 s). The network is over capacity at
  1.5× peak, and FEAT-011 Q1's assumption that the smoke "stays at demand factors where the
  network should cope" does not hold for the matrix's factors (1.5/2/3×).
  The smoke test therefore gates every **non-growth** invariant: conservation, starvation, FEAT-007
  link growth, network/node/district gridlock, no errors, and evaluation to the end. It
  **reports** the growth failures (`t.diagnostic`) instead of gating on them.
  FEAT-007 T9's "smoke passes" is thus narrowed for growth until the human picks smoke factors or
  presets the network copes with. R10's "can detect" is proven separately: a smoke-length run of the
  metered-origin scenario fails R1 at 2 160 s < 2 700 s.
- **Observation (weak "keeps growing" test, H11-2 (c) not chosen):** most matrix R2 failures are
  stop lines saturated at their storage: 84–85 of 85 veh on a local street, slope 0.00–0.2 veh/min.
  The window has crossed 80 %, filled up and then stayed flat. The LS slope plus last ≥ first rule
  counts that as growth. It matches the spec and design as written. A stricter test would be a
  human decision.

### R ↔ test (amendment)

| R | Test |
|---|---|
| R2 | `detectorsV2.test.ts`: "R2: unit: a stop-line queue counts only above its floor …", "R2: starved corridor phase (no entry backlog) fails as stop-line growth above 80 % …", "R2: a phase with a large entry backlog reports its stop-line queue only …", "R2 passes and R1 fails when only the entry backlog grows (metered gateway origin)" |
| R9 | `detectorsV2.test.ts`: "R9: the monitor reports every (detector, element) failure …", "R9: a stress run is evaluated to its end by default …", "R9: the CLI matrix report lists every failure …"; `stress.test.ts` smoke asserts `simulatedSec` = 45 + 15 min |
| R10 | `detectorsV2.test.ts`: "R10: the smoke subset runs ≥ 45 simulated minutes …"; `stress.test.ts`: "R1, R2–R5: smoke subset (6 runs × 45 min + recovery) …" |

### Full matrix (R8, R9): `npm run stress`, 2026-11-29, 36 runs × 2 h + 15 min, evaluated to the end, 13 s on 8 workers

**36/36 FAIL**, all on the growth detectors only. Every run reached 8 100 s.
**No node or district gridlock, no starvation, no conservation failure, no FEAT-007 link growth and
no network gridlock in any run.** Every slowest-recovering district is back above 50 % within 60 s
of the return to 1× (`recoveryMeasured: true` in all 36 runs; `Camp Redó / Son Espases`, or
`Son Canals / Rafal` in some 3× runs).
Counts are failing elements (first failure per element). The full list with element and time is
in `progress/work/stress/stress-report.{json,md}` when run with the default `--out`.
Information for operators, not a CI gate (Q1).

| Run | Verdict | Failures | R2 stop line (`unbounded`): phases | R1 entry (`unbounded-entry`): origins | Other detectors | Simulated (s) |
|---|---|---|---|---|---|---|
| 1.5x/none/manual | FAIL | 45 | 19 — first pm-auditorium:1 @ 2280 | 26 — first local:pm-espanya:2 @ 3060 | 0 | 8100 |
| 1.5x/none/adaptive | FAIL | 26 | 12 — first pm-son-castello:1 @ 2400 | 14 — first local:pm-espanya:2 @ 3120 | 0 | 8100 |
| 1.5x/none/actuated | FAIL | 28 | 15 — first pm-espanya:2 @ 2400 | 13 — first local:pm-espanya:2 @ 3180 | 0 | 8100 |
| 1.5x/none/green-wave | FAIL | 45 | 19 — first pm-auditorium:1 @ 2160 | 26 — first local:pm-auditorium:1 @ 2880 | 0 | 8100 |
| 1.5x/two-closures/manual | FAIL | 43 | 18 — first pm-auditorium:1 @ 2280 | 25 — first local:pm-arago:0 @ 2400 | 0 | 8100 |
| 1.5x/two-closures/adaptive | FAIL | 24 | 12 — first pm-son-castello:1 @ 2400 | 12 — first local:pm-arago:1 @ 2400 | 0 | 8100 |
| 1.5x/two-closures/actuated | FAIL | 26 | 14 — first pm-son-rapinya:1 @ 2400 | 12 — first local:pm-arago:0 @ 2460 | 0 | 8100 |
| 1.5x/two-closures/green-wave | FAIL | 43 | 18 — first pm-auditorium:1 @ 2160 | 25 — first local:pm-arago:0 @ 2400 | 0 | 8100 |
| 1.5x/gateway-closed/manual | FAIL | 48 | 20 — first isl-llucmajor:0 @ 2160 | 28 — first local:isl-llucmajor:0 @ 2340 | 0 | 8100 |
| 1.5x/gateway-closed/adaptive | FAIL | 30 | 14 — first isl-llucmajor:0 @ 1980 | 16 — first local:isl-llucmajor:0 @ 2340 | 0 | 8100 |
| 1.5x/gateway-closed/actuated | FAIL | 29 | 15 — first isl-llucmajor:0 @ 2040 | 14 — first local:isl-llucmajor:0 @ 2340 | 0 | 8100 |
| 1.5x/gateway-closed/green-wave | FAIL | 48 | 20 — first pm-auditorium:1 @ 2160 | 28 — first local:isl-llucmajor:0 @ 2340 | 0 | 8100 |
| 2x/none/manual | FAIL | 70 | 26 — first pm-auditorium:1 @ 2040 | 44 — first local:pm-arago:1 @ 2640 | 0 | 8100 |
| 2x/none/adaptive | FAIL | 56 | 24 — first isl-andratx:0 @ 2100 | 32 — first local:pm-son-castello:1 @ 2700 | 0 | 8100 |
| 2x/none/actuated | FAIL | 68 | 26 — first pm-jaume3:1 @ 2100 | 42 — first local:pm-espanya:2 @ 2640 | 0 | 8100 |
| 2x/none/green-wave | FAIL | 69 | 27 — first pm-auditorium:1 @ 1980 | 42 — first local:pm-auditorium:1 @ 2580 | 0 | 8100 |
| 2x/two-closures/manual | FAIL | 66 | 24 — first pm-auditorium:1 @ 2040 | 42 — first local:pm-arago:0 @ 2340 | 0 | 8100 |
| 2x/two-closures/adaptive | FAIL | 54 | 23 — first isl-andratx:0 @ 2100 | 31 — first local:pm-arago:0 @ 2400 | 0 | 8100 |
| 2x/two-closures/actuated | FAIL | 65 | 25 — first pm-jaume3:1 @ 2100 | 40 — first local:pm-arago:0 @ 2340 | 0 | 8100 |
| 2x/two-closures/green-wave | FAIL | 65 | 25 — first pm-auditorium:1 @ 1980 | 40 — first local:pm-arago:0 @ 2340 | 0 | 8100 |
| 2x/gateway-closed/manual | FAIL | 70 | 26 — first pm-auditorium:1 @ 2040 | 44 — first local:isl-llucmajor:0 @ 2280 | 0 | 8100 |
| 2x/gateway-closed/adaptive | FAIL | 59 | 24 — first isl-llucmajor:0 @ 1920 | 35 — first local:isl-llucmajor:0 @ 2280 | 0 | 8100 |
| 2x/gateway-closed/actuated | FAIL | 68 | 26 — first isl-llucmajor:0 @ 1920 | 42 — first local:isl-llucmajor:0 @ 2280 | 0 | 8100 |
| 2x/gateway-closed/green-wave | FAIL | 69 | 27 — first pm-auditorium:1 @ 1980 | 42 — first local:isl-llucmajor:0 @ 2280 | 0 | 8100 |
| 3x/none/manual | FAIL | 75 | 26 — first pm-auditorium:1 @ 1920 | 49 — first local:pm-arago:1 @ 2400 | 0 | 8100 |
| 3x/none/adaptive | FAIL | 73 | 26 — first isl-andratx:0 @ 1920 | 47 — first local:pm-arago:1 @ 2400 | 0 | 8100 |
| 3x/none/actuated | FAIL | 76 | 27 — first isl-andratx:0 @ 1920 | 49 — first local:pm-arago:1 @ 2400 | 0 | 8100 |
| 3x/none/green-wave | FAIL | 74 | 27 — first pm-auditorium:1 @ 1920 | 47 — first local:pm-arago:1 @ 2400 | 0 | 8100 |
| 3x/two-closures/manual | FAIL | 71 | 24 — first pm-auditorium:1 @ 1920 | 47 — first local:pm-arago:0 @ 2220 | 0 | 8100 |
| 3x/two-closures/adaptive | FAIL | 71 | 25 — first isl-andratx:0 @ 1920 | 46 — first local:pm-arago:0 @ 2280 | 0 | 8100 |
| 3x/two-closures/actuated | FAIL | 73 | 26 — first isl-andratx:0 @ 1920 | 47 — first local:pm-arago:0 @ 2280 | 0 | 8100 |
| 3x/two-closures/green-wave | FAIL | 71 | 26 — first pm-auditorium:1 @ 1920 | 45 — first local:pm-arago:0 @ 2220 | 0 | 8100 |
| 3x/gateway-closed/manual | FAIL | 73 | 26 — first isl-llucmajor:0 @ 1860 | 47 — first local:isl-llucmajor:0 @ 2220 | 0 | 8100 |
| 3x/gateway-closed/adaptive | FAIL | 72 | 26 — first isl-llucmajor:0 @ 1860 | 46 — first local:isl-llucmajor:0 @ 2220 | 0 | 8100 |
| 3x/gateway-closed/actuated | FAIL | 74 | 27 — first isl-llucmajor:0 @ 1860 | 47 — first local:isl-llucmajor:0 @ 2220 | 0 | 8100 |
| 3x/gateway-closed/green-wave | FAIL | 73 | 27 — first isl-llucmajor:0 @ 1860 | 46 — first local:isl-llucmajor:0 @ 2220 | 0 | 8100 |

## Amendment 2026-11-29 (b) (growth slope > 0.5 veh/min, smoke at 1×/1.2× gates growth: T24–T26)

Human decision `progress/decisions.md` 2026-11-29 (b).

- **T24 (R1, R2):** `GROWTH_MIN_SLOPE_VEH_PER_MIN` = 0.5 in `server/stress/detectors.ts`.
  `GrowthWindow.growing()` = full 31-sample window, last ≥ first and LS slope **> 0.5** veh/min
  (was > 0). R1 and R2 share `GrowthWindow` through `QueueGrowthDetector`. R2 keeps its
  stop-line sample and its 80 % floor. FEAT-007's link detector (`UnboundedGrowthDetector`: queue
  above storage and larger than 30 min ago) does **not** use this helper and is unchanged.
- **T25 (R10):** `SMOKE_DEMAND_FACTORS` = [1, 1.2] (runner; the CLI's `--runs` accepts them). The
  smoke subset is 2 demand factors × 3 control modes, cycling the 4 modes, all `incidents: none`:
  1×/none/{manual, adaptive, actuated}, 1.2×/none/{green-wave, manual, adaptive}. 45 min + 15 min
  recovery each. `smokeGateProblems()` (smoke.ts) gates **every** detector failure, growth
  included, plus errors and runs not evaluated to the end. The diagnostics-only path is gone.
  **All 6 pass** (CLI `--smoke`: 0/6 failed, exit 0).
- **Smoke with incident sets fails R1 at 1× and 1.2× (needs a human decision).** A probe of all
  24 runs at 1×/1.2× × 3 incident sets × 4 modes, 45 min each, shows every `none` run passes.
  Every incident run fails R1, except 1×/two-closures/adaptive, which passes. These failures are
  legitimate: the closure strands the origins behind it.
  - two-closures: `local:pm-arago:0` @ 2 640 s at 1× (≈ 12 veh/min) and @ 2 520 s at 1.2×
    (≈ 15.5 veh/min). Plus `local:pm-arago:1` in 1×/green-wave and 1.2×/adaptive.
  - gateway-closed: `local:isl-llucmajor:0` @ 2 400–2 520 s, 13–18 veh/min.

  All of these are far above 0.5 veh/min, so the rule was not loosened. Incident coverage stays
  in the full matrix and in the crafted R1 scenario (`entryGrowthScenario`, closed gateway).
- **T26 tests:** `detectorsV2.test.ts` "R1, R2 (amendment 2026-11-29 (b)): a full, flat queue is
  not growth; a slope just above 0.5 veh/min is" (slope exactly 0.5 passes, 0.51 fails at 31 min,
  for both kinds); `stress.test.ts` "R1, R2–R5, FEAT-011 R1/R2/R10: smoke subset (6 runs × 45 min +
  recovery at 1×/1.2×) passes every detector" and "FEAT-011 R10: the smoke gate fails a smoke run
  with injected entry growth" (1×/none/manual with the busiest gateway origin metered to 10 % →
  `unbounded-entry`; the same run without it passes). Adjusted: "R2: a phase with a large entry
  backlog: its stop line fills to storage and stays flat (not growth), R1 reports the backlog".
  Before, the stop line was flat at 85.0/85 veh and R2 fired on it. Now only R1 fires, which is
  the intended outcome of the new rule. The R2 unit test uses 0.6 veh/min (was exactly 0.5). The
  crafted R2 scenario (`stopLineGrowthScenario`, ≈ 0.6 veh/min) still fails R2 naming `pm-reina:1`.

### Full matrix (R8, R9): `npm run stress`, 2026-11-29 (b), 36 runs × 2 h + 15 min, evaluated to the end, 10 s on 8 workers

**36/36 FAIL.** The new rule cuts R2 failures from ≈ 800 to **84** failing phases across 36 runs.
Their slopes are 0.51–3.73 veh/min; the saturated-but-flat local streets are gone. The remaining
R2 failures are corridor phases that really grow: `pm-reina:1`, `pm-espanya:1`, `pm-reina:0`
and `pm-progres:1`. R1 is almost unchanged: **1 275** failing origins (the backlogs grow 10–50
veh/min). Two runs now fail on R1 only: 1.5x/none/adaptive and 1.5x/two-closures/adaptive.
The other detectors still report nothing: no node, district or network gridlock, no starvation, no
conservation failure and no FEAT-007 link growth. Every slowest district recovers within 60 s.
Information for operators, not a CI gate (Q1). Full list: `progress/work/stress/stress-report.{json,md}`.

| Run | Verdict | Failures | R2 stop line (`unbounded`): phases | R1 entry (`unbounded-entry`): origins | Other detectors | Simulated (s) |
|---|---|---|---|---|---|---|
| 1.5x/none/manual | FAIL | 29 | 3 — first pm-espanya:1 @ 4740 | 26 — first local:pm-espanya:2 @ 3060 | 0 | 8100 |
| 1.5x/none/adaptive | FAIL | 13 | 0 | 13 — first local:pm-espanya:2 @ 3120 | 0 | 8100 |
| 1.5x/none/actuated | FAIL | 15 | 2 — first pm-espanya:1 @ 4920 | 13 — first local:pm-espanya:2 @ 3180 | 0 | 8100 |
| 1.5x/none/green-wave | FAIL | 29 | 3 — first pm-espanya:1 @ 4740 | 26 — first local:pm-auditorium:1 @ 2880 | 0 | 8100 |
| 1.5x/two-closures/manual | FAIL | 27 | 2 — first pm-reina:1 @ 4860 | 25 — first local:pm-arago:0 @ 2400 | 0 | 8100 |
| 1.5x/two-closures/adaptive | FAIL | 11 | 0 | 11 — first local:pm-arago:1 @ 2400 | 0 | 8100 |
| 1.5x/two-closures/actuated | FAIL | 13 | 1 — first pm-reina:1 @ 5340 | 12 — first local:pm-arago:0 @ 2460 | 0 | 8100 |
| 1.5x/two-closures/green-wave | FAIL | 27 | 2 — first pm-reina:1 @ 4860 | 25 — first local:pm-arago:0 @ 2400 | 0 | 8100 |
| 1.5x/gateway-closed/manual | FAIL | 31 | 3 — first pm-espanya:1 @ 4740 | 28 — first local:isl-llucmajor:0 @ 2340 | 0 | 8100 |
| 1.5x/gateway-closed/adaptive | FAIL | 17 | 2 — first pm-reina:1 @ 4920 | 15 — first local:isl-llucmajor:0 @ 2340 | 0 | 8100 |
| 1.5x/gateway-closed/actuated | FAIL | 16 | 2 — first pm-espanya:1 @ 4920 | 14 — first local:isl-llucmajor:0 @ 2340 | 0 | 8100 |
| 1.5x/gateway-closed/green-wave | FAIL | 31 | 3 — first pm-espanya:1 @ 4740 | 28 — first local:isl-llucmajor:0 @ 2340 | 0 | 8100 |
| 2x/none/manual | FAIL | 47 | 3 — first pm-reina:1 @ 3960 | 44 — first local:pm-arago:1 @ 2640 | 0 | 8100 |
| 2x/none/adaptive | FAIL | 34 | 2 — first pm-reina:1 @ 3960 | 32 — first local:pm-son-castello:1 @ 2700 | 0 | 8100 |
| 2x/none/actuated | FAIL | 45 | 3 — first pm-reina:1 @ 4080 | 42 — first local:pm-espanya:2 @ 2640 | 0 | 8100 |
| 2x/none/green-wave | FAIL | 46 | 4 — first pm-reina:1 @ 3960 | 42 — first local:pm-auditorium:1 @ 2580 | 0 | 8100 |
| 2x/two-closures/manual | FAIL | 43 | 1 — first pm-reina:1 @ 3960 | 42 — first local:pm-arago:0 @ 2340 | 0 | 8100 |
| 2x/two-closures/adaptive | FAIL | 32 | 1 — first pm-reina:1 @ 3960 | 31 — first local:pm-arago:0 @ 2400 | 0 | 8100 |
| 2x/two-closures/actuated | FAIL | 42 | 2 — first pm-reina:1 @ 4080 | 40 — first local:pm-arago:0 @ 2340 | 0 | 8100 |
| 2x/two-closures/green-wave | FAIL | 42 | 2 — first pm-reina:1 @ 3960 | 40 — first local:pm-arago:0 @ 2340 | 0 | 8100 |
| 2x/gateway-closed/manual | FAIL | 47 | 3 — first pm-reina:1 @ 3960 | 44 — first local:isl-llucmajor:0 @ 2280 | 0 | 8100 |
| 2x/gateway-closed/adaptive | FAIL | 37 | 2 — first pm-reina:1 @ 3960 | 35 — first local:isl-llucmajor:0 @ 2280 | 0 | 8100 |
| 2x/gateway-closed/actuated | FAIL | 45 | 3 — first pm-reina:1 @ 4080 | 42 — first local:isl-llucmajor:0 @ 2280 | 0 | 8100 |
| 2x/gateway-closed/green-wave | FAIL | 46 | 4 — first pm-reina:1 @ 3960 | 42 — first local:isl-llucmajor:0 @ 2280 | 0 | 8100 |
| 3x/none/manual | FAIL | 52 | 3 — first pm-reina:1 @ 3240 | 49 — first local:pm-arago:1 @ 2400 | 0 | 8100 |
| 3x/none/adaptive | FAIL | 49 | 2 — first pm-reina:1 @ 3240 | 47 — first local:pm-arago:1 @ 2400 | 0 | 8100 |
| 3x/none/actuated | FAIL | 52 | 3 — first pm-reina:1 @ 3240 | 49 — first local:pm-arago:1 @ 2400 | 0 | 8100 |
| 3x/none/green-wave | FAIL | 51 | 4 — first pm-reina:1 @ 3240 | 47 — first local:pm-arago:1 @ 2400 | 0 | 8100 |
| 3x/two-closures/manual | FAIL | 48 | 1 — first pm-reina:1 @ 3240 | 47 — first local:pm-arago:0 @ 2220 | 0 | 8100 |
| 3x/two-closures/adaptive | FAIL | 47 | 1 — first pm-reina:1 @ 3480 | 46 — first local:pm-arago:0 @ 2280 | 0 | 8100 |
| 3x/two-closures/actuated | FAIL | 49 | 2 — first pm-reina:1 @ 3240 | 47 — first local:pm-arago:0 @ 2280 | 0 | 8100 |
| 3x/two-closures/green-wave | FAIL | 48 | 3 — first pm-reina:1 @ 3240 | 45 — first local:pm-arago:0 @ 2220 | 0 | 8100 |
| 3x/gateway-closed/manual | FAIL | 50 | 3 — first pm-reina:1 @ 3240 | 47 — first local:isl-llucmajor:0 @ 2220 | 0 | 8100 |
| 3x/gateway-closed/adaptive | FAIL | 48 | 2 — first pm-reina:1 @ 3240 | 46 — first local:isl-llucmajor:0 @ 2220 | 0 | 8100 |
| 3x/gateway-closed/actuated | FAIL | 50 | 3 — first pm-reina:1 @ 3240 | 47 — first local:isl-llucmajor:0 @ 2220 | 0 | 8100 |
| 3x/gateway-closed/green-wave | FAIL | 50 | 4 — first pm-reina:1 @ 3240 | 46 — first local:isl-llucmajor:0 @ 2220 | 0 | 8100 |
