# Implementation — FEAT-007 stress-resilience

Code: `server/stress/{detectors,runner,report,smoke,syntheticNetwork}.ts`, `scripts/stress.ts`
(`npm run stress`, worker threads, reports in `progress/work/stress/` by default);
`server/http/{schemas,validate}.ts` (zod per endpoint, `express.json({ limit: '16kb' })`,
JSON 413/400 error handler); `server/ws/{protocol,hub}.ts` + `shared/wsProtocol.ts`
(split / apply / compose shared with the client); `server/scheduler.ts`;
`client/src/net/stateStore.ts` (App connects to `/ws?v=2`). Legacy `state` messages
stay for clients without `?v=2`; `GET /api/state` unchanged.

## R ↔ test

| R | Test (file: name prefix) |
|---|------|
| R1 | stress/stress.test.ts "R1: the full matrix …", "R1, R2–R5: smoke subset …" |
| R2 | stress/stress.test.ts "R2: conservation detector …", "R2–R5: the monitor …" |
| R3 | stress/stress.test.ts "R3: unbounded growth …" |
| R4 | stress/stress.test.ts "R4: starvation …" |
| R5 | stress/stress.test.ts "R5: gridlock …" |
| R6 | stress/stress.test.ts "R6: the CLI writes JSON + Markdown …", "R6: one failing run … exits 1", "R6: markdown report …", "R6: an exception inside a run …" |
| R7 | http/validation.test.ts "R7: an invalid body or parameter on each endpoint …" (31 cases, incl. FEAT-004/005 routes) |
| R8 | http/validation.test.ts "R8: a body over 16 KB → 413 …" |
| R9 | ws/ws.test.ts "R9: a v2 client first gets init …", "R9: a change of static data … fresh init" |
| R10 | ws/ws.test.ts "R10: delta applied to the previous state … (300 ticks, random commands)" |
| R11 | ws/resync.test.ts "R11: a dropped delta → resync …", "R11: while waiting for init …" |
| R12 | ws/ws.test.ts "R12: snapped reference network, 60 s at 1× …" (14.4 KB/s incl. init; deltas 9.3 KB/s; legacy 315 KB/s) |
| R13 | ws/ws.test.ts "R13: a stalled client is skipped, then closed …" |
| R14 | scheduler.test.ts "R14: at 5× …", "R14: ticks are drift-corrected …", "R14: through the real server at 5× …" |
| R15 | perf/tickBudget.test.ts "R15: 10× network …" (p95 ≈ 6 ms, 250 nodes / 409 links) |
| R16 | scheduler.test.ts "R16: a blocked event loop for 8 s …" (fake clock), "R16: in the server, an 8 s stall …" (real busy-wait) |

## Notes

- Full matrix = 3 demands × 3 incident sets × 4 modes = 36 runs (Q1 says 48); all pass.
- Demand factor scales origin OD demand in the flow graph; closures use the FEAT-004
  incident API (`createIncident` / `removeIncident`), lifted with demand back to 1× for
  the 15-min recovery tail. Starvation bound = `actuation.maxRedSec` + max green + amber + all-red.
- The peak calibration saturates the network (worst stop-line queue > 2 000 veh at 1.5×);
  network exits are then capped by discharge × local exit share, so throughput barely moves
  with demand or closures and the zero-throughput gridlock detector cannot fire.
