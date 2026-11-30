# Requirements — Demand-actuated signals that do not stop a clear road

> Feature FEAT-003 from `feature_list.json`. Depends on FEAT-002 (vehicle
> arrivals at the stop line and downstream link occupancy).
>
> Adds a control mode `actuated` in which each signal responds to detected
> demand: empty phases are skipped, green is extended while vehicles keep
> arriving and cut when they stop (gap-out), bounded by min/max green and a
> maximum red wait so no approach starves. Upgrades the `adaptive` mode to true
> max-pressure, and makes signal offsets (stored since FEAT-001 but unused)
> drive the green wave.
>
> Terms: **demand** of a phase = vehicles in its queue plus vehicles arriving at
> its stop line (virtual loop detector); **gap** = seconds since the last
> arrival on a green phase; **pressure** of a phase = Σ over its movements of
> `ratio × (phase queue − vehicles on the downstream link)`.
>
> Each requirement is written in strict EARS and is verifiable by at least one test.

## Requirements

### R1 — Actuated mode selectable
- **Pattern:** Event
- WHEN an operator sends `POST /api/mode` with `mode: "actuated"`, the server SHALL switch every signalised intersection to actuated control and report `mode: "actuated"` in the state.

### R2 — Hold green on a clear road
- **Pattern:** State
- WHILE the mode is actuated and no conflicting phase of an intersection has demand, the engine SHALL keep the current phase green beyond its max green.

### R3 — Skip empty phases
- **Pattern:** Event
- WHEN an actuated intersection ends a green, the engine SHALL give the next green to the next phase in order that has demand and SHALL skip phases without demand.

### R4 — Minimum green
- **Pattern:** Ubiquitous
- The engine SHALL NOT end an actuated green before the phase's `minGreenSeconds`.

### R5 — Gap-out
- **Pattern:** Event
- WHEN an actuated green has run at least its min green, its queue is empty, its gap reaches the configured gap time (default 3 s) and a conflicting phase has demand, the engine SHALL end that green.

### R6 — Max-out
- **Pattern:** Event
- WHEN an actuated green reaches its `maxGreenSeconds` while a conflicting phase has demand, the engine SHALL end that green.

### R7 — Maximum red wait
- **Pattern:** Unwanted
- IF a phase with demand has waited the configured maximum red time (default 120 s), THEN the engine SHALL make it the next phase to receive green.

### R8 — Clearance interval
- **Pattern:** Ubiquitous
- The engine SHALL insert AMBER (3 s) followed by all-red (configured, default 2 s) between any two different green phases, and SHALL NOT insert them when a green is held or extended.

### R9 — Max-pressure adaptive
- **Pattern:** Event
- WHEN an intersection in adaptive mode reaches a phase decision point, the engine SHALL give the next green to the phase with the highest pressure, subject to R4 and R7.

### R10 — No green into a full link
- **Pattern:** Unwanted
- IF every downstream link of a phase is full and another phase has demand with free downstream storage, THEN the engine SHALL NOT select that phase for green in actuated or adaptive mode.

### R11 — Offsets drive coordination
- **Pattern:** State
- WHILE green-wave mode is active, the engine SHALL start each corridor intersection's favoured green at `cycleOffsetSeconds` after the corridor's reference intersection within a common cycle length.

### R12 — Per-intersection parameters
- **Pattern:** Event
- WHEN an operator updates an intersection's gap time, all-red time or max red wait through `POST /api/intersections/:id/timing`, the engine SHALL apply values clamped to gap 1–10 s, all-red 0–5 s and max red 30–300 s.

### R13 — Starvation-free under load
- **Pattern:** Ubiquitous
- In actuated and adaptive modes, the engine SHALL keep every phase's red wait at or below max red wait + its max green + clearance over a 2-hour run of the `morning-peak` scenario at 1.5× demand.

### R14 — Better than fixed time on a clear road
- **Pattern:** Ubiquitous
- On a two-phase test intersection with demand on only one approach, actuated mode SHALL produce zero stops for that approach after the first green.

### R15 — Explainable decisions
- **Pattern:** Event
- WHEN an actuated or adaptive intersection changes phase, the engine SHALL record the reason (`gap-out`, `max-out`, `skip`, `max-red`, `pressure`) on the intersection so the inspector can show it.

## Open questions

- Q1: Should pedestrian phases (e.g. `esp-bus`, `rei-vian`) be skippable? Design
  assumes they are never skipped, only shortened to min green when there is no
  call (a pedestrian button call model is out of scope).

## Traceability with Acceptance Criteria

| Acceptance Criterion | Covered by |
|----------------------|------------|
| Keep green while conflicting phases have no demand | R2, R14 |
| Skip empty phases | R3 |
| Extend green while vehicles arrive, cut when the queue is gone | R4, R5, R6 |
| Bounded by min/max green and maximum red wait | R4, R6, R7, R13 |
| Real max-pressure; never discharge into a full segment | R9, R10 |
| Operability and safety | R1, R8, R11, R12, R15 |
