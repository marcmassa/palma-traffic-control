import { useEffect, useState } from 'react';
import { Activity, AlertTriangle, ArrowRight, Flame, RotateCcw, Zap } from 'lucide-react';
import type { IntersectionNode, KpiPoint, TrafficEvent } from '../../../shared/types';

interface IntersectionInspectorProps {
  intersections: IntersectionNode[];
  selectedNode: IntersectionNode;
  history: KpiPoint[];
  events: TrafficEvent[];
  onSelectIntersection: (id: string) => void;
  onUpdateTiming: (
    id: string,
    payload: {
      phaseDurations?: Record<string, number>;
      cycleOffsetSeconds?: number;
      activePhaseIndex?: number;
    }
  ) => Promise<void>;
  onFlushBottleneck: (id: string) => Promise<void>;
}

function saturationBadgeClass(sat: number): string {
  if (sat >= 72) return 'badge badge-red';
  if (sat >= 55) return 'badge badge-amber';
  return 'badge badge-green';
}

export function IntersectionInspector({
  intersections,
  selectedNode,
  history,
  events,
  onSelectIntersection,
  onUpdateTiming,
  onFlushBottleneck,
}: IntersectionInspectorProps) {
  const [draftDurations, setDraftDurations] = useState<Record<string, number>>({});
  const [draftOffset, setDraftOffset] = useState<number>(selectedNode.cycleOffsetSeconds);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const map: Record<string, number> = {};
    for (const p of selectedNode.phases) {
      map[p.id] = p.greenSeconds;
    }
    setDraftDurations(map);
    setDraftOffset(selectedNode.cycleOffsetSeconds);
  }, [selectedNode.id, selectedNode.cycleOffsetSeconds, selectedNode.phases]);

  const ranked = [...intersections].sort((a, b) => b.saturationPct - a.saturationPct);

  async function handleSaveTimings() {
    setSaving(true);
    try {
      await onUpdateTiming(selectedNode.id, {
        phaseDurations: draftDurations,
        cycleOffsetSeconds: draftOffset,
      });
    } finally {
      setSaving(false);
    }
  }

  // Build SVG sparkline path for average wait time
  const sparkWidth = 340;
  const sparkHeight = 56;
  const waitValues = history.map((h) => h.avgWaitSeconds);
  const minWait = Math.min(...waitValues, 10);
  const maxWait = Math.max(...waitValues, minWait + 15);
  const sparkPoints = history
    .map((pt, idx) => {
      const x = history.length <= 1 ? sparkWidth : (idx / (history.length - 1)) * sparkWidth;
      const y =
        sparkHeight - ((pt.avgWaitSeconds - minWait) / Math.max(1, maxWait - minWait)) * (sparkHeight - 10) - 5;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <aside className="inspector-sidebar" aria-label="Panel de cuellos de botella y semáforos">
      {/* Bottlenecks Ranked Card */}
      <section className="panel-card">
        <div className="panel-header">
          <h2 className="panel-title">
            <AlertTriangle size={16} color="#f59e0b" aria-hidden="true" />
            Cuellos de Botella en Palma
          </h2>
          <span className="badge badge-red">
            {intersections.filter((n) => n.isBottleneck).length} críticos
          </span>
        </div>

        <ul className="bottleneck-list">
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
                    Cola: {node.totalQueue} veh · Espera: {node.avgWaitSeconds}s
                  </span>
                </span>
                <ArrowRight size={14} color="#64748b" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      </section>

      {/* Selected Intersection Signal Controller */}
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
            <div style={{ fontSize: '0.72rem', color: 'var(--accent-cyan)', fontFamily: 'var(--font-mono)' }}>
              Restan {selectedNode.remainingSeconds}s
              {selectedNode.flushRemainingSeconds > 0
                ? ` · Descarga activa (${selectedNode.flushRemainingSeconds}s)`
                : ''}
            </div>
          </div>

          <div
            className="traffic-light-housing"
            role="img"
            aria-label={`Semáforo en ${selectedNode.signalColor}`}
          >
            <span className={`bulb red ${selectedNode.signalColor === 'RED' ? 'lit' : ''}`} />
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

        {selectedNode.phases.map((phase, idx) => {
          const isActive = idx === selectedNode.activePhaseIndex;
          const pct = Math.min(100, Math.round((phase.queueVehicles / 60) * 100));
          const barColor = pct >= 70 ? '#ef4444' : pct >= 45 ? '#f59e0b' : '#22c55e';
          const greenVal = draftDurations[phase.id] ?? phase.greenSeconds;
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
                  onClick={() =>
                    onUpdateTiming(selectedNode.id, { activePhaseIndex: idx })
                  }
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
                <span style={{ fontFamily: 'var(--font-mono)', minInlineSize: 34, textAlign: 'end' }}>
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

      {/* Trend Sparkline & Event Log */}
      <section className="panel-card">
        <div className="panel-header">
          <h2 className="panel-title">
            <Activity size={15} color="#22d3ee" aria-hidden="true" />
            Evolución de Espera Media
          </h2>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.75rem', color: 'var(--accent-cyan)' }}>
            {waitValues[waitValues.length - 1] ?? 0}s actual
          </span>
        </div>

        <svg
          viewBox={`0 0 ${sparkWidth} ${sparkHeight}`}
          style={{ inlineSize: '100%', blockSize: 56, background: '#080d17', borderRadius: 6 }}
          role="img"
          aria-label={`Gráfico de evolución de espera media: último valor ${waitValues[waitValues.length - 1] ?? 0} segundos`}
        >
          <title>Tendencia de espera media en la red de Palma</title>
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
          Registro de Operaciones
        </h3>
        <ul className="events-list">
          {events.map((ev) => (
            <li key={ev.id} className={`event-item ${ev.severity}`}>
              <span className="event-time">{ev.timestamp}</span>
              <span>{ev.message}</span>
            </li>
          ))}
        </ul>
      </section>
    </aside>
  );
}
