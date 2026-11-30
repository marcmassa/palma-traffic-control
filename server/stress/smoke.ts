/**
 * The CI smoke subset of the stress matrix (FEAT-007 Q1, T9): 6 runs. FEAT-011
 * R10: 45 simulated minutes of stress each, so the 30-minute growth windows of
 * R1 and R2 (31 per-minute samples) complete before the recovery tail.
 *
 * FEAT-011 amendment 2026-11-29 (b): demand the network copes with (1× and
 * 1.2×), so every detector, growth included, gates CI. 2 demand factors × 3
 * control modes, cycling the 4 modes so each one runs at least once. No incident
 * set: a closure at 1×/1.2× strands the demand of the origins behind it, and R1
 * correctly fails that entry backlog (11–18 veh/min, `progress/impl_stress-detectors-v2.md`);
 * incident sets stay in the full matrix and in the crafted R1 scenario.
 */
import { GRIDLOCK_RECOVERY_SEC } from './detectors.js';
import { SMOKE_DEMAND_FACTORS, STRESS_MODES, type StressRun, type StressVerdict } from './runner.js';

export const SMOKE_DURATION_SEC = 45 * 60;

export function smokeRuns(): StressRun[] {
  const runs: StressRun[] = [];
  let i = 0;
  for (const demand of SMOKE_DEMAND_FACTORS) {
    for (let k = 0; k < 3; k++) runs.push({ demand, incidents: 'none', mode: STRESS_MODES[i++ % STRESS_MODES.length] });
  }
  return runs;
}

/**
 * The CI gate of one smoke verdict: every detector failure (growth included, no
 * diagnostics-only path), a run error, or a run not evaluated to its end. Empty = pass.
 */
export function smokeGateProblems(v: StressVerdict, durationSec = SMOKE_DURATION_SEC): string[] {
  const problems = (v.failures ?? []).map((f) => `${f.kind}${f.id ? ` ${f.id}` : ''} at ${f.at} s: ${f.detail}`);
  if (v.failure?.kind === 'error') problems.push(`error: ${v.failure.detail}`);
  if (v.simulatedSec !== durationSec + GRIDLOCK_RECOVERY_SEC) problems.push(`evaluated to ${v.simulatedSec} s, not to the end`);
  if (problems.length === 0 && !v.ok) problems.push(`verdict FAIL: ${v.failure?.kind} ${v.failure?.detail}`);
  return problems;
}
