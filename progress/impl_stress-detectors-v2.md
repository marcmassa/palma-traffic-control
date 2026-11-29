# Implementation — FEAT-011 stress-detectors-v2

Code: `server/stress/{detectors,districts,runner,report,scenarios}.ts`, tests in
`server/stress/detectorsV2.test.ts`, `scripts/stress.ts` (error verdict fields). Engine: one
read-only accessor `PalmaTrafficEngine.getLastStepDischargeByNode()` (reads the metrics window).

## Decisions / deviations

- **R2 phase queue** = stop-line queue + entry queues of the origins at that phase; floor =
  storage of the approach (incoming links + local streets). Without the origin backlog the
  stop-line queue is capped at that storage (admission ≤ storage), so R2 could never fire (H7-1).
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
| R2 | "R2: starved-approach scenario …" |
| R3 | "R3: node gridlock unit …", "R3: every exit of a node closed …" (fail + reopened twin) |
| R4 | "R4: district unit …", "R4: district cut off …" (fail + 15-min twin), "R4: baselines …" |
| R5 | "R5: every urban node maps to exactly one district …" |
| R6 | the R1–R4 scenario tests, "R6: the healthy run …", "R6: FEAT-007 starvation …", "R6: FEAT-007 conservation …" |
| R7 | "R7: JSON and Markdown reports carry …" |
| R8 | this file, matrix below |

FEAT-007 tests (`stress.test.ts`) unchanged and passing, incl. the 6-run smoke subset.

## Full matrix (R8) — `npm run stress`, 2026-11-28, 36 runs × 2 h + 15 min, 4 s on 8 workers

**36/36 FAIL** (was 36/36 PASS with FEAT-007 detectors). First failure per run
(`unbounded` = R2 phase growth, `unbounded-entry` = R1); no node/district gridlock, starvation
or conservation failure. Information for operators, not a CI gate (Q1). Even 1× morning peak
over 2 h fails R1/R2 at `pm-espanya:2` (~66–95 min): the network is slightly over capacity at
peak. `two-closures` runs at 2×/3× fail at the same element/time as `none`: the growth
appears before the closures matter.

| Run | Verdict | Detector | Element | At (s) |
|---|---|---|---|---|
| 1.5x/none/manual | FAIL | unbounded | pm-son-castello:1 | 2400 |
| 1.5x/none/adaptive | FAIL | unbounded | pm-espanya:2 | 2580 |
| 1.5x/none/actuated | FAIL | unbounded | pm-son-castello:1 | 2520 |
| 1.5x/none/green-wave | FAIL | unbounded | pm-auditorium:1 | 2220 |
| 1.5x/two-closures/manual | FAIL | unbounded-entry | local:pm-arago:0 | 2400 |
| 1.5x/two-closures/adaptive | FAIL | unbounded-entry | local:pm-arago:1 | 2400 |
| 1.5x/two-closures/actuated | FAIL | unbounded-entry | local:pm-arago:0 | 2460 |
| 1.5x/two-closures/green-wave | FAIL | unbounded | pm-auditorium:1 | 2220 |
| 1.5x/gateway-closed/manual | FAIL | unbounded | isl-llucmajor:0 | 1980 |
| 1.5x/gateway-closed/adaptive | FAIL | unbounded | isl-llucmajor:0 | 1980 |
| 1.5x/gateway-closed/actuated | FAIL | unbounded | isl-llucmajor:0 | 1980 |
| 1.5x/gateway-closed/green-wave | FAIL | unbounded | isl-llucmajor:0 | 1980 |
| 2x/none/manual | FAIL | unbounded | pm-nou-llevant:0 | 2100 |
| 2x/none/adaptive | FAIL | unbounded | isl-llucmajor:0 | 2160 |
| 2x/none/actuated | FAIL | unbounded | pm-jaume3:1 | 2220 |
| 2x/none/green-wave | FAIL | unbounded | pm-auditorium:1 | 2100 |
| 2x/two-closures/manual | FAIL | unbounded | pm-nou-llevant:0 | 2100 |
| 2x/two-closures/adaptive | FAIL | unbounded | isl-llucmajor:0 | 2160 |
| 2x/two-closures/actuated | FAIL | unbounded | pm-jaume3:1 | 2220 |
| 2x/two-closures/green-wave | FAIL | unbounded | pm-auditorium:1 | 2100 |
| 2x/gateway-closed/manual | FAIL | unbounded | isl-llucmajor:0 | 1920 |
| 2x/gateway-closed/adaptive | FAIL | unbounded | isl-llucmajor:0 | 1920 |
| 2x/gateway-closed/actuated | FAIL | unbounded | isl-llucmajor:0 | 1920 |
| 2x/gateway-closed/green-wave | FAIL | unbounded | isl-llucmajor:0 | 1920 |
| 3x/none/manual | FAIL | unbounded | pm-nou-llevant:0 | 1920 |
| 3x/none/adaptive | FAIL | unbounded | isl-andratx:0 | 1980 |
| 3x/none/actuated | FAIL | unbounded | pm-porto-pi:1 | 1980 |
| 3x/none/green-wave | FAIL | unbounded | pm-nou-llevant:0 | 1920 |
| 3x/two-closures/manual | FAIL | unbounded | pm-nou-llevant:0 | 1920 |
| 3x/two-closures/adaptive | FAIL | unbounded | isl-andratx:0 | 1980 |
| 3x/two-closures/actuated | FAIL | unbounded | pm-porto-pi:1 | 1980 |
| 3x/two-closures/green-wave | FAIL | unbounded | pm-nou-llevant:0 | 1920 |
| 3x/gateway-closed/manual | FAIL | unbounded | isl-llucmajor:0 | 1920 |
| 3x/gateway-closed/adaptive | FAIL | unbounded | isl-llucmajor:0 | 1920 |
| 3x/gateway-closed/actuated | FAIL | unbounded | isl-llucmajor:0 | 1920 |
| 3x/gateway-closed/green-wave | FAIL | unbounded | isl-llucmajor:0 | 1920 |
