# Current Session State — 2026-11-28

## Active Task

Roadmap implementation by sub-agents in waves (shared working tree, file
ownership per agent). All reviews (`/done`) deferred by the human to the end of
the app: features stay `in_progress` until the final review.

## Progress

- [x] Specs FEAT-001…FEAT-009 written; FEAT-001…008 approved by MarcMassa
      (session 2026-11-28, "All 8, in waves"); `maxConcurrent` raised to 8
- [x] FEAT-009 maritime-traffic spec → `spec_ready` (NOT approved yet)
- [x] App renamed to Proxffic (UI, README, package, health, DESIGN.md)
- [x] Deployed to Vercel production: https://proxffic.vercel.app (`api/index.ts`
      re-exports `server/index.ts` default). Server keys `GOOGLE_MAPS_API_KEY`,
      `TOMTOM_API_KEY` set as production env vars; no browser key.
- [ ] Wave 1 running: FEAT-001 (MVP gaps), FEAT-002 (flow model), FEAT-008 phase 1
      (providers + fusion, no engine/index wiring)
- [ ] Wave 2 after FEAT-002: FEAT-003, FEAT-004, FEAT-005, FEAT-007; FEAT-008 phase 2
- [ ] Wave 3: FEAT-006

## Pending

- Security review handoff in [handoff.md](handoff.md) (write authorization,
  Routes quota/credential isolation, command validation) — part of the final review.
- Vercel: simulation state lives in one function instance (resets on idle, not
  shared between instances); control endpoints are public.
- Final review of FEAT-001…008 (architect-qa `/done`) at the end of the app.

## Blockers

- None

## Next Step

When FEAT-002 finishes: transition FEAT-003/004/005/007 to `in_progress` and
launch wave 2 with FEAT-002's public API in the briefs.
