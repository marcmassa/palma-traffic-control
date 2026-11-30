# Tasks — Palma traffic and mobility MVP

> Discrete steps in order. The implementer marks `[x]` upon completing each one.
> Each task references the R<n> it covers. Code that already satisfies a
> requirement only needs its test task.

## Implementation

- [x] **T1** — Move `seg-soller-valldemossa` vias onto the southbound Ma-11/Ma-1110 carriageway and confirm a Routes response with the key in `.env` _(R12)_
- [x] **T2** — Export `createServer()` from `server/index.ts` (ticker and Google auto-sync optional) and keep `index.ts` as the entry point _(R9, R10, R11)_
- [x] **T3** — Make every command route reject unknown ids, modes and scenarios with 404/400 before mutating state _(R10)_
- [x] **T4** — Make `/api/google-traffic-sync` return 502 with the first provider error and leave corridor data untouched when no corridor syncs _(R13)_
- [x] **T5** — Extract projection, `zoomAt` and label placement from `PalmaSimulationMap.tsx` into `client/src/mapLayout.ts` without behaviour change _(R14, R15)_
- [x] **T6** — Change `npm test` to run all `server/**/*.test.ts` and `client/src/**/*.test.ts` _(R1–R16)_

## Tests

- [x] **T7** — Network integrity: counts (15 urban, 10 gateways, 40 corridors, 7 panels) and every reference resolves _(R1)_
- [x] **T8** — Signal cycle GREEN → AMBER (3 s) → next phase GREEN _(R2)_
- [x] **T9** — Timing update clamps to min/max green _(R3)_
- [x] **T10** — Bottleneck flag at saturation ≥ 72 % or a queue ≥ 26 and not below both _(R4)_
- [x] **T11** — Adaptive / optimise gives more green to the higher-pressure phase within bounds _(R5)_
- [x] **T12** — Green wave applies preset offsets and favoured green _(R6)_
- [x] **T13** — PMV diversion moves load from primary to alternative corridor _(R7)_
- [x] **T14** — Recommended diversion is 0 under 66 % pressure and never above max _(R8)_
- [x] **T15** — WS client receives a state on connect and after a command _(R9)_
- [x] **T16** — Unknown id → 404, bad mode/scenario → 400, state unchanged _(R10)_
- [x] **T17** — Without a key: sync → 400 and no `fetch` to Google during ticks (stubbed `fetch`) _(R11)_
- [x] **T18** — Stubbed Routes responses snap path and clamp the factor to [0.7, 2.5] _(R12)_
- [x] **T19** — All-failing stubbed Routes → 502 with provider message, paths unchanged _(R13)_
- [x] **T20** — `zoomAt` keeps the anchor fixed and clamps k to [0.8, 90] _(R14)_
- [x] **T21** — `placeLabels` never returns two overlapping labels and always keeps the forced one _(R15)_
- [x] **T22** — Clustering merges Palma signals below the urban threshold and splits them above it _(R16)_
- [x] **T23** — Manual browser check: Google view with the `.env` key shows TrafficLayer, snapped corridors and the "Google Live" chip (screenshot in `progress/impl_palma-traffic-mvp.md`) _(R12, R16)_

## Closure

- [x] **T24** — Document traceability `R<n> ↔ test` in `progress/impl_palma-traffic-mvp.md`
- [x] **T25** — Run `./check.sh`, `npm test`, `npm run typecheck`, `npm run build`
- [x] **T26** — Transition to `done` with `./.agents/bootstrap.sh workflow-transition`
- [x] **T27** — Log a ≤5-line summary in `progress/history.md`
