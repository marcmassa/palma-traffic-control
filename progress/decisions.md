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
