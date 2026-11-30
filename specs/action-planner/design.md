# Design — Proactive action plans evaluated before they are applied

> Technical decisions for FEAT-006. Composes FEAT-002…005; adds no new model.

## Summary

The planner listens to new forecasts. For each predicted bottleneck it builds
candidate plans from four generators, then evaluates the baseline and every
candidate on clones sharing one snapshot and seed, stepping 30 simulated
minutes each. Results are ranked by score improvement. Plans are applied through
an `ActionApplier` that records the previous value of every setting it touches,
so expiry and rollback restore exactly what was there (unless an operator
changed it meanwhile). The autopilot is a small policy on top of the same
applier.

## Affected Files

| File | Action | Reason |
|------|--------|--------|
| `server/planner/generators.ts` | create | Signal plan, green wave, diversion (FEAT-004), metering candidates (R1) |
| `server/planner/evaluator.ts` | create | Clone runs, score, metrics, ranking (R3, R4, R5, R13, R14) |
| `server/planner/applier.ts` | create | Apply/schedule/expire/revert with previous-value records (R7, R8, R9) |
| `server/planner/autopilot.ts` | create | Opt-in policy, rollback check, rate limits (R10, R11, R12) |
| `server/network/flow.ts` | modify | Origin release-rate cap for metering (R2) |
| `server/trafficEngine.ts` | modify | Plans in state; manual-change timestamps per setting |
| `server/index.ts` | modify | `/api/plans/*` endpoints, autopilot toggle guarded by `AUTOPILOT_ALLOWED` |
| `shared/types.ts` | modify | `Action`, `CandidatePlan`, `PlanEvaluation`, `ScheduledPlan` |
| `client/src/components/PlanComparison.tsx` | create | Comparison table, approve/schedule/cancel, autopilot switch (R6) |
| `server/planner/*.test.ts` | create | Tests per R |

## Signatures and Structures

```ts
type Action =
  | { kind: 'signal-plan'; nodeId: string; greens: Record<string, number>; mode?: ControlMode }
  | { kind: 'green-wave'; corridorId: GreenWaveCorridorId }
  | { kind: 'diversion'; planId: string }                     // FEAT-004 DiversionPlan
  | { kind: 'metering'; originId: string; maxVehPerMin: number };

interface CandidatePlan { id: string; bottleneckNodeId: string; label: string; actions: Action[];
                          startIso: string; durationMin: number }
interface RunMetrics { delayVehH: number; originQueueVehH: number; score: number;
                       avgWaitSec: number; peakQueue: number; throughputVehH: number }
interface PlanEvaluation { planId: string; metrics: RunMetrics; improvementPct: number;
                           recommended: boolean; rank: number }

function generateCandidates(engine: PalmaTrafficEngine, f: Forecast): CandidatePlan[];   // ≤ 8
function evaluate(engine: PalmaTrafficEngine, plans: CandidatePlan[], horizonMin = 30)
  : { baseline: RunMetrics; results: PlanEvaluation[]; wallMs: number };
```

REST: `GET /api/plans/candidates`, `POST /api/plans/:id/approve`,
`POST /api/plans/:id/schedule {startIso}`, `DELETE /api/plans/scheduled/:id`,
`POST /api/autopilot {enabled}` (403 unless `AUTOPILOT_ALLOWED=1`).

## Algorithm / Flow

```
on forecast:
  cands = generators(bottlenecks)  // per bottleneck: retime node toward max-pressure,
                                    // nearest green-wave corridor, planForLink(worst inbound link),
                                    // meter the origin feeding it most (−20 %, −40 %)
  snap = engine.clone(); seed fixed
  baseline = run(snap.clone(), [], 30 min)
  for p in cands: r = run(snap.clone(), p.actions, 30 min)
  delay = Σ_t Σ_links max(0, vehiclesOnLink × (1 − freeFlow/actualTravel)) × dt + queued vehicles × dt
  score = delayVehH + 0.5 × originQueueVehH
  improvement = (baseline.score − score) / baseline.score; recommended = improvement ≥ 5 %

applier.apply(plan): for each action, save previous value + timestamp; set; one event
expiry/revert: restore saved value if setting.lastManualChange < plan.appliedAt
autopilot (if enabled): top recommended plan per bottleneck, max 1 / 15 min,
  skip settings manually changed < 15 min ago; at +10 min compare measured vs predicted
  score of that window; revert if worse by > 15 %
```

## Error Handling

| Condition | Response |
|-----------|----------|
| Unknown plan / already applied / expired | 404 / 409 |
| Schedule time in the past | 400 |
| Evaluation over budget | Return partial results ranked, flag `truncated: true` |
| Autopilot toggle without `AUTOPILOT_ALLOWED=1` | 403 |
| Two plans touch the same setting | The later one wins; the earlier one's restore skips that setting |

## Discarded Alternative

**Global optimisation (genetic algorithm or Bayesian search over all signal
greens and panel percentages).** Could find better combinations, but needs
hundreds of 30-minute runs per decision (far over the 3 s budget) and produces
plans operators cannot explain. Small, typed candidate sets from known
interventions are explainable, fast, and good enough to beat do-nothing.

## Risks and Edge Cases

- Model–reality gap: a plan good in simulation can fail on the street; R11
  rollback and R12 limits bound the damage.
- Interacting plans for nearby bottlenecks: evaluated separately; the second
  evaluation runs on a clone that already includes the first approved plan.
- Metering pushes queues outside the city (origin queue weight 0.5, Q2); the
  UI shows origin queues explicitly so the trade-off is visible.
