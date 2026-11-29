# Closing review: FEAT-010 and FEAT-011 (architect-qa)

> **Fixes applied (2026-11-29, typescript-implementer):** D10-1, D10-2 (conservative reading of H10-1), D10-3 and D10-4 are fixed. So are the CSP `connect-src data: blob:` note and the weak R4 coverage: every registered control endpoint is now tested, and so is the ticker's `gateway.run` path. Each fix has a test.
> See "Post-review fixes" in `progress/impl_legal-compliance.md`. `npm test` 359/359, `npm run typecheck`, `npm run build` and `./check.sh --quiet` pass.
> **H10-2 / H10-3 (human decision 2026-11-29, typescript-implementer):** H10-2 is fixed. The 5-minute export logs the chain head `{seq, hash, atIso}` (file mode also keeps it in `<file>.head.json`), and `verify()`/`verifyAgainstHead()` report a truncated tail. H10-3 is fixed. Denied attempts go to a separate, capped and hash-chained `audit.denials` trail and never evict control records from `/api/audit`. Each has a test.
> `npm test` 364 tests: the only failure is FEAT-011 R2 "starved-approach…", in another agent's in-progress `server/stress/**` edits. `npm run typecheck` and `npm run build` pass. No status was changed; re-review pending.

Date: 2026-11-29. Reviewer role: `architect-qa`, working independently. I did not write any of this code.
Scope: legal-compliance (010) and stress-detectors-v2 (011), both self-closed as `done` at a34af7d.
I did not change any status, code, spec, `feature_list.json` or `.env`.
The only file I wrote into the repo is this one. My probes are scratch scripts outside the repo and use
`createServer({ operatorTokens / controlToken })` with test tokens. I made no call to the production deployment.

## Checks run in this session

| Check | Result |
|---|---|
| `npm test` | PASS: 350/350, 16.8 s. No timing test needed a rerun |
| `npm run typecheck` | PASS |
| `npm run build` | PASS |
| `./check.sh --quiet` | PASS: 31 checks. WARN: no CLI adapter generated in the repo root |
| `npm run stress` (full matrix, scratch out dir) | 36/36 FAIL in 3 s. The detector, element and time of every run match the table in `impl_stress-detectors-v2.md` exactly |
| `npm run stress -- --smoke` | 0/6 fail (30 min) |
| `npm run stress -- --smoke --duration 2700` | 6/6 fail (45 min), see H11-2 |

Extra evidence (scratch probes, nothing written to the repo):
- Auth probe with role tokens. With no token, each of these answered 401 and left the state unchanged:
  `POST /API/MODE`, `/api/mode/`, `/api/Mode//`, `/api/mode?x=1`, `PUT`/`PATCH /api/mode`,
  `GET /API/AUDIT`, `/api/audit/`, `/api/audit/verify/`, `HEAD /api/audit`, `HEAD /API/Audit/`.
  `/api/citizen/../mode` and `/api/citizen/%2e%2e/mode` answered 404 and changed nothing. `OPTIONS` answered 204 (CORS preflight, no state change).
  An operator token got 403 on `POST /api/Autopilot/`, `/api/plans/x/APPROVE/` and `/api/plans/x/schedule`, and on `GET /api/audit`.
  A viewer token got 403 on `POST /api/mode` and `DELETE /api/plans/scheduled/x`. A supervisor got 200.
  Legacy `CONTROL_TOKEN` alone works as supervisor (including `GET /api/audit`). It is ignored once `OPERATOR_TOKENS` is set.
  Production with no token configured gives 401 on every control and audit route, while `GET /api/state` stays 200.
  No raw token appears in any audit record, and the chain verifies.
- R4 probe (strict gateway): `POST /api/plans` → `/apply` → `/revert` writes `diversion.compute`, `diversion.apply` and `diversion.revert`.
  The apply and revert records carry previous values. `unmediated = 0` and the chain verifies.
- Audit probes: D10-1 (memory cap combined with file retention) and the tail-truncation case (H10-2).

## FEAT-010 legal-compliance: **RETURN** (two defects)

| R | Test | Verdict |
|---|---|---|
| R1 | actuation.test.ts T14/R1 ×3: strict gateway on the live engine; a static scan of mutator call sites; connector scope | OK. Also probed. The scan covers the engine's `markManual` mutators. Scenario, sim control, clock and incidents are not observed by the engine, but they can only be changed over REST, which is audited |
| R2 | actuation.test.ts T14/R2 (missing, expired, empty, no reference, unknown authority; reason logged) | OK as a unit. See D10-4 for the startup path |
| R3 | operatorCompliance.test.ts T15/R3 (App in jsdom); citizen.a11y.test.ts T15/R3 | OK |
| R4 | control.test.ts T16/R4 (12 routes + incident removal, failed commands leave no record), autopilot apply/rollback, PMV auto-balance | WEAK. 13 of 25 register endpoints are exercised. Diversion apply/revert/compute, plan approve/schedule/cancel, suggestion confirm/dismiss, calendar and Google sync are not (I probed diversion myself: OK). The autopilot test wraps the calls in `gateway.run` itself, so it never exercises the ticker's wrapping (`server/index.ts:726-728`) |
| R5 | audit.test.ts T17/R5 ×3 (altered, removed, tampered JSONL) | WEAK: removing the last records is not detected (H10-2), and D10-1 produces a false break |
| R6 | audit.test.ts T18/R6, memory-cap re-anchoring | **FAIL** in file mode beyond the memory cap: D10-1 |
| R7 | citizen.a11y.test.ts T19/R7 | OK |
| R8 | push.test.ts T20/R8 ×2 | WEAK: the HTTP test only checks 201/204 and never inspects the store. It would pass if the route stored the IP. The unit test and the code (`index.ts:407`, `webPush.ts:124-128`) are correct |
| R9 | push.test.ts T20/R9 (unsubscribe, 180 days, 404/410) | OK |
| R10 | citizen.a11y.test.ts T21/R10 (request, fetch and storage spy; gated loader) | OK. I also checked the code: the service worker is registered only after permission was granted; no other storage use; no CSS `@import`/`url()` |
| R11 | citizen.a11y.test.ts T22/R11 ×2 | OK |
| R12 | operatorCompliance.test.ts T23/R12 ×2; citizen map stroke in T15 | **FAIL** on the citizen page: D10-2. The operator vector map is fine (`PalmaSimulationMap.tsx:426-442,490`: neutral colour, no load/speed tooltip, no pill) |
| R13 | operatorCompliance.test.ts T24/R13; citizen T15/T24; compliance.test.ts (legal docs mirror the registers) | OK |
| R14 | citizen.a11y.test.ts T25/R14 (axe ×3, keyboard, dialog focus trap) | OK with a caveat: axe in jsdom has no layout, so `color-contrast` comes back incomplete, not checked. Contrast needs a manual or browser check before publishing |
| R15 | citizen.a11y.test.ts T26/R15 | OK |
| R16 | control.test.ts T27/R16, CONTROL_TOKEN compatibility, fail-closed production | OK. I probed the bypasses (above) myself. The guard runs before body parsing and every route; only the headers middleware and `cors()` come first. The interim guard's case hole (G-1) is fixed: the register regexes are case-insensitive, allow a trailing slash, and map HEAD to GET (`registers.ts:305-319`). Unregistered state-changing `/api` calls need `operator`. The token compare is `timingSafeEqual` over SHA-256 digests (`auth.ts:99-103`). The WebSocket is read-only (`ws/hub.ts:98`) |
| R17 | control.test.ts T27/R17 | OK |
| R18 | headers.test.ts T28/R18 ×3 (Express in production, the register-built CSP, `vercel.json` equal to `buildCsp`) | OK (see the CSP note below) |
| R19 | compliance.test.ts T29 | OK |
| R20 | compliance.test.ts T29/R20, T30/R20 ×3 | OK |

### Defects

- **D10-1 (R6, R5; medium): file-mode retention deletes audit records and breaks verification after a restart.**
  `server/compliance/audit.ts:150-154` keeps at most `maxRecords` (50 000) in memory and re-anchors there.
  `applyRetention` then rewrites the whole file from that capped array (`audit.ts:207-214`, `rewriteFile` at `226-231`).
  As a result:
  - every record older than the memory window is **deleted** from the JSONL, where R6 says the actions must be kept;
  - those old records are never pseudonymised;
  - after a restart, `load()` (`audit.ts:238-253`) anchors at genesis, so `verify()` reports `brokenAt: 1`.

  I reproduced it with `maxRecords: 5`: 10 lines became 6, the first seq in the file was 6, and verification after reload gave `{ok:false, brokenAt:1}`.
  50 000 records is reachable: denied attempts alone may add up to 30 a minute (`index.ts:270-279`), about 43 000 a day.
  Fix: in file mode, either do not cap, or pseudonymise and re-hash by streaming the file instead of rewriting it from memory.
  Also persist the anchor (or a first `audit.anchor` record) so a trimmed file still verifies. Add a test with a small `maxRecords` that restarts from the file.

- **D10-2 (R12; medium): Google-derived load and travel times are shown on the citizen page, which has no Google map.**
  `/api/citizen/state` sends `currentLoadPct` and `travelTimeSec` for links flagged `googleRestricted` (`server/index.ts:378-386`).
  The road list "Vías más cargadas" (`client/src/citizen/CitizenApp.tsx:441-449`) then shows the load colour, the level ("Retenciones"…) and "N min" for those links.
  Only the map polyline turns grey. The impl note claims "without load/time on the vector and citizen maps", but the page beside that map shows them.
  The values come from Google through `googleDelayFactor`, and they are sorted by load, so Google-fed links rank at the top.
  Fix: omit `currentLoadPct` and `travelTimeSec` for restricted links in the citizen API, or list them as "datos de Google" without a level or time.
  Add a DOM test with the existing fixture (segment `a`, `googleRestricted: true`, 70 %, 300 s → no "5 min" and no level).
  If the human reads R12 as covering only the map drawing, this becomes a decision item instead. I do not recommend that reading: the citizen page has no Google map at all.

- D10-3 (R16, low): `auth.ts:55` logs `entry.slice(0, 12)` of a malformed `OPERATOR_TOKENS` entry.
  If an administrator pastes a raw token instead of `role:sha256`, the log shows part of the secret: 12 characters with no colon, 3–5 characters after `operator:` or `viewer:`.
  Fix: log only the index and the role, never any part of the value.

- D10-4 (R2, low): `server/index.ts:219-222` calls `gateway.startConnectors([], authorisations)`. With no connectors the loop does nothing,
  so a malformed `ACTUATION_AUTHORISATIONS` entry is neither validated nor logged, although the comment says it is.
  This is harmless today because no connector exists. Fix: run `authorisationProblems` on each loaded entry and log the problems.

### Spot checks

- **Control paths (R1/R4).** Every live-engine control mutation goes through one of these:
  - a REST command inside `commandAudit` (one record on 2xx, previous values captured before the handler);
  - the ticker's `gateway.run` for scheduled plans and the autopilot, recorded by the applier observer with actor `autopilot` or `system`;
  - PMV auto-balance, recorded through `onAutoBalance`.

  Anything else is counted as `control.unmediated` (it throws in strict mode). I found no bypass:
  - the WebSocket is read-only;
  - incident suggestions are confirmed only over REST;
  - `optimize` and `auto-overflow` are single REST records;
  - the async Google sync handler is committed in `res.end`, and it changes no control setting.
- **Design deviation (not a defect):** `ActuationGateway.apply` (`actuation.ts:195-208`) is never called in production.
  The "gateway" works as an observer plus the audit trail, and the engine mutates itself. `forwardToConnectors` is reachable only through `apply`.
  So a future hardware connector would never receive anything until the call sites are moved to `gateway.apply`.
  That is safe for R1, but anyone who adds a connector must know it.
- **Redaction:** records keep the path params and the validated body (≤ 4 000 chars), never headers.
  The `x-google-maps-key` header and bearer tokens never reach the trail. The actor id is `role-<8 hex of sha256(token)>`.
  A denied record keeps `req.path` (no query string). On Vercel the export goes to `console.log` every 5 min (`index.ts:770-779`); those lines hold no secrets.
- **CSP:** `vercel.json` equals `buildCsp()` for both page kinds; a test enforces that.
  The Express CSP matches on `/ciutada` case-insensitively and the Vercel source case-sensitively; a mismatch only gives `/Ciutada` the looser operator policy.
  For Maps JS (raster map, no `mapId`), the operator policy has the hosts and keywords Google documents: `'unsafe-eval'`, `blob:` for script and worker, the googleapis/gstatic/google/ggpht/googleusercontent hosts, and `frame-src *.google.com`.
  Google's published policy also lists `data: blob:` in `connect-src`, which is missing here. I could not check this in a browser.
  The operator page should be opened once under the production CSP and the console checked.
  The citizen `connect-src 'self'` covers its same-origin WebSocket on current browsers; old Safari versions did not match `ws:` with `'self'`.
- **Process:** T33 (transition) and T34 (history) were ticked `[x]` before `workflow-transition` ran, because the tool refuses otherwise.
  This is not a code defect. FEAT-010 and FEAT-011 are committed together with the autopilot work in a34af7d, so I could not isolate the diff scope per feature.

### Needs human decision

- H10-1 (R12 / Q5): confirm the reading that Google-fed values must not appear anywhere on the citizen page (D10-2), not only on its map.
- H10-2 (R5): removing records from the end of a file chain is not detectable.
  I reproduced it: 4 records truncated to 2 still verify. The design promised a "signed" retention record, but it is only hashed.
  Anyone who can write the file can recompute the whole chain. Decide whether to anchor the head hash outside the file (periodic log or export, a separate store, an HMAC with a server secret), or to accept the limit and document it.
- H10-3: in memory mode (Vercel), anonymous denied attempts (≤ 30/min) count toward the 50 000 cap and push real records out of `/api/audit` after about 28 h.
  The 5-minute log export keeps them. Accept, or keep denied records out of the chain or cap them separately.

## FEAT-011 stress-detectors-v2: **PASS** (human decisions required on deviations)

| R | Test | Verdict |
|---|---|---|
| R1 | detectorsV2 "growth window…", "entry growth only counts above 5 min…", "closed-gateway scenario…" | OK. The unit test fails at exactly minute 36, and the restart at 1× is tested |
| R2 | "R2: starved-approach scenario…" | OK against the implementation's definition. The spec text deviation is H11-1 |
| R3 | "node gridlock unit…" (fails at exactly 1500 s), "every exit of a node closed…" (fails at exactly 2100 s, reopened twin passes) | OK (strong) |
| R4 | "district unit…" (30 % is not a recovery, baseline 0 skipped, recovery 360 s), "district cut off…" + 15-min twin, baselines on a clone | OK (strong) |
| R5 | "every urban node maps to exactly one district…" (+ unassigned and gateway cases) | OK |
| R6 | the R1–R4 scenarios + starvation + conservation (fails at exactly 601 s), each with the healthy pass | OK as worded. WEAK as a false-positive guard: every "pass" case is the same night-preset 1× run, where nothing can fail. The matrix shows that 1.5× (and, per the impl note, the 1× morning peak) fails R1/R2 |
| R7 | "JSON and Markdown reports carry…" | OK |
| R8 | impl note matrix | OK. I reproduced it identically (36/36, same detector, element and time) |

### The three deviations in the impl note

1. **R2 floor and origin backlog (needs a decision, H11-1).** The spec says the phase queue SHALL hold "more than the storage of the phase's approach links".
   The implementation adds the entry backlog of the origins at that phase to the phase queue (`runner.ts:305-309`) and keeps the storage floor.
   The reason given holds: admission is capped at storage, so the stop-line queue alone can never exceed it and R2 as written would be vacuous, like H7-1.
   The side effect is the problem. R2 now watches the same backlog as R1 with a much lower floor: 85 veh of storage instead of 5 minutes of demand.
   - In the matrix, `unbounded` (R2) fires first in 33 of 36 runs, often at gateway phases (`isl-llucmajor:0`), where R1 is the intended detector.
   - R1's floor is meant to stop normal peaks from being flagged (design, Risks), and this bypasses it.
   - The crafted R2 scenario (`scenarios.ts:124-145`) also triples the origin demand, so it is really a backlog test.

   I count this as an interpretation, not a code defect. The spec cannot be edited, so the human must choose one of:
   - (a) accept it as it is;
   - (b) make the R2 floor storage + 5 minutes of the phase's origin demand;
   - (c) define R2 on the stop line only and record that it cannot fire, as for FEAT-007.
2. **Growth windows restart at 1× (needs a decision, H11-2).** `detectors.ts:576-579`.
   The stated reason is a weak "keeps growing" test: the LS slope plus last ≥ first flags a queue that grew for 28 minutes and then shrank for 2.
   Because the window needs 31 samples (`detectors.ts:257-260`) and is cleared at the start of the 15-minute tail, **R1 and R2 can never fire in the 30-minute CI smoke subset**.
   Its 30 stress minutes give at most 30 samples, and the tail is cleared and too short.
   I confirmed it: `--smoke` gives 0/6, the same runs at 45 minutes give 6/6.
   The smoke still exercises conservation, starvation, the FEAT-007 link and gridlock checks, and R3/R4 (their 5/10-minute windows fit).
   But FEAT-007's "smoke passes every invariant" (`stress.test.ts:135`) is now vacuous for growth, including its 3× runs. FEAT-011 Q1 assumed the smoke stays at factors where the network copes, and it does not.
   Options, for the human:
   - (a) accept it, and document that CI does not watch for growth;
   - (b) lengthen the smoke stress window to 31 minutes or more, and choose demand factors that pass;
   - (c) replace the reset with a stricter "keeps growing" test (for example the last sample is the window maximum, or the slope over the last 5 samples is > 0).
3. **Crafted node gridlock sets the local-exit ratios to 0 (acceptable).** Local exits are outgoing movements of the node, so "close every outgoing link" includes them.
   This lives only in the scenario hooks, and they are restored when lifted. No engine behaviour changes.

### Other findings

- H11-3 (R8 evidence): the CLI stops each run at its first failure (`runner.ts:322`; `collectAll` is unused in `scripts/stress.ts`).
  All 36 runs stop at 1 920–2 580 s and never reach the recovery tail.
  So the impl note's "no node/district gridlock, starvation or conservation failure" is not evidence: those detectors were never given the full 2 h 15 min.
  R7's "slowest-recovering district" is never measured in the matrix (`recoveryMeasured: false` for every run).
  R8 is still met as worded. For operator information, run the matrix with `collectAll`.
- Low: R3/R4 also fail at `finish` when the run ends while locked, even if less than 15 minutes have passed since the return to 1×. This is the same choice as FEAT-007 R5, and the impl note documents it.
- Low: R2 reuses the kind `unbounded` of FEAT-007's link detector, so a report row is told apart only by the id format (`node:phase` versus a link id).

## Summary

| Feature | Verdict | Blocking items |
|---|---|---|
| FEAT-010 | RETURN | D10-1 (file retention deletes and breaks the audit trail past 50 k records), D10-2 (Google-derived load and times in the citizen road list) |
| FEAT-011 | PASS | none. H11-1 (R2 backlog and floor) and H11-2 (growth is invisible to the CI smoke) need a human decision |

The statuses stay `done` as instructed. The human decides whether to reopen FEAT-010.
