# Requirements — Proactive action plans evaluated before they are applied

> Feature FEAT-006 from `feature_list.json`. Depends on FEAT-002 (`clone()`),
> FEAT-003 (signal modes), FEAT-004 (diversion plans, incidents) and FEAT-005
> (forecast, simulated clock).
>
> For each predicted bottleneck the planner generates candidate responses,
> simulates each one on an engine clone, and ranks them against doing nothing.
> The operator compares, approves and can schedule a plan. An optional autopilot
> applies the best plan and rolls it back when the measured result is worse than
> predicted.
>
> Terms: **action** = one change (signal plan, green wave, diversion plan,
> gateway metering); **plan** = a named set of actions with a start time and a
> duration; **score** = predicted network cost over the evaluation horizon
> (see R4); **baseline** = the do-nothing run from the same clone.
>
> Each requirement is written in strict EARS and is verifiable by at least one test.

## Requirements

### R1 — Candidates per predicted bottleneck
- **Pattern:** Event
- WHEN a forecast lists a predicted bottleneck, the planner SHALL generate at least one candidate plan of each applicable kind: signal plan change, green wave, diversion plan and gateway metering.

### R2 — Gateway metering action
- **Pattern:** Ubiquitous
- The engine SHALL support a gateway metering action that caps the release rate of an origin's entry queue to a given vehicles per minute for the plan's duration.

### R3 — Evaluation on clones
- **Pattern:** Event
- WHEN candidates exist, the planner SHALL evaluate each candidate and the baseline on separate clones of the same engine state with the same seed over a 30-minute horizon, without changing the live engine.

### R4 — Score definition
- **Pattern:** Ubiquitous
- The planner SHALL score each run as total vehicle-hours of delay plus 0.5 × vehicle-hours in origin queues, and SHALL report predicted average wait, peak queue and throughput beside the score.

### R5 — Ranking against do-nothing
- **Pattern:** Ubiquitous
- The planner SHALL rank candidates by score improvement over the baseline and SHALL mark as `not-recommended` every candidate whose score is not at least 5 % better than the baseline.

### R6 — Comparison view
- **Pattern:** State
- WHILE candidates exist, the client SHALL show for each candidate its actions, its predicted metrics, and its difference against the baseline.

### R7 — Operator approval
- **Pattern:** Event
- WHEN the operator approves a plan, the engine SHALL apply all of its actions in one tick and log one event naming the plan and the operator.

### R8 — Scheduling
- **Pattern:** Event
- WHEN the operator schedules a plan for a future simulated time, the engine SHALL apply it at the first tick at or after that time and SHALL let the operator cancel it before then.

### R9 — Plan expiry
- **Pattern:** Event
- WHEN a plan's duration ends, the engine SHALL restore the settings that its actions replaced, unless the operator has changed those settings since.

### R10 — Autopilot opt-in
- **Pattern:** Optional
- WHERE the autopilot is enabled, the engine SHALL apply the top-ranked recommended plan for a predicted bottleneck without operator approval and SHALL log it as an autopilot action.

### R11 — Autopilot rollback
- **Pattern:** Unwanted
- IF, 10 simulated minutes after the autopilot applied a plan, the measured score of that period is worse than the plan's predicted score by more than 15 %, THEN the engine SHALL revert the plan and log the measured and predicted values.

### R12 — Autopilot limits
- **Pattern:** Ubiquitous
- The autopilot SHALL NOT apply more than one plan per bottleneck in 15 simulated minutes and SHALL NOT override a setting changed manually by an operator in the last 15 simulated minutes.

### R13 — Evaluation budget
- **Pattern:** Ubiquitous
- The planner SHALL evaluate up to 8 candidates plus the baseline over 30 minutes on the reference network in under 3 seconds of wall time.

### R14 — Determinism of evaluation
- **Pattern:** Ubiquitous
- Evaluating the same candidates twice from the same engine state SHALL produce identical scores.

## Open questions

- Q1: Who may enable the autopilot? There is no authentication yet; design puts
  the toggle behind a server env flag `AUTOPILOT_ALLOWED=1` plus a UI switch.
- Q2: Weight of origin queues in the score (0.5) is a policy choice: queuing
  at a gateway is less harmful than inside the city. Confirm the value.

## Traceability with Acceptance Criteria

| Acceptance Criterion | Covered by |
|----------------------|------------|
| Candidate responses per predicted bottleneck | R1, R2 |
| Simulate each on a copy and rank vs doing nothing | R3, R4, R5, R13, R14 |
| Operator sees the comparison and approves | R6, R7 |
| Plans can be scheduled | R8, R9 |
| Optional autopilot with rollback | R10, R11, R12 |
