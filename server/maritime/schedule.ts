import type { PortId } from '../../shared/types.js';
import { localTime } from '../time/simClock.js';

/**
 * FEAT-009 R15: bundled sample port calls. When no AIS feed has delivered data for
 * 10 minutes (or none is configured) these drive the arrival bridge, on the
 * simulated clock. Times follow typical published timetables of the Palma and
 * Alcúdia lines and a typical cruise season pattern; they are sample data, not
 * an operator's manifest (Q2).
 */

export interface ScheduledCall {
  id: string;
  portId: PortId;
  vesselKind: 'ferry' | 'cruise';
  label: string;
  /** Local docking time `HH:MM` (Europe/Madrid, simulated clock). */
  time: string;
  /** Weekdays it runs (0 = Sunday); omitted = every day. */
  weekdays?: number[];
  lengthM: number;
}

export const SCHEDULED_CALLS: readonly ScheduledCall[] = [
  { id: 'pmi-bcn-am', portId: 'palma', vesselKind: 'ferry', label: 'Ferry Barcelona–Palma', time: '06:30', lengthM: 186 },
  { id: 'pmi-vlc-am', portId: 'palma', vesselKind: 'ferry', label: 'Ferry València–Palma', time: '07:00', lengthM: 172 },
  { id: 'pmi-ibz-pm', portId: 'palma', vesselKind: 'ferry', label: 'Ferry Eivissa–Palma', time: '13:30', lengthM: 160 },
  { id: 'pmi-bcn-pm', portId: 'palma', vesselKind: 'ferry', label: 'Ferry Barcelona–Palma (tarde)', time: '20:00', lengthM: 186 },
  { id: 'pmi-cruise-a', portId: 'palma', vesselKind: 'cruise', label: 'Escala de crucero', time: '08:00', weekdays: [2, 4, 6], lengthM: 300 },
  { id: 'pmi-cruise-b', portId: 'palma', vesselKind: 'cruise', label: 'Escala de crucero', time: '09:00', weekdays: [1, 5], lengthM: 260 },
  { id: 'alc-ciu-am', portId: 'alcudia', vesselKind: 'ferry', label: 'Ferry Ciutadella–Alcúdia', time: '10:30', lengthM: 120 },
  { id: 'alc-ciu-pm', portId: 'alcudia', vesselKind: 'ferry', label: 'Ferry Ciutadella–Alcúdia (tarde)', time: '20:30', lengthM: 120 },
];

export interface CallOccurrence {
  /** Stable per call and day, e.g. `pmi-bcn-am@2026-06-17`. */
  key: string;
  call: ScheduledCall;
  etaMs: number;
}

const DAY_MS = 86_400_000;

/** Occurrences with docking in [nowMs − behindMs, nowMs + aheadMs], on the simulated clock. */
export function callsAround(
  nowMs: number,
  aheadMs: number,
  behindMs = 0,
  calls: readonly ScheduledCall[] = SCHEDULED_CALLS
): CallOccurrence[] {
  const out: CallOccurrence[] = [];
  const now = localTime(nowMs);
  for (const dayOffset of [-1, 0, 1]) {
    const dayStartMs = nowMs - now.minuteOfDay * 60_000 + dayOffset * DAY_MS;
    const local = localTime(dayStartMs + 12 * 3_600_000);
    for (const call of calls) {
      if (call.weekdays && !call.weekdays.includes(local.weekday)) continue;
      const [h, m] = call.time.split(':').map(Number);
      const etaMs = dayStartMs + (h * 60 + m) * 60_000;
      if (etaMs < nowMs - behindMs || etaMs > nowMs + aheadMs) continue;
      out.push({ key: `${call.id}@${local.date}`, call, etaMs });
    }
  }
  return out.sort((a, b) => a.etaMs - b.etaMs);
}
