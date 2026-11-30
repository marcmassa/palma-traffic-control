# Requirements — Diversions that bypass the whole congested area

> Feature FEAT-012 from `feature_list.json`. Builds on FEAT-002 (flow model),
> FEAT-004 (router, planner, route following) and FEAT-006 (planner, autopilot).
>
> Finding that motivates it (2026-11-29, `progress/impl_dynamic-rerouting.md`):
> once diverted vehicles follow the whole advertised route, FEAT-004 plans
> reach the same end node through its other approaches, which then saturate —
> closing `seg-arago-espanya` and diverting scores −40 % against doing nothing.
> Diversions must route around the congested AREA, carry only traffic that is
> passing through it, and be applied only when they beat the best plan that
> does not divert.
>
> Terms: **congested area** of a bottleneck = the bottleneck node plus every
> node within 2 links of it (both directions) whose saturation is ≥ 72 %;
> **rejoin node** = the first node of an alternative route after which it
> shares the primary route; **through share** of a flow = the part that does
> not exit inside the area (1 − Σ local-exit ratios met inside the area along
> the primary route).
>
> Each requirement is written in strict EARS and is verifiable by at least one test.

## Requirements

### R1 — Congested area
- **Pattern:** Event
- WHEN the planner builds diversions for a bottleneck, it SHALL compute the congested area as defined above from the current state.

### R2 — Alternatives avoid the area
- **Pattern:** Ubiquitous
- The router SHALL NOT return, as a diversion alternative for a bottleneck, any route that enters a node of that bottleneck's congested area.

### R3 — Capacity up to the rejoin node
- **Pattern:** Ubiquitous
- The planner SHALL cap the diverted flow so that, on every link of the alternative up to and including the link that enters the rejoin node, the added flow stays within 80 % of that link's spare capacity.

### R4 — Through-traffic only
- **Pattern:** Ubiquitous
- The planner SHALL limit each panel's diverted flow to the through share of the flow on the panel's primary route.

### R5 — Upstream panel choice
- **Pattern:** Event
- WHEN several panels can divert around the same area, the planner SHALL prefer panels up to 4 links upstream in order of largest divertable through-flow, and SHALL include gateway panels when they qualify.

### R6 — No alternative, no diversion
- **Pattern:** Unwanted
- IF no route avoids the congested area within 1.5 × the primary route's free-flow time, THEN the planner SHALL produce no diversion for that bottleneck and SHALL record the reason `no-area-bypass`.

### R7 — Combined candidates
- **Pattern:** Event
- WHEN the FEAT-006 generator builds candidates for a bottleneck, it SHALL add the area-aware diversion alone and combined with the best signal-plan candidate.

### R8 — Beat the best non-diversion plan
- **Pattern:** Ubiquitous
- The planner SHALL mark a candidate containing a diversion as recommended only when its score is at least 3 % better than the best candidate without a diversion for the same bottleneck, in addition to the existing 5 % bar against doing nothing.

### R9 — Area metrics
- **Pattern:** Ubiquitous
- Each evaluated plan SHALL report the delay inside the congested area and outside it, so the operator can see whether a diversion moved the jam.

### R10 — Evidence on the reference network
- **Pattern:** Event
- WHEN the implementation is complete, the implementer SHALL record in `progress/impl_area-aware-diversion.md` the score of the area-aware diversion against doing nothing and against the best non-diversion plan for morning-peak (seed 1) and for the closures `seg-arago-espanya`, `seg-marratxi-arago`, `seg-aeroport-portacamp` and `seg-algaida-manacor`.

## Open questions

- Q1: The flow model has no per-vehicle destinations; the through share is
  estimated from local-exit ratios (R4). Real OD data (FEAT-008 sources) could
  replace it later.
- Q2: If no case on the reference network shows a recommended diversion, that is
  a valid result (R10 records it); the network may simply lack bypass capacity.

## Traceability with Acceptance Criteria

| Acceptance Criterion | Covered by |
|----------------------|------------|
| Avoid the whole congested area, not just the link | R1, R2, R6 |
| Do not move the jam to the rejoin point | R3, R9 |
| Divert only through-traffic, from far enough upstream | R4, R5 |
| Recommend only when better than the best non-diversion plan | R7, R8 |
| Measured on the real network | R10 |
