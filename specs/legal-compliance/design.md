# Design — Legal and regulatory compliance

> Technical decisions for FEAT-010. Cross-cutting: touches the server
> (auth, audit, headers, push), both clients (consent, notices, attribution,
> accessibility) and documentation (`docs/legal/`). Aligns with `DESIGN.md`
> principles *secrets stay on the server* and *operator in the loop*.

## Summary

Compliance is enforced in code where it can be tested, and documented where it
cannot. Four mechanisms:

1. **Actuation boundary** — all control flows through an `ActuationGateway`.
   Today its only target is the simulation; a future hardware connector must
   register with an `Authorisation` record or the gateway refuses it.
2. **Audit chain** — every control action, from an operator route, PMV
   auto-balance or the autopilot (`server/planner/**`), is written through one
   `audit.append()` producing a SHA-256 hash chain in an append-only JSONL file
   (or memory on Vercel, with a periodic export).
3. **Access control and headers** — bearer tokens per role for control
   endpoints (ENS basic), strict security headers, the public citizen API stays
   read-only.
4. **Consent-first citizen page** — no third-party load or push prompt before
   an explicit choice; privacy notice, accessibility statement and attributions
   as static pages; axe-core in tests.

A `compliance` test suite checks the registers (providers, processing, control
endpoints) against the code, so drift fails CI (R20).

## Affected Files

| File | Action | Reason |
|------|--------|--------|
| `server/compliance/actuation.ts` | create | Gateway, `Authorisation` validation, refuse unauthorised connectors (R1, R2) |
| `server/compliance/audit.ts` | create | Hash-chained append-only log, verify, retention/pseudonymisation (R4, R5, R6) |
| `server/compliance/auth.ts` | create | Role tokens (`viewer`/`operator`/`supervisor`), middleware (R16, R17) |
| `server/compliance/headers.ts` | create | HSTS, CSP from provider register, nosniff (R18) |
| `server/compliance/registers.ts` | create | Typed provider and processing registers used by CSP and tests (R13, R19, R20) |
| `server/webPush.ts` | modify | Minimised record, TTL purge, 404/410 deletion (R8, R9) |
| `server/index.ts` | modify | Apply auth to control routes; audit on every command; headers |
| `server/trafficEngine.ts` | modify | Emit audit hooks for auto-balance changes (R4) |
| `server/planner/autopilot.ts` | modify | Actor `autopilot` audit records for apply/rollback (R4) |
| `client/src/citizen/consent/*` | create | Consent banner, store, settings link, gated loaders (R10, R11) |
| `client/src/citizen/notifications.ts` | modify | Show notice before `Notification.requestPermission()` (R7) |
| `client/src/**` | modify | Simulation disclosure banner, attributions (R3, R13) |
| `client/src/components/PalmaSimulationMap.tsx` | modify | Use schematic or non-Google geometry/times only (R12) |
| `client/public/legal/{privacidad,accesibilidad,avisolegal}.html` | create | Notices in Spanish and Catalan (R7, R15) |
| `docs/legal/registro-actividades.md`, `docs/legal/proveedores.md`, `docs/legal/autorizaciones.md` | create | Art. 30 record, sub-processors, authorisation template (R2, R19) |
| `server/compliance/*.test.ts`, `client/src/citizen/*.a11y.test.ts` | create | Tests per R (axe-core + jsdom) |
| `package.json` | modify | `axe-core`, `jsdom` dev dependencies |

## Signatures and Structures

```ts
interface Authorisation { authority: 'Ajuntament de Palma' | 'Consell de Mallorca' | 'DGT' | 'Ports de Balears';
  deviceIds: string[]; resolutionRef: string; validFrom: string; validTo: string }
interface ActuationTarget { id: 'simulation' | string; requiresAuthorisation: boolean; apply(a: ControlAction): void }
class ActuationGateway { register(t: ActuationTarget, auth?: Authorisation): void /* throws for R2 */; apply(a: ControlAction, actor: Actor): void }

type Actor = { kind: 'operator'; id: string; role: Role } | { kind: 'autopilot' } | { kind: 'system' };
interface AuditRecord { seq: number; atIso: string; actor: Actor; action: string; params: unknown;
  previous: unknown; reason: string; prevHash: string; hash: string }
interface AuditLog { append(r: Omit<AuditRecord, 'seq'|'prevHash'|'hash'>): AuditRecord;
  verify(): { ok: true } | { ok: false; brokenAt: number }; applyRetention(now: Date, years: number): number }

type Role = 'viewer' | 'operator' | 'supervisor';
function requireRole(min: Role): express.RequestHandler;   // 401 no/invalid token, 403 insufficient role

interface ProviderEntry { id: string; domains: string[]; dataCategories: string[]; licence: string;
  attribution: string; transfersOutsideEEA: boolean; personalData: boolean }
```

Environment: `OPERATOR_TOKENS` (`role:sha256(token)` list), `AUDIT_LOG_PATH`,
`AUDIT_RETENTION_YEARS`, `PUSH_RETENTION_DAYS`, `ACTUATION_AUTHORISATIONS`
(path to a JSON of `Authorisation`).

## Algorithm / Flow

```
control request → headers → requireRole(operator|supervisor) → validate (FEAT-007)
  → previous = snapshot(affected settings) → gateway.apply(action, actor)
  → audit.append({actor, action, params, previous, reason}) → broadcast

audit.append: rec.prevHash = last.hash; rec.hash = sha256(canonicalJSON(rec without hash))
verify: recompute sequentially; first mismatch → brokenAt
retention: records older than N years → actor.id replaced by 'redacted', hash chain re-anchored
           with a signed "retention" record (keeps verifiability)

citizen page boot: read consent → if none: banner (essential only) → no Google/3rd-party loader,
  no push prompt; "Activar avisos" → notice dialog (R7) → requestPermission → subscribe
```

R12 implementation: the vector map draws schematic paths and simulation times;
snapped geometry and Google live spans render only inside `GoogleMapsView`.
FEAT-008 fused values that include Google observations are labelled and kept
out of the vector map unless other sources alone support them.

## Error Handling

| Condition | Response |
|-----------|----------|
| Missing/invalid token on a control route | 401, no state change, audit `denied` record |
| Role too low (e.g. operator enables autopilot) | 403, audit `denied` record |
| Unauthorised hardware connector configured | Startup log error; connector not registered (R2) |
| Audit file not writable | Control endpoints answer 503 (fail closed); simulation keeps ticking |
| Push service 404/410 | Subscription deleted (R9) |

## Discarded Alternative

**Rely on an external compliance platform (consent management SaaS, managed
audit service).** Faster to set up, but adds new processors and international
transfers — the very risks this feature reduces — plus recurring cost and
another script on the citizen page before consent. In-repo mechanisms are small,
testable and keep data in the system's own hosting.

## Risks and Edge Cases

- Legal interpretation (Q1–Q5) can change requirements; the spec isolates them
  in registers and static pages so text changes do not need code changes.
- Vercel's stateless functions cannot keep an append-only file; audit records
  go to memory plus periodic export until an EU storage is chosen (Q3).
- Tokens in env are a minimal ENS-basic control; medium category would need an
  IdP with MFA (Q4).
- R12 reduces what the offline vector map shows when Google is the only live
  source; FEAT-008's other providers fill the gap where keyed.
