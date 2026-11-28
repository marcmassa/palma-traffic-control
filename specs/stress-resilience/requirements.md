# Requirements — Traffic stress tests and server load hardening

> Feature FEAT-007 from `feature_list.json`. Depends on FEAT-002 (conservation,
> storage) and FEAT-003 (control modes); exercises FEAT-004 incidents when
> present.
>
> Two halves. **Traffic stress**: a harness that drives the engine at 1.5×–3×
> demand, with simultaneous incidents and gateway closures, under every control
> mode, and fails on lost vehicles, unbounded queues, starvation or
> unrecoverable gridlock. **Server load**: validate every request body, stream
> WebSocket deltas instead of the full state (measured ~272 KB/s per client once
> corridors are snapped), drop slow clients, decouple ticking from broadcasting,
> and hold a tick-time budget in CI on a network ten times the current size.
>
> Each requirement is written in strict EARS and is verifiable by at least one test.

## Requirements

### R1 — Stress matrix
- **Pattern:** Ubiquitous
- The stress harness SHALL run every combination of demand factor {1.5, 2, 3}, incident set {none, two simultaneous closures, one gateway closed} and control mode {manual, adaptive, actuated, green-wave} for 2 simulated hours each.

### R2 — No lost vehicles
- **Pattern:** Unwanted
- IF any tick of a stress run breaks vehicle conservation by more than 1e-6, THEN the harness SHALL fail that run and report the tick.

### R3 — Bounded queues
- **Pattern:** Unwanted
- IF a link's queue keeps growing for 30 simulated minutes while it is above its storage capacity, THEN the harness SHALL fail that run as unbounded growth and report the link.

### R4 — No starvation
- **Pattern:** Unwanted
- IF a phase with demand waits longer than its max red wait plus max green plus clearance, THEN the harness SHALL fail that run as starvation and report the phase.

### R5 — Gridlock recovery
- **Pattern:** Unwanted
- IF network throughput is zero for 5 simulated minutes with vehicles in the network and does not recover within 15 simulated minutes after demand returns to 1×, THEN the harness SHALL fail that run as gridlock.

### R6 — Stress report
- **Pattern:** Event
- WHEN the harness finishes, it SHALL write a JSON and a Markdown report with every run's verdict, worst queue, worst red wait and throughput, and SHALL exit non-zero if any run failed.

### R7 — Request validation
- **Pattern:** Unwanted
- IF a REST request body or parameter does not match its endpoint's schema, THEN the server SHALL answer 400 with the failing field paths and SHALL NOT change the state.

### R8 — Body size limit
- **Pattern:** Unwanted
- IF a request body exceeds 16 KB, THEN the server SHALL answer 413 without parsing it.

### R9 — Static geometry sent once
- **Pattern:** Event
- WHEN a WebSocket client connects or asks to resync, the server SHALL send one `init` message with the static network (geometry, names, phases) and the current dynamic state, and SHALL NOT repeat static data in later messages unless it changes.

### R10 — Delta messages
- **Pattern:** Event
- WHEN a broadcast is due, the server SHALL send each client a `delta` message with a sequence number and only the dynamic fields that changed since that client's last acknowledged sequence.

### R11 — Client resync
- **Pattern:** Unwanted
- IF a client receives a delta whose sequence number is not the next expected one, THEN the client SHALL request a resync and SHALL ignore deltas until the new `init` arrives.

### R12 — Bandwidth target
- **Pattern:** Ubiquitous
- On the reference network with all corridors snapped, the average WebSocket traffic per client SHALL stay under 30 KB/s at 1× speed.

### R13 — Slow client protection
- **Pattern:** Unwanted
- IF a client's unsent WebSocket buffer exceeds 1 MB, THEN the server SHALL skip deltas for that client and SHALL close it after 10 consecutive skipped broadcasts.

### R14 — Tick and broadcast decoupled
- **Pattern:** Ubiquitous
- The server SHALL run simulation ticks on their own drift-corrected schedule and broadcast at most 2 times per real second regardless of the speed multiplier.

### R15 — Tick budget in CI
- **Pattern:** Ubiquitous
- On a network ten times the reference size, the 95th percentile of `step(1)` wall time over 600 ticks SHALL be under 50 ms, checked by a test in `npm test`.

### R16 — Overload behaviour
- **Pattern:** Unwanted
- IF ticks fall behind real time by more than 5 seconds, THEN the server SHALL drop the backlog, log an event with the lag, and continue from the current time.

## Open questions

- Q1: Should the stress matrix (48 runs × 2 h) run in every CI build or
  nightly? Design: a 6-run smoke subset in `npm test`, the full matrix via
  `npm run stress` (nightly).

## Traceability with Acceptance Criteria

| Acceptance Criterion | Covered by |
|----------------------|------------|
| 1.5×–3× demand, incidents and closures per control mode | R1, R6 |
| Fail on lost vehicles, unbounded queue, starvation, gridlock | R2, R3, R4, R5 |
| Validate every POST body | R7, R8 |
| WS deltas, static geometry once | R9, R10, R11, R12 |
| Drop slow clients | R13 |
| Decouple tick from broadcast | R14, R16 |
| Tick budget in CI on a 10× network | R15 |
