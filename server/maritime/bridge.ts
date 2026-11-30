import type { ExpectedArrival, PortId, Surge } from '../../shared/types.js';
import type { ActuationGateway } from '../compliance/actuation.js';
import type { Actor } from '../compliance/audit.js';
import { formatMadridIso } from '../time/simClock.js';
import { PORTS, type PortDefinition } from './ports.js';

/**
 * FEAT-009 R13, R14, R21, R22: predicted ferry and cruise arrivals become FEAT-005
 * calendar surges on the port's road origins (ETA < 90 min), a new forecast is
 * requested when a surge is created or its ETA moves by more than 10 minutes (so the
 * FEAT-006 planner evaluates plans before docking), and under 45 minutes the planner
 * prepares signal plans for the port's road exits. Every surge, forecast request and
 * signal preparation goes through the FEAT-010 actuation gateway as actor `maritime`,
 * with the port and ETA and no vessel identifiers (R22).
 */

export const MARITIME_ACTOR: Actor = { kind: 'maritime' };
export const SURGE_LEAD_MIN = 90;
export const ETA_SHIFT_MIN = 10;
export const SIGNAL_PREP_MIN = 45;
export const SURGE_SLICES = 6;
export const SLICE_MIN = 10;
/** Design: cruise passengers × 0.25 drive share. */
export const CRUISE_DRIVE_SHARE = 0.25;
const MAX_MULTIPLIER = 3;

export interface ArrivalCandidate {
  /** Internal key (AIS vessel id or scheduled occurrence); never audited or published. */
  key: string;
  portId: PortId;
  vesselKind: 'ferry' | 'cruise';
  label: string;
  /** Expected docking on the simulated clock. */
  etaSimMs: number;
  source: 'ais' | 'scheduled';
  lengthM?: number;
}

export interface SignalPrepRequest {
  portId: PortId;
  nodeIds: string[];
  dockingIso: string;
  vesselKind: 'ferry' | 'cruise';
}

export interface BridgeEngine {
  addSurge(input: unknown): Surge;
  removeSurge(id: string): boolean;
  getOrigins(): Array<{ id: string; nodeId: string; vehPerHour: number }>;
}

export interface ArrivalBridgeOptions {
  engine: BridgeEngine;
  ports?: readonly PortDefinition[];
  /** FEAT-010 gateway; omitted in unit tests (no audit). */
  gateway?: ActuationGateway;
  /** Asks the forecast scheduler for a new run (FEAT-005 R10 `markDirty`). */
  requestForecast(): void;
  /** Starts the planner's arrival evaluation for the port's road exits (R21). */
  prepareSignals?(req: SignalPrepRequest): void;
  log?: (message: string) => void;
}

/** Expected road vehicles over the hour after docking (design table; Q2: no manifests). */
export function expectedVehicles(kind: 'ferry' | 'cruise', lengthM?: number): number {
  if (kind === 'ferry') {
    const l = lengthM ?? 170;
    return l < 100 ? 80 : l < 150 ? 180 : l < 200 ? 320 : 450;
  }
  const l = lengthM ?? 280;
  const passengers = l < 200 ? 1000 : l < 250 ? 2200 : l < 300 ? 3200 : 4500;
  return Math.round(passengers * CRUISE_DRIVE_SHARE);
}

/** Share of the arrival's traffic in each 10-minute slice: triangle rising to 15 min, back to 0 at 60 min. */
export function triangularWeights(slices = SURGE_SLICES, sliceMin = SLICE_MIN, peakMin = 15): number[] {
  const total = slices * sliceMin;
  const f = (t: number) => (t <= peakMin ? t / peakMin : (total - t) / (total - peakMin));
  const steps = 600;
  const weights: number[] = [];
  for (let i = 0; i < slices; i++) {
    let s = 0;
    for (let k = 0; k < steps; k++) s += f(i * sliceMin + ((k + 0.5) / steps) * sliceMin);
    weights.push(s);
  }
  const sum = weights.reduce((a, b) => a + b, 0);
  return weights.map((w) => w / sum);
}

export interface SurgeSpec {
  idBase: string;
  port: PortDefinition;
  vesselKind: 'ferry' | 'cruise';
  dockingMs: number;
  vehicles: number;
  /** Current base demand of the port's road origins, veh/h. */
  baseVehPerHour: number;
}

/**
 * Surges of one arrival (R13): six 10-minute calendar entries on the port's road
 * origins after docking, whose extra trips follow a triangle and add up to the
 * expected vehicles (each multiplier capped at 3 by the FEAT-005 calendar).
 */
export function surgeForArrival(spec: SurgeSpec): Surge[] {
  const base = Math.max(60, spec.baseVehPerHour);
  const perSlice = base * (SLICE_MIN / 60);
  const time = formatMadridIso(spec.dockingMs).slice(11, 16);
  const what = spec.vesselKind === 'ferry' ? 'ferry' : 'crucero';
  const out: Surge[] = [];
  triangularWeights().forEach((w, i) => {
    const multiplier = Math.round(Math.min(MAX_MULTIPLIER, 1 + (spec.vehicles * w) / perSlice) * 100) / 100;
    if (multiplier <= 1.01) return;
    const startMs = spec.dockingMs + i * SLICE_MIN * 60_000;
    out.push({
      id: `${spec.idBase}-${i + 1}`,
      type: spec.vesselKind === 'cruise' ? 'cruise' : 'custom',
      label: `Atraque de ${what} en ${spec.port.name} ${time} (${i + 1}/${SURGE_SLICES})`,
      startIso: formatMadridIso(startMs),
      endIso: formatMadridIso(startMs + SLICE_MIN * 60_000),
      originIds: [...spec.port.roadOriginIds],
      multiplier,
    });
  });
  return out;
}

interface Tracked {
  seq: number;
  etaSimMs: number;
  surgeIds: string[];
  preparedEtaMs?: number;
}

export class ArrivalBridge {
  private readonly engine: BridgeEngine;
  private readonly ports: readonly PortDefinition[];
  private readonly gateway?: ActuationGateway;
  private readonly requestForecastFn: () => void;
  private readonly prepareSignalsFn?: (req: SignalPrepRequest) => void;
  private readonly log: (message: string) => void;
  private readonly tracked = new Map<string, Tracked>();
  private seq = 0;
  forecastRequests = 0;

  constructor(opts: ArrivalBridgeOptions) {
    this.engine = opts.engine;
    this.ports = opts.ports ?? PORTS;
    this.gateway = opts.gateway;
    this.requestForecastFn = opts.requestForecast;
    this.prepareSignalsFn = opts.prepareSignals;
    this.log = opts.log ?? ((m) => console.warn(m));
  }

  /** Processes the current candidates; returns the expected arrivals to publish. */
  update(candidates: readonly ArrivalCandidate[], simNowMs: number): ExpectedArrival[] {
    const expected: ExpectedArrival[] = [];
    for (const c of candidates) {
      const port = this.ports.find((p) => p.id === c.portId);
      if (!port || c.etaSimMs < simNowMs - 5 * 60_000) continue;
      const vehicles = expectedVehicles(c.vesselKind, c.lengthM);
      const minutes = (c.etaSimMs - simNowMs) / 60_000;
      let t = this.tracked.get(c.key);
      if (minutes < SURGE_LEAD_MIN && c.etaSimMs >= simNowMs - 60_000) {
        if (!t) {
          t = this.createSurges(c, port, vehicles, ++this.seq);
          if (t) {
            this.tracked.set(c.key, t);
            this.requestForecast(c, 'Nuevo atraque previsto en menos de 90 min');
          }
        } else if (Math.abs(c.etaSimMs - t.etaSimMs) > ETA_SHIFT_MIN * 60_000) {
          // R14: the ETA moved: move the surge and forecast again.
          const moved = this.createSurges(c, port, vehicles, t.seq, t.surgeIds);
          if (moved) {
            moved.preparedEtaMs = t.preparedEtaMs;
            t = moved;
            this.tracked.set(c.key, t);
            this.requestForecast(c, `ETA desplazada más de ${ETA_SHIFT_MIN} min`);
          }
        }
      }
      if (t && minutes >= 0 && minutes < SIGNAL_PREP_MIN) {
        if (t.preparedEtaMs === undefined || Math.abs(c.etaSimMs - t.preparedEtaMs) > ETA_SHIFT_MIN * 60_000) {
          t.preparedEtaMs = c.etaSimMs;
          this.prepareSignals(c, port);
        }
      }
      expected.push({
        id: `${c.portId}-${c.source}-${t?.seq ?? `p${expected.length + 1}`}`,
        portId: c.portId,
        vesselKind: c.vesselKind,
        label: c.label,
        etaIso: formatMadridIso(c.etaSimMs),
        source: c.source,
        expectedVehicles: vehicles,
        ...(t && t.surgeIds.length > 0 ? { surgeIds: [...t.surgeIds] } : {}),
      });
    }
    // Forget arrivals whose surge window has ended.
    for (const [key, t] of this.tracked) {
      if (simNowMs > t.etaSimMs + (SURGE_SLICES * SLICE_MIN + 5) * 60_000) this.tracked.delete(key);
    }
    return expected.sort((a, b) => a.etaIso.localeCompare(b.etaIso));
  }

  private baseVehPerHour(port: PortDefinition): number {
    const targets = new Set(port.roadOriginIds);
    return this.engine
      .getOrigins()
      .filter((o) => targets.has(o.id) || targets.has(o.nodeId))
      .reduce((s, o) => s + o.vehPerHour, 0);
  }

  private createSurges(
    c: ArrivalCandidate,
    port: PortDefinition,
    vehicles: number,
    seq: number,
    replaces: readonly string[] = []
  ): Tracked | undefined {
    const idBase = `mar-${port.id}-${seq}`;
    const surges = surgeForArrival({
      idBase,
      port,
      vesselKind: c.vesselKind,
      dockingMs: c.etaSimMs,
      vehicles,
      baseVehPerHour: this.baseVehPerHour(port),
    });
    const etaIso = formatMadridIso(c.etaSimMs);
    const execute = () => {
      for (const id of replaces) this.engine.removeSurge(id);
      const added: string[] = [];
      for (const s of surges) added.push(this.engine.addSurge(s).id);
      return added;
    };
    try {
      const surgeIds = this.gateway
        ? this.gateway.apply(
            {
              action: 'maritime.surge',
              params: {
                portId: port.id,
                etaIso,
                vesselKind: c.vesselKind,
                source: c.source,
                expectedVehicles: vehicles,
                originIds: port.roadOriginIds,
                surgeIds: surges.map((s) => s.id),
                ...(replaces.length > 0 ? { replaced: [...replaces] } : {}),
              },
              reason: `${replaces.length > 0 ? 'ETA actualizada: ' : ''}Llegada prevista de ${c.vesselKind === 'ferry' ? 'ferry' : 'crucero'} a ${port.name}`,
              execute,
            },
            MARITIME_ACTOR
          )
        : execute();
      return { seq, etaSimMs: c.etaSimMs, surgeIds };
    } catch (err) {
      for (const s of surges) this.engine.removeSurge(s.id);
      this.log(`[maritime] No se pudo crear el evento de llegada a ${port.name}: ${(err as Error).message}`);
      return undefined;
    }
  }

  private requestForecast(c: ArrivalCandidate, reason: string): void {
    this.forecastRequests++;
    this.gateway?.note(MARITIME_ACTOR, {
      action: 'maritime.forecast-request',
      params: { portId: c.portId, etaIso: formatMadridIso(c.etaSimMs), vesselKind: c.vesselKind, source: c.source },
      reason,
    });
    this.requestForecastFn();
  }

  private prepareSignals(c: ArrivalCandidate, port: PortDefinition): void {
    const dockingIso = formatMadridIso(c.etaSimMs);
    this.gateway?.note(MARITIME_ACTOR, {
      action: 'maritime.signal-prep',
      params: { portId: port.id, etaIso: dockingIso, vesselKind: c.vesselKind, nodeIds: port.exitNodeIds },
      reason: `Preparar semáforos de salida de ${port.name} antes del atraque (ETA < ${SIGNAL_PREP_MIN} min)`,
    });
    this.prepareSignalsFn?.({ portId: port.id, nodeIds: [...port.exitNodeIds], dockingIso, vesselKind: c.vesselKind });
  }
}
