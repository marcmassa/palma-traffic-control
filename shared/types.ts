export type SignalColor = 'GREEN' | 'AMBER' | 'RED';

export type ControlMode = 'manual' | 'adaptive' | 'green-wave';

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

export type AdvisoryKind = 'diversion' | 'bottleneck' | 'live-jam';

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
  /** Flow model vehicle totals (FEAT-002). */
  totals?: NetworkTotals;
  /** Vehicles waiting to enter the network, by origin id (FEAT-002). */
  originQueues?: Record<string, number>;
  /** Active citizen advisories, newest first within each kind (diversions first). */
  advisories: CitizenAdvisory[];
}
