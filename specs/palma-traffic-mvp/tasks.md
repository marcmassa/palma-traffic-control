# Tasks — Palma traffic and mobility MVP

> Discrete steps in order. The implementer marks `[x]` upon completing each one.
> Each task references the R<n> it covers. Code that already satisfies a
> requirement only needs its test task.

## Implementation

- [ ] **T1** — Move `seg-soller-valldemossa` vias onto the southbound Ma-11/Ma-1110 carriageway and confirm a Routes response with the key in `.env` _(R12)_
- [ ] **T2** — Export `createServer()` from `server/index.ts` (ticker and Google auto-sync optional) and keep `index.ts` as the entry point _(R9, R10, R11)_
- [ ] **T3** — Make every command route reject unknown ids, modes and scenarios with 404/400 before mutating state _(R10)_
- [ ] **T4** — Make `/api/google-traffic-sync` return 502 with the first provider error and leave corridor data untouched when no corridor syncs _(R13)_
- [ ] **T5** — Extract projection, `zoomAt` and label placement from `PalmaSimulationMap.tsx` into `client/src/mapLayout.ts` without behaviour change _(R14, R15)_
- [ ] **T6** — Change `npm test` to run all `server/**/*.test.ts` and `client/src/**/*.test.ts` _(R1–R16)_

## Tests

- [ ] **T7** — Network integrity: counts (15 urban, 10 gateways, 40 corridors, 7 panels) and every reference resolves _(R1)_
- [ ] **T8** — Signal cycle GREEN → AMBER (3 s) → next phase GREEN _(R2)_
- [ ] **T9** — Timing update clamps to min/max green _(R3)_
- [ ] **T10** — Bottleneck flag at saturation ≥ 72 % or a queue ≥ 26 and not below both _(R4)_
- [ ] **T11** — Adaptive / optimise gives more green to the higher-pressure phase within bounds _(R5)_
- [ ] **T12** — Green wave applies preset offsets and favoured green _(R6)_
- [ ] **T13** — PMV diversion moves load from primary to alternative corridor _(R7)_
- [ ] **T14** — Recommended diversion is 0 under 66 % pressure and never above max _(R8)_
- [ ] **T15** — WS client receives a state on connect and after a command _(R9)_
- [ ] **T16** — Unknown id → 404, bad mode/scenario → 400, state unchanged _(R10)_
- [ ] **T17** — Without a key: sync → 400 and no `fetch` to Google during ticks (stubbed `fetch`) _(R11)_
- [ ] **T18** — Stubbed Routes responses snap path and clamp the factor to [0.7, 2.5] _(R12)_
- [ ] **T19** — All-failing stubbed Routes → 502 with provider message, paths unchanged _(R13)_
- [ ] **T20** — `zoomAt` keeps the anchor fixed and clamps k to [0.8, 90] _(R14)_
- [ ] **T21** — `placeLabels` never returns two overlapping labels and always keeps the forced one _(R15)_
- [ ] **T22** — Clustering merges Palma signals below the urban threshold and splits them above it _(R16)_
- [ ] **T23** — Manual browser check: Google view with the `.env` key shows TrafficLayer, snapped corridors and the "Google Live" chip (screenshot in `progress/impl_palma-traffic-mvp.md`) _(R12, R16)_

## Closure

- [ ] **T24** — Document traceability `R<n> ↔ test` in `progress/impl_palma-traffic-mvp.md`
- [ ] **T25** — Run `./check.sh`, `npm test`, `npm run typecheck`, `npm run build`
- [ ] **T26** — Transition to `done` with `./.agents/bootstrap.sh workflow-transition`
- [ ] **T27** — Log a ≤5-line summary in `progress/history.md`
