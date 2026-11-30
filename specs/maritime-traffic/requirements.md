# Requirements — Maritime traffic layer from AIS

> Feature FEAT-009 from `feature_list.json`. Adds the Bay of Palma and the
> island's ports to the control room: live AIS vessels and AIS aids to
> navigation (AtoN: connected beacons and buoys), arrival detection and ETAs for
> ferries and cruise ships, maritime alerts, and a bridge from predicted arrivals
> to road demand (FEAT-005) and plans (FEAT-006). Advisory only.
>
> Terms: **vessel report** = AIS position report (messages 1/2/3/18/19) joined
> with static data (5/24); **AtoN report** = AIS message 21; **port zone** =
> polygon of a port's approach channel, anchorage and berths; **CPA/TCPA** =
> closest point of approach and time to it between two vessels.
>
> Each requirement is written in strict EARS and is verifiable by at least one test.

## Requirements

### R1 — AIS ingestion
- **Pattern:** Optional
- WHERE an AIS provider is configured on the server, the server SHALL ingest vessel and AtoN reports for a bounding box covering Mallorca's coast and ports.

### R2 — Key stays on the server
- **Pattern:** Ubiquitous
- The server SHALL NOT include the AIS provider key in any HTTP response, WebSocket message, event or client-visible error.

### R3 — Vessel state
- **Pattern:** Ubiquitous
- The server SHALL keep per MMSI the latest position, course over ground, speed over ground, heading, ship type, name, length and declared destination, and SHALL drop a vessel not heard for 30 minutes.

### R4 — Report validation
- **Pattern:** Unwanted
- IF a report has an invalid MMSI, a position outside ±90/±180, the AIS "not available" values, or a jump implying more than 60 knots since the previous report, THEN the server SHALL discard that report.

### R5 — Maritime layer on both maps
- **Pattern:** State
- WHILE maritime data exists, both map views SHALL draw vessels as heading-oriented symbols by type, AtoN beacons by status, and port zones, following the same zoom level-of-detail and label collision rules as road elements.

### R6 — Arrival detection
- **Pattern:** Event
- WHEN a ferry or passenger vessel enters a port zone's berth polygon and its speed stays under 1 knot for 3 minutes, the server SHALL record an arrival for that port with its time.

### R7 — ETA
- **Pattern:** Ubiquitous
- The server SHALL compute for every ferry and passenger vessel heading to a known port (by declared destination or by course within 20° of the port) an ETA from distance along the approach route and recent average speed.

### R8 — Approach congestion alert
- **Pattern:** Unwanted
- IF more vessels than a port's configured approach capacity are inside its approach channel for 10 minutes, THEN the server SHALL raise an approach-congestion alert for that port.

### R9 — Anchorage occupancy alert
- **Pattern:** Unwanted
- IF the number of vessels at anchor in an anchorage exceeds 80 % of its configured capacity, THEN the server SHALL raise an anchorage-occupancy alert.

### R10 — Close-quarters alert
- **Pattern:** Unwanted
- IF two moving vessels inside a port zone have a CPA under 0.1 nautical miles with a TCPA between 0 and 6 minutes, THEN the server SHALL raise a close-quarters alert naming both vessels.

### R11 — Beacon silent alert
- **Pattern:** Unwanted
- IF a registered AtoN has not reported for three times its expected reporting interval, THEN the server SHALL raise a beacon-silent alert.

### R12 — Beacon off-position alert
- **Pattern:** Unwanted
- IF an AtoN reports its off-position flag or a position more than its configured tolerance from its charted position, THEN the server SHALL raise a beacon-off-position alert.

### R13 — Arrivals feed road demand
- **Pattern:** Event
- WHEN a ferry or cruise ship has an ETA under 90 minutes, the server SHALL add a surge to the FEAT-005 calendar on the port's road origins, sized by the vessel's expected vehicles or passengers and shaped over the 60 minutes after docking.

### R14 — Arrivals feed the planner
- **Pattern:** Event
- WHEN such a surge is created or its ETA moves by more than 10 minutes, the server SHALL request a new forecast so the FEAT-006 planner evaluates plans before the ship docks.

### R15 — Scheduled-calls fallback
- **Pattern:** Unwanted
- IF no AIS feed has delivered data for 10 minutes, THEN the server SHALL derive arrivals from the bundled scheduled port calls and SHALL mark maritime data as `scheduled`.

### R16 — Advisory only
- **Pattern:** Ubiquitous
- The system SHALL NOT send any message, command or AIS transmission to vessels or aids to navigation.

## Open questions

- Q1: AIS provider: aisstream.io (free WebSocket, key), AISHub (data sharing
  required) or a commercial feed? Design targets aisstream.io behind an adapter.
- Q2: Vehicles per ferry and passengers per cruise call: from vessel length and
  type tables (design) or from operator manifests (not available)?
- Q3: Which ports: Palma, Alcúdia, Port de Sóller, Andratx, Portocolom? Design
  starts with Palma and Alcúdia (ferry/cruise ports).

## Traceability with Acceptance Criteria

| Acceptance Criterion | Covered by |
|----------------------|------------|
| Live AIS vessels and connected beacons | R1, R3, R4 |
| Vessels, beacons, approaches and anchorages on both maps | R5 |
| Arrivals and ETAs for ferries and cruise ships | R6, R7 |
| Alerts: approach congestion, anchorage, close quarters, beacon silent/off position | R8–R12 |
| Feed predicted arrivals into FEAT-005 and FEAT-006 | R13, R14 |
| Advisory only; key server-side; scheduled fallback | R2, R15, R16 |
