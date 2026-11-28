# Requirements — Simulated clock, demand profiles and inflow forecast

> Feature FEAT-005 from `feature_list.json`. Depends on FEAT-002 (OD demand,
> deterministic `clone()`). Optionally uses Google live delay factors (FEAT-001)
> or fused data (FEAT-008).
>
> Gives the simulation a real time of day: 24-hour demand curves per origin by
> day type, a calendar of known surges, and a forecast of the next 15/30/60
> minutes produced by running a clone of the engine ahead of the clock. Today's
> five scenarios become presets that jump the clock and the calendar.
>
> Terms: **day type** = `weekday`, `saturday`, `sunday-holiday`; **demand
> profile** = 96 quarter-hour multipliers per origin and day type; **surge** =
> a calendar event that multiplies the demand of named origins in a time window;
> **predicted bottleneck** = a node whose saturation stays ≥ 72 % for 60
> consecutive simulated seconds in a forecast run.
>
> Each requirement is written in strict EARS and is verifiable by at least one test.

## Requirements

### R1 — Simulated clock
- **Pattern:** Ubiquitous
- The engine SHALL keep a simulated date and time that advances by exactly the simulated seconds of each tick and SHALL publish it as ISO-8601 local time (Europe/Madrid) in the state.

### R2 — Day type
- **Pattern:** Ubiquitous
- The engine SHALL derive the day type from the simulated date, treating the Balearic public holidays listed in the bundled calendar as `sunday-holiday`.

### R3 — Demand profiles
- **Pattern:** Ubiquitous
- The engine SHALL multiply each origin's base demand by the profile value of its day type and current quarter-hour, interpolated linearly between quarter-hours.

### R4 — Surge calendar
- **Pattern:** State
- WHILE the simulated time is inside a surge's window, the engine SHALL multiply the demand of the surge's origins by the surge's multiplier, combining overlapping surges by product capped at 3.

### R5 — Bundled calendar types
- **Pattern:** Ubiquitous
- The bundled calendar SHALL support surge types `cruise`, `airport-wave`, `football`, `concert`, `market`, `rain` and `custom`.

### R6 — Calendar editing
- **Pattern:** Event
- WHEN an operator adds or removes a surge through `/api/calendar`, the engine SHALL apply the change from the next tick.

### R7 — Clock control
- **Pattern:** Event
- WHEN an operator sets the simulated date and time, the engine SHALL jump the clock without discarding vehicles already in the network.

### R8 — Scenarios as presets
- **Pattern:** Event
- WHEN an operator selects one of the five existing scenarios, the engine SHALL set the clock, day type and surges of that preset.

### R9 — Forecast horizons
- **Pattern:** Event
- WHEN a forecast runs, the engine SHALL simulate a clone of the current state 15, 30 and 60 simulated minutes ahead and SHALL NOT change the live engine's state.

### R10 — Forecast cadence
- **Pattern:** State
- WHILE the simulation is running, the server SHALL refresh the forecast at least every 60 real seconds and on every operator command that changes demand, signals, panels or incidents.

### R11 — Predicted bottlenecks
- **Pattern:** Ubiquitous
- Each forecast SHALL list every predicted bottleneck with its node, expected onset time, peak saturation and peak queue.

### R12 — Forecast budget
- **Pattern:** Ubiquitous
- A 60-minute forecast on the reference network SHALL complete in under 1 second of wall time.

### R13 — Live data blending
- **Pattern:** Optional
- WHERE live delay factors younger than 15 minutes exist for a link, the forecast SHALL start from them and decay linearly to the simulated value over the first 30 forecast minutes.

### R14 — Forecast accuracy tracking
- **Pattern:** Event
- WHEN a forecast horizon is reached, the engine SHALL record the absolute error between the forecast and the measured saturation of each node and SHALL publish the mean error per horizon over the last 24 simulated hours.

### R15 — Forecast display
- **Pattern:** State
- WHILE a forecast exists, the client SHALL show the predicted bottlenecks on the map and a 60-minute timeline with their onset times.

## Open questions

- Q1: Source for real cruise calls and airport waves (Autoritat Portuària de
  Balears schedule, AENA)? Design bundles a hand-made sample calendar; real
  feeds belong to FEAT-008.
- Q2: Base demand curves are synthetic (typical double-peak weekday, tourist
  weekend). Calibrate against Google typical-traffic data when available?

## Traceability with Acceptance Criteria

| Acceptance Criterion | Covered by |
|----------------------|------------|
| Real time of day | R1, R2, R7 |
| 24-hour demand curves by day type | R3, R8 |
| Calendar of known surges | R4, R5, R6 |
| Forecast 15/30/60 min ahead on an engine copy | R9, R10, R12 |
| Predicted bottlenecks with onset time | R11, R15 |
| Blend Google live delay factors | R13 |
| Trust in the forecast | R14 |
