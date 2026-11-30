import type { DayType } from '../../shared/types.js';

/**
 * Synthetic 24-hour demand curves (R3, open question Q2): 96 quarter-hour
 * multipliers of each origin's base demand, per origin group and day type.
 * Built from hourly anchors (value at hh:00) by linear interpolation; values
 * are relative to the FEAT-001 base inflows (1 = base).
 */
export type OriginGroup = 'urban' | 'port' | 'airport' | 'commuter-gateway' | 'leisure-gateway';

export const DAY_TYPES: readonly DayType[] = ['weekday', 'saturday', 'sunday-holiday'];
export const QUARTERS_PER_DAY = 96;

/** Node id → profile group. Nodes not listed are `urban`. */
const NODE_GROUPS: Record<string, OriginGroup> = {
  'pm-porto-pi': 'port',
  'pm-gomila': 'port',
  'pm-auditorium': 'port',
  'pm-jaume3': 'port',
  'pm-reina': 'port',
  'pm-porta-camp': 'port',
  'isl-aeroport': 'airport',
  'pm-coll-rabassa': 'airport',
  'isl-marratxi': 'commuter-gateway',
  'isl-inca': 'commuter-gateway',
  'isl-algaida': 'commuter-gateway',
  'isl-manacor': 'commuter-gateway',
  'isl-llucmajor': 'commuter-gateway',
  'isl-andratx': 'leisure-gateway',
  'isl-soller': 'leisure-gateway',
  'isl-valldemossa': 'leisure-gateway',
  'isl-alcudia': 'leisure-gateway',
};

export function originGroupOf(nodeId: string): OriginGroup {
  return NODE_GROUPS[nodeId] ?? 'urban';
}

/** 24 hourly anchors (00:00 … 23:00) per group and day type. */
const HOURLY: Record<OriginGroup, Record<DayType, number[]>> = {
  // Typical double-peak weekday, flatter weekend.
  urban: {
    weekday: [0.3, 0.22, 0.18, 0.18, 0.22, 0.4, 0.75, 1.15, 1.38, 1.22, 1.02, 1.0, 1.05, 1.12, 1.08, 0.98, 1.05, 1.2, 1.32, 1.22, 0.98, 0.76, 0.56, 0.4],
    saturday: [0.42, 0.32, 0.25, 0.2, 0.2, 0.25, 0.36, 0.55, 0.78, 0.98, 1.1, 1.15, 1.12, 1.05, 0.95, 0.9, 0.95, 1.02, 1.05, 1.0, 0.92, 0.82, 0.7, 0.55],
    'sunday-holiday': [0.48, 0.38, 0.3, 0.22, 0.2, 0.22, 0.28, 0.4, 0.55, 0.72, 0.88, 0.95, 0.98, 0.95, 0.85, 0.8, 0.85, 0.92, 0.95, 0.9, 0.8, 0.68, 0.55, 0.42],
  },
  // Cruise disembarkation mornings, waterfront evenings.
  port: {
    weekday: [0.32, 0.24, 0.2, 0.18, 0.2, 0.32, 0.62, 1.0, 1.15, 1.18, 1.25, 1.3, 1.28, 1.2, 1.12, 1.05, 1.1, 1.18, 1.25, 1.2, 1.05, 0.85, 0.64, 0.45],
    saturday: [0.5, 0.38, 0.28, 0.22, 0.2, 0.24, 0.36, 0.58, 0.85, 1.1, 1.25, 1.32, 1.3, 1.22, 1.1, 1.05, 1.08, 1.15, 1.2, 1.15, 1.05, 0.92, 0.78, 0.62],
    'sunday-holiday': [0.55, 0.42, 0.3, 0.22, 0.2, 0.22, 0.3, 0.45, 0.68, 0.92, 1.1, 1.2, 1.2, 1.12, 1.0, 0.95, 1.0, 1.08, 1.1, 1.02, 0.92, 0.8, 0.65, 0.5],
  },
  // Flight banks: early departures, late-morning and evening arrival waves.
  airport: {
    weekday: [0.4, 0.28, 0.22, 0.25, 0.42, 0.75, 1.05, 1.2, 1.32, 1.22, 1.18, 1.3, 1.28, 1.15, 1.1, 1.12, 1.2, 1.25, 1.28, 1.18, 1.05, 0.9, 0.72, 0.55],
    saturday: [0.45, 0.32, 0.25, 0.28, 0.45, 0.78, 1.05, 1.18, 1.28, 1.3, 1.35, 1.4, 1.35, 1.25, 1.18, 1.2, 1.25, 1.28, 1.25, 1.15, 1.05, 0.92, 0.75, 0.58],
    'sunday-holiday': [0.45, 0.32, 0.25, 0.28, 0.42, 0.7, 0.95, 1.1, 1.2, 1.22, 1.28, 1.32, 1.3, 1.2, 1.12, 1.15, 1.2, 1.22, 1.2, 1.1, 1.0, 0.88, 0.72, 0.55],
  },
  // Island commuters into Palma: strong morning peak, evening return.
  'commuter-gateway': {
    weekday: [0.22, 0.16, 0.14, 0.15, 0.22, 0.5, 0.98, 1.4, 1.48, 1.2, 0.98, 0.95, 1.0, 1.08, 1.12, 1.05, 1.1, 1.28, 1.35, 1.18, 0.9, 0.65, 0.45, 0.3],
    saturday: [0.32, 0.24, 0.18, 0.16, 0.18, 0.24, 0.36, 0.58, 0.85, 1.05, 1.15, 1.18, 1.12, 1.02, 0.92, 0.9, 0.95, 1.0, 1.02, 0.95, 0.85, 0.72, 0.56, 0.42],
    'sunday-holiday': [0.35, 0.26, 0.2, 0.16, 0.16, 0.2, 0.28, 0.42, 0.6, 0.8, 0.95, 1.0, 1.0, 0.95, 0.85, 0.82, 0.9, 0.98, 1.02, 0.95, 0.82, 0.66, 0.5, 0.38],
  },
  // Beaches and mountains: weekend mornings out, late-afternoon return.
  'leisure-gateway': {
    weekday: [0.25, 0.18, 0.15, 0.15, 0.2, 0.38, 0.7, 1.02, 1.15, 1.12, 1.1, 1.12, 1.1, 1.05, 1.02, 1.0, 1.08, 1.18, 1.2, 1.1, 0.88, 0.66, 0.48, 0.34],
    saturday: [0.38, 0.28, 0.2, 0.18, 0.2, 0.3, 0.55, 0.92, 1.3, 1.48, 1.5, 1.4, 1.25, 1.12, 1.05, 1.1, 1.25, 1.35, 1.3, 1.15, 0.95, 0.78, 0.6, 0.46],
    'sunday-holiday': [0.4, 0.3, 0.22, 0.18, 0.18, 0.26, 0.45, 0.8, 1.15, 1.38, 1.42, 1.35, 1.2, 1.08, 1.02, 1.1, 1.28, 1.4, 1.32, 1.12, 0.92, 0.72, 0.55, 0.44],
  },
};

/** Expands 24 hourly anchors to 96 quarter-hour bins (wrapping 23:00 → 00:00). */
function expandHourly(hourly: number[]): number[] {
  const bins: number[] = [];
  for (let q = 0; q < QUARTERS_PER_DAY; q++) {
    const h = Math.floor(q / 4);
    const frac = (q % 4) / 4;
    const a = hourly[h];
    const b = hourly[(h + 1) % 24];
    bins.push(Number((a + (b - a) * frac).toFixed(4)));
  }
  return bins;
}

/** 96-bin profiles per group and day type (R3). */
export const DEMAND_PROFILES: Record<OriginGroup, Record<DayType, readonly number[]>> = Object.fromEntries(
  Object.entries(HOURLY).map(([group, byDay]) => [
    group,
    Object.fromEntries(Object.entries(byDay).map(([day, hourly]) => [day, expandHourly(hourly)])),
  ])
) as unknown as Record<OriginGroup, Record<DayType, readonly number[]>>;

/**
 * Profile value at `minuteOfDay` (local), interpolated linearly between the
 * quarter-hour bins (R3). Bin q holds the value at minute 15·q.
 */
export function profileValue(bins: readonly number[], minuteOfDay: number): number {
  const m = ((minuteOfDay % 1440) + 1440) % 1440;
  const pos = m / 15;
  const q = Math.floor(pos);
  const frac = pos - q;
  const a = bins[q];
  const b = bins[(q + 1) % bins.length];
  return a + (b - a) * frac;
}

export function profileMultiplier(nodeId: string, dayType: DayType, minuteOfDay: number): number {
  return profileValue(DEMAND_PROFILES[originGroupOf(nodeId)][dayType], minuteOfDay);
}
