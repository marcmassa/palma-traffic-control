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
}
