# Requirements — Conserving city-wide flow model

> Feature FEAT-002 from `feature_list.json`. Foundation for FEAT-003…FEAT-008.
> Replaces the MVP's fixed 0.42 downstream split, the silent 85-vehicle queue
> clamp and the saturation-derived corridor load with a directed road graph that
> moves vehicles: origin-destination demand, turning ratios per phase, link
> storage, vehicle conservation and spillback.
>
> Terms: a **link** is a directed corridor (today's `CorridorSegment`); a
> **movement** is the share of a phase's discharge sent to one outgoing link or
> to the local exit of the node; an **origin** is a gateway or the local streets
> around a node that inject vehicles.
>
> Each requirement is written in strict EARS and is verifiable by at least one test.

## Requirements

### R1 — Directed road graph
- **Pattern:** Ubiquitous
- The engine SHALL model the network as a directed graph in which every link has a source node, a target node, a target phase, a length in metres, a lane count, a storage capacity of `lanes × length / 7` vehicles and a free-flow travel time.

### R2 — Network data validation
- **Pattern:** Unwanted
- IF the network data contains a link, movement, origin or destination that references an unknown id, or a phase whose movement ratios do not sum to 1 ± 1e-6, THEN engine construction SHALL throw an error that names the offending id.

### R3 — Indexed lookups
- **Pattern:** Ubiquitous
- The engine SHALL resolve nodes, phases and links by id through prebuilt indexes, so that one `step()` on a network replicated ten times takes no more than twelve times as long as on the reference network.

### R4 — Origin-destination demand
- **Pattern:** Ubiquitous
- The engine SHALL generate new vehicles at each origin at the rate given by an origin-destination demand table (vehicles per hour) multiplied by the active scenario's multiplier for that origin.

### R5 — Turning ratios
- **Pattern:** Event
- WHEN a phase discharges vehicles, the engine SHALL split them across that phase's movements in proportion to the movement ratios.

### R6 — Vehicle conservation
- **Pattern:** Ubiquitous
- After every tick the engine SHALL satisfy `entered = inNetwork + exited` within 1e-6 vehicles, where `inNetwork` counts vehicles in origin queues, on links and in phase queues.

### R7 — No silent queue clamp
- **Pattern:** Unwanted
- IF a phase queue or a link reaches its storage capacity, THEN the engine SHALL hold the excess vehicles upstream and SHALL NOT delete them.

### R8 — Spillback
- **Pattern:** Event
- WHEN a green phase would discharge more vehicles onto a link than that link's free storage, the engine SHALL discharge only the vehicles that fit and keep the rest in the phase queue.

### R9 — Origin queue
- **Pattern:** State
- WHILE the first link of an origin is full, the engine SHALL keep generated vehicles in that origin's entry queue and report its length in the state.

### R10 — Link travel time
- **Pattern:** Ubiquitous
- The engine SHALL NOT let a vehicle reach the stop line of a link before the link's free-flow travel time has elapsed since it entered the link.

### R11 — Link state on the wire
- **Pattern:** Ubiquitous
- `SimulationState` SHALL expose for every link its vehicles on link, storage capacity, occupancy percentage, and inflow and outflow in vehicles per minute.

### R12 — Load derived from vehicles
- **Pattern:** Ubiquitous
- The engine SHALL compute each corridor's `currentLoadPct` from its occupancy and from its flow relative to capacity, and SHALL NOT derive it from the saturation of the nodes at its ends.

### R13 — PMV diversion on movements
- **Pattern:** State
- WHILE a PMV panel diverts `d %`, the engine SHALL move `d %` of the ratio of the movement onto the panel's primary link to the movement onto its alternative link for the panel's source phase.

### R14 — Throughput and wait from vehicles
- **Pattern:** Ubiquitous
- The engine SHALL report throughput as vehicles leaving the network per hour and average wait as queued vehicle-seconds divided by discharged vehicles over the last 60 simulated seconds.

### R15 — Deterministic stepping
- **Pattern:** Ubiquitous
- Two engines created with the same seed and given the same sequence of commands SHALL hold identical states after the same number of ticks.

### R16 — Independent clone
- **Pattern:** Event
- WHEN `clone()` is called, the engine SHALL return a copy whose stepping and commands do not change the original engine's state.

### R17 — Command compatibility
- **Pattern:** Ubiquitous
- The engine SHALL keep every public method and REST command of FEAT-001 with the same parameters and response shape.

## Open questions

- Q1: Real turning ratios and OD volumes for Palma are not available. This spec
  seeds them from heuristics (see design) and leaves calibration to FEAT-008
  data. Accept heuristic seeding for now?
- Q2: Should local-street origins/exits ("ambient" traffic) stay per node, or
  be grouped into a few districts? Design assumes per node.

## Traceability with Acceptance Criteria

| Acceptance Criterion | Covered by |
|----------------------|------------|
| Directed road graph with storage per segment | R1, R2, R11 |
| OD demand per gateway and turning ratios per phase | R4, R5, R13 |
| Vehicle conservation, no silent clamp | R6, R7, R9 |
| Spillback when a downstream segment is full | R8, R10 |
| Indexed lookups in the tick loop | R3 |
| Foundation for forecast/planner (FEAT-005/006) | R15, R16 |
| Existing UI and API keep working | R12, R14, R17 |
