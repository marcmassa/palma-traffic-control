# Requirements — City-wide route guidance and diversion plans

> Feature FEAT-004 from `feature_list.json`. Depends on FEAT-002 (road graph,
> link travel times and storage). Uses live travel times from Google (FEAT-001)
> or from fusion (FEAT-008) when present.
>
> Replaces "one hard-wired alternative per PMV panel" with route computation on
> the graph: k alternative routes for any origin-destination pair, diversion
> plans that coordinate several panels, a cap that keeps a diversion from moving
> the jam, and incidents/closures that trigger automatic rerouting.
>
> Terms: **route** = sequence of links; **live travel time** of a link =
> free-flow time × live delay factor, or the simulated time when no live data;
> **spare capacity** of a link = `capacity − current outflow` (veh/min);
> **diversion plan** = a set of panel settings + the routes they advertise.
>
> Each requirement is written in strict EARS and is verifiable by at least one test.

## Requirements

### R1 — k alternative routes
- **Pattern:** Event
- WHEN a client requests routes from an origin node to a destination node with `k` (1–5), the server SHALL return up to `k` loopless routes ordered by live travel time, each with its links, total time and free-flow time.

### R2 — Route diversity
- **Pattern:** Ubiquitous
- The router SHALL NOT return two routes that share more than 80 % of their length.

### R3 — Live link costs
- **Pattern:** Ubiquitous
- The router SHALL cost each link with its live travel time, and with its simulated travel time when no live data is younger than 15 minutes.

### R4 — Closed links excluded
- **Pattern:** State
- WHILE a link is closed by an incident, the router SHALL NOT include it in any route.

### R5 — Incident API
- **Pattern:** Event
- WHEN an operator creates an incident with a link, a type (`closure` or `capacity`), a capacity factor (0–1) and an optional end time, the engine SHALL apply it to that link's capacity and storage release until it is removed or expires.

### R6 — Incident expiry
- **Pattern:** Event
- WHEN an incident's end time passes in simulated time, the engine SHALL remove it and restore the link's capacity.

### R7 — Automatic rerouting on incidents
- **Pattern:** Event
- WHEN an incident is created or removed, the engine SHALL recompute the diversion plans of every panel whose primary route uses the affected link within 1 tick.

### R8 — Diversion plan generation
- **Pattern:** Event
- WHEN the operator requests a plan for a congested link, the engine SHALL return a diversion plan that names each panel upstream of that link, its diversion percentage and the route it advertises.

### R9 — Spare-capacity cap
- **Pattern:** Ubiquitous
- The planner SHALL limit the vehicles diverted onto every link of an alternative route to 80 % of that link's spare capacity.

### R10 — No diversion without gain
- **Pattern:** Unwanted
- IF an alternative route's live travel time is not at least 10 % and 60 s shorter than the primary route's, THEN the planner SHALL set that panel's diversion to 0 %.

### R11 — Coordinated panels
- **Pattern:** Ubiquitous
- The planner SHALL count diversions from all panels of a plan together when applying the spare-capacity cap of a shared link.

### R12 — Apply and revert plans
- **Pattern:** Event
- WHEN the operator applies or reverts a diversion plan, the engine SHALL set (or restore) every panel in the plan in the same tick and log one event naming the plan.

### R13 — Panel messages from routes
- **Pattern:** Ubiquitous
- The engine SHALL build each diverting panel's message from the advertised route's name and its time saving in whole minutes.

### R14 — Route display
- **Pattern:** State
- WHILE a plan or a route query is selected, both map views SHALL draw the primary route and each alternative in distinct styles with their travel times and the time saved.

### R15 — Backward-compatible panels
- **Pattern:** Ubiquitous
- The engine SHALL keep each panel's existing `primarySegmentId` and `alternativeSegmentId` as its default plan when no computed plan applies.

### R16 — Router performance
- **Pattern:** Ubiquitous
- The router SHALL answer a k = 3 query on a network ten times the reference size in under 50 ms.

## Open questions

- Q1: Which nodes are valid destinations for the operator UI (all nodes, or a
  list of named places such as Port, Aeroport, Centre)? Design assumes all nodes
  plus named aliases.
- Q2: Should incidents from FEAT-008 providers (TomTom/DGT) create incidents
  automatically or only suggest them? Design: suggest; operator confirms.

## Traceability with Acceptance Criteria

| Acceptance Criterion | Covered by |
|----------------------|------------|
| k alternative routes between any OD with live times | R1, R2, R3, R16 |
| Diversion plans coordinating several panels | R8, R11, R12, R15 |
| Cap by spare capacity so the jam does not move | R9, R10, R11 |
| Incidents and closures with automatic rerouting | R4, R5, R6, R7 |
| Recommended routes and time saved on the map | R13, R14 |
