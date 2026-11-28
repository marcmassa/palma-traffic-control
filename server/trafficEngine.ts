import type {
  ControlMode,
  CorridorSegment,
  GreenWaveCorridorId,
  IntersectionNode,
  KpiPoint,
  SimulationState,
  TrafficEvent,
  TrafficScenarioId,
} from '../shared/types.js';
import {
  createInitialIntersections,
  createInitialSegments,
  GREEN_WAVE_PRESETS,
  SCENARIO_PROFILES,
} from './palmaNetwork.js';

const AMBER_DURATION_SEC = 3;
const MAX_PHASE_QUEUE = 85;
const HISTORY_LIMIT = 40;
const EVENT_LIMIT = 30;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function nowTimeLabel(): string {
  const now = new Date();
  return now.toTimeString().slice(0, 8);
}

export class PalmaTrafficEngine {
  private tick = 0;
  private speedMultiplier: 1 | 2 | 5 = 1;
  private paused = false;
  private mode: ControlMode = 'manual';
  private greenWaveCorridor: GreenWaveCorridorId = 'maritim-llevant';
  private scenario: TrafficScenarioId = 'morning-peak';
  private serverHasGoogleKey: boolean;
  private googleTrafficSyncedAt?: string;

  private intersections: IntersectionNode[];
  private segments: CorridorSegment[];
  private history: KpiPoint[] = [];
  private events: TrafficEvent[] = [];
  private lastThroughputVehPerHour = 3420;
  private baselineAvgWait = 52;

  constructor(serverHasGoogleKey = false) {
    this.serverHasGoogleKey = serverHasGoogleKey;
    this.intersections = createInitialIntersections();
    this.segments = createInitialSegments();
    this.recomputeMetrics(3420);
    this.pushHistoryPoint();
    this.addEvent(
      'info',
      'Sistema PalmaFlow iniciado en modo Manual. 3 cuellos de botella detectados en hora punta.'
    );
  }

  public getState(): SimulationState {
    const profile = SCENARIO_PROFILES[this.scenario];
    const kpis = this.computeKpis();
    return {
      tick: this.tick,
      simTimeLabel: profile.simTimeLabel,
      speedMultiplier: this.speedMultiplier,
      paused: this.paused,
      mode: this.mode,
      greenWaveCorridor: this.greenWaveCorridor,
      scenario: this.scenario,
      serverHasGoogleKey: this.serverHasGoogleKey,
      googleTrafficSyncedAt: this.googleTrafficSyncedAt,
      kpis,
      intersections: structuredClone(this.intersections),
      segments: structuredClone(this.segments),
      events: structuredClone(this.events),
    };
  }

  public step(seconds = 1): void {
    if (this.paused) return;

    const profile = SCENARIO_PROFILES[this.scenario];
    const dtMin = seconds / 60;
    let dischargedThisStep = 0;

    // 1. Advance signal timers and adaptive logic
    for (const node of this.intersections) {
      if (node.flushRemainingSeconds > 0) {
        node.flushRemainingSeconds = Math.max(0, node.flushRemainingSeconds - seconds);
      }

      node.remainingSeconds -= seconds;
      if (node.remainingSeconds <= 0) {
        if (node.signalColor === 'GREEN') {
          node.signalColor = 'AMBER';
          node.remainingSeconds = AMBER_DURATION_SEC;
        } else {
          // Advance to next phase
          node.activePhaseIndex = (node.activePhaseIndex + 1) % node.phases.length;
          node.signalColor = 'GREEN';

          if (this.mode === 'adaptive') {
            this.rebalanceAdaptiveNode(node);
          }

          node.remainingSeconds = node.phases[node.activePhaseIndex].greenSeconds;
        }
      }
    }

    // 2. Accumulate ambient inflow and discharge green phases + route downstream
    const downstreamAdditions = new Map<string, number>();

    for (const node of this.intersections) {
      const scenarioInflowScale = profile.inflowMultipliers[node.id] ?? 1.0;
      const flushBoost = node.flushRemainingSeconds > 0 ? 1.38 : 1.0;
      const greenWaveBoost =
        this.mode === 'green-wave' &&
        GREEN_WAVE_PRESETS[this.greenWaveCorridor].plan[node.id]?.favoredPhaseIndex ===
          node.activePhaseIndex
          ? 1.18
          : 1.0;

      node.phases.forEach((phase, phaseIdx) => {
        // Gentle deterministic oscillation so dashboard feels alive without wild jitter
        const wave = 1 + 0.06 * Math.sin((this.tick + phaseIdx * 11) / 14);
        const inflow = phase.inflowPerMin * scenarioInflowScale * wave * dtMin;
        phase.queueVehicles = clamp(phase.queueVehicles + inflow, 0, MAX_PHASE_QUEUE);

        if (phaseIdx === node.activePhaseIndex && node.signalColor === 'GREEN') {
          const capacity =
            phase.outflowPerMin * profile.outflowMultiplier * flushBoost * greenWaveBoost * dtMin;
          const discharged = Math.min(phase.queueVehicles, capacity);
          phase.queueVehicles = Math.max(0, phase.queueVehicles - discharged);
          dischargedThisStep += discharged;

          // Propagate a share of discharged vehicles along outgoing corridors
          const outgoing = this.segments.filter(
            (seg) => seg.fromId === node.id && seg.fromPhaseIndex === phaseIdx
          );
          if (outgoing.length > 0 && discharged > 0) {
            const share = (discharged * 0.42) / outgoing.length;
            for (const seg of outgoing) {
              const key = `${seg.toId}:${seg.toPhaseIndex}`;
              downstreamAdditions.set(key, (downstreamAdditions.get(key) ?? 0) + share);
            }
          }
        }
      });
    }

    // Apply downstream corridor arrivals
    for (const node of this.intersections) {
      node.phases.forEach((phase, idx) => {
        const key = `${node.id}:${idx}`;
        const add = downstreamAdditions.get(key);
        if (add) {
          phase.queueVehicles = clamp(phase.queueVehicles + add, 0, MAX_PHASE_QUEUE);
        }
      });
    }

    this.tick += seconds;
    const instantThroughputVehPerHour = Math.round((dischargedThisStep / seconds) * 3600);
    // Smooth EMA for stable telemetry
    this.lastThroughputVehPerHour = Math.round(
      this.lastThroughputVehPerHour * 0.72 + instantThroughputVehPerHour * 0.28
    );

    this.recomputeMetrics(this.lastThroughputVehPerHour);
    if (this.tick % 2 === 0) {
      this.pushHistoryPoint();
    }
  }

  public updateIntersectionTiming(
    intersectionId: string,
    payload: {
      phaseDurations?: Record<string, number>;
      cycleOffsetSeconds?: number;
      activePhaseIndex?: number;
    }
  ): IntersectionNode | null {
    const node = this.intersections.find((n) => n.id === intersectionId);
    if (!node) return null;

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

    if (
      typeof payload.activePhaseIndex === 'number' &&
      payload.activePhaseIndex >= 0 &&
      payload.activePhaseIndex < node.phases.length &&
      payload.activePhaseIndex !== node.activePhaseIndex
    ) {
      node.activePhaseIndex = payload.activePhaseIndex;
      node.signalColor = 'GREEN';
      node.remainingSeconds = node.phases[node.activePhaseIndex].greenSeconds;
      this.addEvent(
        'info',
        `Prioridad manual activada en ${node.code} (${node.phases[node.activePhaseIndex].name}).`,
        node.id
      );
    } else {
      this.addEvent('info', `Tiempos semafóricos actualizados en ${node.code}.`, node.id);
    }

    this.recomputeMetrics(this.lastThroughputVehPerHour);
    return structuredClone(node);
  }

  public triggerBottleneckFlush(intersectionId: string): IntersectionNode | null {
    const node = this.intersections.find((n) => n.id === intersectionId);
    if (!node) return null;

    // Select the phase with highest queue and extend its green
    let maxIdx = 0;
    node.phases.forEach((p, idx) => {
      if (p.queueVehicles > node.phases[maxIdx].queueVehicles) {
        maxIdx = idx;
      }
    });

    const targetPhase = node.phases[maxIdx];
    targetPhase.greenSeconds = Math.min(targetPhase.maxGreenSeconds, targetPhase.greenSeconds + 14);
    node.activePhaseIndex = maxIdx;
    node.signalColor = 'GREEN';
    node.remainingSeconds = Math.max(node.remainingSeconds, 24);
    node.flushRemainingSeconds = 20;

    this.addEvent(
      'success',
      `Descarga rápida activada en ${node.code}: prioridad a "${targetPhase.name}" (+14s verde).`,
      node.id
    );
    this.recomputeMetrics(this.lastThroughputVehPerHour);
    return structuredClone(node);
  }

  public setMode(mode: ControlMode, corridor?: GreenWaveCorridorId): void {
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
        node.activePhaseIndex = cfg.favoredPhaseIndex;
        node.signalColor = 'GREEN';
        node.remainingSeconds = node.phases[cfg.favoredPhaseIndex].greenSeconds;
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
        'Modo Adaptativo IA activado: reparto dinámico por presión de colas en tiempo real.'
      );
    } else {
      this.addEvent('info', 'Modo Manual activado: control directo por operador.');
    }

    this.recomputeMetrics(this.lastThroughputVehPerHour);
  }

  public setScenario(scenario: TrafficScenarioId, speedMultiplier?: 1 | 2 | 5): void {
    this.scenario = scenario;
    if (speedMultiplier) {
      this.speedMultiplier = speedMultiplier;
    }
    const profile = SCENARIO_PROFILES[scenario];
    this.baselineAvgWait =
      scenario === 'night-flow' ? 24 : scenario === 'rain-incident' ? 58 : 52;
    this.addEvent('warning', `Escenario cambiado a "${profile.label}".`);
    this.recomputeMetrics(this.lastThroughputVehPerHour);
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
  }

  public setSpeedMultiplier(speed: 1 | 2 | 5): void {
    this.speedMultiplier = speed;
  }

  public optimizeBottlenecks(): { updatedCount: number; message: string } {
    let updatedCount = 0;
    for (const node of this.intersections) {
      const before = node.phases.map((p) => p.greenSeconds).join('/');
      this.rebalanceAdaptiveNode(node);
      // Also jump immediately to the most congested phase if node is a bottleneck
      if (node.isBottleneck) {
        let maxIdx = 0;
        node.phases.forEach((p, idx) => {
          if (p.queueVehicles > node.phases[maxIdx].queueVehicles) {
            maxIdx = idx;
          }
        });
        node.activePhaseIndex = maxIdx;
        node.signalColor = 'GREEN';
        node.remainingSeconds = node.phases[maxIdx].greenSeconds;
        node.flushRemainingSeconds = 12;
      }
      const after = node.phases.map((p) => p.greenSeconds).join('/');
      if (before !== after || node.isBottleneck) {
        updatedCount++;
      }
    }

    this.mode = 'adaptive';
    const message = `Optimización global aplicada sobre ${updatedCount} intersecciones críticas de Palma.`;
    this.addEvent('success', message);
    this.recomputeMetrics(this.lastThroughputVehPerHour);
    this.pushHistoryPoint();
    return { updatedCount, message };
  }

  public applyGoogleDelayFactors(factorsBySegmentId: Record<string, number>): void {
    for (const seg of this.segments) {
      const factor = factorsBySegmentId[seg.id];
      if (typeof factor === 'number' && Number.isFinite(factor)) {
        seg.googleDelayFactor = clamp(factor, 0.7, 2.5);
      }
    }
    this.googleTrafficSyncedAt = nowTimeLabel();
    this.addEvent(
      'info',
      'Telemetría de Google Routes API sincronizada con los corredores de Palma.'
    );
    this.recomputeMetrics(this.lastThroughputVehPerHour);
  }

  private rebalanceAdaptiveNode(node: IntersectionNode): void {
    const profile = SCENARIO_PROFILES[this.scenario];
    const scale = profile.inflowMultipliers[node.id] ?? 1.0;

    // Pressure score = current queue + weighted ambient demand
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

  private recomputeMetrics(throughputVehPerHour: number): void {
    for (const node of this.intersections) {
      const totalQueue = node.phases.reduce((acc, p) => acc + p.queueVehicles, 0);
      const totalCycle =
        node.phases.reduce((acc, p) => acc + p.greenSeconds + AMBER_DURATION_SEC, 0) || 60;

      // Webster-inspired saturation & average delay approximation
      const maxQueue = Math.max(...node.phases.map((p) => p.queueVehicles));
      const weightedCapacity = node.phases.reduce(
        (acc, p) => acc + (p.greenSeconds / totalCycle) * p.outflowPerMin,
        0
      );
      const demand = node.phases.reduce(
        (acc, p) =>
          acc + p.inflowPerMin * (SCENARIO_PROFILES[this.scenario].inflowMultipliers[node.id] ?? 1),
        0
      );

      const flowRatio = clamp(demand / Math.max(1, weightedCapacity), 0.15, 1.35);
      const queuePressure = clamp(totalQueue / 75, 0, 1.2);
      const saturationPct = Math.round(clamp((flowRatio * 0.45 + queuePressure * 0.55) * 88, 12, 99));
      const avgWaitSeconds = Math.round(
        clamp(10 + saturationPct * 0.55 + (maxQueue > 25 ? (maxQueue - 25) * 0.6 : 0), 8, 115)
      );

      node.totalQueue = Math.round(totalQueue);
      node.saturationPct = saturationPct;
      node.avgWaitSeconds = avgWaitSeconds;
      node.isBottleneck = saturationPct >= 72 || maxQueue >= 26;
    }

    for (const seg of this.segments) {
      const fromNode = this.intersections.find((n) => n.id === seg.fromId);
      const toNode = this.intersections.find((n) => n.id === seg.toId);
      const endSat = toNode ? toNode.saturationPct : 50;
      const startSat = fromNode ? fromNode.saturationPct : 50;
      const googleFactor = seg.googleDelayFactor ?? 1.0;

      const loadPct = Math.round(clamp((startSat * 0.35 + endSat * 0.65) * googleFactor, 12, 99));
      seg.currentLoadPct = loadPct;
      const speedFactor = clamp(1 - (loadPct - 20) / 105, 0.22, 1.0);
      const baseFreeSpeed = seg.id === 'seg-valldemossa-arago' ? 80 : 48;
      seg.avgSpeedKmh = Math.round(baseFreeSpeed * speedFactor);
      seg.travelTimeSec = Math.round(seg.freeFlowTimeSec / speedFactor);
    }

    this.lastThroughputVehPerHour = throughputVehPerHour;
  }

  private computeKpis() {
    const count = this.intersections.length || 1;
    const avgWaitSeconds = Math.round(
      this.intersections.reduce((acc, n) => acc + n.avgWaitSeconds, 0) / count
    );
    const networkSaturationPct = Math.round(
      this.intersections.reduce((acc, n) => acc + n.saturationPct, 0) / count
    );
    const activeBottlenecks = this.intersections.filter((n) => n.isBottleneck).length;
    const totalQueuedVehicles = this.intersections.reduce((acc, n) => acc + n.totalQueue, 0);

    // Estimate CO2 reduction vs unoptimized baseline delay
    const waitImprovement = Math.max(0, this.baselineAvgWait - avgWaitSeconds);
    const estimatedCo2SavedKgPerHour = Math.round(waitImprovement * 6.4);

    return {
      avgWaitSeconds,
      networkSaturationPct,
      throughputVehPerHour: this.lastThroughputVehPerHour,
      activeBottlenecks,
      totalQueuedVehicles,
      estimatedCo2SavedKgPerHour,
      history: [...this.history],
    };
  }

  private pushHistoryPoint(): void {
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

  private addEvent(
    severity: TrafficEvent['severity'],
    message: string,
    intersectionId?: string
  ): void {
    this.events.unshift({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: nowTimeLabel(),
      severity,
      intersectionId,
      message,
    });
    if (this.events.length > EVENT_LIMIT) {
      this.events.length = EVENT_LIMIT;
    }
  }
}
