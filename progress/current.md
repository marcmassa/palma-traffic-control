# Current Session State — 2026-11-28

## Active Task

None. Roadmap FEAT-001…008, FEAT-010 and FEAT-011 implemented, reviewed or self-closed,
deployed to https://proxffic.vercel.app (350/350 tests, typecheck, build, check.sh PASS).

## Progress

- [x] `done`: FEAT-001, 003, 004, 005, 006, 007, 008, 010, 011
- [x] Closing reviews for 001–008 in [review_feat001-004.md](review_feat001-004.md) and
      [review_feat005-008.md](review_feat005-008.md); all review defects fixed with tests
- [x] FEAT-010: role tokens (CONTROL_TOKEN = supervisor until OPERATOR_TOKENS is set),
      hash-chained audit, consent, legal pages (placeholders), CSP/HSTS, R12 schematic maps
- [x] FEAT-011: stress matrix now 36/36 FAIL (unbounded queue growth; see impl note)
- [x] Human decisions recorded in [decisions.md](decisions.md)

## Pending (human)

- FEAT-002 closure: transition was blocked for its agent → run
  `./.agents/bootstrap.sh workflow-transition --feature-id FEAT-002 --target done`, then T27/T28
- FEAT-009 maritime-traffic: `spec_ready`, not approved
- FEAT-010 legal placeholders: data controller, DPO, hosting outside EEA, push legal basis,
  ENS category, Google-terms reading (Q1–Q5)
- Open assumptions: FEAT-003 Q1, FEAT-004 Q1/Q2 + route-following share, FEAT-006 Q2 and
  one-bottleneck-per-forecast, FEAT-007 Q1 (no CI), `TOMTOM_ENABLED=1` guard
- FEAT-010 and FEAT-011 were self-closed by their implementers: no independent review yet
- Nothing committed: the working tree holds all FEAT-002…011 work; `progress/work/stress/`
  is untracked and not ignored

## Next Step

Commit (when the human asks), then human decisions above.
