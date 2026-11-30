# FEAT-010 legal-compliance — implementation notes

## R<n> ↔ test

| R | Test (file › name) |
|---|--------------------|
| R1 | `server/compliance/actuation.test.ts` › T14/R1 (simulation only + connector scope; strict gateway on the live engine; static scan of mutator call sites) |
| R2 | `server/compliance/actuation.test.ts` › T14/R2 (refused without valid authorisation, reason logged) |
| R3 | `client/src/citizen/citizen.a11y.test.ts` › T15/R3 + T24/R13; `client/src/compliance/operatorCompliance.test.ts` › T15/R3 (App rendered in jsdom); legal pages › T26 |
| R4 | `server/compliance/control.test.ts` › T16/R4 (every route: one chained record, actor, previous), autopilot apply/rollback, PMV auto-balance; `audit.test.ts` › R4 chain |
| R5 | `server/compliance/audit.test.ts` › T17/R5 (altered, removed, tampered JSONL) |
| R6 | `server/compliance/audit.test.ts` › T18/R6, memory-cap re-anchoring |
| R7 | `client/src/citizen/citizen.a11y.test.ts` › T19/R7 |
| R8 | `server/compliance/push.test.ts` › T20/R8 (store + HTTP) |
| R9 | `server/compliance/push.test.ts` › T20/R9 (unsubscribe, 180-day TTL, 404/410) |
| R10 | `client/src/citizen/citizen.a11y.test.ts` › T21/R10 (jsdom request + storage spy, gated loader) |
| R11 | `client/src/citizen/citizen.a11y.test.ts` › T22/R11 (×2) |
| R12 | `client/src/compliance/operatorCompliance.test.ts` › T23/R12 (data + rendered vector map); citizen map neutral colour in T15/T24 citizen test |
| R13 | `operatorCompliance.test.ts` › T24/R13; `citizen.a11y.test.ts` › T15/R3 + T24/R13; `compliance.test.ts` › legal documents mirror registers |
| R14 | `client/src/citizen/citizen.a11y.test.ts` › T25/R14 (axe 0 violations ×3, keyboard, dialog focus trap/Escape, axe live check) |
| R15 | `client/src/citizen/citizen.a11y.test.ts` › T26/R15 |
| R16 | `server/compliance/control.test.ts` › T27/R16, CONTROL_TOKEN compatibility + fail-closed production |
| R17 | `server/compliance/control.test.ts` › T27/R17 |
| R18 | `server/compliance/headers.test.ts` › T28/R18 (×3, incl. vercel.json) |
| R19 | `server/compliance/compliance.test.ts` › T29 (domains, personal fields, docs) |
| R20 | `server/compliance/compliance.test.ts` › T29/R20 control endpoints, T30/R20 (×3) |

## Decisions and deviations

- REST commands are mediated by `commandAudit` (gateway context opened around the handler, one
  record on 2xx); nested applier actions fold into it. Autopilot and scheduled plans run in
  `gateway.run(...)` in the ticker and record through the applier observer. The engine reports
  every control-setting change (`markManual`) to the gateway; outside a context it is audited as
  `control.unmediated` (strict mode throws, used in tests). Clones never report (WeakMap).
- Roles: autopilot toggle and FEAT-006 plan approve/schedule need `supervisor`; FEAT-004
  diversion apply/revert stay `operator`. Audit read-out (`GET /api/audit`, `/verify`) is supervisor.
- Open mode (no token, not production) keeps local dev/tests working; production without tokens
  fails closed. `CONTROL_TOKEN` = supervisor while `OPERATOR_TOKENS` is empty.
- PMV auto-balance: one `system` record per new target per panel, not per 5 % step.
  Incident auto-expiry inside the engine step is not audited separately (simulated-world event).
- R12: Google-fed links are drawn neutral grey without load/time on the vector and citizen
  maps; snapped geometry replaced by schematic paths (`GET /api/network/schematic`). Google
  content is purged after 30 days. Reading of the terms pending legal confirmation (Q5).
- Citizen page: service worker registered only for citizens who already granted notifications.
- `vercel.json` gained `headers` (static pages need them; outside the implementer's usual file
  list). `DESIGN.md` still says the demo has no login — left for the architect.
- Legal texts carry placeholders for controller, contact, DPO, complaint unit (Q1–Q4).

## Post-review fixes (2026-11-29, after `progress/review_feat010-011.md`)

Each defect fix (D10-1…D10-4, CSP) has a test that fails on the reviewed code and passes now; the R4 tests strengthen coverage of code that was already correct.

- **D10-1 (R5/R6), `server/compliance/audit.ts`.** In file mode the JSONL file is the trail and memory holds only a bounded tail for reads.
  - `verify()` streams the whole file from the persisted anchor (`<file>.anchor.json`, genesis if absent). Records this process wrote that are missing from the file count as removed.
  - `applyRetention` streams the file into a temp copy, pseudonymises every old operator id (inside or outside the tail), re-hashes from the first changed record and appends the `audit.retention` record. No record is dropped.
  - Retention refuses to re-hash a chain that is already broken, because that would hide the tampering. It throws, and the housekeeping logs it.
  - `load()` streams the file and anchors the tail on the record before it. `size` is the file count, and `list({afterSeq})` older than the tail reads from the file.
  - Tests: `audit.test.ts` › "D10-1/R6: file mode beyond the memory cap…" (cap 5, 12 records → retention → reload) and "D10-1/R5: file-mode retention refuses to re-hash a broken chain".
- **D10-2 (R12, conservative reading H10-1).** `/api/citizen/state` omits `currentLoadPct`/`travelTimeSec` for `googleRestricted` links, and `CitizenCorridor` makes them optional.
  - The citizen road list shows "sin dato" with a neutral dot for restricted links and sorts them last. The map stroke stays neutral.
  - Tests: `compliance.test.ts` › "D10-2/R12: /api/citizen/state omits…"; `citizen.a11y.test.ts` › "D10-2/R12: the road list shows no Google-derived…".
- **D10-3 (R16), `auth.ts`.** A malformed `OPERATOR_TOKENS` entry is logged by its 1-based index and a reason only, never by any part of its value.
  - Test: `control.test.ts` › "D10-3/R16: a malformed OPERATOR_TOKENS entry is logged by index and reason only…".
- **D10-4 (R2).** `createServer` reads `ACTUATION_AUTHORISATIONS` (a JSON file) from `env` when the authorisations are not passed in. `ActuationGateway.validateAuthorisations` logs each entry as valid or refused, with the reasons, and keeps only the valid ones (`validAuthorisations()`). No connector is started.
  - Test: `actuation.test.ts` › "D10-4/R2: ACTUATION_AUTHORISATIONS is read and every entry is validated…".
- **CSP.** The Maps JS `connect-src` gains `data: blob:` in both `registers.ts` (the Express CSP) and `vercel.json`. The equality test is still green.
  - Test: `headers.test.ts` › "R18: the operator connect-src allows data: and blob:…".
- **R4 coverage.** One test iterates over every `CONTROL_ENDPOINTS` entry and fails if any is not exercised: 24 state-changing endpoints with exactly one record each, and the 2 audit read-outs with none. It uses a Google Routes stub, injected suggestions, and a small planner network for FEAT-006 approve/schedule/cancel.
  - `createServer` accepts `schedulerClock`, so a second test drives the real ticker with a fake clock. A scheduled plan starts inside the ticker's `gateway.run` and gives exactly one `plan.apply` (actor `system`). In strict mode, `unmediated` is 0.
  - Tests: `control.test.ts` › "R4: every registered control endpoint…" and "R4: the simulation ticker runs scheduled plans inside gateway.run…".
- **H10-2 (R5), human decision 2026-11-29: tail deletion.** `AuditLog.exportToLog(log)` runs every 5 minutes (`auditExport`, now on with `VERCEL` or `AUDIT_LOG_PATH`). In memory mode it logs the new records as `[audit] …`. In both modes it then logs `[audit-head] {"seq","hash","atIso"}` when the head changed. File mode also keeps that head in `<file>.head.json`.
  - `verify()` checks the chain and the last exported head. `verifyAgainstHead(head)` checks a head taken from the log. A trail that ends before `head.seq` is reported at the first missing seq. A different hash at `head.seq` is reported at that seq, unless a later `audit.retention` record re-hashed the chain. Retention also refreshes the local head.
  - Limit: the side file is next to the trail. Against someone who can rewrite both, the log line is the anchor, and `verifyAgainstHead` with that head detects the truncation. The head is hash-only (no HMAC), as decided.
  - Tests: `audit.test.ts` › "H10-2/R5: removing the last records of the file is reported after a reload…", "H10-2/R5: a tail truncated and re-written with a recomputed chain…", "H10-2: memory mode exports new records and the head…".
- **H10-3 (R4/R5), human decision 2026-11-29: separate denial buffer.** Denied attempts (`denied`, still limited to 30/min in `index.ts`) go to `audit.denials`. That is a second `AuditLog` with its own SHA-256 chain from the genesis, its own memory cap (`maxDenials`, default 5000) and, in file mode, its own file `<file>.denied.jsonl`.
  - Why this design: dropping denials from the middle of the main chain would break it, so they leave the main chain. The main chain then holds only control actions (R4). Both chains verify (R5), and retention covers both (R6).
  - `/api/audit` adds `denials` (the last 1000). `/api/audit/verify` adds `denials: {ok, size, headSeq}`. The periodic export also logs `[audit:denied] …` and `[audit:denied-head] …`.
  - Tests: `audit.test.ts` › "H10-3: denied attempts use their own capped chain…"; `control.test.ts` › "H10-3: a flood of denied attempts is capped in its own chain and never evicts control records from /api/audit". T27/R16 now reads the denials from `audit.denials`.
- **Citizen KPIs (R12), human decision 2026-11-29 (b): simulation only.** Live factors only reach the network KPIs through the dynamics (slower links → later queues and waits), so recomputing the live state with the factors at 1 gives the same numbers. `server/compliance/simulationKpis.ts` keeps a twin engine instead: a quiet clone of the live engine with every live factor cleared, made by `createServer`. It gets every command that changes the dynamics (`MIRRORED_METHODS`: steps, signals, panels, mode, scenario, incidents, plans, surges, metering, weather) and never any live link data (`applyLiveFactors`, `applyGoogleDelayFactors`, `applyGoogleLiveData`, ...).
  - The commands are wrapped on the live instance only and find the twin in a WeakMap by `this`, so forecast/plan clones never drive it. `asPlanner` runs both engines in planner mode. Ids of surges, plans and incidents are mapped live → twin. A twin error is logged once and never fails the operator command.
  - `/api/citizen/state` takes `kpis` from the twin (cached until the next mirrored command) and adds `kpiSource: 'simulation'`. `/api/state`, the operator page and the live engine still use the fused values. The citizen footer adds `CITIZEN_KPI_DISCLOSURE`, and the status line no longer says "Con tráfico real de Google" when `kpiSource` is `simulation`.
  - Cost: the ticker steps two engines.
  - Tests: `simulationKpis.test.ts` › "R12 (2026-11-29 b): with a Google live factor, /api/citizen/state KPIs equal a twin engine without it and differ from /api/state", "… no Google-derived number reaches the citizen payload", "R12: the twin mirrors dynamics commands…", "R12: every public engine method is classified…" (fails when a new public engine method is not in either list). `citizen.a11y.test.ts` › "R12 (decision 2026-11-29 b): the network figures are labelled model estimates…".
  - Still open (not covered by the decision): per-link values of links that are not Google-fed are influenced indirectly by Google-slowed neighbours. (Advisories: closed by decision 2026-11-29 c, below.)
- **Citizen advisories (R12/R13), human decision 2026-11-29 (c): from the twin.** `trackSimulationOnlyKpis` also returns `advisories()` (cached per mirrored-command version): the twin's `diversion` and `bottleneck` advisories, plus `incident` advisories (new `AdvisoryKind`, with `source`) for twin incidents created by a replayed `confirmIncidentSuggestion` whose source is attributed and not Google (`isCitizenIncidentSource`). Their text carries the provider attribution and no figures; `/api/citizen/state` adds the source to `attributions`. The twin drops Google content at creation (`purgeExpiredGoogleContent(-1)`) and `live-jam` is filtered out anyway.
  - `/api/citizen`, `/api/citizen/state` and the push announcer (`onBroadcast` and its initial seen set) read `advisories()`. `isNotifiable` is now `diversion | incident`. `createServer` accepts `pushFetch` (tests). `/api/state` and the engine are unchanged (operator still gets `live-jam`). The citizen card labels `incident` as "Incidencia confirmada".
  - Tests: `citizenAdvisories.test.ts` › "R12 (2026-11-29 c): with a Google jam the operator gets a live-jam advisory, the citizen payload none, and its advisories equal a twin without Google", "R12/R13 (2026-11-29 c): a confirmed TomTom incident is a citizen advisory with attribution; unconfirmed, operator or Google incidents are not", "R12 (2026-11-29 c): push wake-ups fire only on citizen (twin) advisories, not on a Google live jam". The old live-jam test is renamed as operator-side.
