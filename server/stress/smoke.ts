/**
 * The CI smoke subset of the stress matrix (FEAT-007 Q1, T9): 6 runs. FEAT-011
 * R10: 45 simulated minutes of stress each, so the 30-minute growth windows of
 * R1 and R2 (31 per-minute samples) complete before the recovery tail.
 */
import { STRESS_MODES, type StressRun } from './runner.js';

export const SMOKE_DURATION_SEC = 45 * 60;

/** Covers every demand factor, incident set and control mode at least once. */
export function smokeRuns(): StressRun[] {
  const mode = (i: number) => STRESS_MODES[i % STRESS_MODES.length];
  return [
    { demand: 1.5, incidents: 'none', mode: mode(0) },
    { demand: 2, incidents: 'two-closures', mode: mode(1) },
    { demand: 3, incidents: 'gateway-closed', mode: mode(2) },
    { demand: 3, incidents: 'two-closures', mode: mode(3) },
    { demand: 2, incidents: 'gateway-closed', mode: mode(4) },
    { demand: 1.5, incidents: 'two-closures', mode: mode(5) },
  ];
}
