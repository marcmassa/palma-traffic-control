# Decisions

Append-only log of architectural decisions.

## 2026-11-28 — Human decisions after the closing review (MarcMassa)

- **Calibration (FEAT-002 Q1):** keep net local demand (no double counting), turning-ratio
  balancing at merges and `demandScale 0.8`. Morning peak: 4/15 urban bottlenecks at 30 min.
- **Autopilot default:** ON by default (`AUTOPILOT_ENABLED=0` disables). It acts only through
  engine commands (with signal clearance), rolls back underperforming plans, never overrides
  recent manual changes or operator-approved plans. DESIGN.md principle updated.
- **FEAT-010 legal-compliance:** approved for implementation. Data-controller and hosting
  questions (Q1–Q5) stay as placeholders until answered.
- **FEAT-009 maritime-traffic:** not approved for now.
- **Stress detectors:** extend beyond FEAT-007 R3/R5 (entry queues, per-node gridlock) as a new
  feature FEAT-011, instead of editing the closed FEAT-007 spec.
- **Interim control guard** (`CONTROL_TOKEN`, Google sync cooldown) stays until FEAT-010 R16/R17
  replace it.

## 2026-11-29 — Decisions after the FEAT-010/011 review (MarcMassa)

- **Audit (FEAT-010 H10-2/H10-3):** export the chain head hash with the 5-minute log export so
  tail deletion is detectable; keep denied attempts in their own capped buffer so they never
  evict real control records.
- **Stress detectors (FEAT-011 H11-1..3):** amend FEAT-011 — R2 watches only the stop-line
  queue with its own threshold (entry backlog stays with R1); CI smoke runs last 45 min; the
  matrix evaluates every detector to the end of each run. Spec text amended and re-approved.
- **FEAT-009:** not approved for now.
- **Pull request:** open one from `feat/live-traffic-deploy-roadmap` into `main` (not merged by Claude).

## 2026-11-29 (b) — Decisions (MarcMassa)

- **Stress growth rule:** "keeps growing" needs slope > 0.5 veh/min; CI smoke at 1× and 1.2× demand
  gates growth again (FEAT-011 design amended and re-approved).
- **Citizen KPIs:** computed from the simulation only, without Google live factors (FEAT-010 R12).
- **FEAT-004/006:** implement route-following share along the whole advertised route and evaluate up
  to 3 predicted bottlenecks per forecast within the 3 s budget.
- **Legal data:** keep placeholders (demo, no real data controller yet).

## 2026-11-29 (c) — Decision (MarcMassa)

- **Citizen advisories (FEAT-010 R12/R13):** `/api/citizen`, `/api/citizen/state` and push wake-ups use the simulation-only twin (diversions and bottlenecks from its state); no Google `live-jam` advisory or Google delay on the citizen page; real incidents only from non-Google providers (TomTom, DGT…) after operator confirmation, with provider attribution. The operator page keeps the fused data.

## 2026-11-30 — FEAT-009 maritime-traffic (MarcMassa)

- Amend the spec before approval with FEAT-010 compliance (R17–R22: pseudonymised pleasure-craft
  identifiers, in-memory positions, provider register, citizen page arrivals only, audit) and
  signals prepared before docking.
- Provider aisstream.io (server-side `AISSTREAM_API_KEY`; scheduled-calls fallback without key).
- Ports: Palma and Alcúdia.
