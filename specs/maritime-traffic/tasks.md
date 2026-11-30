# Tasks — Maritime traffic layer from AIS

> Discrete steps in order. The implementer marks `[x]` upon completing each one.
> Each task references the R<n> it covers. Tests use recorded AIS fixtures, never
> a live feed. Requires FEAT-005 (calendar, forecast trigger) and FEAT-008
> (provider pattern, redaction) to be implemented first.

## Implementation

- [ ] **T1** — `aisProvider.ts`: adapter interface, aisstream.io client with bbox, reconnect/backoff, key redaction _(R1, R2)_
- [ ] **T2** — `decode.ts` + `store.ts`: normalisation, validation, per-MMSI state, 30-min expiry _(R3, R4)_
- [ ] **T3** — `ports.ts`: Palma and Alcúdia zones, capacities, AtoN registry, road origins _(R6–R12)_
- [ ] **T4** — `monitor.ts`: arrivals, ETAs, approach/anchorage alerts, CPA/TCPA, AtoN silent/off-position _(R6–R12)_
- [ ] **T5** — `bridge.ts` + `schedule.ts`: surges into FEAT-005 calendar, re-forecast on ETA shift, scheduled fallback _(R13, R14, R15)_
- [ ] **T6** — Server wiring, maritime state and alerts on the wire; no outbound vessel/AtoN messaging anywhere _(R1, R16)_
- [ ] **T7** — Client maritime layer in both maps with LOD and label collision _(R5)_

## Tests

- [ ] **T8** — Without config no AIS connection; with config the bbox subscription is sent _(R1)_
- [ ] **T9** — Key absent from responses, WS messages, events and errors _(R2)_
- [ ] **T10** — Vessel state updates and expires after 30 min _(R3)_
- [ ] **T11** — Invalid MMSI, out-of-range, not-available values and 60-kn jumps discarded _(R4)_
- [ ] **T12** — Client renders vessel, AtoN and port zone symbols per zoom level _(R5)_
- [ ] **T13** — Ferry in berth under 1 kn for 3 min → arrival recorded _(R6)_
- [ ] **T14** — ETA from distance and average speed on a fixture track (± 2 min) _(R7)_
- [ ] **T15** — Approach over capacity for 10 min → alert; 9 min → none _(R8)_
- [ ] **T16** — Anchorage at 81 % → alert _(R9)_
- [ ] **T17** — Converging pair with CPA 0.05 nm at TCPA 4 min → alert; diverging pair → none _(R10)_
- [ ] **T18** — Silent AtoN after 3 intervals → alert _(R11)_
- [ ] **T19** — Off-position flag and distance > tolerance → alert _(R12)_
- [ ] **T20** — ETA < 90 min creates a surge on the port's road origins with the expected size and shape _(R13)_
- [ ] **T21** — ETA shift > 10 min triggers a forecast request _(R14)_
- [ ] **T22** — No AIS for 10 min → scheduled calls drive surges; source `scheduled` _(R15)_
- [ ] **T23** — Static check: no code path writes to the AIS socket except the subscription message _(R16)_

## Closure

- [ ] **T24** — Document traceability `R<n> ↔ test` in `progress/impl_maritime-traffic.md`
- [ ] **T25** — Run `./check.sh`, `npm test`, `npm run typecheck`, `npm run build`
- [ ] **T26** — Transition to `done` with `./.agents/bootstrap.sh workflow-transition`
- [ ] **T27** — Log a ≤5-line summary in `progress/history.md`
