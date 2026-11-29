# Implementation — FEAT-004 dynamic-rerouting

Code: `server/routing/{router,incidents,planner,engineRouting,http}.ts` (+ `testNetworks.ts`
for tests). Engine hooks in `server/trafficEngine.ts`: `routingState` (plain data, cloned by
`clone()`), incident limiter around `stepFlow`, plan-controlled panels via
`effectivePanels()`, expiry per substep on engine tick seconds, live-data timestamps per
segment, public `getRoutes/createPlan/applyPlan/revertPlan/createIncident/removeIncident`.
REST registered from `server/index.ts` with `registerRoutingRoutes()`. Types `Route`,
`Incident`, `PanelSetting`, `DiversionPlan`, optional `incidents`/`activePlans` in state.
Client: `RoutePanel.tsx`, `RouteOverlay.tsx` (overlay lines, SVG layer, legend), both maps
take an optional `routeOverlay` prop.

## R ↔ test

| R | Test | Status |
|---|------|--------|
| R1 | router.test.ts "R1: k = 3 routes on a grid…", "R1: k limits…"; http.test.ts "R1: GET /api/routes…" | done |
| R2 | router.test.ts "R2: no two returned routes share > 80 %…", "R2: a near-duplicate detour is skipped…" | done |
| R3 | router.test.ts "R3: a live factor changes the route order; > 15 min ignored", "R3: link cost = …" | done |
| R4 | router.test.ts "R4: a closed link never appears in any route" | done |
| R5 | incidents.test.ts "R5: half capacity halves the link outflow; closure stops inflow", "R5/R6: store…"; http.test.ts | done |
| R6 | incidents.test.ts "R6: the engine removes an incident when its end time passes…" | done |
| R7 | engineRouting.test.ts "R7: creating a closure recomputes … within 1 tick", "R7: an incident on a link of an applied plan primary route…", "R7: operator-owned panels get a suggestion" | done |
| R8 | planner.test.ts "R8: a plan for a congested link names every upstream panel…", "R8: panels too far upstream…"; http.test.ts | done |
| R9, R11 | planner.test.ts "R9/R11: diverted flow on every alternative link ≤ 80 % of spare, panels counted together" | done |
| R10 | planner.test.ts "R10: saving < 10 % or < 60 s → 0 %" | done |
| R12 | engineRouting.test.ts "R12: apply then revert … one event each", "R12: stale plan"; http.test.ts (409) | done |
| R13 | planner.test.ts "R13: …route name and whole-minute saving"; engineRouting.test.ts "R13: applied plan…" | done |
| R14 | client/src/components/routeOverlay.test.ts (2 tests, overlay lines + SSR render of SVG layer and legend) | done |
| R15 | engineRouting.test.ts "R15: without plans … as in FEAT-002", "R15: clone…"; planner.test.ts "R15: default plan" | done |
| R16 | router.test.ts "R16: k = 3 on a 10× network < 50 ms (median of 20)" — 16×16 one-way grid, ~2–10 ms | done |

## Notes / deviations
- Incident capacity (R5) is applied as an entry cap: a link with factor f accepts at most
  f × capacity × dt per step (0 for a closure) through its free storage, re-tightened before
  each upstream discharge. Vehicles already on the link still leave; conservation holds.
- The design's "route-following share" (extra flow added to downstream movements of the
  advertised route) is not implemented: diversion happens only at the panel's source phase
  (first divergence point), with the advertised route's first link as the alternative.
- Planner demand of a link = max(inflow, outflow, flow before its first incident); a closed
  target needs all panel flow diverted. Closed links cost 10 × free-flow when timing a primary.
- While a plan controls a panel, auto-balance does not move it; revert restores
  `diversionPct`, `autoBalance`, `activeMessage` exactly.
- Panel messages use the design literal `«ROUTE» · AHORRA N MIN`.

## Post-review fixes

- **Defect:** citizen advisories of a plan-controlled panel still named and routed the
  panel's fixed alternative corridor.
  **Cause:** `buildAdvisories` read `panel.alternativeSegmentId/alternativeLabel` only.
  **Change:** `routing.advertisedRoute(state, panelId)` (engineRouting.ts) returns the
  applied plan, setting and advertised route of a panel; `buildAdvisories` then uses
  the route name as `alternativeRoad`, the first route link off the panel's primary
  route as `alternativeSegmentId`, the setting's `savingSec` for the saving, a waypoint
  at the middle of the route path and the route end as destination. Without a plan
  the advisory is unchanged.
  **Test:** citizenAdvisories.test.ts "FEAT-004: a plan-controlled panel advises the
  route the applied plan advertises, not its fixed alternative" (also checks the
  fixed alternative returns after revert).
