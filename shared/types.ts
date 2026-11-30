/** `ALL_RED` = clearance after AMBER (FEAT-003); old clients render it as red. */
export type SignalColor = 'GREEN' | 'AMBER' | 'ALL_RED' | 'RED';

export type ControlMode = 'manual' | 'adaptive' | 'green-wave' | 'actuated';

/** Why a signal changed phase (FEAT-003). */
export type SwitchReason = 'fixed' | 'gap-out' | 'max-out' | 'skip' | 'max-red' | 'pressure' | 'manual';

/** Per-intersection actuation parameters (FEAT-003); defaults gap 3 s, all-red 2 s, max red 120 s. */
export interface ActuationParams {
  gapSec: number;
  allRedSec: number;
  maxRedSec: number;
}

export type GreenWaveCorridorId = 'maritim-llevant' | 'avingudes-ring' | 'arago-manacor';

export type TrafficScenarioId =
  | 'morning-peak'
  | 'cruise-port'
  | 'rain-incident'
  | 'weekend-beaches'
  | 'night-flow';

export type MapScope = 'palma' | 'mallorca';

export type NodeKind = 'urban-signal' | 'island-gateway';

export interface LatLng {
  lat: number;
  lng: number;
}

export interface TrafficPhase {
  id: string;
  name: string;
  directionLabel: string;
  greenSeconds: number;
  minGreenSeconds: number;
  maxGreenSeconds: number;
  queueVehicles: number;
  inflowPerMin: number;
  outflowPerMin: number;
}

export interface IntersectionNode {
  id: string;
  code: string;
  name: string;
  district: string;
  description: string;
  kind: NodeKind;
  highwayCode?: string;
  lat: number;
  lng: number;
  isBottleneck: boolean;
  saturationPct: number;
  avgWaitSeconds: number;
  totalQueue: number;
  activePhaseIndex: number;
  signalColor: SignalColor;
  remainingSeconds: number;
  cycleOffsetSeconds: number;
  flushRemainingSeconds: number;
  phases: TrafficPhase[];
  /** Signal control (FEAT-003): actuation parameters, last switch reason, red wait per phase. */
  actuation?: ActuationParams;
  lastSwitchReason?: SwitchReason;
  /** Simulated second of the last phase change. */
  lastSwitchAtSec?: number;
  /** Seconds each phase with demand has waited for green (0 for the green phase). */
  redWaitSeconds?: number[];
  /** Seconds the current phase has been green. */
  greenElapsedSeconds?: number;
  /** Phase an operator command asked for, served once the AMBER → ALL_RED clearance ends (FEAT-003 R8). */
  requestedPhaseIndex?: number;
}

/** Speed category reported by Google Routes API (TRAFFIC_ON_POLYLINE). */
export type LiveSpeed = 'NORMAL' | 'SLOW' | 'TRAFFIC_JAM';

/** A stretch of a corridor's real road geometry with a homogeneous live speed. */
export interface LiveTrafficSpan {
  speed: LiveSpeed;
  path: LatLng[];
}

export interface CorridorSegment {
  id: string;
  name: string;
  highwayCode?: string;
  scope: 'urban' | 'island';
  fromId: string;
  toId: string;
  fromPhaseIndex: number;
  toPhaseIndex: number;
  path: LatLng[];
  capacityVehPerMin: number;
  currentLoadPct: number;
  avgSpeedKmh: number;
  travelTimeSec: number;
  freeFlowTimeSec: number;
  googleDelayFactor?: number;
  /** Real road geometry is in `path` once Google has snapped it. */
  snappedToRoad?: boolean;
  /** Live speed stretches along the real road (Google Routes API). */
  liveSpans?: LiveTrafficSpan[];
  liveDurationSec?: number;
  staticDurationSec?: number;
  liveDistanceMeters?: number;
  /** FEAT-008 R10/R16: where the link's live value comes from, and how much to trust it. */
  liveSource?: 'fused' | 'simulation';
  /** Provider ids fused for this link (empty for `simulation`). */
  liveSources?: string[];
  liveConfidence?: number;
  liveDisputed?: boolean;
  /** Flow model (FEAT-002): link geometry and storage. */
  lengthMeters?: number;
  lanes?: number;
  storageVeh?: number;
  /** Vehicles on the link (travelling plus queued at its stop line). */
  vehiclesOnLink?: number;
  occupancyPct?: number;
  /** Vehicles entering / leaving the link per minute (last 60 simulated seconds). */
  inflowPerMin?: number;
  outflowPerMin?: number;
}

/** Vehicle accounting of the flow model: `entered = inNetwork + exited` (FEAT-002). */
export interface NetworkTotals {
  entered: number;
  exited: number;
  inNetwork: number;
  originQueued: number;
}

export interface DynamicMessagePanel {
  id: string;
  code: string;
  name: string;
  locationName: string;
  lat: number;
  lng: number;
  sourceNodeId: string;
  primarySegmentId: string;
  primaryLabel: string;
  alternativeSegmentId: string;
  alternativeLabel: string;
  diversionPct: number;
  maxDiversionPct: number;
  recommendedDiversionPct: number;
  autoBalance: boolean;
  activeMessage: string;
}

export interface KpiPoint {
  tick: number;
  avgWaitSeconds: number;
  saturationPct: number;
  throughputVehPerHour: number;
}

export interface NetworkKPIs {
  avgWaitSeconds: number;
  networkSaturationPct: number;
  throughputVehPerHour: number;
  activeBottlenecks: number;
  totalQueuedVehicles: number;
  divertedVehiclesPerHour: number;
  estimatedCo2SavedKgPerHour: number;
  history: KpiPoint[];
}

export interface TrafficEvent {
  id: string;
  timestamp: string;
  severity: 'info' | 'warning' | 'success';
  intersectionId?: string;
  message: string;
}

/**
 * `live-jam` is operator-side only (Google live spans); the citizen page never gets it
 * (FEAT-010 R12). `incident` is a provider incident (TomTom, DGT…) an operator confirmed.
 */
export type AdvisoryKind = 'diversion' | 'bottleneck' | 'live-jam' | 'incident';

/** Who activated a diversion: the operator by hand, or auto-balance / global optimisation. */
export type AdvisoryTrigger = 'operator' | 'auto';

/** Driving route that follows the recommended alternative (for maps-app handoff). */
export interface AdvisoryRoute {
  /** PMV panel position, just before the split. */
  origin: LatLng;
  /** End of the primary (affected) corridor. */
  destination: LatLng;
  /** Points on the alternative corridor, in driving order (currently its midpoint). */
  waypoints: LatLng[];
}

/** Citizen-facing notice derived from engine state. Texts are in Spanish. */
export interface CitizenAdvisory {
  /** Unique per activation: a diversion that ends and starts again gets a new id. */
  id: string;
  kind: AdvisoryKind;
  severity: 'info' | 'warning' | 'critical';
  /** ISO timestamp of the moment the advisory became active. */
  since: string;
  sinceTick: number;
  title: string;
  detail: string;
  affectedRoad: string;
  location: LatLng;
  affectedSegmentId?: string;
  trigger?: AdvisoryTrigger;
  panelId?: string;
  panelCode?: string;
  /** Message shown on the roadside PMV panel (Catalan, as displayed). */
  panelMessage?: string;
  alternativeRoad?: string;
  alternativeSegmentId?: string;
  diversionPct?: number;
  /** Congestion delay avoided by taking the alternative, in whole minutes (0 = no clear gain). */
  estimatedSavingMin?: number;
  route?: AdvisoryRoute;
  /** `incident` only: provider id of the confirmed incident (attribution shown, FEAT-010 R13). */
  source?: string;
}

/** Rule-based autopilot (FEAT-006) status. */
export interface AutopilotStatus {
  enabled: boolean;
  activePlans: Array<{
    id: string;
    label: string;
    bottleneckId: string;
    appliedAtSec: number;
    predictedScore: number;
  }>;
  lastDecision: { atSec: number; summary: string } | null;
  applied: number;
  rolledBack: number;
}

/** One change a plan makes (FEAT-006). */
export type PlanAction =
  /** Retime a node's greens (phase id → seconds); optional global mode; `flush` = quick discharge. */
  | { kind: 'signal-plan'; nodeId: string; greens: Record<string, number>; mode?: ControlMode; flush?: boolean }
  | { kind: 'green-wave'; corridorId: GreenWaveCorridorId }
  /**
   * FEAT-004 diversion plan for `targetLinkId` (recomputed fresh when applied), or
   * explicit panel settings promoted over road vectors (BFS/DFS) when `panels` is set.
   */
  | {
      kind: 'diversion';
      planId: string;
      targetLinkId?: string;
      /** FEAT-012: plan around this bottleneck's congested area instead (recomputed fresh when applied). */
      areaBottleneckId?: string;
      /** `routeLinkIds`: the DFS path the redirected vehicles follow (route-following share). */
      panels?: Array<{ panelId: string; diversionPct: number; routeLinkIds?: string[] }>;
    }
  | { kind: 'metering'; originId: string; maxVehPerMin: number };

export type PlanActionKind = PlanAction['kind'];

/** A named set of actions with a start time and a duration (FEAT-006). */
export interface CandidatePlan {
  id: string;
  bottleneckNodeId: string;
  label: string;
  kind: PlanActionKind;
  actions: PlanAction[];
  startIso: string;
  durationMin: number;
  /** FEAT-012: congested area of the bottleneck when generated (area/outside delay, R9). */
  areaNodeIds?: string[];
}

/** Predicted (or measured) network cost of one run over the horizon (FEAT-006 R4). */
export interface RunMetrics {
  delayVehH: number;
  originQueueVehH: number;
  /** delayVehH + 0.5 × originQueueVehH. */
  score: number;
  avgWaitSec: number;
  peakQueue: number;
  throughputVehH: number;
  /** Cumulative score at the end of each simulated minute. */
  scoreByMinute?: number[];
}

export interface PlanEvaluation {
  planId: string;
  metrics: RunMetrics;
  /** (baseline − score) / baseline × 100. */
  improvementPct: number;
  recommended: boolean;
  rank: number;
  /** FEAT-012 R8: a diversion's (best non-diversion − score) / best non-diversion × 100, when both were run. */
  vsBestNonDiversionPct?: number;
  /** FEAT-012 R9: delay inside the bottleneck's congested area (links entering its nodes, their local queues). */
  areaDelayVehH?: number;
  /** FEAT-012 R9: delay everywhere else; areaDelayVehH + outsideDelayVehH = metrics.delayVehH. */
  outsideDelayVehH?: number;
}

/** Candidates for one predicted bottleneck, evaluated against doing nothing (FEAT-006). */
export interface PlanGroup {
  bottleneckNodeId: string;
  forecastCreatedAtIso?: string;
  evaluatedAtIso: string;
  evaluatedAtSimSec: number;
  horizonMin: number;
  candidates: CandidatePlan[];
  baseline: RunMetrics;
  results: PlanEvaluation[];
  wallMs: number;
  /** The evaluation hit its wall-time budget; `results` are partial. */
  truncated: boolean;
  /** FEAT-012: congested area of the bottleneck and the outcome of the area diversion generator (R1, R6). */
  areaNodeIds?: string[];
  areaDiversionReason?: string;
  /** FEAT-012 R9: the baseline's delay inside and outside that area. */
  baselineArea?: AreaSplit;
  /** FEAT-009 R21: group evaluated ahead of a ferry or cruise arrival at a port's road exit. */
  arrival?: { portId: PortId; dockingIso: string; vesselKind: 'ferry' | 'cruise' };
}

/** Delay of a run split by the bottleneck's congested area (FEAT-012 R9). */
export interface AreaSplit {
  areaDelayVehH: number;
  outsideDelayVehH: number;
}

export type ScheduledPlanStatus = 'scheduled' | 'active' | 'expired' | 'reverted' | 'cancelled';

/** A plan the operator (or the autopilot) applied or scheduled (FEAT-006). */
export interface ScheduledPlan {
  id: string;
  plan: CandidatePlan;
  startIso: string;
  operator: string;
  source: 'operator' | 'autopilot';
  status: ScheduledPlanStatus;
  appliedAtIso?: string;
  endsAtIso?: string;
}

export interface PlannerState {
  groups: PlanGroup[];
  scheduled: ScheduledPlan[];
  active: ScheduledPlan[];
  /** Last finished plans, newest first. */
  recent: ScheduledPlan[];
}

/** A route on the road graph (FEAT-004): a loopless sequence of links. */
export interface Route {
  id: string;
  linkIds: string[];
  /** Travel time with live (or simulated) link costs, in seconds. */
  liveSec: number;
  freeFlowSec: number;
  lengthM: number;
  name: string;
}

/** A closure or capacity reduction on one link (FEAT-004). */
export interface Incident {
  id: string;
  linkId: string;
  type: 'closure' | 'capacity';
  /** Share of the link's capacity left (0 for a closure). */
  capacityFactor: number;
  createdAtSimSec: number;
  endsAtSimSec?: number;
  source: 'operator' | string;
}

/** What one PMV panel does in a diversion plan (FEAT-004). */
export interface PanelSetting {
  panelId: string;
  diversionPct: number;
  advertisedRouteId: string;
  message: string;
  /** Time the advertised route saves over the panel's primary route, in seconds. */
  savingSec?: number;
  /** Diverted vehicles per minute this setting puts on the advertised route. */
  divertedVehPerMin?: number;
}

/** Coordinated panel settings that move traffic away from one link (FEAT-004). */
export interface DiversionPlan {
  id: string;
  targetLinkId: string;
  primary: Route;
  alternatives: Route[];
  settings: PanelSetting[];
  expectedSavingSec: number;
  reason: string;
  /** Simulated second the plan was computed at (stale after 60 s). */
  createdAtSimSec?: number;
  /** Panel id → link ids of that panel's primary route through the target link. */
  panelPrimaryLinkIds?: Record<string, string[]>;
  /** FEAT-012: bottleneck whose congested area this plan bypasses (area-aware plan). */
  areaBottleneckId?: string;
  /** FEAT-012: nodes of that congested area; no alternative enters them. */
  areaNodeIds?: string[];
}

/** Day type of the simulated date (FEAT-005). */
export type DayType = 'weekday' | 'saturday' | 'sunday-holiday';

export type SurgeType = 'cruise' | 'airport-wave' | 'football' | 'concert' | 'market' | 'rain' | 'custom';

/** A calendar event multiplying the demand of named origins in a time window (FEAT-005). */
export interface Surge {
  id: string;
  type: SurgeType;
  label: string;
  startIso: string;
  endIso: string;
  /** Origin ids (`local:<node>:<phase>`) or node ids (every origin of that node). */
  originIds: string[];
  multiplier: number;
}

export interface PredictedBottleneck {
  nodeId: string;
  onsetIso: string;
  /** Simulated minutes from the forecast start to the onset. */
  onsetMin?: number;
  peakSaturationPct: number;
  peakQueue: number;
}

/** Simulation-ahead forecast of the next 60 simulated minutes (FEAT-005). */
export interface Forecast {
  createdAtIso: string;
  horizonsMin: [15, 30, 60];
  /** One saturation value per simulated minute (index 0 = minute 1). */
  saturationByNode: Record<string, number[]>;
  bottlenecks: PredictedBottleneck[];
  usedLiveData: boolean;
  wallMs: number;
}

/** Mean absolute forecast error per horizon over the last 24 simulated hours (FEAT-005). */
export interface ForecastAccuracy {
  horizons: Array<{ horizonMin: 15 | 30 | 60; meanAbsErrorPct: number | null; samples: number }>;
}

export interface SimulationState {
  tick: number;
  simTimeLabel: string;
  speedMultiplier: 1 | 2 | 5;
  paused: boolean;
  mode: ControlMode;
  greenWaveCorridor: GreenWaveCorridorId;
  scenario: TrafficScenarioId;
  serverHasGoogleKey: boolean;
  googleTrafficSyncedAt?: string;
  /** Corridors with live Google data in the last sync. */
  googleLiveSegments: number;
  /** Seconds between automatic server-side syncs (0 = manual only). */
  googleAutoRefreshSec: number;
  kpis: NetworkKPIs;
  intersections: IntersectionNode[];
  segments: CorridorSegment[];
  panels: DynamicMessagePanel[];
  events: TrafficEvent[];
  /** Autopilot status (FEAT-006); absent when the server runs without it. */
  autopilot?: AutopilotStatus;
  /** Action planner: evaluated candidates, scheduled and active plans (FEAT-006). */
  planner?: PlannerState;
  /** Gateway metering caps in force, veh/min by origin id (FEAT-006 R2). */
  metering?: Record<string, number>;
  /** Flow model vehicle totals (FEAT-002). */
  totals?: NetworkTotals;
  /** Vehicles waiting to enter the network, by origin id (FEAT-002). */
  originQueues?: Record<string, number>;
  /** Active incidents on links (FEAT-004). */
  incidents?: Incident[];
  /** Diversion plans currently applied (FEAT-004). */
  activePlans?: DiversionPlan[];
  /** Simulated local date-time, ISO-8601 Europe/Madrid (FEAT-005). */
  simDateTime?: string;
  dayType?: DayType;
  /** Surge calendar (FEAT-005). */
  calendar?: Surge[];
  /** Latest inflow forecast (FEAT-005). */
  forecast?: Forecast;
  forecastAccuracy?: ForecastAccuracy;
  /** Active citizen advisories, newest first within each kind (diversions first). */
  advisories: CitizenAdvisory[];
  /** Live data providers and their health, without keys (FEAT-008 R13). */
  providers?: ProviderStatus[];
  /** Provider incidents awaiting operator confirmation (FEAT-008 R14). */
  suggestedIncidents?: SuggestedIncident[];
  /** Weather over Palma and the capacity factor it implies (FEAT-008 R15). */
  weather?: WeatherState;
  /** Maritime layer: vessels, AtoN beacons, port zones, alerts and expected arrivals (FEAT-009). */
  maritime?: MaritimeState;
}

// ── Live data fusion (FEAT-008) ─────────────────────────────────────────────

/** Fused per-link live value handed to the engine (R5–R10). */
export interface LinkLiveFactor {
  linkId: string;
  /** live / free-flow speed, 0–1.5. */
  speedRatio: number;
  confidence: number;
  disputed: boolean;
  sources: string[];
  source: 'fused' | 'simulation';
}

export type ProviderStatusKind = 'ok' | 'degraded' | 'down' | 'quota-exhausted' | 'disabled';

/** One live data provider's health. Never carries a key (R13). */
export interface ProviderStatus {
  id: 'google' | 'tomtom' | 'here' | 'dgt' | 'weather';
  status: ProviderStatusKind;
  lastSuccessIso?: string;
  requestsToday: number;
  dailyLimit: number;
  lastError?: string;
}

/** A provider incident matched to a link, shown for confirmation; never applied on its own (R14). */
export interface SuggestedIncident {
  id: string;
  source: string;
  externalId: string;
  linkId: string;
  type: 'closure' | 'capacity';
  capacityFactor: number;
  description: string;
  observedAtIso: string;
  untilIso?: string;
}

export interface WeatherState {
  source: string;
  precipitationMmH: number;
  observedAtIso: string;
  /** True while precipitation ≥ 1 mm/h (R15). */
  raining: boolean;
  /** Capacity factor applied to every link (1 when dry). */
  capacityFactor: number;
}

// ── WebSocket protocol v2 (FEAT-007 R9–R11) ─────────────────────────────────

/** Fields of a node that never change while the server runs. */
export type StaticNodeKey = 'id' | 'code' | 'name' | 'district' | 'description' | 'kind' | 'highwayCode' | 'lat' | 'lng';
export type StaticPhaseKey = 'id' | 'name' | 'directionLabel' | 'minGreenSeconds' | 'maxGreenSeconds';
/** Corridor geometry and its Google snapping: changes only on a live sync. */
export type StaticLinkKey =
  | 'id'
  | 'name'
  | 'highwayCode'
  | 'scope'
  | 'fromId'
  | 'toId'
  | 'fromPhaseIndex'
  | 'toPhaseIndex'
  | 'path'
  | 'capacityVehPerMin'
  | 'freeFlowTimeSec'
  | 'snappedToRoad'
  | 'liveSpans'
  | 'liveDurationSec'
  | 'staticDurationSec'
  | 'liveDistanceMeters'
  | 'lengthMeters'
  | 'lanes'
  | 'storageVeh';
export type StaticPanelKey =
  | 'id'
  | 'code'
  | 'name'
  | 'locationName'
  | 'lat'
  | 'lng'
  | 'sourceNodeId'
  | 'primarySegmentId'
  | 'primaryLabel'
  | 'alternativeSegmentId'
  | 'alternativeLabel'
  | 'maxDiversionPct';

export type StaticPhase = Pick<TrafficPhase, StaticPhaseKey>;
export type DynamicPhase = Omit<TrafficPhase, StaticPhaseKey>;
export type StaticNode = Pick<IntersectionNode, StaticNodeKey> & { phases: StaticPhase[] };
export type DynamicNode = Omit<IntersectionNode, StaticNodeKey | 'phases'> & { phases: DynamicPhase[] };
export type StaticLink = Pick<CorridorSegment, StaticLinkKey>;
export type DynamicLink = Omit<CorridorSegment, StaticLinkKey>;
export type StaticPanel = Pick<DynamicMessagePanel, StaticPanelKey>;
export type DynamicPanel = Omit<DynamicMessagePanel, StaticPanelKey>;

/** Static network sent once per connection (R9), in display order. */
export interface StaticNetwork {
  intersections: StaticNode[];
  segments: StaticLink[];
  panels: StaticPanel[];
}

/** Every top-level state field that is not an entity list, the KPIs or the events. */
export type SimMeta = Omit<SimulationState, 'intersections' | 'segments' | 'panels' | 'kpis' | 'events'>;

/** Dynamic state keyed by entity id, numbers rounded to display precision. */
export interface DynamicState {
  intersections: Record<string, DynamicNode>;
  segments: Record<string, DynamicLink>;
  panels: Record<string, DynamicPanel>;
  kpis: NetworkKPIs;
  events: TrafficEvent[];
  meta: SimMeta;
}

/** Changed fields only; `null` removes a field that is no longer present. */
export type FieldPatch<T> = { [K in keyof T]?: T[K] | null };

/** Only the entries and fields that changed since the client's last sequence (R10). */
export interface DeltaPatch {
  intersections?: Record<string, FieldPatch<DynamicNode>>;
  segments?: Record<string, FieldPatch<DynamicLink>>;
  panels?: Record<string, FieldPatch<DynamicPanel>>;
  kpis?: FieldPatch<NetworkKPIs>;
  /** New events only, newest first (prepended to the client's list). */
  events?: TrafficEvent[];
  /** Full event list, when it changed in any other way than new events on top. */
  eventsAll?: TrafficEvent[];
  meta?: FieldPatch<SimMeta>;
}

export type WsMessage =
  | { type: 'init'; seq: number; network: StaticNetwork; state: DynamicState }
  | { type: 'delta'; seq: number; patch: DeltaPatch }
  /** Client → server: send a fresh `init`. */
  | { type: 'resync' }
  /** Legacy full state, only for clients that did not connect with `?v=2`. */
  | { type: 'state'; data: SimulationState };

// ── Maritime traffic (FEAT-009) ─────────────────────────────────────────────

export type PortId = 'palma' | 'alcudia';
export type VesselType = 'ferry' | 'passenger' | 'cargo' | 'tanker' | 'pleasure' | 'other';
export type NavStatus = 'underway' | 'anchored' | 'moored' | 'other';

/**
 * Latest state of one vessel (R3). Ferries, passenger, cargo and tanker vessels keep
 * their public MMSI and name; every other vessel carries a per-day pseudonym in
 * `mmsi` and no name (R17).
 */
export interface Vessel {
  mmsi: string;
  name?: string;
  type: VesselType;
  lat: number;
  lng: number;
  cogDeg: number;
  sogKn: number;
  headingDeg?: number;
  lengthM?: number;
  destination?: string;
  /** Epoch ms of the last accepted report. */
  lastSeen: number;
  navStatus?: NavStatus;
  /** AIS class (B = small craft transponder). */
  aisClass?: 'A' | 'B';
  /** ETA by port id, simulated local time ISO-8601 (R7). */
  etaByPort?: Partial<Record<PortId, string>>;
}

/** AIS aid to navigation (message 21), with its charted position when registered (R11, R12). */
export interface AtoN {
  id: string;
  name: string;
  lat: number;
  lng: number;
  chartedLat: number;
  chartedLng: number;
  toleranceM: number;
  expectedIntervalSec: number;
  offPosition: boolean;
  /** Epoch ms of the last report; 0 = not heard yet. */
  lastSeen: number;
  /** Listed in the port's AtoN registry (silent alerts apply only to these). */
  registered?: boolean;
  status?: 'ok' | 'silent' | 'off-position';
}

export interface PortZone {
  id: PortId;
  name: string;
  approach: LatLng[];
  anchorage: LatLng[];
  berths: LatLng[];
  approachCapacity: number;
  anchorageCapacity: number;
  roadOriginIds: string[];
}

export type MaritimeAlertKind =
  | 'approach-congestion'
  | 'anchorage-occupancy'
  | 'close-quarters'
  | 'beacon-silent'
  | 'beacon-off-position';

export interface MaritimeAlert {
  id: string;
  kind: MaritimeAlertKind;
  portId?: PortId;
  /** Vessel ids (MMSI or pseudonym) or AtoN ids. */
  subjectIds: string[];
  raisedAtIso: string;
  message?: string;
}

/** A ferry or cruise call expected at a port, from AIS or from the bundled schedule (R13, R15). */
export interface ExpectedArrival {
  id: string;
  portId: PortId;
  vesselKind: 'ferry' | 'cruise';
  /** Public name of a commercial vessel, or the scheduled service. */
  label: string;
  /** Expected docking, simulated local time ISO-8601. */
  etaIso: string;
  source: 'ais' | 'scheduled';
  /** Expected road trips generated over the hour after docking. */
  expectedVehicles: number;
  /** Calendar surge ids created for it (FEAT-005), once ETA < 90 min. */
  surgeIds?: string[];
}

/** An arrival recorded at a berth (R6); kept at most 30 days (R18). */
export interface RecordedArrival {
  portId: PortId;
  vesselKind: 'ferry' | 'cruise';
  label: string;
  atIso: string;
  source: 'ais' | 'scheduled';
}

export interface MaritimeState {
  /** `ais` = live feed delivering; `scheduled` = bundled port calls drive arrivals (R15). */
  source: 'ais' | 'scheduled';
  /** Health of the AIS feed (`disabled` = no provider configured). */
  feedStatus: 'ok' | 'degraded' | 'down' | 'disabled';
  feedError?: string;
  lastDataIso?: string;
  ports: PortZone[];
  vessels: Vessel[];
  atons: AtoN[];
  alerts: MaritimeAlert[];
  expected: ExpectedArrival[];
  arrivals: RecordedArrival[];
  /** Reports discarded by validation since start (R4). */
  discarded: number;
}

/** Citizen page: expected ferry/cruise arrivals and road impact only (R20). */
export interface CitizenArrival {
  portId: PortId;
  portName: string;
  vesselKind: 'ferry' | 'cruise';
  etaIso: string;
  /** Roads around the port that will carry the extra traffic. */
  roads: string[];
  impact: 'low' | 'moderate' | 'high';
  expectedVehicles: number;
}
