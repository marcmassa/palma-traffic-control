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
