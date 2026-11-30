import type {
  AdvisoryTrigger,
  AutopilotStatus,
  CitizenAdvisory,
  PlannerState,
  ControlMode,
  CorridorSegment,
  DynamicMessagePanel,
  GreenWaveCorridorId,
  IntersectionNode,
  KpiPoint,
  LatLng,
  SimulationState,
  TrafficEvent,
  TrafficScenarioId,
} from '../shared/types.js';
import {
  createInitialIntersections,
  createInitialPanels,
  createInitialSegments,
  GREEN_WAVE_PRESETS,
  NETWORK_FLOW_OVERRIDES,
  SCENARIO_PROFILES,
} from './palmaNetwork.js';
import { pointAlongPath } from '../shared/citizen.js';
import type { GoogleSegmentLive } from './providers/googleRoutes.js';
import type { LinkLiveFactor, MaritimeState, ProviderStatus, SuggestedIncident, WeatherState } from '../shared/types.js';
import type { ProviderIncident, WeatherReading } from './providers/types.js';
import { rainCapacityFactor } from './providers/weather.js';
import { createSuggestionStore, type SuggestionStore, syncSuggestions, takeSuggestion } from './fusion/suggestions.js';
import { panelMovementOverrides, type RouteFollow, routeFollowingOverrides, routeTrackedLinks } from './network/diversion.js';
import {
  CONSERVATION_TOLERANCE,
  countNetwork,
  type FlowMovement,
  type FlowStepResult,
  linkLoadPct,
  linkVehicles,
  phaseQueue,
  stepFlow,
} from './network/flow.js';
import { buildGraph, phaseKey, type RoadGraph } from './network/graph.js';
import { DEFAULT_SEED, SeededRng } from './network/rng.js';
import { seedNetwork, type SeedInput } from './network/seed.js';
import type { DiversionPlan, Incident, Route } from '../shared/types.js';
import type { IncidentInput } from './routing/incidents.js';
import { limitIncidentLinks } from './routing/incidents.js';
import * as routing from './routing/engineRouting.js';
import type { AreaBypassMissing } from './routing/planner.js';
import {
  advanceSignal,
  clampActuation,
  createSignalState,
  clearanceLeftSec,
  DEFAULT_ACTUATION,
  requestPhase,
  type ActuationParams,
  type NodeSignalState,
  type SignalTransition,
} from './signals/controller.js';
import { createDetectorState, observeArrivals, phaseDemand, type NodeDetectorState } from './signals/detectors.js';
import { buildCorridorSchedules, buildNodeSchedules, clockState, type CycleSchedule } from './signals/fixedTime.js';
import { controllerFor } from './signals/index.js';
import type { DayType, Forecast, ForecastAccuracy, Surge } from '../shared/types.js';
import { SCENARIO_PRESETS } from './palmaNetwork.js';
import {
  compileCalendar,
  SAMPLE_CALENDAR,
  surgeMultiplier,
  validateSurge,
  type CompiledCalendar,
} from './demand/calendar.js';
import { profileMultiplier } from './demand/profiles.js';
import { dayTypeOf, SimClock } from './time/simClock.js';

const AMBER_DURATION_SEC = 3;
/** Metrics window of the flow model: the last 60 one-second steps (R11, R14). */
const WINDOW_SLOTS = 60;
const HISTORY_LIMIT = 40;
const EVENT_LIMIT = 30;
/** A node raises a citizen advisory at this saturation and keeps it while it stays a bottleneck. */
const BOTTLENECK_ADVISORY_SATURATION_PCT = 85;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function roundPoint(pt: LatLng): LatLng {
  return { lat: Number(pt.lat.toFixed(5)), lng: Number(pt.lng.toFixed(5)) };
}

/** Road label without operator codes such as "(PM-03)". */
function citizenLabel(label: string): string {
  return label.replace(/\s*\(PM-\d+\)/g, '').trim();
}

function sum(values: readonly number[] | undefined): number {
  let total = 0;
  if (values) for (const v of values) total += v;
  return total;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export interface EngineOptions {
  /** PRNG seed of the demand wave (R15). */
  seed?: number;
  /** Network to simulate instead of the bundled Palma network (tests, FEAT-007 stress). */
  network?: SeedInput;
  /** Wall clock for event timestamps and advisories (inject a fixed one for determinism). */
  now?: () => number;
  /** Throw on a conservation drift (default outside production) instead of logging it once. */
  strictConservation?: boolean;
  /** Simulated start date-time (FEAT-005); defaults to the morning-peak preset. */
  startIso?: string;
}

/** Per-step samples of the last WINDOW_SLOTS steps (ring buffers, index `idx`). */
interface MetricsWindow {
  idx: number;
  dt: number[];
  exited: number[];
  diverted: number[];
  discharged: number[];
  queuedVehSec: number[];
  nodeDischarged: Map<string, number[]>;
  nodeQueuedVehSec: Map<string, number[]>;
  linkIn: Map<string, number[]>;
  linkOut: Map<string, number[]>;
}

function emptySlots(): number[] {
  return new Array<number>(WINDOW_SLOTS).fill(0);
}

/**
 * FEAT-010 R1/R4 hook: told about every control-setting change and every PMV
 * auto-balance move of the live engine. Kept outside the instance (a WeakMap),
 * so clones used for forecasts and plan evaluation never report.
 */
export interface ControlObserver {
  onControlChange(key: string): void;
  onAutoBalance?(change: { panelId: string; fromPct: number; toPct: number; targetPct: number }): void;
}
const controlObservers = new WeakMap<object, ControlObserver>();

export class PalmaTrafficEngine {
  private tick = 0;
  private speedMultiplier: 1 | 2 | 5 = 1;
  private paused = false;
  private mode: ControlMode = 'manual';
  private greenWaveCorridor: GreenWaveCorridorId = 'maritim-llevant';
  private scenario: TrafficScenarioId = 'morning-peak';
  private serverHasGoogleKey: boolean;
  private googleTrafficSyncedAt?: string;
  private googleLiveSegments = 0;
  private googleAutoRefreshSec = 0;
  /** Original hand-drawn corridor paths: stable vias for Google routing. */
  private readonly schematicPaths: Map<string, LatLng[]>;

  private intersections: IntersectionNode[];
  private segments: CorridorSegment[];
  private panels: DynamicMessagePanel[];
  private history: KpiPoint[] = [];
  private events: TrafficEvent[] = [];
  private lastThroughputVehPerHour = 6840;
  private lastDivertedVehPerHour = 0;
  private baselineAvgWait = 44;
  /** Who last moved each panel's diversion percentage. */
  private diversionTriggers = new Map<string, AdvisoryTrigger>();
  /** Active advisories by key (`diversion:<panel>`, `bottleneck:<node>`, `live-jam:<segment>`). */
  private activeAdvisories = new Map<string, { sinceMs: number; sinceTick: number }>();
  private readonly now: () => number;
  /** Flow model (FEAT-002): directed graph with vehicles on links and in queues. */
  private graph: RoadGraph;
  private rng: SeededRng;
  private segmentById: Map<string, CorridorSegment>;
  private totals = { entered: 0, exited: 0 };
  private window: MetricsWindow;
  private networkAvgWaitSec = 0;
  private eventSeq = 0;
  private readonly strictConservation: boolean;
  private conservationWarned = false;
  /** Signal timers (FEAT-003): plain data, copied by clone(). */
  private signalStates = new Map<string, NodeSignalState>();
  /** Virtual loop detectors fed by stop-line arrivals of the flow model (FEAT-003, T2). */
  private detectors = new Map<string, NodeDetectorState>();
  /** Green-wave corridor cycle schedules (FEAT-003, R11). */
  private greenWaveSchedules: Record<string, CycleSchedule> = {};
  /** Each node's own fixed-time cycle with its offset (manual mode, FEAT-003 T5). */
  private manualSchedules: Record<string, CycleSchedule> = {};
  /** Observer of signal transitions (tests, FEAT-007 detectors); not cloned. */
  private signalListener?: (nodeId: string, transition: SignalTransition) => void;
  /** Simulated date and time (FEAT-005, R1). */
  private clock!: SimClock;
  /** Surge calendar (R4–R6) and its parsed form for per-step lookups. */
  private calendar: Surge[] = [];
  private compiledCalendar: CompiledCalendar = [];
  /** Every id a surge may name: origin ids and node ids. */
  private surgeTargetIds = new Set<string>();
  private surgeSeq = 0;
  /** Demand multipliers of the current simulated instant, by origin id. */
  private demandCache = { atMs: Number.NaN, dayType: 'weekday' as DayType, minute: 0, byOrigin: new Map<string, number>() };
  /** Wall time of the last live delay factors (R13). */
  private liveFactorsAtMs?: number;
  private forecast?: Forecast;
  private forecastAccuracy?: ForecastAccuracy;
  /** Forecast clones record no events and no KPI history (FEAT-005 design). */
  private quiet = false;
  /** Route guidance, incidents and diversion plans (FEAT-004); plain data for clone(). */
  private routingState: routing.RoutingState = routing.createRoutingState();
  /**
   * Panel id → route its diverted vehicles follow (FEAT-006 road-vector redirections,
   * set with `updatePanel`); `[0]` is the panel's alternative link. Plain data.
   */
  private panelRoutes: Record<string, string[]> = {};
  /** Route link id → panel-diverted vehicles on it (route-following share). Plain data. */
  private routeDiverted: Record<string, number> = {};
  /** Live data fusion (FEAT-008): provider health, incident suggestions, weather. Plain data. */
  private providerStatus: ProviderStatus[] = [];
  private suggestions: SuggestionStore = createSuggestionStore();
  private weather?: WeatherState;
  /** Rain capacity factor applied to every link's discharge (R15); 1 when dry. */
  private rainFactor = 1;

  constructor(serverHasGoogleKey = false, nowOrOptions: (() => number) | EngineOptions = Date.now) {
    const options: EngineOptions =
      typeof nowOrOptions === 'function' ? { now: nowOrOptions } : nowOrOptions;
    this.now = options.now ?? Date.now;
    this.serverHasGoogleKey = serverHasGoogleKey;
    const network = options.network;
    this.intersections = network ? structuredClone(network.intersections) : createInitialIntersections();
    this.segments = network ? structuredClone(network.segments) : createInitialSegments();
    this.schematicPaths = new Map(this.segments.map((seg) => [seg.id, structuredClone(seg.path)]));
    this.panels = network ? structuredClone(network.panels ?? []) : createInitialPanels();
    this.segmentById = new Map(this.segments.map((seg) => [seg.id, seg]));
    for (const node of this.intersections) node.actuation ??= { ...DEFAULT_ACTUATION };

    this.graph = buildGraph(
      seedNetwork({
        intersections: this.intersections,
        segments: this.segments,
        panels: this.panels,
        overrides: network ? network.overrides : NETWORK_FLOW_OVERRIDES,
      })
    );
    for (const seg of this.segments) {
      const link = this.graph.links.get(seg.id);
      if (!link) continue;
      seg.lengthMeters = Math.round(link.lengthMeters);
      seg.lanes = link.lanes;
      seg.storageVeh = Math.round(link.storageVeh);
      seg.freeFlowTimeSec = Math.round(link.freeFlowSec);
    }
    this.rng = new SeededRng(options.seed ?? DEFAULT_SEED);
    const preset = SCENARIO_PRESETS[this.scenario];
    this.clock = new SimClock(options.startIso ?? preset.startIso);
    this.surgeTargetIds = new Set([...this.graph.origins.keys(), ...this.graph.nodes.keys()]);
    this.replaceCalendar([...preset.surges, ...SAMPLE_CALENDAR]);
    this.strictConservation = options.strictConservation ?? process.env.NODE_ENV !== 'production';
    // Vehicles already queued at start count as entered (R6).
    this.totals.entered = countNetwork(this.graph).inNetwork;
    this.window = {
      idx: 0,
      dt: emptySlots(),
      exited: emptySlots(),
      diverted: emptySlots(),
      discharged: emptySlots(),
      queuedVehSec: emptySlots(),
      nodeDischarged: new Map(this.intersections.map((n) => [n.id, emptySlots()])),
      nodeQueuedVehSec: new Map(this.intersections.map((n) => [n.id, emptySlots()])),
      linkIn: new Map(this.segments.map((s) => [s.id, emptySlots()])),
      linkOut: new Map(this.segments.map((s) => [s.id, emptySlots()])),
    };
    // FEAT-003 T5: manual signals start in step with their own offset cycle.
    this.manualSchedules = buildNodeSchedules(this.intersections);
    for (const node of this.intersections) {
      const at = clockState(this.manualSchedules[node.id], 0);
      node.activePhaseIndex = at.phaseIndex;
      node.signalColor = at.color;
      node.remainingSeconds = at.remainingSec;
      this.signalStateOf(node).elapsedGreenSec = at.elapsedGreenSec;
    }
    this.recomputeMetrics(6840, 0);
    this.pushHistoryPoint();
    this.addEvent(
      'info',
      `Red insular de Mallorca y accesos a Palma iniciada. ${this.panels.length} paneles PMV listos para desbordar carga.`
    );
  }

  private autopilotStatus?: AutopilotStatus;
  /** FEAT-006: action planner state published by the planner service. */
  private plannerState?: PlannerState;
  /** FEAT-006 R2: gateway metering caps, veh/min by origin id. */
  private metering: Record<string, number> = {};
  /** FEAT-006: simulated second of the last operator change, by setting key (`signal:<id>`, `panel:<id>`, `mode`, `metering:<id>`). */
  private manualChanges: Record<string, number> = {};
  /** > 0 while the planner applies or restores a plan (no manual marks, no per-command events). */
  private plannerDepth = 0;
  /** FEAT-009 maritime layer (vessels, beacons, alerts, expected arrivals). */
  private maritime?: MaritimeState;

  /** Published in the state by the autopilot after each decision cycle. */
  public setAutopilotStatus(status: AutopilotStatus): void {
    this.autopilotStatus = status;
  }

  /** FEAT-009: maritime layer published by the maritime service (publication only, no dynamics). */
  public setMaritime(state: MaritimeState | undefined): void {
    this.maritime = state;
  }

  public getState(): SimulationState {
    const kpis = this.computeKpis();
    return {
      tick: this.tick,
      simTimeLabel: this.clock.label,
      speedMultiplier: this.speedMultiplier,
      paused: this.paused,
      mode: this.mode,
      greenWaveCorridor: this.greenWaveCorridor,
      scenario: this.scenario,
      serverHasGoogleKey: this.serverHasGoogleKey,
      googleTrafficSyncedAt: this.googleTrafficSyncedAt,
      googleLiveSegments: this.googleLiveSegments,
      googleAutoRefreshSec: this.googleAutoRefreshSec,
      kpis,
      intersections: structuredClone(this.intersections),
      segments: structuredClone(this.segments),
      panels: structuredClone(this.panels),
      events: structuredClone(this.events),
      totals: this.getTotals(),
      originQueues: this.getOriginQueues(),
      simDateTime: this.clock.iso,
      dayType: this.clock.dayType,
      calendar: structuredClone(this.calendar),
      ...(this.forecast ? { forecast: structuredClone(this.forecast) } : {}),
      ...(this.forecastAccuracy ? { forecastAccuracy: structuredClone(this.forecastAccuracy) } : {}),
      advisories: this.buildAdvisories(),
      incidents: structuredClone(this.routingState.incidents.items),
      activePlans: structuredClone(routing.activePlans(this.routingState)),
      ...(this.autopilotStatus ? { autopilot: structuredClone(this.autopilotStatus) } : {}),
      ...(this.plannerState ? { planner: structuredClone(this.plannerState) } : {}),
      ...(Object.keys(this.metering).length > 0 ? { metering: { ...this.metering } } : {}),
      ...(this.providerStatus.length > 0 ? { providers: structuredClone(this.providerStatus) } : {}),
      suggestedIncidents: structuredClone(this.suggestions.items),
      ...(this.weather ? { weather: { ...this.weather } } : {}),
      ...(this.maritime ? { maritime: structuredClone(this.maritime) } : {}),
    };
  }

  public step(seconds = 1): void {
    if (this.paused || !(seconds > 0)) return;

    // PMV panels with autoBalance move diversionPct smoothly (once per call, as in FEAT-001)
    for (const panel of this.panels) {
      // A panel set by a diversion plan keeps the plan's setting (FEAT-004 R12).
      if (panel.autoBalance && !routing.controlsPanel(this.routingState, panel.id)) {
        const target = panel.recommendedDiversionPct;
        const before = panel.diversionPct;
        if (panel.diversionPct < target) {
          panel.diversionPct = Math.min(target, panel.diversionPct + 5);
        } else if (panel.diversionPct > target) {
          panel.diversionPct = Math.max(target, panel.diversionPct - 5);
        }
        if (panel.diversionPct !== before) {
          this.diversionTriggers.set(panel.id, 'auto');
          controlObservers
            .get(this)
            ?.onAutoBalance?.({ panelId: panel.id, fromPct: before, toPct: panel.diversionPct, targetPct: target });
        }
        panel.activeMessage = this.buildPanelMessage(panel);
      }
    }

    // Signals and flow advance in steps of at most one simulated second.
    let remaining = seconds;
    while (remaining > 1e-9) {
      const dt = Math.min(1, remaining);
      this.advanceSignals(dt);
      this.advanceFlow(dt);
      if (this.routingState.incidents.items.length > 0) {
        routing.expireDueIncidents(this.routingState, this.routingHost());
      }
      this.clock.advance(dt);
      remaining -= dt;
    }

    this.recomputeMetrics(this.lastThroughputVehPerHour, this.lastDivertedVehPerHour);
    if (this.tick % 2 === 0) {
      this.pushHistoryPoint();
    }
  }

  /** Deep copy whose stepping and commands never touch this engine (R16). */
  public clone(options?: { events?: boolean; history?: boolean }): PalmaTrafficEngine {
    const copy = Object.create(PalmaTrafficEngine.prototype) as PalmaTrafficEngine;
    const self = this as unknown as Record<string, unknown>;
    const data: Record<string, unknown> = {};
    for (const key of Object.keys(self)) {
      const value = self[key];
      if (typeof value !== 'function' && !(value instanceof SeededRng) && !(value instanceof SimClock)) {
        data[key] = value;
      }
    }
    // One structuredClone call keeps shared references (graph nodes = intersections).
    const cloned = structuredClone(data);
    for (const key of Object.keys(self)) {
      const value = self[key];
      if (typeof value === 'function') cloned[key] = value;
      else if (value instanceof SeededRng) cloned[key] = value.clone();
      else if (value instanceof SimClock) cloned[key] = value.clone();
    }
    Object.assign(copy, cloned);
    if (options?.events === false || options?.history === false) copy.quiet = true;
    return copy;
  }

  /** Vehicle accounting: `entered = inNetwork + exited` (R6). */
  public getTotals(): { entered: number; exited: number; inNetwork: number; originQueued: number } {
    const counts = countNetwork(this.graph);
    return {
      entered: this.totals.entered,
      exited: this.totals.exited,
      inNetwork: counts.inNetwork,
      originQueued: counts.originQueued,
    };
  }

  private getOriginQueues(): Record<string, number> {
    const queues: Record<string, number> = {};
    for (const origin of this.graph.origins.values()) {
      if (origin.queuedVeh > 1e-9) queues[origin.id] = round1(origin.queuedVeh);
    }
    return queues;
  }

  /** Signal timers of a node (created on first use). */
  private signalStateOf(node: IntersectionNode): NodeSignalState {
    let state = this.signalStates.get(node.id);
    if (!state) {
      state = createSignalState(node);
      this.signalStates.set(node.id, state);
    }
    return state;
  }

  private detectorOf(node: IntersectionNode): NodeDetectorState {
    let state = this.detectors.get(node.id);
    if (!state) {
      state = createDetectorState(this.graph, node);
      this.detectors.set(node.id, state);
    }
    return state;
  }

  /** Called on every signal transition (end of green, all-red, new green). */
  public onSignalTransition(listener?: (nodeId: string, transition: SignalTransition) => void): void {
    this.signalListener = listener;
  }

  /** Delegates signal timing to the controller of the current mode (FEAT-003, R1, R8). */
  private advanceSignals(seconds: number): void {
    const nowSec = this.tick + seconds;
    const schedules =
      this.mode === 'green-wave'
        ? { ...this.manualSchedules, ...this.greenWaveSchedules }
        : this.mode === 'manual'
          ? this.manualSchedules
          : undefined;
    const controller = controllerFor(this.mode, { schedules });
    const overrides =
      this.mode === 'adaptive' ? panelMovementOverrides(this.graph, this.panels) : undefined;
    for (const node of this.intersections) {
      if (node.flushRemainingSeconds > 0) {
        node.flushRemainingSeconds = Math.max(0, node.flushRemainingSeconds - seconds);
      }
      const state = this.signalStateOf(node);
      const demand = phaseDemand(
        this.graph,
        node,
        this.detectorOf(node),
        state.redWaitSec,
        overrides ? (key) => overrides.get(key) : undefined
      );
      const transition = advanceSignal(node, state, controller, demand, seconds, nowSec);
      if (!transition) continue;
      if (transition.kind === 'green' && this.mode === 'adaptive') {
        this.rebalanceAdaptiveNode(node);
        // An operator-requested green keeps its hold countdown.
        if (state.forcedGreenSec <= 0) node.remainingSeconds = node.phases[node.activePhaseIndex].greenSeconds;
      }
      this.signalListener?.(node.id, transition);
    }
  }

  /**
   * An operator command (priority, flush, presets) requests `index`: a different
   * green goes through AMBER 3 s → ALL_RED first (FEAT-003 R8), then `index` is
   * held for `holdSec`. Returns the seconds of clearance before that green.
   */
  private forceGreen(node: IntersectionNode, index: number, holdSec: number, reason: 'manual' | 'fixed' = 'manual'): number {
    const transition = requestPhase(node, this.signalStateOf(node), index, holdSec, reason, this.tick);
    if (transition) this.signalListener?.(node.id, transition);
    return clearanceLeftSec(node);
  }

  /** Routes diverted vehicles follow: FEAT-004 plan routes, else road-vector panel routes. */
  private routeFollows(panels: readonly DynamicMessagePanel[]): RouteFollow[] {
    const follows = routing.routeFollows(this.routingState, this.graph, panels);
    for (const panel of panels) {
      const route = this.panelRoutes[panel.id];
      if (!route || routing.controlsPanel(this.routingState, panel.id)) continue;
      if (!(Math.min(panel.diversionPct, panel.maxDiversionPct) > 0) || route[0] !== panel.alternativeSegmentId) continue;
      const primary = this.graph.links.get(panel.primarySegmentId);
      if (!primary || primary.fromId !== panel.sourceNodeId) continue;
      follows.push({ panelId: panel.id, linkIds: route });
    }
    return follows;
  }

  /**
   * Updates the panel-diverted vehicles on each followed route link after a step:
   * those that left go pro rata with the link's outflow, those that entered are added.
   * Links no longer on a followed route are dropped, so a revert leaves nothing behind.
   */
  private trackRouteDiverted(follows: readonly RouteFollow[], result: FlowStepResult): void {
    const tracked = routeTrackedLinks(follows);
    const next: Record<string, number> = {};
    for (const id of tracked) {
      const link = this.graph.links.get(id);
      if (!link) continue;
      const vehicles = linkVehicles(link);
      const out = result.linkOutflow.get(id) ?? 0;
      const vehStart = vehicles + out - (result.linkInflow.get(id) ?? 0);
      const stayed = vehStart > 0 ? Math.max(0, 1 - out / vehStart) : 0;
      const diverted = (this.routeDiverted[id] ?? 0) * stayed + (result.divertedInflow.get(id) ?? 0);
      if (diverted > 1e-9) next[id] = Math.min(vehicles, diverted);
    }
    this.routeDiverted = next;
  }

  /** One flow step: demand, travel, discharge with spillback, metrics window (R4–R10, R13). */
  private advanceFlow(dt: number): void {
    const profile = SCENARIO_PROFILES[this.scenario];
    const greenWavePlan =
      this.mode === 'green-wave' ? GREEN_WAVE_PRESETS[this.greenWaveCorridor].plan : undefined;
    const panels = routing.effectivePanels(this.routingState, this.panels);
    const overrides = panelMovementOverrides(this.graph, panels);
    const follows = this.routeFollows(panels);
    // Route-following share: computed at the first discharge, from the queues after arrivals.
    let followed: Map<string, FlowMovement[]> | undefined;
    const before = countNetwork(this.graph).inNetwork;
    const nowSec = this.tick + dt;
    // Incidents cap what may enter their links this step (FEAT-004 R5).
    const incidentLimiter = limitIncidentLinks(this.graph, this.routingState.incidents, nowSec, dt);

    const result = stepFlow(
      this.graph,
      {
        nowSec,
        rng: this.rng,
        demandMultiplier: (origin) => this.originDemandMultiplier(origin.id, origin.nodeId),
        dischargeCapacity: (node, phaseIndex, dtSec) => {
          if (phaseIndex !== node.activePhaseIndex || node.signalColor !== 'GREEN') return 0;
          const flushBoost = node.flushRemainingSeconds > 0 ? 1.38 : 1;
          const greenWaveBoost = greenWavePlan?.[node.id]?.favoredPhaseIndex === phaseIndex ? 1.18 : 1;
          const satFlowPerMin = node.phases[phaseIndex].outflowPerMin;
          return (satFlowPerMin * profile.outflowMultiplier * flushBoost * greenWaveBoost * this.rainFactor * dtSec) / 60;
        },
        movementsFor: (key) => {
          incidentLimiter.beforeDischarge(key.slice(0, key.lastIndexOf(':')));
          if (follows.length === 0) return overrides.get(key);
          followed ??= routeFollowingOverrides(this.graph, overrides, follows, (id) => this.routeDiverted[id] ?? 0);
          return followed.get(key) ?? overrides.get(key);
        },
        releaseCapPerMin: (origin) => this.metering[origin.id],
        travelSec: (link) =>
          link.freeFlowSec * Math.max(1, this.segmentById.get(link.id)?.googleDelayFactor ?? 1),
      },
      dt
    );
    incidentLimiter.restore();
    this.trackRouteDiverted(follows, result);
    this.tick = nowSec;
    this.totals.entered += result.entered;
    this.totals.exited += result.exited;

    const after = countNetwork(this.graph).inNetwork;
    const drift = this.totals.entered - after - this.totals.exited;
    const stepDrift = result.entered - result.exited - (after - before);
    if (Math.abs(drift) > CONSERVATION_TOLERANCE || Math.abs(stepDrift) > CONSERVATION_TOLERANCE) {
      this.reportConservationDrift(drift);
    }

    const w = this.window;
    w.idx = (w.idx + 1) % WINDOW_SLOTS;
    const i = w.idx;
    w.dt[i] = dt;
    w.exited[i] = result.exited;
    w.diverted[i] = result.diverted;
    w.discharged[i] = result.discharged;
    let queuedVehSec = 0;
    for (const [nodeId, slots] of w.nodeDischarged) slots[i] = result.dischargedByNode.get(nodeId) ?? 0;
    for (const [nodeId, slots] of w.nodeQueuedVehSec) {
      const value = result.queuedVehSecByNode.get(nodeId) ?? 0;
      slots[i] = value;
      queuedVehSec += value;
    }
    w.queuedVehSec[i] = queuedVehSec;
    for (const [linkId, slots] of w.linkIn) slots[i] = result.linkInflow.get(linkId) ?? 0;
    for (const [linkId, slots] of w.linkOut) slots[i] = result.linkOutflow.get(linkId) ?? 0;

    // Virtual detectors: stop-line arrivals of this step (FEAT-003, T2).
    for (const node of this.intersections) {
      const green = node.signalColor === 'GREEN' ? node.activePhaseIndex : null;
      observeArrivals(this.graph, node, this.detectorOf(node), result.dischargedByNode.get(node.id) ?? 0, green, dt);
    }

    this.syncPhaseQueues();
  }

  private reportConservationDrift(drift: number): void {
    const message = `Vehicle conservation drift of ${drift} vehicles at tick ${this.tick}`;
    if (this.strictConservation) throw new Error(message);
    if (this.conservationWarned) return;
    this.conservationWarned = true;
    console.warn(message);
    this.addEvent('warning', 'Modelo de flujo: desajuste en el balance de vehículos detectado.');
  }

  /** Mirrors the flow model's stop-line queues into the wire `queueVehicles`. */
  private syncPhaseQueues(): void {
    for (const node of this.intersections) {
      for (let idx = 0; idx < node.phases.length; idx++) {
        node.phases[idx].queueVehicles = phaseQueue(this.graph, phaseKey(node.id, idx));
      }
    }
  }

  public updateIntersectionTiming(
    intersectionId: string,
    payload: {
      phaseDurations?: Record<string, number>;
      cycleOffsetSeconds?: number;
      activePhaseIndex?: number;
    } & Partial<ActuationParams>
  ): IntersectionNode | null {
    const node = this.intersections.find((n) => n.id === intersectionId);
    if (!node) return null;
    this.markManual(`signal:${node.id}`);

    if (payload.phaseDurations) {
      for (const phase of node.phases) {
        const nextGreen = payload.phaseDurations[phase.id];
        if (typeof nextGreen === 'number' && Number.isFinite(nextGreen)) {
          phase.greenSeconds = Math.round(
            clamp(nextGreen, phase.minGreenSeconds, phase.maxGreenSeconds)
          );
        }
      }
    }

    if (
      typeof payload.cycleOffsetSeconds === 'number' &&
      Number.isFinite(payload.cycleOffsetSeconds)
    ) {
      node.cycleOffsetSeconds = Math.round(clamp(payload.cycleOffsetSeconds, 0, 90));
    }

    // FEAT-003 R12: actuation parameters, clamped to their ranges.
    node.actuation = clampActuation(payload, node.actuation ?? DEFAULT_ACTUATION);
    this.rebuildSchedules();

    if (
      typeof payload.activePhaseIndex === 'number' &&
      payload.activePhaseIndex >= 0 &&
      payload.activePhaseIndex < node.phases.length &&
      !(node.signalColor === 'GREEN' && payload.activePhaseIndex === node.activePhaseIndex)
    ) {
      this.forceGreen(node, payload.activePhaseIndex, node.phases[payload.activePhaseIndex].greenSeconds);
      this.addEvent(
        'info',
        `Prioridad manual activada en ${node.code} (${node.phases[payload.activePhaseIndex].name}).`,
        node.id
      );
    } else {
      this.addEvent('info', `Tiempos actualizados en ${node.code}.`, node.id);
    }

    this.recomputeMetrics(this.lastThroughputVehPerHour, this.lastDivertedVehPerHour);
    return structuredClone(node);
  }

  public triggerBottleneckFlush(intersectionId: string): IntersectionNode | null {
    const node = this.intersections.find((n) => n.id === intersectionId);
    if (!node) return null;
    this.markManual(`signal:${node.id}`);

    let maxIdx = 0;
    node.phases.forEach((p, idx) => {
      if (p.queueVehicles > node.phases[maxIdx].queueVehicles) {
        maxIdx = idx;
      }
    });

    const targetPhase = node.phases[maxIdx];
    targetPhase.greenSeconds = Math.min(targetPhase.maxGreenSeconds, targetPhase.greenSeconds + 14);
    this.rebuildSchedules();
    const keep = node.signalColor === 'GREEN' && node.activePhaseIndex === maxIdx ? node.remainingSeconds : 0;
    // The flush boost covers 20 s of the requested green, after any clearance (R8).
    node.flushRemainingSeconds = 20 + this.forceGreen(node, maxIdx, Math.max(keep, 24));

    this.addEvent(
      'success',
      `Descarga rápida activada en ${node.code}: prioridad a "${targetPhase.name}" (+14s verde).`,
      node.id
    );
    this.recomputeMetrics(this.lastThroughputVehPerHour, this.lastDivertedVehPerHour);
    return structuredClone(node);
  }

  public updatePanel(
    panelId: string,
    payload: { diversionPct?: number; autoBalance?: boolean; activeMessage?: string; routeLinkIds?: readonly string[] }
  ): DynamicMessagePanel | null {
    const panel = this.panels.find((p) => p.id === panelId);
    if (!panel) return null;
    this.markManual(`panel:${panel.id}`);

    // Route the diverted vehicles follow (road-vector redirection); any other update drops it.
    const route = payload.routeLinkIds;
    const chained =
      route !== undefined &&
      route.length >= 2 &&
      route[0] === panel.alternativeSegmentId &&
      route.every((id, i) => {
        const link = this.graph.links.get(id);
        return link !== undefined && (i === 0 || this.graph.links.get(route[i - 1])?.toId === link.fromId);
      });
    if (chained) this.panelRoutes[panel.id] = [...route];
    else delete this.panelRoutes[panel.id];

    if (typeof payload.autoBalance === 'boolean') {
      panel.autoBalance = payload.autoBalance;
    }

    if (typeof payload.diversionPct === 'number' && Number.isFinite(payload.diversionPct)) {
      panel.diversionPct = Math.round(clamp(payload.diversionPct, 0, panel.maxDiversionPct));
      this.diversionTriggers.set(panel.id, 'operator');
    }

    if (typeof payload.activeMessage === 'string' && payload.activeMessage.trim().length > 0) {
      panel.activeMessage = payload.activeMessage.trim().slice(0, 80).toUpperCase();
    } else {
      panel.activeMessage = this.buildPanelMessage(panel);
    }

    this.addEvent(
      panel.diversionPct > 0 ? 'success' : 'info',
      `${panel.code} (${panel.name}): desvío fijado al ${panel.diversionPct}% hacia ${panel.alternativeLabel}.`,
      panel.sourceNodeId
    );
    this.recomputeMetrics(this.lastThroughputVehPerHour, this.lastDivertedVehPerHour);
    return structuredClone(panel);
  }

  /** Route a redirected panel's diverted vehicles follow, if any (see `panelRoutes`). */
  public getPanelRoute(panelId: string): string[] | undefined {
    const route = this.panelRoutes[panelId];
    return route ? [...route] : undefined;
  }

  public autoOverflowPanels(): { updatedCount: number; message: string } {
    let updatedCount = 0;
    for (const panel of this.panels) this.markManual(`panel:${panel.id}`);
    for (const panel of this.panels) {
      const nextPct = panel.recommendedDiversionPct;
      if (panel.diversionPct !== nextPct || !panel.autoBalance) {
        if (panel.diversionPct !== nextPct) {
          this.diversionTriggers.set(panel.id, 'auto');
        }
        panel.diversionPct = nextPct;
        panel.autoBalance = true;
        panel.activeMessage = this.buildPanelMessage(panel);
        updatedCount++;
      }
    }

    const message = `Desbordamiento insular PMV activado en ${updatedCount} paneles hacia rutas Ma-30 / Ma-20.`;
    this.addEvent('success', message);
    this.recomputeMetrics(this.lastThroughputVehPerHour, this.lastDivertedVehPerHour);
    return { updatedCount, message };
  }

  public setMode(mode: ControlMode, corridor?: GreenWaveCorridorId): void {
    this.markManual('mode');
    for (const node of this.intersections) this.markManual(`signal:${node.id}`);
    this.mode = mode;
    if (corridor) {
      this.greenWaveCorridor = corridor;
    }

    if (mode === 'green-wave') {
      const preset = GREEN_WAVE_PRESETS[this.greenWaveCorridor];
      for (const node of this.intersections) {
        const cfg = preset.plan[node.id];
        if (!cfg) continue;
        node.cycleOffsetSeconds = cfg.offset;
        node.phases.forEach((p, idx) => {
          const target = idx === cfg.favoredPhaseIndex ? cfg.favoredGreen : cfg.otherGreen;
          p.greenSeconds = clamp(target, p.minGreenSeconds, p.maxGreenSeconds);
        });
        this.forceGreen(node, cfg.favoredPhaseIndex, 0, 'fixed');
      }
      this.addEvent(
        'success',
        `Onda Verda activada: ${preset.label}. Semáforos sincronizados en corredor.`
      );
    } else if (mode === 'adaptive') {
      for (const node of this.intersections) {
        this.rebalanceAdaptiveNode(node);
      }
      this.addEvent(
        'success',
        'Modo Adaptativo IA activado: max-pressure con colas y ocupación aguas abajo.'
      );
    } else if (mode === 'actuated') {
      this.addEvent(
        'success',
        'Modo Actuado activado: verde por demanda detectada (salto de fases vacías, gap-out, máx. rojo).'
      );
    } else {
      this.addEvent('info', 'Modo Manual activado: control directo por operador.');
    }
    this.rebuildSchedules();

    this.recomputeMetrics(this.lastThroughputVehPerHour, this.lastDivertedVehPerHour);
  }

  public setScenario(scenario: TrafficScenarioId, speedMultiplier?: 1 | 2 | 5): void {
    this.scenario = scenario;
    // R8: the scenario is a preset of clock, day type and surges; vehicles stay.
    const preset = SCENARIO_PRESETS[scenario];
    this.clock.set(preset.startIso);
    this.replaceCalendar([...preset.surges, ...SAMPLE_CALENDAR]);
    if (speedMultiplier) {
      this.speedMultiplier = speedMultiplier;
    }
    const profile = SCENARIO_PROFILES[scenario];
    this.baselineAvgWait =
      scenario === 'night-flow' ? 22 : scenario === 'rain-incident' ? 54 : 44;
    this.addEvent('warning', `Escenario insular cambiado a "${profile.label}".`);
    this.recomputeMetrics(this.lastThroughputVehPerHour, this.lastDivertedVehPerHour);
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
  }

  public setSpeedMultiplier(speed: 1 | 2 | 5): void {
    this.speedMultiplier = speed;
  }

  public optimizeBottlenecks(): { updatedCount: number; message: string } {
    let updatedCount = 0;
    for (const node of this.intersections) this.markManual(`signal:${node.id}`);
    for (const node of this.intersections) {
      const before = node.phases.map((p) => p.greenSeconds).join('/');
      this.rebalanceAdaptiveNode(node);
      if (node.isBottleneck) {
        let maxIdx = 0;
        node.phases.forEach((p, idx) => {
          if (p.queueVehicles > node.phases[maxIdx].queueVehicles) {
            maxIdx = idx;
          }
        });
        node.flushRemainingSeconds = 12 + this.forceGreen(node, maxIdx, node.phases[maxIdx].greenSeconds);
      }
      const after = node.phases.map((p) => p.greenSeconds).join('/');
      if (before !== after || node.isBottleneck) {
        updatedCount++;
      }
    }

    // Also engage PMV load-overflow across island gateways
    const overflow = this.autoOverflowPanels();

    this.mode = 'adaptive';
    const message = `Optimización global aplicada: ${updatedCount} cruces regulados y ${overflow.updatedCount} paneles PMV desviando carga.`;
    this.addEvent('success', message);
    this.recomputeMetrics(this.lastThroughputVehPerHour, this.lastDivertedVehPerHour);
    this.pushHistoryPoint();
    return { updatedCount, message };
  }

  public applyGoogleDelayFactors(factorsBySegmentId: Record<string, number>): void {
    for (const seg of this.segments) {
      const factor = factorsBySegmentId[seg.id];
      if (typeof factor === 'number' && Number.isFinite(factor)) {
        seg.googleDelayFactor = clamp(factor, 0.7, 2.5);
        routing.markLive(this.routingState, [seg.id], this.now());
      }
    }
    this.googleTrafficSyncedAt = this.timeLabel();
    this.liveFactorsAtMs = this.now();
    this.addEvent(
      'info',
      'Telemetría de Google Routes API sincronizada con la red insular de Mallorca.'
    );
    this.recomputeMetrics(this.lastThroughputVehPerHour, this.lastDivertedVehPerHour);
  }

  /**
   * FEAT-008 R10: fused live factors per link. Fused links take delay factor
   * 1 / max(0.2, speedRatio); links without fresh data drop back to the
   * simulated value and are marked `simulation`.
   */
  public applyLiveFactors(factors: Iterable<LinkLiveFactor>): number {
    const byId = new Map<string, LinkLiveFactor>();
    for (const f of factors) byId.set(f.linkId, f);
    const live: string[] = [];
    for (const seg of this.segments) {
      const f = byId.get(seg.id);
      if (!f) continue;
      if (f.source === 'fused' && Number.isFinite(f.speedRatio)) {
        seg.googleDelayFactor = clamp(1 / Math.max(0.2, f.speedRatio), 0.7, 2.5);
        seg.liveSource = 'fused';
        seg.liveSources = [...f.sources];
        seg.liveConfidence = Math.round(f.confidence * 100) / 100;
        seg.liveDisputed = f.disputed;
        live.push(seg.id);
      } else {
        delete seg.googleDelayFactor;
        seg.liveSource = 'simulation';
        seg.liveSources = [];
        seg.liveConfidence = 0;
        seg.liveDisputed = false;
      }
    }
    if (live.length > 0) {
      routing.markLive(this.routingState, live, this.now());
      this.liveFactorsAtMs = this.now();
    }
    this.recomputeMetrics(this.lastThroughputVehPerHour, this.lastDivertedVehPerHour);
    return live.length;
  }

  /** FEAT-008 R13: provider health for the state (already free of keys). */
  public setProviderStatus(status: ProviderStatus[]): void {
    this.providerStatus = structuredClone(status);
  }

  /** FEAT-008 R15: latest weather; ≥ 1 mm/h applies the rain capacity factor to every link. */
  public setWeather(reading: WeatherReading | undefined, rainFactor?: number): void {
    const factor = rainCapacityFactor(reading, rainFactor);
    const wasRaining = this.rainFactor < 1;
    this.rainFactor = factor;
    if (!reading) {
      this.weather = undefined;
    } else {
      this.weather = {
        source: reading.source,
        precipitationMmH: Math.round(reading.precipitationMmH * 10) / 10,
        observedAtIso: new Date(reading.observedAt).toISOString(),
        raining: factor < 1,
        capacityFactor: factor,
      };
    }
    if (factor < 1 && !wasRaining) {
      this.addEvent('warning', `Lluvia sobre Palma: capacidad de la red al ${Math.round(factor * 100)} %.`);
    } else if (factor === 1 && wasRaining) {
      this.addEvent('info', 'Fin de la lluvia: capacidad normal en la red.');
    }
  }

  public getRainCapacityFactor(): number {
    return this.rainFactor;
  }

  /** FEAT-008 R14: provider incidents become suggestions; none is applied here. */
  public setIncidentSuggestions(incidents: ProviderIncident[]): void {
    const fresh = syncSuggestions(this.suggestions, incidents, this.now(), (id) => this.graph.links.has(id));
    if (fresh > 0) {
      this.addEvent('info', `${fresh} incidencia(s) de proveedores pendiente(s) de confirmación.`);
    }
  }

  public getIncidentSuggestions(): SuggestedIncident[] {
    return structuredClone(this.suggestions.items);
  }

  /** Operator confirms a suggestion: it becomes a FEAT-004 incident (R14). */
  public confirmIncidentSuggestion(id: string): Incident | undefined {
    const s = takeSuggestion(this.suggestions, id);
    if (!s) return undefined;
    const untilMs = s.untilIso ? Date.parse(s.untilIso) : Number.NaN;
    const durationMin = Number.isFinite(untilMs) ? Math.max(1, Math.round((untilMs - this.now()) / 60_000)) : undefined;
    return this.createIncident({
      linkId: s.linkId,
      type: s.type,
      capacityFactor: s.capacityFactor,
      source: s.source,
      ...(durationMin !== undefined ? { durationMin } : {}),
    });
  }

  public dismissIncidentSuggestion(id: string): boolean {
    return takeSuggestion(this.suggestions, id) !== undefined;
  }

  public getSchematicPaths(): Map<string, LatLng[]> {
    return this.schematicPaths;
  }

  public setGoogleAutoRefresh(seconds: number, serverHasKey: boolean): void {
    this.googleAutoRefreshSec = Math.max(0, Math.round(seconds));
    this.serverHasGoogleKey = serverHasKey;
  }

  /**
   * Applies live Google Routes data: real road geometry, live speed stretches and
   * the live/free-flow delay factor that feeds the load model.
   */
  /** FEAT-010 R12: wall-clock ms of the last Google Routes content applied. */
  private googleContentAtMs?: number;

  /**
   * FEAT-010 R12: drops Google Routes content (snapped geometry, live spans and
   * durations, its delay factor) once older than `maxAgeMs`. Returns links reset.
   */
  public purgeExpiredGoogleContent(maxAgeMs: number, nowMs: number = this.now()): number {
    if (this.googleContentAtMs === undefined || nowMs - this.googleContentAtMs <= maxAgeMs) return 0;
    let reset = 0;
    for (const seg of this.segments) {
      if (!seg.snappedToRoad) continue;
      const schematic = this.schematicPaths.get(seg.id);
      if (schematic) seg.path = schematic.map((p) => ({ ...p }));
      seg.snappedToRoad = false;
      delete seg.liveSpans;
      delete seg.liveDurationSec;
      delete seg.staticDurationSec;
      delete seg.liveDistanceMeters;
      if (seg.liveSource !== 'fused' || seg.liveSources?.includes('google')) delete seg.googleDelayFactor;
      reset++;
    }
    this.googleContentAtMs = undefined;
    this.googleLiveSegments = 0;
    if (reset > 0) this.recomputeMetrics(this.lastThroughputVehPerHour, this.lastDivertedVehPerHour);
    return reset;
  }

  public applyGoogleLiveData(liveBySegmentId: Record<string, GoogleSegmentLive>): number {
    let applied = 0;
    for (const seg of this.segments) {
      const live = liveBySegmentId[seg.id];
      if (!live || !Number.isFinite(live.delayFactor) || live.path.length < 2) continue;
      seg.googleDelayFactor = clamp(live.delayFactor, 0.7, 2.5);
      routing.markLive(this.routingState, [seg.id], this.now());
      seg.path = live.path;
      seg.snappedToRoad = true;
      seg.liveSpans = live.spans;
      seg.liveDurationSec = live.liveDurationSec;
      seg.staticDurationSec = live.staticDurationSec;
      seg.liveDistanceMeters = live.distanceMeters;
      applied++;
    }
    if (applied === 0) return 0;

    this.googleContentAtMs = this.now();
    this.googleLiveSegments = applied;
    this.googleTrafficSyncedAt = this.timeLabel();
    this.liveFactorsAtMs = this.now();
    const jams = this.segments.filter((s) =>
      s.liveSpans?.some((span) => span.speed === 'TRAFFIC_JAM')
    );
    this.addEvent(
      jams.length > 0 ? 'warning' : 'info',
      jams.length > 0
        ? `Google Live: ${applied} corredores sincronizados · retención real en ${jams
            .slice(0, 3)
            .map((s) => s.name)
            .join(', ')}${jams.length > 3 ? '…' : ''}.`
        : `Google Live: ${applied} corredores sincronizados sobre la red viaria real, sin retenciones.`
    );
    this.recomputeMetrics(this.lastThroughputVehPerHour, this.lastDivertedVehPerHour);
    return applied;
  }

  private timeLabel(): string {
    return new Date(this.now()).toTimeString().slice(0, 8);
  }

  private buildPanelMessage(panel: DynamicMessagePanel): string {
    if (panel.diversionPct >= 35) {
      return `RETENCIÓ EN ${panel.primaryLabel.toUpperCase()} · DESVIAMENT ${panel.diversionPct}% PER ${panel.alternativeLabel.toUpperCase()}`;
    }
    if (panel.diversionPct > 0) {
      return `TRÀNSIT DENS · RECOMANAM DESVIAMENT (${panel.diversionPct}%) PER ${panel.alternativeLabel.toUpperCase()}`;
    }
    return `CIRCULACIÓ NORMAL CAP A ${panel.primaryLabel.toUpperCase()}`;
  }

  /** Own cycles (manual) and common-cycle schedules of the active green-wave corridor (T5, R11). */
  private rebuildSchedules(): void {
    this.manualSchedules = buildNodeSchedules(this.intersections);
    this.greenWaveSchedules = buildCorridorSchedules(
      this.intersections,
      GREEN_WAVE_PRESETS[this.greenWaveCorridor].plan
    );
  }

  /** Green-wave cycle schedules by node id (FEAT-003, R11). */
  public getGreenWaveSchedules(): Record<string, CycleSchedule> {
    return structuredClone(this.greenWaveSchedules);
  }

  private rebalanceAdaptiveNode(node: IntersectionNode): void {
    const scale = this.originDemandMultiplier(node.id, node.id);

    const pressures = node.phases.map((p) =>
      Math.max(1, p.queueVehicles * 1.35 + p.inflowPerMin * scale * 0.9)
    );
    const totalPressure = pressures.reduce((acc, v) => acc + v, 0);
    const totalCycleBudget = node.phases.length === 3 ? 74 : 62;

    node.phases.forEach((phase, idx) => {
      const target = Math.round((pressures[idx] / totalPressure) * totalCycleBudget);
      phase.greenSeconds = clamp(target, phase.minGreenSeconds, phase.maxGreenSeconds);
    });
  }

  private recomputeMetrics(throughputVehPerHour: number, divertedVehPerHour: number): void {
    const profile = SCENARIO_PROFILES[this.scenario];
    const w = this.window;
    const windowSec = sum(w.dt);
    const perMin = windowSec > 0 ? 60 / windowSec : 0;
    if (windowSec > 0) {
      // R14: throughput = vehicles leaving the network per hour (last 60 simulated seconds).
      throughputVehPerHour = Math.round((sum(w.exited) / windowSec) * 3600);
      divertedVehPerHour = Math.round((sum(w.diverted) / windowSec) * 3600);
    }
    this.syncPhaseQueues();

    // Corridors: load from vehicles on the link and its outflow (R11, R12).
    const linkInflowPerMin = new Map<string, number>();
    for (const seg of this.segments) {
      const link = this.graph.links.get(seg.id);
      if (!link) continue;
      const vehicles = linkVehicles(link);
      const occupancy = vehicles / link.storageVeh;
      const inflowPerMin = sum(w.linkIn.get(seg.id)) * perMin;
      const outflowPerMin = sum(w.linkOut.get(seg.id)) * perMin;
      linkInflowPerMin.set(seg.id, inflowPerMin);
      seg.vehiclesOnLink = round1(vehicles);
      seg.occupancyPct = round1(occupancy * 100);
      seg.inflowPerMin = round1(inflowPerMin);
      seg.outflowPerMin = round1(outflowPerMin);

      // FEAT-001 R12: the live/free-flow ratio (already clamped to [0.7, 2.5]) scales the link's own load.
      const loadPct = Math.round(linkLoadPct(occupancy, outflowPerMin, seg.capacityVehPerMin, seg.googleDelayFactor ?? 1));
      seg.currentLoadPct = loadPct;
      const speedFactor = clamp(1 - (loadPct - 20) / 105, 0.22, 1.0);
      const delayFactor = Math.max(1, seg.googleDelayFactor ?? 1);
      const freeSpeedKmh = (link.lengthMeters / link.freeFlowSec) * 3.6;
      seg.avgSpeedKmh = Math.round((freeSpeedKmh * speedFactor) / delayFactor);
      seg.travelTimeSec = Math.round((link.freeFlowSec * delayFactor) / speedFactor);
    }

    // Nodes: saturation from queue/storage and demand/capacity; wait from vehicles (R14).
    const localDemandPerMin = new Map<string, number>();
    for (const origin of this.graph.origins.values()) {
      const perMinute = (origin.vehPerHour / 60) * this.originDemandMultiplier(origin.id, origin.nodeId);
      localDemandPerMin.set(origin.nodeId, (localDemandPerMin.get(origin.nodeId) ?? 0) + perMinute);
    }
    let networkQueue = 0;
    let networkCapacityPerSec = 0;
    for (const node of this.intersections) {
      let totalQueue = 0;
      let maxQueue = 0;
      let localStorage = 0;
      node.phases.forEach((p, idx) => {
        totalQueue += p.queueVehicles;
        maxQueue = Math.max(maxQueue, p.queueVehicles);
        localStorage += this.graph.phaseLocals.get(phaseKey(node.id, idx))?.storageVeh ?? 0;
      });
      const totalCycle =
        node.phases.reduce((acc, p) => acc + p.greenSeconds + AMBER_DURATION_SEC, 0) || 60;
      const weightedCapacity = node.phases.reduce(
        (acc, p) => acc + (p.greenSeconds / totalCycle) * p.outflowPerMin * profile.outflowMultiplier,
        0
      );
      let demand = localDemandPerMin.get(node.id) ?? 0;
      for (const linkId of this.graph.incoming.get(node.id) ?? []) {
        demand += linkInflowPerMin.get(linkId) ?? 0;
      }

      const flowRatio = clamp(demand / Math.max(1, weightedCapacity), 0.15, 1.35);
      const queuePressure = clamp(totalQueue / Math.max(1, localStorage), 0, 1.2);
      const saturationPct = Math.round(clamp((flowRatio * 0.45 + queuePressure * 0.55) * 88, 12, 99));

      let avgWaitSeconds: number;
      if (windowSec > 0) {
        const discharged = sum(w.nodeDischarged.get(node.id));
        avgWaitSeconds = sum(w.nodeQueuedVehSec.get(node.id)) / Math.max(1, discharged);
      } else {
        // Before the first step: Little's law on the current queue.
        avgWaitSeconds = totalQueue / Math.max(1e-9, weightedCapacity / 60);
      }
      networkQueue += totalQueue;
      networkCapacityPerSec += weightedCapacity / 60;

      node.totalQueue = Math.round(totalQueue);
      node.saturationPct = saturationPct;
      node.avgWaitSeconds = Math.round(avgWaitSeconds);
      node.isBottleneck = saturationPct >= 72 || maxQueue >= 26;
    }
    this.networkAvgWaitSec =
      windowSec > 0
        ? sum(w.queuedVehSec) / Math.max(1, sum(w.discharged))
        : networkQueue / Math.max(1e-9, networkCapacityPerSec);

    // Update recommended diversion % for each PMV panel based on primary vs alternative headroom
    for (const panel of this.panels) {
      const primSeg = this.segmentById.get(panel.primarySegmentId);
      const altSeg = this.segmentById.get(panel.alternativeSegmentId);
      const primTo = primSeg ? this.graph.nodes.get(primSeg.toId) : undefined;
      const altTo = altSeg ? this.graph.nodes.get(altSeg.toId) : undefined;

      const primaryPressure = Math.max(primSeg?.currentLoadPct ?? 50, primTo?.saturationPct ?? 50);
      const altPressure = Math.max(altSeg?.currentLoadPct ?? 40, altTo?.saturationPct ?? 40);
      const diff = primaryPressure - altPressure;

      if (primaryPressure >= 66 && diff > 4) {
        panel.recommendedDiversionPct = Math.round(
          clamp((primaryPressure - 55) * 1.15 + diff * 0.4, 15, panel.maxDiversionPct) / 5
        ) * 5;
      } else {
        panel.recommendedDiversionPct = 0;
      }
    }

    this.lastThroughputVehPerHour = throughputVehPerHour;
    this.lastDivertedVehPerHour = divertedVehPerHour;
    this.syncActiveAdvisories();
  }

  /** Opens advisories for conditions that just started and closes the ones that ended. */
  private syncActiveAdvisories(): void {
    const activeKeys = new Set<string>();
    for (const panel of this.panels) {
      if (panel.diversionPct > 0) activeKeys.add(`diversion:${panel.id}`);
    }
    for (const node of this.intersections) {
      const key = `bottleneck:${node.id}`;
      const severe = node.saturationPct >= BOTTLENECK_ADVISORY_SATURATION_PCT;
      if (severe || (node.isBottleneck && this.activeAdvisories.has(key))) activeKeys.add(key);
    }
    for (const seg of this.segments) {
      if (seg.liveSpans?.some((span) => span.speed === 'TRAFFIC_JAM')) {
        activeKeys.add(`live-jam:${seg.id}`);
      }
    }

    for (const key of [...this.activeAdvisories.keys()]) {
      if (!activeKeys.has(key)) this.activeAdvisories.delete(key);
    }
    for (const key of activeKeys) {
      if (!this.activeAdvisories.has(key)) {
        this.activeAdvisories.set(key, { sinceMs: this.now(), sinceTick: this.tick });
      }
    }
  }

  private buildAdvisories(): CitizenAdvisory[] {
    const diversions: CitizenAdvisory[] = [];
    const jams: CitizenAdvisory[] = [];
    const bottlenecks: CitizenAdvisory[] = [];

    for (const [key, meta] of this.activeAdvisories) {
      const separator = key.indexOf(':');
      const kind = key.slice(0, separator);
      const targetId = key.slice(separator + 1);
      const base = {
        id: `${kind}-${targetId}-${meta.sinceMs.toString(36)}`,
        since: new Date(meta.sinceMs).toISOString(),
        sinceTick: meta.sinceTick,
      };

      if (kind === 'diversion') {
        const panel = this.panels.find((p) => p.id === targetId);
        if (!panel) continue;
        // FEAT-004: a plan-controlled panel advertises the plan's route, not its fixed alternative.
        const advertised = routing.advertisedRoute(this.routingState, panel.id);
        const primaryLinkIds = advertised?.plan.panelPrimaryLinkIds?.[panel.id];
        const routeSegments = (advertised?.route.linkIds ?? [])
          .map((id) => this.segmentById.get(id))
          .filter((s): s is CorridorSegment => s !== undefined);
        const planAlternativeId = advertised?.route.linkIds.find((id) => !primaryLinkIds?.includes(id));
        const primary = this.segments.find(
          (s) => s.id === (routeSegments.length > 0 ? primaryLinkIds?.[0] ?? panel.primarySegmentId : panel.primarySegmentId)
        );
        const alternative = this.segments.find(
          (s) => s.id === (routeSegments.length > 0 ? planAlternativeId ?? routeSegments[0].id : panel.alternativeSegmentId)
        );
        if (!primary || !alternative) continue;

        const trigger = this.diversionTriggers.get(panel.id) ?? 'operator';
        const affectedRoad = citizenLabel(panel.primaryLabel);
        const usesPlan = advertised !== undefined && routeSegments.length > 0;
        const alternativeRoad = citizenLabel(usesPlan ? advertised.route.name : panel.alternativeLabel);
        const primaryDelay = primary.travelTimeSec - primary.freeFlowTimeSec;
        const alternativeDelay = alternative.travelTimeSec - alternative.freeFlowTimeSec;
        const estimatedSavingMin =
          usesPlan && advertised.setting.savingSec !== undefined
            ? Math.max(0, Math.round(advertised.setting.savingSec / 60))
            : Math.max(0, Math.round((primaryDelay - alternativeDelay) / 60));
        const routePath = usesPlan ? routeSegments.flatMap((s) => s.path) : alternative.path;
        // One waypoint only: maps apps treat each one as a stop the driver must pass.
        const waypoints = [pointAlongPath(routePath, 0.5)];
        const lastLink = usesPlan ? routeSegments[routeSegments.length - 1] : primary;

        diversions.push({
          ...base,
          kind: 'diversion',
          severity: panel.diversionPct >= 35 ? 'critical' : 'warning',
          title: `Desvío recomendado por ${alternativeRoad}`,
          detail:
            `${
              trigger === 'operator'
                ? 'El centro de control ha activado un desvío'
                : 'El sistema automático ha activado un desvío'
            } en ${affectedRoad}. Ruta alternativa: ${alternativeRoad}.` +
            (estimatedSavingMin > 0 ? ` Ahorro estimado: ${estimatedSavingMin} min.` : ''),
          affectedRoad,
          location: { lat: panel.lat, lng: panel.lng },
          affectedSegmentId: primary.id,
          trigger,
          panelId: panel.id,
          panelCode: panel.code,
          panelMessage: panel.activeMessage,
          alternativeRoad,
          alternativeSegmentId: alternative.id,
          diversionPct: panel.diversionPct,
          estimatedSavingMin,
          route: {
            origin: roundPoint({ lat: panel.lat, lng: panel.lng }),
            destination: roundPoint(lastLink.path[lastLink.path.length - 1]),
            waypoints,
          },
        });
      } else if (kind === 'live-jam') {
        const seg = this.segments.find((s) => s.id === targetId);
        if (!seg) continue;
        const delayMin =
          seg.liveDurationSec !== undefined && seg.staticDurationSec !== undefined
            ? Math.max(0, Math.round((seg.liveDurationSec - seg.staticDurationSec) / 60))
            : 0;
        jams.push({
          ...base,
          kind: 'live-jam',
          severity: 'warning',
          title: `Retención real en ${citizenLabel(seg.name)}`,
          detail:
            `Google detecta tráfico parado en ${citizenLabel(seg.name)}.` +
            (delayMin > 0 ? ` Retraso aproximado: ${delayMin} min.` : ''),
          affectedRoad: citizenLabel(seg.name),
          location: pointAlongPath(seg.path, 0.5),
          affectedSegmentId: seg.id,
        });
      } else {
        const node = this.intersections.find((n) => n.id === targetId);
        if (!node) continue;
        bottlenecks.push({
          ...base,
          kind: 'bottleneck',
          severity: 'info',
          title: `Tráfico muy denso en ${node.name}`,
          detail: `Saturación del ${node.saturationPct}% y espera media de ${node.avgWaitSeconds} s en ${node.name} (${node.district}).`,
          affectedRoad: node.name,
          location: { lat: node.lat, lng: node.lng },
        });
      }
    }

    const newestFirst = (a: CitizenAdvisory, b: CitizenAdvisory) =>
      b.since.localeCompare(a.since) || a.id.localeCompare(b.id);
    return [
      ...diversions.sort(newestFirst),
      ...jams.sort(newestFirst),
      ...bottlenecks.sort(newestFirst),
    ];
  }

  private computeKpis() {
    const count = this.intersections.length || 1;
    const avgWaitSeconds = Math.round(this.networkAvgWaitSec);
    const networkSaturationPct = Math.round(
      this.intersections.reduce((acc, n) => acc + n.saturationPct, 0) / count
    );
    const activeBottlenecks = this.intersections.filter((n) => n.isBottleneck).length;
    const totalQueuedVehicles = this.intersections.reduce((acc, n) => acc + n.totalQueue, 0);

    const waitImprovement = Math.max(0, this.baselineAvgWait - avgWaitSeconds);
    const estimatedCo2SavedKgPerHour = Math.round(
      waitImprovement * 7.2 + this.lastDivertedVehPerHour * 0.45
    );

    return {
      avgWaitSeconds,
      networkSaturationPct,
      throughputVehPerHour: this.lastThroughputVehPerHour,
      activeBottlenecks,
      totalQueuedVehicles,
      divertedVehiclesPerHour: this.lastDivertedVehPerHour,
      estimatedCo2SavedKgPerHour,
      history: [...this.history],
    };
  }

  private pushHistoryPoint(): void {
    if (this.quiet) return;
    const kpis = this.computeKpis();
    this.history.push({
      tick: this.tick,
      avgWaitSeconds: kpis.avgWaitSeconds,
      saturationPct: kpis.networkSaturationPct,
      throughputVehPerHour: kpis.throughputVehPerHour,
    });
    if (this.history.length > HISTORY_LIMIT) {
      this.history.shift();
    }
  }

  // ---- FEAT-005: simulated clock, demand model, surge calendar, forecast ----

  /** profile(dayType, time) × surges(time) for one origin, cached per simulated instant (R3, R4). */
  private originDemandMultiplier(originId: string, nodeId: string): number {
    const cache = this.demandCache;
    const ms = this.clock.ms;
    if (cache.atMs !== ms) {
      const local = this.clock.local;
      cache.atMs = ms;
      cache.dayType = dayTypeOf(local.date, local.weekday);
      cache.minute = local.minuteOfDay;
      cache.byOrigin.clear();
    }
    let value = cache.byOrigin.get(originId);
    if (value === undefined) {
      value =
        profileMultiplier(nodeId, cache.dayType, cache.minute) *
        surgeMultiplier(this.compiledCalendar, originId, nodeId, ms);
      cache.byOrigin.set(originId, value);
    }
    return value;
  }

  /** Current demand multiplier of an origin (or node) id. */
  public getDemandMultiplier(originId: string): number {
    const origin = this.graph.origins.get(originId);
    return this.originDemandMultiplier(originId, origin?.nodeId ?? originId);
  }

  private replaceCalendar(surges: Surge[]): void {
    this.calendar = structuredClone(surges);
    this.compiledCalendar = compileCalendar(this.calendar);
    this.demandCache.atMs = Number.NaN;
  }

  /** Simulated instant in epoch milliseconds. */
  public getSimMs(): number {
    return this.clock.ms;
  }

  public getSimDateTime(): string {
    return this.clock.iso;
  }

  /** Jumps the simulated clock without touching vehicles (R7). Throws RangeError on a bad date. */
  public setClock(iso: string): void {
    this.clock.set(iso);
    this.demandCache.atMs = Number.NaN;
    this.addEvent('info', `Reloj simulado ajustado a ${this.clock.iso.slice(0, 16).replace('T', ' ')}.`);
    this.recomputeMetrics(this.lastThroughputVehPerHour, this.lastDivertedVehPerHour);
  }

  public getCalendar(): Surge[] {
    return structuredClone(this.calendar);
  }

  /** Ids a surge may name (origin ids and node ids). */
  public getSurgeTargetIds(): ReadonlySet<string> {
    return this.surgeTargetIds;
  }

  /** Validates and adds a surge; it applies from the next step (R6). Throws SurgeValidationError. */
  public addSurge(input: unknown): Surge {
    const surge = validateSurge(input, this.surgeTargetIds, `surge-${Date.now().toString(36)}-${++this.surgeSeq}`);
    if (this.calendar.some((s) => s.id === surge.id)) {
      throw new RangeError(`Ya existe un evento con id ${surge.id}`);
    }
    this.replaceCalendar([...this.calendar, surge]);
    this.addEvent('info', `Calendario: evento "${surge.label}" añadido (×${surge.multiplier}).`);
    return structuredClone(surge);
  }

  /** Removes a surge by id (R6); false when it does not exist. */
  public removeSurge(id: string): boolean {
    const next = this.calendar.filter((s) => s.id !== id);
    if (next.length === this.calendar.length) return false;
    this.replaceCalendar(next);
    this.addEvent('info', `Calendario: evento ${id} eliminado.`);
    return true;
  }

  /** Saturation and queue of every node, without copying the whole state (forecast sampling). */
  public getNodeLoads(): Array<{ id: string; saturationPct: number; totalQueue: number }> {
    return this.intersections.map((n) => ({ id: n.id, saturationPct: n.saturationPct, totalQueue: n.totalQueue }));
  }

  /** Live delay factors and the wall time they were measured (R13), if any. */
  public getLiveFactors(): { bySegmentId: Record<string, number>; measuredAtMs: number } | undefined {
    if (this.liveFactorsAtMs === undefined) return undefined;
    const bySegmentId: Record<string, number> = {};
    for (const seg of this.segments) {
      if (typeof seg.googleDelayFactor === 'number') bySegmentId[seg.id] = seg.googleDelayFactor;
    }
    return { bySegmentId, measuredAtMs: this.liveFactorsAtMs };
  }

  /** Sets link delay factors without events (forecast clones); undefined = simulated value. */
  public setLinkDelayFactors(factors: Record<string, number | undefined>): void {
    for (const seg of this.segments) {
      if (!Object.hasOwn(factors, seg.id)) continue;
      const factor = factors[seg.id];
      if (typeof factor === 'number' && Number.isFinite(factor)) seg.googleDelayFactor = clamp(factor, 0.7, 2.5);
      else delete seg.googleDelayFactor;
    }
  }

  /** Publishes the latest forecast and its accuracy in the state (R9, R14). */
  public setForecast(forecast: Forecast | undefined, accuracy?: ForecastAccuracy): void {
    this.forecast = forecast;
    if (accuracy) this.forecastAccuracy = accuracy;
  }

  public getForecast(): Forecast | undefined {
    return this.forecast ? structuredClone(this.forecast) : undefined;
  }

  /** Records an event from an external controller (e.g. the autopilot). */
  /* ---------- Route guidance, incidents and diversion plans (FEAT-004) ---------- */

  private routingHost(): routing.RoutingHost {
    return {
      graph: this.graph,
      panels: this.panels,
      segments: this.segments,
      nowSimSec: this.tick,
      nowMs: this.now(),
      event: (severity, message, intersectionId) => this.addEvent(severity, message, intersectionId),
      setTrigger: (panelId, trigger) => this.diversionTriggers.set(panelId, trigger),
    };
  }

  public hasNode(id: string): boolean {
    return this.graph.nodes.has(id);
  }

  public hasLink(id: string): boolean {
    return this.graph.links.has(id);
  }

  /** Up to k loopless routes between two nodes by live travel time (R1–R4). */
  public getRoutes(from: string, to: string, k: number): Route[] {
    return routing.queryRoutes(this.routingState, this.routingHost(), from, to, k);
  }

  /** Computes (does not apply) a diversion plan for a congested link (R8–R11). */
  public createPlan(targetLinkId: string): DiversionPlan {
    return structuredClone(routing.computePlan(this.routingState, this.routingHost(), targetLinkId));
  }

  /**
   * Computes (does not apply) a diversion plan around a bottleneck's congested
   * area (FEAT-012 R1–R6), or the `no-area-bypass` reason when no route avoids it.
   */
  public createAreaPlan(bottleneckNodeId: string): DiversionPlan | AreaBypassMissing {
    if (!this.graph.nodes.has(bottleneckNodeId)) throw new Error(`Unknown node ${bottleneckNodeId}`);
    return structuredClone(routing.computeAreaPlan(this.routingState, this.routingHost(), bottleneckNodeId));
  }

  /** Node ids of a bottleneck's congested area in the current state, sorted (FEAT-012 R1). */
  public getCongestedArea(bottleneckNodeId: string): string[] {
    if (!this.graph.nodes.has(bottleneckNodeId)) return [];
    return [...routing.areaOf(this.routingHost(), bottleneckNodeId).nodeIds].sort();
  }

  public getPlan(planId: string): DiversionPlan | undefined {
    const plan = this.routingState.plans[planId];
    return plan ? structuredClone(plan) : undefined;
  }

  /** Last plan computed for a panel and when, in simulated seconds (R7). */
  public getPanelPlan(panelId: string): { planId: string; atSimSec: number } | undefined {
    const entry = this.routingState.panelPlans[panelId];
    return entry ? { ...entry } : undefined;
  }

  /** Sets every panel of a plan in this tick with one event (R12). */
  public applyPlan(planId: string): routing.ApplyResult {
    for (const s of this.routingState.plans[planId]?.settings ?? []) this.markManual(`panel:${s.panelId}`);
    const result = routing.applyPlan(this.routingState, this.routingHost(), planId);
    if (result === 'ok') this.recomputeMetrics(this.lastThroughputVehPerHour, this.lastDivertedVehPerHour);
    return result;
  }

  /** Restores every panel of an applied plan in this tick with one event (R12). */
  public revertPlan(planId: string): routing.RevertResult {
    for (const s of this.routingState.plans[planId]?.settings ?? []) this.markManual(`panel:${s.panelId}`);
    const result = routing.revertPlan(this.routingState, this.routingHost(), planId);
    if (result === 'ok') this.recomputeMetrics(this.lastThroughputVehPerHour, this.lastDivertedVehPerHour);
    return result;
  }

  /** Closes or reduces a link and reroutes the affected panels (R5, R7). */
  public createIncident(input: IncidentInput): Incident {
    const incident = routing.createIncident(this.routingState, this.routingHost(), input);
    this.recomputeMetrics(this.lastThroughputVehPerHour, this.lastDivertedVehPerHour);
    return structuredClone(incident);
  }

  public removeIncident(id: string): Incident | undefined {
    const incident = routing.deleteIncident(this.routingState, this.routingHost(), id);
    if (incident) this.recomputeMetrics(this.lastThroughputVehPerHour, this.lastDivertedVehPerHour);
    return incident;
  }

  public getIncidents(): Incident[] {
    return structuredClone(this.routingState.incidents.items);
  }

  /* ---------- Action planner hooks (FEAT-006) ---------- */

  /** Records an operator change of a setting (skipped while the planner acts). */
  private markManual(key: string): void {
    controlObservers.get(this)?.onControlChange(key);
    if (this.plannerDepth === 0) this.manualChanges[key] = this.tick;
  }

  /** FEAT-010: attaches the actuation gateway's observer to this (live) engine only. */
  public setControlObserver(observer: ControlObserver | undefined): void {
    if (observer) controlObservers.set(this, observer);
    else controlObservers.delete(this);
  }

  /** Simulated second of the last operator change of a setting, if any. */
  public lastManualChange(key: string): number | undefined {
    return this.manualChanges[key];
  }

  /**
   * Runs `fn` as the planner: commands inside it log no events of their own and
   * are not recorded as operator changes (the planner logs one event per plan).
   */
  public asPlanner<T>(fn: () => T): T {
    const quiet = this.quiet;
    this.quiet = true;
    this.plannerDepth++;
    try {
      return fn();
    } finally {
      this.plannerDepth--;
      this.quiet = quiet;
    }
  }

  /** Caps (or with undefined releases) an origin's entry-queue release rate (R2). False for an unknown origin. */
  public setMetering(originId: string, maxVehPerMin: number | undefined): boolean {
    if (!this.graph.origins.has(originId)) return false;
    this.markManual(`metering:${originId}`);
    if (typeof maxVehPerMin === 'number' && Number.isFinite(maxVehPerMin)) {
      this.metering[originId] = Math.max(0, maxVehPerMin);
    } else {
      delete this.metering[originId];
    }
    return true;
  }

  public getMetering(): Record<string, number> {
    return { ...this.metering };
  }

  /** Read-only: vehicles each node discharged in the last flow step (FEAT-011 stress detectors). */
  public getLastStepDischargeByNode(): Map<string, number> {
    const w = this.window;
    const out = new Map<string, number>();
    for (const [nodeId, slots] of w.nodeDischarged) out.set(nodeId, slots[w.idx] ?? 0);
    return out;
  }

  /** Origins with their base demand, current multiplier and entry queue. */
  public getOrigins(): Array<{ id: string; nodeId: string; phaseIndex: number; vehPerHour: number; multiplier: number; queuedVeh: number }> {
    return [...this.graph.origins.values()].map((o) => ({
      id: o.id,
      nodeId: o.nodeId,
      phaseIndex: o.phaseIndex,
      vehPerHour: o.vehPerHour,
      multiplier: this.originDemandMultiplier(o.id, o.nodeId),
      queuedVeh: o.queuedVeh,
    }));
  }

  /**
   * Cheap per-step sample for plan scoring (R4): delayed vehicles (stop-line
   * queues plus the slowed share of moving vehicles), stop-line queue, origin
   * queue, and what exited / was discharged in the last step.
   */
  public getRunSample(areas?: ReadonlyArray<ReadonlySet<string>>): {
    delayVeh: number;
    queuedVeh: number;
    originQueuedVeh: number;
    exited: number;
    discharged: number;
    /** FEAT-012 R9: part of `delayVeh` on links entering (and local queues of) each area's nodes. */
    areaDelayVeh?: number[];
  } {
    let queuedVeh = 0;
    let slowedVeh = 0;
    const sets = areas ?? [];
    const areaDelayVeh = sets.map(() => 0);
    for (const link of this.graph.links.values()) {
      queuedVeh += link.queuedVeh;
      let delay = link.queuedVeh;
      if (link.movingVeh > 0) {
        const factor = Math.max(1, this.segmentById.get(link.id)?.googleDelayFactor ?? 1);
        const slowed = link.movingVeh * (1 - 1 / factor);
        slowedVeh += slowed;
        delay += slowed;
      }
      if (delay > 0) for (let i = 0; i < sets.length; i++) if (sets[i].has(link.toId)) areaDelayVeh[i] += delay;
    }
    for (const [key, local] of this.graph.phaseLocals) {
      queuedVeh += local.queuedVeh;
      if (sets.length === 0 || !(local.queuedVeh > 0)) continue;
      const nodeId = key.slice(0, key.lastIndexOf(':'));
      for (let i = 0; i < sets.length; i++) if (sets[i].has(nodeId)) areaDelayVeh[i] += local.queuedVeh;
    }
    let originQueuedVeh = 0;
    for (const origin of this.graph.origins.values()) originQueuedVeh += origin.queuedVeh;
    const w = this.window;
    return {
      delayVeh: queuedVeh + slowedVeh,
      queuedVeh,
      originQueuedVeh,
      exited: w.exited[w.idx],
      discharged: w.discharged[w.idx],
      ...(areas ? { areaDelayVeh } : {}),
    };
  }

  /** Published in the state by the planner service. */
  public setPlannerState(state: PlannerState | undefined): void {
    this.plannerState = state;
  }

  public logEvent(severity: TrafficEvent['severity'], message: string, intersectionId?: string): void {
    this.addEvent(severity, message, intersectionId);
  }

  private addEvent(
    severity: TrafficEvent['severity'],
    message: string,
    intersectionId?: string
  ): void {
    if (this.quiet) return;
    this.events.unshift({
      id: `evt-${++this.eventSeq}`,
      timestamp: this.timeLabel(),
      severity,
      intersectionId,
      message,
    });
    if (this.events.length > EVENT_LIMIT) {
      this.events.length = EVENT_LIMIT;
    }
  }
}
