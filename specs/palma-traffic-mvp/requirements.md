# Requirements — Palma traffic and mobility MVP

> Feature FEAT-001 from `feature_list.json`. Web control room for Palma and the
> Mallorca access roads: live map of bottlenecks, a traffic engine that proposes
> signal timing and alternative routes, a dashboard fed over WebSocket, and
> bundled data so the demo works offline.
>
> Most of this feature already exists in the working tree (commit `0aa40c2` plus
> the 2026-11-28 map/Google session). This spec makes it reviewable: each
> requirement describes the behaviour the MVP SHALL keep, and `tasks.md` closes
> the gaps between the code and the requirements.
>
> Each requirement is written in strict EARS and is verifiable by at least one test.

## Requirements

### R1 — Bundled reference network
- **Pattern:** Ubiquitous
- The engine SHALL start from a bundled network of 15 Palma signalised intersections, 10 island gateways, 40 corridors and 7 PMV panels in which every corridor and panel references an existing node, phase and corridor.

### R2 — Signal cycle
- **Pattern:** Event
- WHEN the green time of the active phase of an intersection reaches zero, the engine SHALL show AMBER for 3 simulated seconds and then give GREEN to the next phase in order.

### R3 — Manual timing bounds
- **Pattern:** Event
- WHEN an operator sets a phase green time, the engine SHALL clamp it to that phase's `[minGreenSeconds, maxGreenSeconds]` range.

### R4 — Bottleneck detection
- **Pattern:** Ubiquitous
- The engine SHALL mark an intersection as a bottleneck while its saturation is at least 72 % or any of its phase queues holds at least 26 vehicles.

### R5 — Adaptive timing proposal
- **Pattern:** Event
- WHEN the operator selects the adaptive mode or runs "Optimizar Toda la Red", the engine SHALL redistribute each intersection's green time in proportion to phase pressure (queue and inflow) within each phase's bounds.

### R6 — Green wave
- **Pattern:** Event
- WHEN the operator activates a green-wave corridor, the engine SHALL apply that corridor's preset offsets and favoured-phase green times to every intersection in the corridor.

### R7 — PMV diversion
- **Pattern:** State
- WHILE a PMV panel has a diversion above 0 %, the engine SHALL route that share of the traffic leaving the panel's source phase onto the panel's alternative corridor instead of its primary corridor.

### R8 — Diversion recommendation
- **Pattern:** Ubiquitous
- The engine SHALL compute for every PMV panel a recommended diversion that is 0 % when the primary corridor is under 66 % pressure and never exceeds the panel's maximum diversion.

### R9 — State streaming
- **Pattern:** Event
- WHEN a client connects to `/ws`, and after every simulation tick or accepted command, the server SHALL send the current `SimulationState` to every open WebSocket client.

### R10 — Command API validation
- **Pattern:** Unwanted
- IF a command names an unknown intersection or panel, or an invalid mode or scenario, THEN the server SHALL answer 404 or 400 with a JSON `error` message and SHALL NOT change the state.

### R11 — Offline operation
- **Pattern:** Optional
- WHERE no Google Maps key is configured, the client SHALL show the built-in vector map and the server SHALL run the full simulation without calling any Google API.

### R12 — Live Google traffic
- **Pattern:** Optional
- WHERE a Google key is configured, the server SHALL replace each corridor's path with the real road geometry returned by Routes API and SHALL apply the live/free-flow duration ratio, clamped to `[0.7, 2.5]`, to that corridor's load.

### R13 — Google failure handling
- **Pattern:** Unwanted
- IF Routes API returns no usable route for every corridor in a sync, THEN the server SHALL answer the sync request with HTTP 502 and the provider's first error message, and SHALL keep the previous corridor data.

### R14 — Island-to-street map scaling
- **Pattern:** Ubiquitous
- The vector map SHALL zoom continuously from the whole island to street level (zoom factor 0.8 to 90) around the cursor, while markers and labels keep a constant on-screen size.

### R15 — No overlapping map labels
- **Pattern:** Ubiquitous
- The vector map SHALL draw node badges, PMV labels and speed pills only where they do not overlap a marker or a higher-priority label, with the selected element always drawn.

### R16 — Clustering at island scale
- **Pattern:** State
- WHILE the zoom is below the urban threshold, both map engines SHALL draw nearby Palma signals as one cluster marker that shows the signal count and zooms to its members when activated.

## Open questions

- Q1: Is the ~272 KB/s full-state broadcast acceptable for the MVP demo, or must
  FEAT-007's delta protocol land first? (This spec assumes acceptable.)

## Traceability with Acceptance Criteria

| Acceptance Criterion | Covered by |
|----------------------|------------|
| Live map of bottlenecks in Palma and Mallorca | R1, R4, R14, R15, R16 |
| Engine proposes signal timing | R2, R3, R5, R6 |
| Engine proposes alternative routes | R7, R8 |
| Dashboard fed over WebSocket | R9, R10 |
| Demo works offline; Google live when keyed | R11, R12, R13 |
