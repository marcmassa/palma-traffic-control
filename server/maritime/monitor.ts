import type { AtoN, MaritimeAlert, MaritimeAlertKind, PortId, RecordedArrival, Vessel } from '../../shared/types.js';
import { formatMadridIso } from '../time/simClock.js';
import { angleDiffDeg, bearingDeg, centroid, distanceM, enuNm, KN_MS, pointInPolygon } from './geo.js';
import { PORTS, portForDestination, type PortDefinition } from './ports.js';
import { ARRIVAL_RETENTION_MS } from './privacy.js';

/**
 * FEAT-009 R6–R12: evaluated every 10 s over the store's vessels and AtoNs.
 * Arrivals (berth + < 1 kn for 3 min), ETAs along each port's approach route,
 * approach congestion (10-min persistence), anchorage occupancy, close quarters
 * (CPA/TCPA among moving vessels in port zones) and AtoN health.
 */

export const MONITOR_PERIOD_MS = 10_000;
export const ARRIVAL_DWELL_MS = 3 * 60_000;
export const ARRIVAL_MAX_SOG_KN = 1;
export const ETA_COURSE_TOLERANCE_DEG = 20;
export const APPROACH_PERSISTENCE_MS = 10 * 60_000;
export const ANCHORAGE_ALERT_SHARE = 0.8;
export const CPA_ALERT_NM = 0.1;
export const TCPA_ALERT_MAX_MIN = 6;
/** Vessels slower than this are not "moving" for close-quarters checks (design). */
export const CPA_MIN_SOG_KN = 2;
export const SILENT_INTERVALS = 3;

export interface CpaResult {
  cpaNm: number;
  tcpaMin: number;
}

/** Closest point of approach between two vessels on straight courses (flat-earth local ENU). */
export function cpa(a: Pick<Vessel, 'lat' | 'lng' | 'cogDeg' | 'sogKn'>, b: Pick<Vessel, 'lat' | 'lng' | 'cogDeg' | 'sogKn'>): CpaResult {
  const origin = { lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 };
  const pa = enuNm(origin, a);
  const pb = enuNm(origin, b);
  const rad = Math.PI / 180;
  const va = { x: a.sogKn * Math.sin(a.cogDeg * rad), y: a.sogKn * Math.cos(a.cogDeg * rad) };
  const vb = { x: b.sogKn * Math.sin(b.cogDeg * rad), y: b.sogKn * Math.cos(b.cogDeg * rad) };
  const r = { x: pb.x - pa.x, y: pb.y - pa.y };
  const v = { x: vb.x - va.x, y: vb.y - va.y };
  const vv = v.x * v.x + v.y * v.y;
  if (vv < 1e-9) return { cpaNm: Math.hypot(r.x, r.y), tcpaMin: 0 };
  const tH = -(r.x * v.x + r.y * v.y) / vv;
  return { cpaNm: Math.hypot(r.x + v.x * tH, r.y + v.y * tH), tcpaMin: tH * 60 };
}

/** Distance in metres from `p` to the berth along the port's approach route (R7). */
export function routeDistanceM(p: { lat: number; lng: number }, port: PortDefinition): number {
  const route = port.route;
  const remaining: number[] = new Array(route.length).fill(0);
  for (let i = route.length - 2; i >= 0; i--) remaining[i] = remaining[i + 1] + distanceM(route[i], route[i + 1]);
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < route.length; i++) best = Math.min(best, distanceM(p, route[i]) + remaining[i]);
  return best;
}

export function inBerth(v: Pick<Vessel, 'lat' | 'lng'>, port: PortDefinition): boolean {
  return pointInPolygon(v, port.berths);
}

export function inPortZone(v: Pick<Vessel, 'lat' | 'lng'>, port: PortDefinition): boolean {
  return pointInPolygon(v, port.approach) || pointInPolygon(v, port.anchorage) || pointInPolygon(v, port.berths);
}

/** True when a ferry/passenger vessel heads to the port: declared destination or course within 20° (R7). */
export function headsTo(v: Vessel, port: PortDefinition, ports: readonly PortDefinition[] = PORTS): boolean {
  const declared = portForDestination(v.destination, ports);
  if (declared) return declared === port.id;
  const target = port.route[port.route.length - 1] ?? centroid(port.berths);
  return angleDiffDeg(v.cogDeg, bearingDeg(v, target)) <= ETA_COURSE_TOLERANCE_DEG;
}

/** ETA in seconds from route distance and recent average speed; null when not computable (R7). */
export function etaSeconds(v: Vessel, port: PortDefinition, avgSogKn: number | undefined = v.sogKn): number | null {
  if (inBerth(v, port)) return null;
  const speed = avgSogKn ?? v.sogKn;
  if (!(speed >= 1)) return null;
  return routeDistanceM(v, port) / (speed * KN_MS);
}

export const isFerryOrPassenger = (v: Pick<Vessel, 'type'>) => v.type === 'ferry' || v.type === 'passenger';

export interface MonitorInput {
  vessels: Vessel[];
  atons: AtoN[];
  nowMs: number;
  averageSpeedKn?: (id: string) => number | undefined;
  /** AtoN silence is only judged while the AIS feed is delivering (since this time). */
  feedLiveSinceMs?: number;
}

export interface MonitorOutput {
  alerts: MaritimeAlert[];
  newArrivals: RecordedArrival[];
  /** Vessel id → port id → ETA in seconds. */
  etas: Map<string, Partial<Record<PortId, number>>>;
  atons: AtoN[];
}

export interface PortMonitorOptions {
  ports?: readonly PortDefinition[];
  /** Maps a wall-clock instant to the ISO time shown (default: Madrid local wall time). */
  isoAt?: (ms: number) => string;
}

export class PortMonitor {
  private readonly ports: readonly PortDefinition[];
  isoAt: (ms: number) => string;
  private readonly approachOverSince = new Map<PortId, number>();
  /** Vessel id → berth visit: port, slow-since time, recorded. */
  private readonly visits = new Map<string, { portId: PortId; slowSince?: number; recorded: boolean }>();
  private readonly active = new Map<string, MaritimeAlert>();
  private arrivals: Array<RecordedArrival & { atMs: number }> = [];

  constructor(opts: PortMonitorOptions = {}) {
    this.ports = opts.ports ?? PORTS;
    this.isoAt = opts.isoAt ?? formatMadridIso;
  }

  evaluate(input: MonitorInput): MonitorOutput {
    const { vessels, nowMs } = input;
    const raised = new Map<string, Omit<MaritimeAlert, 'raisedAtIso'>>();
    const raise = (kind: MaritimeAlertKind, subjectIds: string[], portId: PortId | undefined, message: string) => {
      const ids = [...subjectIds].sort();
      const id = `${kind}:${portId ?? '-'}:${ids.join('+')}`;
      raised.set(id, { id, kind, ...(portId ? { portId } : {}), subjectIds: ids, message });
    };

    const newArrivals: RecordedArrival[] = [];
    const etas = new Map<string, Partial<Record<PortId, number>>>();
    const seenVisits = new Set<string>();

    for (const port of this.ports) {
      // R8: approach congestion with 10-minute persistence.
      const inApproach = vessels.filter((v) => pointInPolygon(v, port.approach));
      if (inApproach.length > port.approachCapacity) {
        const since = this.approachOverSince.get(port.id) ?? nowMs;
        this.approachOverSince.set(port.id, since);
        if (nowMs - since >= APPROACH_PERSISTENCE_MS) {
          raise('approach-congestion', [port.id], port.id, `${inApproach.length} buques en el canal de acceso de ${port.name} (capacidad ${port.approachCapacity})`);
        }
      } else {
        this.approachOverSince.delete(port.id);
      }

      // R9: anchorage occupancy above 80 % of capacity.
      const anchored = vessels.filter(
        (v) => pointInPolygon(v, port.anchorage) && (v.navStatus === 'anchored' || (v.sogKn < 0.5 && v.navStatus !== 'moored'))
      );
      if (anchored.length > ANCHORAGE_ALERT_SHARE * port.anchorageCapacity) {
        raise('anchorage-occupancy', [port.id], port.id, `Fondeadero de ${port.name} al ${Math.round((anchored.length / port.anchorageCapacity) * 100)} %`);
      }

      // R10: close quarters among moving vessels in the port zone (class A or > 20 m).
      const moving = vessels.filter(
        (v) => v.sogKn > CPA_MIN_SOG_KN && (v.aisClass !== 'B' || (v.lengthM ?? 0) > 20) && inPortZone(v, port)
      );
      for (let i = 0; i < moving.length; i++) {
        for (let j = i + 1; j < moving.length; j++) {
          const r = cpa(moving[i], moving[j]);
          if (r.cpaNm < CPA_ALERT_NM && r.tcpaMin >= 0 && r.tcpaMin <= TCPA_ALERT_MAX_MIN) {
            const who = (v: Vessel) => v.name ?? `buque de ${v.type === 'pleasure' ? 'recreo' : 'tipo ' + v.type}`;
            raise(
              'close-quarters',
              [moving[i].mmsi, moving[j].mmsi],
              port.id,
              `${who(moving[i])} y ${who(moving[j])}: CPA ${r.cpaNm.toFixed(2)} nm en ${r.tcpaMin.toFixed(1)} min (${port.name})`
            );
          }
        }
      }

      for (const v of vessels) {
        if (!isFerryOrPassenger(v)) continue;
        // R6: arrival = in a berth polygon and under 1 kn for 3 minutes.
        if (inBerth(v, port)) {
          seenVisits.add(v.mmsi);
          const visit = this.visits.get(v.mmsi);
          const current = visit && visit.portId === port.id ? visit : { portId: port.id, recorded: false };
          if (v.sogKn < ARRIVAL_MAX_SOG_KN) current.slowSince ??= nowMs;
          else delete current.slowSince;
          if (!current.recorded && current.slowSince !== undefined && nowMs - current.slowSince >= ARRIVAL_DWELL_MS) {
            current.recorded = true;
            const arrival: RecordedArrival = {
              portId: port.id,
              vesselKind: v.type === 'ferry' ? 'ferry' : 'cruise',
              label: v.name ?? (v.type === 'ferry' ? 'Ferry' : 'Crucero'),
              atIso: this.isoAt(nowMs),
              source: 'ais',
            };
            this.arrivals.push({ ...arrival, atMs: nowMs });
            newArrivals.push(arrival);
          }
          this.visits.set(v.mmsi, current);
          continue;
        }
        // R7: ETA for vessels heading to this port.
        if (headsTo(v, port, this.ports)) {
          const eta = etaSeconds(v, port, input.averageSpeedKn?.(v.mmsi));
          if (eta !== null) etas.set(v.mmsi, { ...etas.get(v.mmsi), [port.id]: eta });
        }
      }
    }
    for (const id of [...this.visits.keys()]) if (!seenVisits.has(id)) this.visits.delete(id);

    // R11, R12: AtoN health.
    const atons = input.atons.map((a) => ({ ...a }));
    for (const a of atons) {
      const port = this.ports.find((p) => p.atons.some((x) => x.id === a.id));
      const offBy = distanceM({ lat: a.lat, lng: a.lng }, { lat: a.chartedLat, lng: a.chartedLng });
      let status: AtoN['status'] = 'ok';
      if (a.registered && input.feedLiveSinceMs !== undefined) {
        const lastHeard = Math.max(a.lastSeen, input.feedLiveSinceMs);
        if (nowMs - lastHeard > SILENT_INTERVALS * a.expectedIntervalSec * 1000) {
          status = 'silent';
          raise('beacon-silent', [a.id], port?.id, `Baliza ${a.name} sin informar desde hace más de ${SILENT_INTERVALS} intervalos`);
        }
      }
      if (a.lastSeen > 0 && (a.offPosition || (a.registered && offBy > a.toleranceM))) {
        status = 'off-position';
        raise('beacon-off-position', [a.id], port?.id, a.offPosition ? `Baliza ${a.name} informa fuera de posición` : `Baliza ${a.name} a ${Math.round(offBy)} m de su posición en carta`);
      }
      a.status = status;
    }

    // Keep the first raise time while the condition holds.
    for (const id of [...this.active.keys()]) if (!raised.has(id)) this.active.delete(id);
    for (const [id, a] of raised) {
      const prior = this.active.get(id);
      this.active.set(id, { ...a, raisedAtIso: prior?.raisedAtIso ?? this.isoAt(nowMs) });
    }
    this.pruneArrivals(nowMs);
    return { alerts: [...this.active.values()], newArrivals, etas, atons };
  }

  /** Records an arrival derived elsewhere (scheduled fallback, R15). */
  recordArrival(arrival: RecordedArrival, nowMs: number): void {
    this.arrivals.push({ ...arrival, atMs: nowMs });
    this.pruneArrivals(nowMs);
  }

  /** R18: recorded arrivals are kept at most 30 days. */
  pruneArrivals(nowMs: number): void {
    this.arrivals = this.arrivals.filter((a) => nowMs - a.atMs <= ARRIVAL_RETENTION_MS);
  }

  recordedArrivals(): RecordedArrival[] {
    return this.arrivals.map(({ atMs: _atMs, ...a }) => a);
  }
}
