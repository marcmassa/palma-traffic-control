import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Flame,
  GitFork,
  RotateCcw,
  Signpost,
  Zap,
} from 'lucide-react';
import type {
  ActuationParams,
  CorridorSegment,
  DynamicMessagePanel,
  IntersectionNode,
  KpiPoint,
  SwitchReason,
  TrafficEvent,
} from '../../../shared/types';

export type InspectorTab = 'signals' | 'panels' | 'activity';

interface IntersectionInspectorProps {
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  intersections: IntersectionNode[];
  segments: CorridorSegment[];
  panels: DynamicMessagePanel[];
  /** Vehicles waiting to enter the network by origin id (FEAT-002 flow model). */
  originQueues?: Record<string, number>;
  selectedNode: IntersectionNode;
  selectedPanelId: string | null;
  history: KpiPoint[];
  events: TrafficEvent[];
  onSelectIntersection: (id: string) => void;
  onSelectPanel: (panelId: string) => void;
  onUpdateTiming: (
    id: string,
    payload: {
      phaseDurations?: Record<string, number>;
      cycleOffsetSeconds?: number;
      activePhaseIndex?: number;
    } & Partial<ActuationParams>
  ) => Promise<void>;
  onFlushBottleneck: (id: string) => Promise<void>;
  onUpdatePanel: (
    panelId: string,
    payload: { diversionPct?: number; autoBalance?: boolean }
  ) => Promise<void>;
  onAutoOverflowPanels: () => Promise<void>;
}

/** Actuation defaults and ranges (FEAT-003 R12; the server clamps as well). */
const DEFAULT_ACTUATION: ActuationParams = { gapSec: 3, allRedSec: 2, maxRedSec: 120 };
const ACTUATION_INPUTS: Array<{ key: keyof ActuationParams; label: string; min: number; max: number }> = [
  { key: 'gapSec', label: 'Gap (paso libre)', min: 1, max: 10 },
  { key: 'allRedSec', label: 'Todo rojo', min: 0, max: 5 },
  { key: 'maxRedSec', label: 'Rojo máximo', min: 30, max: 300 },
];

const SWITCH_REASON_LABELS: Record<SwitchReason, string> = {
  fixed: 'tiempo fijo',
  'gap-out': 'gap-out (sin llegadas)',
  'max-out': 'verde máximo',
  skip: 'fase vacía saltada',
  'max-red': 'rojo máximo alcanzado',
  pressure: 'mayor presión',
  manual: 'orden del operador',
};

function saturationBadgeClass(sat: number): string {
  if (sat >= 72) return 'badge badge-red';
  if (sat >= 55) return 'badge badge-amber';
  return 'badge badge-green';
}

export function IntersectionInspector({
  activeTab,
  onTabChange,
  intersections,
  segments,
  panels,
  originQueues,
  selectedNode,
  selectedPanelId,
  history,
  events,
  onSelectIntersection,
  onSelectPanel,
  onUpdateTiming,
  onFlushBottleneck,
  onUpdatePanel,
  onAutoOverflowPanels,
}: IntersectionInspectorProps) {
  const [draftDurations, setDraftDurations] = useState<Record<string, number>>({});
  const [draftOffset, setDraftOffset] = useState<number>(selectedNode.cycleOffsetSeconds);
  const actuation = selectedNode.actuation ?? DEFAULT_ACTUATION;
  const [draftActuation, setDraftActuation] = useState<ActuationParams>(actuation);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const map: Record<string, number> = {};
    for (const p of selectedNode.phases) {
      map[p.id] = p.greenSeconds;
    }
    setDraftDurations(map);
    setDraftOffset(selectedNode.cycleOffsetSeconds);
  }, [selectedNode.id, selectedNode.cycleOffsetSeconds, selectedNode.phases]);

  useEffect(() => {
    setDraftActuation(actuation);
  }, [selectedNode.id, actuation.gapSec, actuation.allRedSec, actuation.maxRedSec]);

  const ranked = [...intersections].sort((a, b) => b.saturationPct - a.saturationPct);

  async function handleSaveTimings() {
    setSaving(true);
    try {
      await onUpdateTiming(selectedNode.id, {
        phaseDurations: draftDurations,
        cycleOffsetSeconds: draftOffset,
        ...draftActuation,
      });
    } finally {
      setSaving(false);
    }
  }

  const sparkWidth = 340;
  const sparkHeight = 56;
  const waitValues = history.map((h) => h.avgWaitSeconds);
  const minWait = Math.min(...waitValues, 10);
  const maxWait = Math.max(...waitValues, minWait + 15);
  const sparkPoints = history
    .map((pt, idx) => {
      const x = history.length <= 1 ? sparkWidth : (idx / (history.length - 1)) * sparkWidth;
      const y =
        sparkHeight -
        ((pt.avgWaitSeconds - minWait) / Math.max(1, maxWait - minWait)) * (sparkHeight - 10) -
        5;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <aside className="inspector-sidebar" aria-label="Panel de cuellos de botella, semáforos y PMV">
      <div className="inspector-tabs" role="tablist" aria-label="Secciones de control">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'signals'}
          className="inspector-tab-btn"
          onClick={() => onTabChange('signals')}
        >
          <AlertTriangle size={13} aria-hidden="true" />
          Semáforos
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'panels'}
          className="inspector-tab-btn"
          onClick={() => onTabChange('panels')}
        >
          <Signpost size={13} aria-hidden="true" />
          Paneles PMV
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'activity'}
          className="inspector-tab-btn"
          onClick={() => onTabChange('activity')}
        >
          <Activity size={13} aria-hidden="true" />
          Evolución
        </button>
      </div>

      {activeTab === 'signals' && (
        <>
          <section className="panel-card">
            <div className="panel-header">
              <h2 className="panel-title">
                <AlertTriangle size={16} color="#f59e0b" aria-hidden="true" />
                Nodos y Accesos a Palma
              </h2>
              <span className="badge badge-red">
                {intersections.filter((n) => n.isBottleneck).length} críticos
              </span>
            </div>

            <ul className="bottleneck-list" style={{ maxBlockSize: 220, overflowY: 'auto' }}>
              {ranked.map((node) => (
                <li key={node.id}>
                  <button
                    type="button"
                    className={`bottleneck-row ${node.id === selectedNode.id ? 'active' : ''}`}
                    onClick={() => onSelectIntersection(node.id)}
                  >
                    <span className={saturationBadgeClass(node.saturationPct)}>
                      {node.saturationPct}%
                    </span>
                    <span style={{ minInlineSize: 0 }}>
                      <span className="bottleneck-name" style={{ display: 'block' }}>
                        {node.code} · {node.name}
                      </span>
                      <span className="bottleneck-meta">
                        {node.kind === 'island-gateway' ? 'Acceso Insular' : 'Cruce Urbano'} · Cola:{' '}
                        {node.totalQueue} veh
                      </span>
                    </span>
                    <ArrowRight size={14} color="#64748b" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section className="panel-card">
            <div className="panel-header">
              <h2 className="panel-title">
                {selectedNode.code} · {selectedNode.name}
              </h2>
              <span className={saturationBadgeClass(selectedNode.saturationPct)}>
                {selectedNode.isBottleneck ? 'SATURADO' : 'ESTABLE'}
              </span>
            </div>

            <p className="field-hint">{selectedNode.description}</p>

            <div className="signal-head-box">
              <div>
                <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>Fase activa</div>
                <div style={{ fontSize: '0.84rem', fontWeight: 700 }}>
                  {selectedNode.phases[selectedNode.activePhaseIndex]?.name}
                </div>
                <div
                  style={{
                    fontSize: '0.72rem',
                    color: 'var(--accent-cyan)',
                    fontFamily: 'var(--font-mono)',
                  }}
                >
                  Restan {selectedNode.remainingSeconds}s
                  {selectedNode.flushRemainingSeconds > 0
                    ? ` · Descarga activa (${selectedNode.flushRemainingSeconds}s)`
                    : ''}
                  {selectedNode.signalColor === 'ALL_RED' ? ' · Todo rojo' : ''}
                </div>
                {selectedNode.lastSwitchReason && (
                  <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
                    Último cambio: {SWITCH_REASON_LABELS[selectedNode.lastSwitchReason]}
                  </div>
                )}
              </div>

              <div
                className="traffic-light-housing"
                role="img"
                aria-label={`Semáforo en ${selectedNode.signalColor === 'ALL_RED' ? 'TODO ROJO' : selectedNode.signalColor}`}
              >
                <span
                  className={`bulb red ${selectedNode.signalColor === 'RED' || selectedNode.signalColor === 'ALL_RED' ? 'lit' : ''}`}
                />
                <span className={`bulb amber ${selectedNode.signalColor === 'AMBER' ? 'lit' : ''}`} />
                <span className={`bulb green ${selectedNode.signalColor === 'GREEN' ? 'lit' : ''}`} />
              </div>
            </div>

            <button
              type="button"
              className="btn btn-amber"
              onClick={() => onFlushBottleneck(selectedNode.id)}
            >
              <Flame size={15} aria-hidden="true" />
              Descarga Rápida de Cuello de Botella (+14s verde)
            </button>

            <NodeFlowSummary node={selectedNode} segments={segments} originQueues={originQueues} />

            {selectedNode.phases.map((phase, idx) => {
              const isActive = idx === selectedNode.activePhaseIndex;
              const pct = Math.min(100, Math.round((phase.queueVehicles / 60) * 100));
              const barColor = pct >= 70 ? '#ef4444' : pct >= 45 ? '#f59e0b' : '#22c55e';
              const greenVal = draftDurations[phase.id] ?? phase.greenSeconds;
              const redWait = selectedNode.redWaitSeconds?.[idx] ?? 0;
              const redPct = Math.min(100, Math.round((redWait / actuation.maxRedSec) * 100));
              const sliderId = `slider-${selectedNode.id}-${phase.id}`;

              return (
                <div key={phase.id} className={`phase-box ${isActive ? 'active-phase' : ''}`}>
                  <div className="panel-header">
                    <div>
                      <div style={{ fontSize: '0.78rem', fontWeight: 700 }}>{phase.name}</div>
                      <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
                        {phase.directionLabel} · Cola: {Math.round(phase.queueVehicles)} veh
                      </div>
                    </div>
                    <button
                      type="button"
                      className={`btn ${isActive ? 'btn-green' : ''}`}
                      style={{ minBlockSize: 28, padding: '0.2rem 0.5rem', fontSize: '0.72rem' }}
                      onClick={() => onUpdateTiming(selectedNode.id, { activePhaseIndex: idx })}
                    >
                      <Zap size={12} aria-hidden="true" />
                      {isActive ? 'En Verde' : 'Priorizar'}
                    </button>
                  </div>

                  <div className="queue-bar-track" aria-hidden="true">
                    <div
                      className="queue-bar-fill"
                      style={{ inlineSize: `${pct}%`, background: barColor }}
                    />
                  </div>

                  {redWait > 0 && (
                    <div style={{ fontSize: '0.68rem', color: 'var(--text-secondary)' }}>
                      Espera en rojo: {redWait}s / {actuation.maxRedSec}s
                      <div
                        className="queue-bar-track"
                        role="meter"
                        aria-label={`Espera en rojo de ${phase.name}`}
                        aria-valuemin={0}
                        aria-valuemax={actuation.maxRedSec}
                        aria-valuenow={redWait}
                      >
                        <div
                          className="queue-bar-fill"
                          style={{ inlineSize: `${redPct}%`, background: redPct >= 80 ? '#ef4444' : '#f59e0b' }}
                        />
                      </div>
                    </div>
                  )}

                  <div className="slider-row">
                    <label htmlFor={sliderId}>Verde:</label>
                    <input
                      id={sliderId}
                      type="range"
                      min={phase.minGreenSeconds}
                      max={phase.maxGreenSeconds}
                      value={greenVal}
                      onChange={(e) =>
                        setDraftDurations((prev) => ({
                          ...prev,
                          [phase.id]: Number(e.target.value),
                        }))
                      }
                    />
                    <span
                      style={{ fontFamily: 'var(--font-mono)', minInlineSize: 34, textAlign: 'end' }}
                    >
                      {greenVal}s
                    </span>
                  </div>
                </div>
              );
            })}

            <div className="slider-row">
              <label htmlFor={`offset-${selectedNode.id}`}>Desfase ciclo:</label>
              <input
                id={`offset-${selectedNode.id}`}
                type="range"
                min={0}
                max={90}
                value={draftOffset}
                onChange={(e) => setDraftOffset(Number(e.target.value))}
              />
              <span style={{ fontFamily: 'var(--font-mono)', minInlineSize: 34, textAlign: 'end' }}>
                {draftOffset}s
              </span>
            </div>

            {ACTUATION_INPUTS.map(({ key, label, min, max }) => (
              <div className="slider-row" key={key}>
                <label htmlFor={`${key}-${selectedNode.id}`}>{label}:</label>
                <input
                  id={`${key}-${selectedNode.id}`}
                  type="range"
                  min={min}
                  max={max}
                  value={draftActuation[key]}
                  onChange={(e) => setDraftActuation((prev) => ({ ...prev, [key]: Number(e.target.value) }))}
                />
                <span style={{ fontFamily: 'var(--font-mono)', minInlineSize: 34, textAlign: 'end' }}>
                  {draftActuation[key]}s
                </span>
              </div>
            ))}

            <button
              type="button"
              className="btn btn-primary"
              disabled={saving}
              onClick={handleSaveTimings}
            >
              <RotateCcw size={14} aria-hidden="true" />
              {saving ? 'Aplicando...' : 'Aplicar Tiempos al Cruce'}
            </button>
          </section>
        </>
      )}

      {activeTab === 'panels' && (
        <section className="panel-card">
          <div className="panel-header">
            <h2 className="panel-title">
              <GitFork size={16} color="#22d3ee" aria-hidden="true" />
              Paneles PMV · Desvío de Carga
            </h2>
            <span className="badge badge-amber">
              {panels.filter((p) => p.diversionPct > 0).length} activos
            </span>
          </div>

          <p className="field-hint">
            Redirige parte del flujo de entrada hacia <strong>Ma-30 Segon Cinturó</strong>,{' '}
            <strong>Ma-20</strong> o corredores paralelos antes de que sature los accesos de Palma.
          </p>

          <button type="button" className="btn btn-primary" onClick={onAutoOverflowPanels}>
            <GitFork size={15} aria-hidden="true" />
            Auto-Desbordar Carga en Toda la Isla
          </button>

          {panels.map((panel) => {
            const primSeg = segments.find((s) => s.id === panel.primarySegmentId);
            const altSeg = segments.find((s) => s.id === panel.alternativeSegmentId);
            const sliderId = `pmv-slider-${panel.id}`;
            const autoId = `pmv-auto-${panel.id}`;

            return (
              <article
                key={panel.id}
                className={`pmv-card ${panel.id === selectedPanelId ? 'selected' : ''}`}
                onClick={() => onSelectPanel(panel.id)}
              >
                <div className="panel-header">
                  <div>
                    <div style={{ fontSize: '0.8rem', fontWeight: 700 }}>
                      {panel.code} · {panel.name}
                    </div>
                    <div style={{ fontSize: '0.69rem', color: 'var(--text-secondary)' }}>
                      {panel.locationName}
                    </div>
                  </div>
                  <span
                    className={`badge ${panel.diversionPct > 0 ? 'badge-amber' : 'badge-green'}`}
                  >
                    {panel.diversionPct}% desvío
                  </span>
                </div>

                <div className="pmv-led-sign" aria-label={`Mensaje en panel ${panel.code}`}>
                  {panel.activeMessage}
                </div>

                <div className="pmv-route-compare">
                  <div className="pmv-route-box">
                    <div style={{ color: 'var(--text-secondary)' }}>Ruta principal</div>
                    <div style={{ fontWeight: 600 }}>{panel.primaryLabel}</div>
                    <div style={{ fontFamily: 'var(--font-mono)', color: '#fca5a5' }}>
                      Carga: {primSeg?.currentLoadPct ?? 0}% · {primSeg?.avgSpeedKmh ?? 0} km/h
                    </div>
                    {primSeg?.liveDurationSec !== undefined && (
                      <div style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)' }}>
                        Google: {Math.round(primSeg.liveDurationSec / 60)} min (libre{' '}
                        {Math.round((primSeg.staticDurationSec ?? 0) / 60)} min)
                      </div>
                    )}
                  </div>
                  <div className="pmv-route-box">
                    <div style={{ color: 'var(--text-secondary)' }}>Ruta alternativa</div>
                    <div style={{ fontWeight: 600 }}>{panel.alternativeLabel}</div>
                    <div style={{ fontFamily: 'var(--font-mono)', color: '#67e8f9' }}>
                      Carga: {altSeg?.currentLoadPct ?? 0}% · {altSeg?.avgSpeedKmh ?? 0} km/h
                    </div>
                    {altSeg?.liveDurationSec !== undefined && (
                      <div style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)' }}>
                        Google: {Math.round(altSeg.liveDurationSec / 60)} min (libre{' '}
                        {Math.round((altSeg.staticDurationSec ?? 0) / 60)} min)
                      </div>
                    )}
                  </div>
                </div>

                <div className="slider-row">
                  <label htmlFor={sliderId}>Desvío:</label>
                  <input
                    id={sliderId}
                    type="range"
                    min={0}
                    max={panel.maxDiversionPct}
                    step={5}
                    value={panel.diversionPct}
                    onChange={(e) =>
                      onUpdatePanel(panel.id, {
                        diversionPct: Number(e.target.value),
                        autoBalance: false,
                      })
                    }
                  />
                  <span style={{ fontFamily: 'var(--font-mono)', minInlineSize: 34, textAlign: 'end' }}>
                    {panel.diversionPct}%
                  </span>
                </div>

                <div className="panel-header">
                  <label
                    htmlFor={autoId}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.4rem',
                      fontSize: '0.73rem',
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      id={autoId}
                      type="checkbox"
                      checked={panel.autoBalance}
                      onChange={(e) =>
                        onUpdatePanel(panel.id, { autoBalance: e.target.checked })
                      }
                    />
                    Auto-balanceo IA
                  </label>

                  {panel.recommendedDiversionPct > 0 &&
                    panel.recommendedDiversionPct !== panel.diversionPct && (
                      <button
                        type="button"
                        className="btn btn-amber"
                        style={{ minBlockSize: 26, padding: '0.15rem 0.5rem', fontSize: '0.7rem' }}
                        onClick={(e) => {
                          e.stopPropagation();
                          onUpdatePanel(panel.id, {
                            diversionPct: panel.recommendedDiversionPct,
                          });
                        }}
                      >
                        Aplicar sugerido ({panel.recommendedDiversionPct}%)
                      </button>
                    )}
                </div>
              </article>
            );
          })}
        </section>
      )}

      {activeTab === 'activity' && (
        <section className="panel-card">
          <div className="panel-header">
            <h2 className="panel-title">
              <Activity size={15} color="#22d3ee" aria-hidden="true" />
              Evolución de Espera Media
            </h2>
            <span
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: '0.75rem',
                color: 'var(--accent-cyan)',
              }}
            >
              {waitValues[waitValues.length - 1] ?? 0}s actual
            </span>
          </div>

          <svg
            viewBox={`0 0 ${sparkWidth} ${sparkHeight}`}
            style={{ inlineSize: '100%', blockSize: 56, background: '#080d17', borderRadius: 6 }}
            role="img"
            aria-label={`Gráfico de evolución de espera media: último valor ${
              waitValues[waitValues.length - 1] ?? 0
            } segundos`}
          >
            <title>Tendencia de espera media en la red insular de Mallorca</title>
            {history.length > 1 && (
              <polyline
                fill="none"
                stroke="#22d3ee"
                strokeWidth="2.2"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={sparkPoints}
              />
            )}
          </svg>

          <h3 style={{ margin: '0.2rem 0 0', fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
            Registro de Operaciones Insulares
          </h3>
          <ul className="events-list" style={{ maxBlockSize: 420 }}>
            {events.map((ev) => (
              <li key={ev.id} className={`event-item ${ev.severity}`}>
                <span className="event-time">{ev.timestamp}</span>
                <span>{ev.message}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </aside>
  );
}

/** Read-only flow model view of a node: link occupancy and origin entry queues (FEAT-002). */
function NodeFlowSummary({
  node,
  segments,
  originQueues,
}: {
  node: IntersectionNode;
  segments: CorridorSegment[];
  originQueues?: Record<string, number>;
}) {
  const links = segments.filter(
    (s) => (s.fromId === node.id || s.toId === node.id) && s.occupancyPct !== undefined
  );
  const entryQueue = node.phases.reduce(
    (acc, _p, idx) => acc + (originQueues?.[`local:${node.id}:${idx}`] ?? 0),
    0
  );
  if (links.length === 0 && entryQueue === 0) return null;
  return (
    <div className="phase-box" aria-label="Ocupación de tramos y colas de entrada">
      <div style={{ fontSize: '0.78rem', fontWeight: 700 }}>Tramos y colas de entrada</div>
      <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
        En espera para entrar: {Math.round(entryQueue)} veh
      </div>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, fontSize: '0.7rem' }}>
        {links.map((s) => (
          <li key={s.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ minInlineSize: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {s.toId === node.id ? '→' : '←'} {s.name}
            </span>
            <span style={{ fontFamily: 'var(--font-mono)', whiteSpace: 'nowrap' }}>
              {Math.round(s.occupancyPct ?? 0)}% · {Math.round(s.vehiclesOnLink ?? 0)}/
              {s.storageVeh ?? '?'} veh
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
