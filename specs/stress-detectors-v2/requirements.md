# Requirements — Stress detectors that can fail on this network

> Feature FEAT-011 from `feature_list.json`. Follow-up to FEAT-007 (closed).
> The closing review (`progress/review_feat005-008.md`, H7-1) found that the
> FEAT-007 detectors meet their wording but cannot fire on the Palma network:
> links never exceed storage, vehicles accumulate in origin/entry queues that are
> not sampled (91.8k vehicles after 2 h at 3× demand), and network throughput
> never reaches zero because local exits keep draining. Human decision
> 2026-11-28: extend the detectors.
>
> Each requirement is written in strict EARS and is verifiable by at least one test.

## Requirements

### R1 — Unbounded entry-queue growth
- **Pattern:** Unwanted
- IF the total of an origin's entry queue keeps growing for 30 simulated minutes while it holds more than 5 minutes of that origin's demand, THEN the harness SHALL fail the run as unbounded growth and name the origin.

### R2 — Unbounded stop-line queue growth
- **Pattern:** Unwanted
- IF a phase's stop-line queue (vehicles queued at the signal, excluding vehicles still waiting in origin entry queues) keeps growing for 30 simulated minutes while it holds more than 80 % of the storage of the phase's approach links, THEN the harness SHALL fail the run as unbounded growth and name the phase.

### R3 — Per-node gridlock
- **Pattern:** Unwanted
- IF a node discharges zero vehicles for 5 simulated minutes while any of its phase queues holds vehicles, and it does not discharge again within 15 simulated minutes after demand returns to 1×, THEN the harness SHALL fail the run as gridlock and name the node.

### R4 — Per-district gridlock
- **Pattern:** Unwanted
- IF the summed discharge of the nodes of a district falls below 10 % of that district's 1× baseline for 10 simulated minutes and does not recover above 50 % within 15 simulated minutes after demand returns to 1×, THEN the harness SHALL fail the run as district gridlock and name the district.

### R5 — District definition
- **Pattern:** Ubiquitous
- The harness SHALL group every urban node into exactly one named district taken from the node's `district` field, and every gateway into the district `island`.

### R6 — Detectors proven on the real network
- **Pattern:** Ubiquitous
- The test suite SHALL include, for each detector of R1–R4 and for FEAT-007's starvation and conservation detectors, one harness run on the reference network built to fail that detector and one healthy run that passes.

### R7 — Report fields
- **Pattern:** Event
- WHEN the harness finishes, its JSON and Markdown reports SHALL include per run the worst entry queue, the worst phase queue and the slowest-recovering district.

### R8 — Matrix outcome recorded
- **Pattern:** Event
- WHEN the full matrix is run after this change, the implementer SHALL record its verdicts in `progress/impl_stress-detectors-v2.md`, and any failing run SHALL be listed with the detector and the element named.

### R9 — Every detector evaluated to the end
- **Pattern:** Ubiquitous
- The full matrix SHALL evaluate every detector over the whole run and SHALL report every detector failure with its element and time, not only the first failure of the run.

### R10 — Smoke runs long enough to detect growth
- **Pattern:** Ubiquitous
- The CI smoke subset SHALL run each of its scenarios for at least 45 simulated minutes, so that the 30-minute growth windows of R1 and R2 can complete.

> Amendment 2026-11-29 (human decision, `progress/decisions.md`): R2 reworded to
> exclude the entry backlog; R9 and R10 added after the independent review
> (`progress/review_feat010-011.md`, H11-1..H11-3).

## Open questions

- Q1: The 3× demand runs are expected to fail R1 (entry queues grow without
  bound at three times peak demand). That is the purpose of the detector; the
  matrix verdict is information for operators, not a CI gate. The CI smoke subset
  stays at demand factors where the network should cope.

## Traceability with Acceptance Criteria

| Acceptance Criterion | Covered by |
|----------------------|------------|
| Unbounded growth watches entry queues | R1, R2 |
| Gridlock detected per node and district | R3, R4, R5 |
| Each detector proven to fail and pass on the real network | R6 |
| Matrix re-run and reported | R7, R8, R9 |
| CI smoke can detect growth | R10 |
