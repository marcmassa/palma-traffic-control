# Tasks — Traffic stress tests and server load hardening

> Discrete steps in order. The implementer marks `[x]` upon completing each one.
> Each task references the R<n> it covers.

## Implementation

- [x] **T1** — `detectors.ts`: conservation, unbounded growth, starvation, gridlock with recovery window _(R2, R3, R4, R5)_
- [x] **T2** — `scripts/stress.ts`: matrix runner (worker threads), JSON + Markdown reports, exit code; `npm run stress` _(R1, R6)_
- [x] **T3** — Synthetic 10× network builder shared by stress and perf tests _(R15)_
- [x] **T4** — `zod` schemas for every endpoint + validation middleware; `express.json({ limit: '16kb' })` _(R7, R8)_
- [x] **T5** — Split `StaticNetwork` / `DynamicState`; `diff()` with display-precision rounding _(R9, R10)_
- [x] **T6** — `Hub`: v2 negotiation, init, per-client seq deltas, resync, legacy fallback, backpressure and close _(R9, R10, R11, R13)_
- [x] **T7** — `Scheduler`: drift-corrected ticks, separate 500 ms broadcast timer, lag drop with event _(R14, R16)_
- [x] **T8** — Client `stateStore`: apply init/deltas, gap detection, resync; App uses it _(R11)_

## Tests

- [x] **T9** — Smoke stress subset (6 runs, 30 min each) passes in `npm test`; full matrix via `npm run stress` _(R1, R6)_
- [x] **T10** — Detector unit tests: each detector fires on a crafted failing trace and stays silent on a healthy one _(R2, R3, R4, R5)_
- [x] **T11** — Report files contain every run and the process exits 1 when one fails _(R6)_
- [x] **T12** — Invalid body on each endpoint → 400 with field path, state unchanged _(R7)_
- [x] **T13** — 17 KB body → 413 _(R8)_
- [x] **T14** — WS v2: first message is `init` with geometry; later deltas contain no geometry _(R9)_
- [x] **T15** — Delta applied to previous state equals the full state (property test over 300 ticks) _(R10)_
- [x] **T16** — Dropped delta → client requests resync and recovers to the full state _(R11)_
- [x] **T17** — Snapped reference network, 60 s at 1×: mean bytes/s per client < 30 KB _(R12)_
- [x] **T18** — Stalled client (paused socket) skipped then closed after 10 broadcasts; other clients unaffected _(R13)_
- [x] **T19** — At 5× speed broadcasts stay ≤ 2 per second; ticks keep pace (fake clock) _(R14)_
- [x] **T20** — 10× network: p95 `step(1)` < 50 ms over 600 ticks _(R15)_
- [x] **T21** — Blocked event loop for 8 s → backlog dropped, lag event logged _(R16)_

## Closure

- [x] **T22** — Document traceability `R<n> ↔ test` in `progress/impl_stress-resilience.md`
- [x] **T23** — Run `./check.sh`, `npm test`, `npm run typecheck`, `npm run build`
- [x] **T24** — Transition to `done` with `./.agents/bootstrap.sh workflow-transition`
- [x] **T25** — Log a ≤5-line summary in `progress/history.md`
