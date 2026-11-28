export type SignalColor = 'GREEN' | 'AMBER' | 'RED';

export type ControlMode = 'manual' | 'adaptive' | 'green-wave';

export type GreenWaveCorridorId = 'maritim-llevant' | 'avingudes-ring' | 'arago-manacor';

export type TrafficScenarioId = 'morning-peak' | 'cruise-port' | 'rain-incident' | 'night-flow';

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

export interface CorridorSegment {
  id: string;
  name: string;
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
  kpis: NetworkKPIs;
  intersections: IntersectionNode[];
  segments: CorridorSegment[];
  events: TrafficEvent[];
}
