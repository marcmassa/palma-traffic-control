import type { CitizenArrival, MaritimeState, PortId, Vessel } from '../../shared/types.js';
import type { ActuationGateway } from '../compliance/actuation.js';
import { formatMadridIso } from '../time/simClock.js';
import type { AisFeedStatus, AisProvider } from './aisProvider.js';
import { type ArrivalCandidate, ArrivalBridge, type BridgeEngine, type SignalPrepRequest } from './bridge.js';
import { decodeAisStream } from './decode.js';
import { isFerryOrPassenger, MONITOR_PERIOD_MS, PortMonitor } from './monitor.js';
import { PORTS, type PortDefinition, toPortZone } from './ports.js';
import { DailyPseudonyms } from './privacy.js';
import { callsAround } from './schedule.js';
import { MaritimeStore } from './store.js';

/**
 * FEAT-009 server wiring (T6): AIS provider → decode/validate → store; every 10 s the
 * monitor (arrivals, ETAs, alerts), the arrival bridge (surges, forecast, signal
 * preparation) and the scheduled-calls fallback (R15); the result is published in the
 * engine state (`maritime`). Advisory only (R16): nothing is ever sent to a vessel.
 */

/** No AIS data for this long → bundled scheduled calls drive the arrivals (R15). */
export const FALLBACK_AFTER_MS = 10 * 60_000;
const MAX_PUBLISHED_ARRIVALS = 50;

export interface MaritimeEngine extends BridgeEngine {
  getSimMs(): number;
  setMaritime(state: MaritimeState | undefined): void;
}

export interface MaritimeServiceOptions {
  engine: MaritimeEngine;
  provider?: AisProvider;
  gateway?: ActuationGateway;
  requestForecast?: () => void;
  prepareSignals?: (req: SignalPrepRequest) => void;
  ports?: readonly PortDefinition[];
  pseudonyms?: DailyPseudonyms;
  /** Wall clock (default Date.now). */
  now?: () => number;
  log?: (message: string) => void;
}

export class MaritimeService {
  readonly store: MaritimeStore;
  readonly monitor: PortMonitor;
  readonly bridge: ArrivalBridge;
  private readonly engine: MaritimeEngine;
  private readonly provider?: AisProvider;
  private readonly ports: readonly PortDefinition[];
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private startedAtMs?: number;
  private feedLiveSinceMs?: number;
  private feed: AisFeedStatus | undefined;
  private timer?: NodeJS.Timeout;
  private state: MaritimeState;
  /** Scheduled occurrences already recorded as arrivals (R15). */
  private readonly scheduledRecorded = new Set<string>();

  constructor(opts: MaritimeServiceOptions) {
    this.engine = opts.engine;
    this.provider = opts.provider;
    this.ports = opts.ports ?? PORTS;
    this.now = opts.now ?? (() => Date.now());
    this.log = opts.log ?? ((m) => console.warn(m));
    this.store = new MaritimeStore({ pseudonyms: opts.pseudonyms ?? new DailyPseudonyms(), ports: this.ports });
    this.monitor = new PortMonitor({ ports: this.ports });
    this.bridge = new ArrivalBridge({
      engine: opts.engine,
      ports: this.ports,
      gateway: opts.gateway,
      requestForecast: opts.requestForecast ?? (() => undefined),
      prepareSignals: opts.prepareSignals,
      log: this.log,
    });
    this.state = this.emptyState();
  }

  get hasProvider(): boolean {
    return this.provider !== undefined;
  }

  /** Connects the provider (if any) and evaluates every 10 s. */
  start(periodMs = MONITOR_PERIOD_MS): void {
    this.startedAtMs = this.now();
    this.provider?.start({
      onMessage: (raw) => this.ingest(raw),
      onStatus: (s) => {
        this.feed = s;
      },
    });
    this.evaluate();
    this.timer = setInterval(() => this.evaluate(), periodMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.provider?.stop();
  }

  /** One provider message (R4: invalid reports are discarded and counted). */
  ingest(raw: unknown, nowMs = this.now()): void {
    const decoded = decodeAisStream(raw, nowMs);
    if (!decoded.ok) {
      if (decoded.reason !== 'ignored' && decoded.reason !== 'provider-error') this.store.discarded++;
      return;
    }
    const before = this.store.lastDataMs;
    for (const r of decoded.reports) this.store.apply(r, nowMs);
    if (this.store.lastDataMs !== undefined && (before === undefined || this.store.lastDataMs - before > FALLBACK_AFTER_MS)) {
      this.feedLiveSinceMs = nowMs;
    }
  }

  /** `ais` while the feed delivers (or within 10 min of starting it), else `scheduled` (R15). */
  source(nowMs = this.now()): 'ais' | 'scheduled' {
    if (!this.provider) return 'scheduled';
    const ref = Math.max(this.store.lastDataMs ?? Number.NEGATIVE_INFINITY, this.startedAtMs ?? Number.NEGATIVE_INFINITY);
    return nowMs - ref < FALLBACK_AFTER_MS ? 'ais' : 'scheduled';
  }

  /** Monitor + bridge + publication; runs every 10 s. */
  evaluate(nowMs = this.now()): MaritimeState {
    const simNowMs = this.engine.getSimMs();
    // Wall instants are shown on the simulated clock: same offset from "now".
    const isoAt = (ms: number) => formatMadridIso(simNowMs + (ms - nowMs));
    this.monitor.isoAt = isoAt;
    this.store.expire(nowMs);
    const source = this.source(nowMs);
    const live = source === 'ais' && this.store.lastDataMs !== undefined && nowMs - this.store.lastDataMs < FALLBACK_AFTER_MS;
    const vessels = this.store.vessels();
    const out = this.monitor.evaluate({
      vessels,
      atons: this.store.atons(),
      nowMs,
      averageSpeedKn: (id) => this.store.averageSpeedKn(id),
      ...(live ? { feedLiveSinceMs: this.feedLiveSinceMs ?? nowMs } : {}),
    });
    for (const v of vessels) {
      const etas = out.etas.get(v.mmsi);
      if (!etas) continue;
      v.etaByPort = {};
      for (const [portId, sec] of Object.entries(etas) as Array<[PortId, number]>) {
        v.etaByPort[portId] = formatMadridIso(simNowMs + sec * 1000);
      }
    }

    const candidates: ArrivalCandidate[] =
      source === 'ais' ? this.aisCandidates(vessels, out.etas, simNowMs) : this.scheduledCandidates(simNowMs, nowMs);
    const expected = this.bridge.update(candidates, simNowMs);
    const feed = this.provider ? (this.feed ?? this.provider.status()) : undefined;
    this.state = {
      source,
      feedStatus: feed ? feed.status : 'disabled',
      ...(feed?.lastError ? { feedError: feed.lastError } : {}),
      ...(this.store.lastDataMs !== undefined ? { lastDataIso: isoAt(this.store.lastDataMs) } : {}),
      ports: this.ports.map(toPortZone),
      vessels: vessels.map(roundVessel),
      atons: out.atons,
      alerts: out.alerts,
      expected,
      arrivals: this.monitor.recordedArrivals().slice(-MAX_PUBLISHED_ARRIVALS),
      discarded: this.store.discarded,
    };
    this.engine.setMaritime(this.state);
    return this.state;
  }

  private aisCandidates(
    vessels: Vessel[],
    etas: Map<string, Partial<Record<PortId, number>>>,
    simNowMs: number
  ): ArrivalCandidate[] {
    const out: ArrivalCandidate[] = [];
    for (const v of vessels) {
      if (!isFerryOrPassenger(v)) continue;
      const byPort = etas.get(v.mmsi);
      if (!byPort) continue;
      // The nearest port it heads to.
      const [portId, sec] = (Object.entries(byPort) as Array<[PortId, number]>).sort((a, b) => a[1] - b[1])[0] ?? [];
      if (!portId || sec === undefined) continue;
      out.push({
        key: `ais:${v.mmsi}`,
        portId,
        vesselKind: v.type === 'ferry' ? 'ferry' : 'cruise',
        label: v.name ?? (v.type === 'ferry' ? 'Ferry' : 'Crucero'),
        etaSimMs: simNowMs + sec * 1000,
        source: 'ais',
        ...(v.lengthM !== undefined ? { lengthM: v.lengthM } : {}),
      });
    }
    return out;
  }

  /** R15: bundled calls on the simulated clock; a call whose time has passed is recorded as an arrival. */
  private scheduledCandidates(simNowMs: number, nowMs: number): ArrivalCandidate[] {
    const occurrences = callsAround(simNowMs, 3 * 3_600_000, 10 * 60_000);
    for (const o of occurrences) {
      if (o.etaMs <= simNowMs && !this.scheduledRecorded.has(o.key)) {
        this.scheduledRecorded.add(o.key);
        this.monitor.recordArrival(
          { portId: o.call.portId, vesselKind: o.call.vesselKind, label: o.call.label, atIso: formatMadridIso(o.etaMs), source: 'scheduled' },
          nowMs
        );
      }
    }
    if (this.scheduledRecorded.size > 500) this.scheduledRecorded.clear();
    return occurrences
      .filter((o) => o.etaMs > simNowMs)
      .map((o) => ({
        key: `sched:${o.key}`,
        portId: o.call.portId,
        vesselKind: o.call.vesselKind,
        label: o.call.label,
        etaSimMs: o.etaMs,
        source: 'scheduled' as const,
        lengthM: o.call.lengthM,
      }));
  }

  getState(): MaritimeState {
    return structuredClone(this.state);
  }

  /** R20: expected ferry/cruise arrivals at Palma and Alcúdia with road impact; no positions or ids. */
  citizenArrivals(): CitizenArrival[] {
    const out: CitizenArrival[] = [];
    for (const a of this.state.expected) {
      const port = this.ports.find((p) => p.id === a.portId);
      if (!port || (a.portId !== 'palma' && a.portId !== 'alcudia')) continue;
      out.push({
        portId: a.portId,
        portName: port.name,
        vesselKind: a.vesselKind,
        etaIso: a.etaIso,
        roads: [...port.roadNames],
        impact: a.expectedVehicles < 150 ? 'low' : a.expectedVehicles < 400 ? 'moderate' : 'high',
        expectedVehicles: a.expectedVehicles,
      });
    }
    return out.slice(0, 10);
  }

  private emptyState(): MaritimeState {
    return {
      source: this.provider ? 'ais' : 'scheduled',
      feedStatus: this.provider ? 'degraded' : 'disabled',
      ports: this.ports.map(toPortZone),
      vessels: [],
      atons: [],
      alerts: [],
      expected: [],
      arrivals: [],
      discarded: 0,
    };
  }
}

/** Wire precision: ~1 m positions, 0.1 kn / 0.1° (keeps the state small). */
function roundVessel(v: Vessel): Vessel {
  const r = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;
  return { ...v, lat: r(v.lat, 5), lng: r(v.lng, 5), sogKn: r(v.sogKn, 1), cogDeg: r(v.cogDeg, 1) };
}
