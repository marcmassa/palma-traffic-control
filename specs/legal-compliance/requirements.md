# Requirements — Legal and regulatory compliance

> Feature FEAT-010 from `feature_list.json`. Makes Proxffic lawful to operate
> for a Spanish/Balearic public body and to publish to citizens.
>
> Scope, by source of obligation:
> - **Data protection** — GDPR (EU 2016/679) and LOPDGDD (LO 3/2018): citizen
>   Web Push subscriptions, operator identities in action logs, AIS identifiers
>   (FEAT-009).
> - **ePrivacy / LSSI** (Ley 34/2002, art. 22.2): browser storage and
>   third-party resources loaded in the citizen and operator pages.
> - **Provider terms**: Google Maps Platform Terms and Service Specific Terms,
>   TomTom, HERE, Open-Meteo (CC BY 4.0), DGT open data (NAP) licence.
> - **Accessibility** — RD 1112/2018 (public-sector websites, EN 301 549 /
>   WCAG 2.1 AA) for the citizen page.
> - **Security** — ENS (RD 311/2022), basic category, for the operator system.
> - **Traffic authority** — Ley de Tráfico (RDL 6/2015) and the competences of
>   Ajuntament de Palma (urban signals), Consell de Mallorca (Ma- roads), DGT
>   and Ports de Balears: the software advises; only the competent authority
>   actuates real equipment.
>
> This spec does not replace legal advice: open questions list what a DPO or
> legal service must confirm. Each requirement is written in strict EARS and is
> verifiable by at least one test.

## Requirements

### R1 — Advisory-only boundary
- **Pattern:** Ubiquitous
- The system SHALL NOT send any command to a real traffic signal controller, variable message panel or vessel; every control action SHALL act only on the simulation unless a hardware connector is enabled under R2.

### R2 — Authorised actuation only
- **Pattern:** Unwanted
- IF a connector to real equipment is configured without a recorded authorisation (authority, scope of devices, reference of the resolution, validity dates), THEN the server SHALL refuse to start that connector and SHALL log the reason.

### R3 — Simulation disclosure
- **Pattern:** Ubiquitous
- Every operator and citizen page SHALL state visibly that signal timings, panel messages and diversions shown are simulated recommendations unless R2 applies.

### R4 — Immutable audit trail
- **Pattern:** Event
- WHEN any control action is applied or reverted (operator command, auto-balance, autopilot plan, rollback), the server SHALL append an audit record with time, actor (operator id or `autopilot`), action, parameters, previous values and reason, chained by SHA-256 to the previous record.

### R5 — Audit integrity check
- **Pattern:** Unwanted
- IF a record of the audit trail has been altered or removed, THEN the integrity check SHALL report the first broken record.

### R6 — Audit retention
- **Pattern:** Optional
- WHERE an audit retention period is configured (default 2 years), the server SHALL keep audit records for that period and SHALL delete the operator identifiers of older records while keeping the actions.

### R7 — Privacy notice before push consent
- **Pattern:** Event
- WHEN a citizen opts in to push notifications, the citizen page SHALL show the controller identity, purpose, legal basis, retention, recipients (push service provider) and rights, with a link to the full privacy notice, before asking the browser for permission.

### R8 — Push data minimisation
- **Pattern:** Ubiquitous
- The server SHALL store for each push subscription only the endpoint, its keys and the subscription time, and SHALL NOT store IP addresses, user agents or location.

### R9 — Push retention and erasure
- **Pattern:** Event
- WHEN a citizen unsubscribes, or a subscription is older than the configured retention (default 180 days), or the push service reports it gone (404/410), the server SHALL delete it.

### R10 — No third-party loads without consent on the citizen page
- **Pattern:** Ubiquitous
- The citizen page SHALL NOT load third-party scripts, fonts or tiles, nor write non-essential browser storage, until the citizen has given consent for that category.

### R11 — Consent records
- **Pattern:** Event
- WHEN a citizen gives or withdraws consent, the page SHALL store the choice locally with its time and policy version and SHALL let the citizen change it from a permanent link on every page.

### R12 — Google content only on Google maps
- **Pattern:** Ubiquitous
- The system SHALL NOT display geometry, travel times or traffic data obtained from Google Maps Platform on a non-Google map, and SHALL NOT keep it longer than the provider terms allow (30 days for cacheable fields).

### R13 — Provider attribution
- **Pattern:** State
- WHILE data from a third-party provider is displayed, the page SHALL show that provider's required attribution and licence.

### R14 — Accessibility of the citizen page
- **Pattern:** Ubiquitous
- The citizen page SHALL pass automated WCAG 2.1 AA checks (axe-core) with zero violations and SHALL be fully operable by keyboard.

### R15 — Accessibility statement
- **Pattern:** Ubiquitous
- The citizen page SHALL link to an accessibility statement with conformance status, contact and complaint procedure as required by RD 1112/2018.

### R16 — Authenticated control
- **Pattern:** Unwanted
- IF a request to any control endpoint lacks a valid operator credential, THEN the server SHALL answer 401 and SHALL NOT change the state.

### R17 — Role separation
- **Pattern:** Ubiquitous
- The server SHALL distinguish at least the roles `viewer`, `operator` and `supervisor`, and SHALL allow enabling the autopilot or approving plans only to `supervisor`.

### R18 — Transport and headers
- **Pattern:** Ubiquitous
- Every HTTP response in production SHALL be served over HTTPS with HSTS, a Content-Security-Policy that whitelists only the providers in use, and `X-Content-Type-Options: nosniff`.

### R19 — Records of processing
- **Pattern:** Ubiquitous
- The repository SHALL contain a record of processing activities (GDPR art. 30) and a provider/sub-processor register covering every category of personal data the system handles.

### R20 — Compliance gate in CI
- **Pattern:** Unwanted
- IF a change adds a new external domain, a new personal-data field in `shared/types.ts`, or a new control endpoint without updating the provider register, the record of processing, or the audit and authorisation rules respectively, THEN `npm test` SHALL fail.

## Open questions

- Q1: Who is the data controller (Ajuntament de Palma, Consell de Mallorca, a
  contractor)? R7/R19 templates use placeholders until confirmed.
- Q2: Legal basis for push notifications: consent (assumed) or public task
  (art. 6.1.e)? Affects R7 wording.
- Q3: Hosting: Vercel processes data outside the EEA; a DPA plus SCCs, or an
  EU-only region/host, must be decided with the DPO.
- Q4: ENS category (basic assumed) must be set by the system owner; medium would
  add requirements (MFA, logging retention).
- Q5: R12 makes the current vector map unable to show Google-snapped
  corridors and Google live times; it must fall back to schematic/other-provider
  data. Confirm this reading of the Google Maps Platform terms with legal.

## Traceability with Acceptance Criteria

| Acceptance Criterion | Covered by |
|----------------------|------------|
| Advisory-only, authority-controlled actuation | R1, R2, R3 |
| Accountability of every action (manual and autopilot) | R4, R5, R6 |
| GDPR/LOPDGDD for citizens and operators | R7, R8, R9, R19 |
| ePrivacy / LSSI consent | R10, R11 |
| Provider terms and licences | R12, R13, R20 |
| Public-sector accessibility | R14, R15 |
| ENS basic security controls | R16, R17, R18, R20 |
