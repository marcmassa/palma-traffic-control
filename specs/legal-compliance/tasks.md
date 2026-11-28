# Tasks — Legal and regulatory compliance

> Discrete steps in order. The implementer marks `[x]` upon completing each one.
> Each task references the R<n> it covers. Legal texts use placeholders for the
> data controller until Q1 is answered.

## Implementation

- [ ] **T1** — `actuation.ts`: gateway with the simulation as only target; authorisation validation for future connectors _(R1, R2)_
- [ ] **T2** — `audit.ts`: hash-chained append-only log, verify, retention with pseudonymisation _(R4, R5, R6)_
- [ ] **T3** — Route every control path (REST commands, auto-balance, autopilot apply/rollback) through gateway + audit _(R1, R4)_
- [ ] **T4** — `auth.ts`: role tokens, `requireRole`, apply to control endpoints; supervisor-only autopilot and plan approval _(R16, R17)_
- [ ] **T5** — `headers.ts`: HSTS, CSP built from the provider register, nosniff _(R18)_
- [ ] **T6** — `registers.ts` + `docs/legal/{registro-actividades,proveedores,autorizaciones}.md` _(R2, R13, R19)_
- [ ] **T7** — Push: minimised record, TTL purge, deletion on unsubscribe and 404/410 _(R8, R9)_
- [ ] **T8** — Citizen consent: banner, store with time/version, permanent settings link, gated third-party loaders _(R10, R11)_
- [ ] **T9** — Notice dialog before push permission; `privacidad`, `accesibilidad`, `avisolegal` pages (es/ca) _(R7, R15)_
- [ ] **T10** — Simulation disclosure banner on operator and citizen pages; provider attributions _(R3, R13)_
- [ ] **T11** — Vector map uses only schematic/non-Google geometry and times _(R12)_
- [ ] **T12** — Fix accessibility issues found by axe-core on the citizen page; keyboard operation _(R14)_
- [ ] **T13** — Compliance drift tests wired into `npm test` _(R20)_

## Tests

- [ ] **T14** — No code path outside the gateway mutates control state; gateway rejects a target needing authorisation without one _(R1, R2)_
- [ ] **T15** — Disclosure text present on both pages (DOM test) _(R3)_
- [ ] **T16** — Each control route and the autopilot produce one chained audit record with previous values _(R4)_
- [ ] **T17** — Tampering with a record is detected at that record _(R5)_
- [ ] **T18** — Retention pseudonymises old actors and the chain still verifies _(R6)_
- [ ] **T19** — Push permission is requested only after the notice is acknowledged _(R7)_
- [ ] **T20** — Stored subscription has only endpoint, keys, time; purge by TTL and on 404/410 _(R8, R9)_
- [ ] **T21** — Before consent: no third-party request and no non-essential storage (jsdom request spy) _(R10)_
- [ ] **T22** — Consent stored with time and version; link present on every page _(R11)_
- [ ] **T23** — Vector map renders no Google-sourced geometry/times (fixture with snapped segments) _(R12)_
- [ ] **T24** — Attribution shown for each active provider _(R13)_
- [ ] **T25** — axe-core: 0 WCAG 2.1 AA violations; keyboard-only flow reaches every control _(R14)_
- [ ] **T26** — Accessibility statement linked with required sections _(R15)_
- [ ] **T27** — Control routes: no token 401, operator vs supervisor 403 where required, state unchanged _(R16, R17)_
- [ ] **T28** — Production responses carry HSTS, CSP limited to registered domains, nosniff _(R18)_
- [ ] **T29** — Registers cover every provider domain and personal-data field in code _(R19, R20)_
- [ ] **T30** — Adding an unregistered domain / personal field / unaudited endpoint fails the drift test _(R20)_

## Closure

- [ ] **T31** — Document traceability `R<n> ↔ test` in `progress/impl_legal-compliance.md`
- [ ] **T32** — Run `./check.sh`, `npm test`, `npm run typecheck`, `npm run build`
- [ ] **T33** — Transition to `done` with `./.agents/bootstrap.sh workflow-transition`
- [ ] **T34** — Log a ≤5-line summary in `progress/history.md`
