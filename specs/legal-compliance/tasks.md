# Tasks — Legal and regulatory compliance

> Discrete steps in order. The implementer marks `[x]` upon completing each one.
> Each task references the R<n> it covers. Legal texts use placeholders for the
> data controller until Q1 is answered.

## Implementation

- [x] **T1** — `actuation.ts`: gateway with the simulation as only target; authorisation validation for future connectors _(R1, R2)_
- [x] **T2** — `audit.ts`: hash-chained append-only log, verify, retention with pseudonymisation _(R4, R5, R6)_
- [x] **T3** — Route every control path (REST commands, auto-balance, autopilot apply/rollback) through gateway + audit _(R1, R4)_
- [x] **T4** — `auth.ts`: role tokens, `requireRole`, apply to control endpoints; supervisor-only autopilot and plan approval _(R16, R17)_
- [x] **T5** — `headers.ts`: HSTS, CSP built from the provider register, nosniff _(R18)_
- [x] **T6** — `registers.ts` + `docs/legal/{registro-actividades,proveedores,autorizaciones}.md` _(R2, R13, R19)_
- [x] **T7** — Push: minimised record, TTL purge, deletion on unsubscribe and 404/410 _(R8, R9)_
- [x] **T8** — Citizen consent: banner, store with time/version, permanent settings link, gated third-party loaders _(R10, R11)_
- [x] **T9** — Notice dialog before push permission; `privacidad`, `accesibilidad`, `avisolegal` pages (es/ca) _(R7, R15)_
- [x] **T10** — Simulation disclosure banner on operator and citizen pages; provider attributions _(R3, R13)_
- [x] **T11** — Vector map uses only schematic/non-Google geometry and times _(R12)_
- [x] **T12** — Fix accessibility issues found by axe-core on the citizen page; keyboard operation _(R14)_
- [x] **T13** — Compliance drift tests wired into `npm test` _(R20)_

## Tests

- [x] **T14** — No code path outside the gateway mutates control state; gateway rejects a target needing authorisation without one _(R1, R2)_
- [x] **T15** — Disclosure text present on both pages (DOM test) _(R3)_
- [x] **T16** — Each control route and the autopilot produce one chained audit record with previous values _(R4)_
- [x] **T17** — Tampering with a record is detected at that record _(R5)_
- [x] **T18** — Retention pseudonymises old actors and the chain still verifies _(R6)_
- [x] **T19** — Push permission is requested only after the notice is acknowledged _(R7)_
- [x] **T20** — Stored subscription has only endpoint, keys, time; purge by TTL and on 404/410 _(R8, R9)_
- [x] **T21** — Before consent: no third-party request and no non-essential storage (jsdom request spy) _(R10)_
- [x] **T22** — Consent stored with time and version; link present on every page _(R11)_
- [x] **T23** — Vector map renders no Google-sourced geometry/times (fixture with snapped segments) _(R12)_
- [x] **T24** — Attribution shown for each active provider _(R13)_
- [x] **T25** — axe-core: 0 WCAG 2.1 AA violations; keyboard-only flow reaches every control _(R14)_
- [x] **T26** — Accessibility statement linked with required sections _(R15)_
- [x] **T27** — Control routes: no token 401, operator vs supervisor 403 where required, state unchanged _(R16, R17)_
- [x] **T28** — Production responses carry HSTS, CSP limited to registered domains, nosniff _(R18)_
- [x] **T29** — Registers cover every provider domain and personal-data field in code _(R19, R20)_
- [x] **T30** — Adding an unregistered domain / personal field / unaudited endpoint fails the drift test _(R20)_

## Closure

- [x] **T31** — Document traceability `R<n> ↔ test` in `progress/impl_legal-compliance.md`
- [x] **T32** — Run `./check.sh`, `npm test`, `npm run typecheck`, `npm run build`
- [x] **T33** — Transition to `done` with `./.agents/bootstrap.sh workflow-transition`
- [x] **T34** — Log a ≤5-line summary in `progress/history.md`
