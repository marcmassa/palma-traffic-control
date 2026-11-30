# Current Session State — 2026-11-30

## Active Task

None. FEAT-009 maritime-traffic is `done` (self-closed by its implementer; no independent
review yet). Changes are uncommitted on `feat/live-traffic-deploy-roadmap`; the lead commits.

## Progress

- [x] FEAT-009 T1–T34: see [impl_maritime-traffic.md](impl_maritime-traffic.md) (R ↔ test map, deviations)
- [x] `./check.sh --quiet` PASS; typecheck and build OK

## Pending (human)

- Commit FEAT-009; optional independent review (architect-qa)
- Vercel: set `AISSTREAM_API_KEY` (and optionally `AIS_PROVIDER=aisstream`) to enable live AIS
- FEAT-009 Q2 (vehicles/passengers per call) still open; port geometry, capacities and AtoN
  registry are sample values pending Ports de Balears data
- Merge decision for PR #1

## Blockers

- None (timing tests FEAT-005/006 fail only under heavy external CPU load)

## Next Step

Human: review and commit FEAT-009.
