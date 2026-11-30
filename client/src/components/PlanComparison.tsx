/** @jsxRuntime automatic @jsxImportSource react */
import { type CSSProperties, useState } from 'react';
import type {
  AutopilotStatus,
  IntersectionNode,
  PlanAction,
  PlanGroup,
  PlannerState,
  RunMetrics,
  ScheduledPlan,
} from '../../../shared/types';

/** FEAT-006 R6: candidate plans per predicted bottleneck, compared with doing nothing. */

export interface MetricDelta {
  score: number;
  delayVehH: number;
  originQueueVehH: number;
  avgWaitSec: number;
  peakQueue: number;
  throughputVehH: number;
}

export interface ComparisonRow {
  planId: string;
  rank: number;
  label: string;
  actions: string[];
  metrics: RunMetrics;
  /** Candidate − baseline (negative cost = better). */
  delta: MetricDelta;
  improvementPct: number;
  recommended: boolean;
  /** FEAT-012 R9: delay inside / outside the bottleneck's congested area (veh·h), when evaluated. */
  areaDelayVehH?: number;
  outsideDelayVehH?: number;
  /** FEAT-012 R8: improvement of a diversion over the best plan without one (%). */
  vsBestNonDiversionPct?: number;
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/** Plain-language summary of one action. */
export function describeAction(a: PlanAction, nodeName: (id: string) => string = (id) => id): string {
  switch (a.kind) {
    case 'signal-plan': {
      if (a.mode) return `Modo ${a.mode} en toda la red`;
      const greens = Object.entries(a.greens)
        .map(([phase, sec]) => `${phase.split('-').pop()} ${sec}s`)
        .join(', ');
      return a.flush ? `Descarga rápida en ${nodeName(a.nodeId)} (${greens})` : `Verdes de ${nodeName(a.nodeId)}: ${greens}`;
    }
    case 'green-wave':
      return `Onda verde ${a.corridorId}`;
    case 'diversion':
      if (a.areaBottleneckId) return `Desvío por PMV alrededor del área congestionada de ${nodeName(a.areaBottleneckId)}`;
      return a.panels
        ? `PMV ${a.panels.map((p) => `${p.panelId} ${p.diversionPct}%`).join(', ')}`
        : `Plan de desvío FEAT-004 sobre ${a.targetLinkId ?? a.planId}`;
    case 'metering':
      return `Regular ${a.originId} a ${a.maxVehPerMin} veh/min`;
  }
}

/** Rows of the comparison table, in rank order, with deltas against the baseline (R6). */
export function comparisonRows(group: PlanGroup, intersections: IntersectionNode[] = []): ComparisonRow[] {
  const names = new Map(intersections.map((n) => [n.id, n.code]));
  const nodeName = (id: string) => names.get(id) ?? id;
  const b = group.baseline;
  return [...group.results]
    .sort((x, y) => x.rank - y.rank)
    .map((res) => {
      const plan = group.candidates.find((c) => c.id === res.planId);
      const m = res.metrics;
      return {
        planId: res.planId,
        rank: res.rank,
        label: plan?.label ?? res.planId,
        actions: (plan?.actions ?? []).map((a) => describeAction(a, nodeName)),
        metrics: m,
        delta: {
          score: r1(m.score - b.score),
          delayVehH: r1(m.delayVehH - b.delayVehH),
          originQueueVehH: r1(m.originQueueVehH - b.originQueueVehH),
          avgWaitSec: Math.round(m.avgWaitSec - b.avgWaitSec),
          peakQueue: Math.round(m.peakQueue - b.peakQueue),
          throughputVehH: Math.round(m.throughputVehH - b.throughputVehH),
        },
        improvementPct: res.improvementPct,
        recommended: res.recommended,
        ...(res.areaDelayVehH !== undefined ? { areaDelayVehH: res.areaDelayVehH } : {}),
        ...(res.outsideDelayVehH !== undefined ? { outsideDelayVehH: res.outsideDelayVehH } : {}),
        ...(res.vsBestNonDiversionPct !== undefined ? { vsBestNonDiversionPct: res.vsBestNonDiversionPct } : {}),
      };
    });
}

const signed = (v: number, unit = '') => `${v > 0 ? '+' : ''}${v}${unit}`;

interface PlanComparisonProps {
  planner?: PlannerState;
  autopilot?: AutopilotStatus;
  intersections: IntersectionNode[];
  simDateTime?: string;
  onApprove?: (planId: string) => Promise<void> | void;
  onSchedule?: (planId: string, startIso: string) => Promise<void> | void;
  onCancel?: (scheduledId: string) => Promise<void> | void;
  onToggleAutopilot?: (enabled: boolean) => Promise<void> | void;
}

const card: CSSProperties = {
  background: 'var(--bg-surface)',
  border: '1px solid var(--border-subtle)',
  borderRadius: 'var(--radius-md)',
  padding: '0.6rem 0.75rem',
  display: 'flex',
  flexDirection: 'column',
  gap: '0.45rem',
  minInlineSize: 0,
};
const small: CSSProperties = { fontSize: '0.72rem', color: 'var(--text-secondary)' };
const cell: CSSProperties = { padding: '0.2rem 0.35rem', textAlign: 'right', whiteSpace: 'nowrap' };
const input: CSSProperties = {
  background: 'var(--bg-elevated)',
  color: 'var(--text-primary)',
  border: '1px solid var(--border-subtle)',
  borderRadius: 'var(--radius-sm)',
  padding: '0.15rem 0.3rem',
  fontSize: '0.72rem',
  inlineSize: '5.5rem',
};

function deltaColor(v: number, lowerIsBetter = true): string {
  if (v === 0) return 'var(--text-secondary)';
  return (v < 0) === lowerIsBetter ? 'var(--signal-green)' : 'var(--signal-red)';
}

function ScheduledList({ title, items, onCancel }: { title: string; items: ScheduledPlan[]; onCancel?: (id: string) => void }) {
  if (items.length === 0) return null;
  return (
    <div>
      <strong style={{ fontSize: '0.75rem' }}>{title}</strong>
      <ul style={{ margin: 0, paddingInlineStart: '1rem', fontSize: '0.72rem' }}>
        {items.map((s) => (
          <li key={s.id} data-testid={`plan-${s.status}`}>
            {s.plan.label} · {s.status === 'scheduled' ? `a las ${s.startIso.slice(11, 16)}` : `hasta ${s.endsAtIso?.slice(11, 16) ?? '—'}`} · {s.operator}
            {onCancel && s.status === 'scheduled' && (
              <button type="button" className="btn" style={{ marginInlineStart: '0.4rem', fontSize: '0.68rem' }} onClick={() => onCancel(s.id)}>
                Cancelar
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function PlanComparison({
  planner,
  autopilot,
  intersections,
  simDateTime,
  onApprove,
  onSchedule,
  onCancel,
  onToggleAutopilot,
}: PlanComparisonProps) {
  const [error, setError] = useState<string | null>(null);
  const [times, setTimes] = useState<Record<string, string>>({});
  const guard = async (fn: () => Promise<void> | void) => {
    try {
      setError(null);
      await fn();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const groups = planner?.groups ?? [];
  const nodeName = (id: string) => intersections.find((n) => n.id === id)?.name ?? id;
  const datePart = simDateTime?.slice(0, 10) ?? '';
  const offsetPart = simDateTime && simDateTime.length > 19 ? simDateTime.slice(19) : '';

  return (
    <section aria-label="Planes de acción" style={{ ...card, marginBlockStart: '0.6rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
        <strong style={{ fontSize: '0.85rem' }}>Planes de acción · comparados con no hacer nada</strong>
        {autopilot && onToggleAutopilot && (
          <label style={{ ...small, display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
            <input
              type="checkbox"
              checked={autopilot.enabled}
              onChange={(e) => void guard(() => onToggleAutopilot(e.target.checked))}
            />
            Piloto automático
          </label>
        )}
      </div>
      {error && (
        <span role="alert" style={{ ...small, color: 'var(--signal-red)' }}>
          {error}
        </span>
      )}
      {groups.length === 0 && <span style={small}>Sin cuellos de botella previstos con planes evaluados.</span>}
      {groups.map((g) => {
        const rows = comparisonRows(g, intersections);
        const b = g.baseline;
        return (
          <div key={`${g.bottleneckNodeId}-${g.evaluatedAtSimSec}`} data-testid="plan-group" style={{ overflowX: 'auto' }}>
            <div style={small}>
              <strong style={{ color: 'var(--text-primary)' }}>{nodeName(g.bottleneckNodeId)}</strong> · horizonte {g.horizonMin} min ·
              evaluado {g.evaluatedAtIso.slice(11, 16)} en {g.wallMs} ms{g.truncated ? ' · parcial (presupuesto agotado)' : ''}
              {g.areaNodeIds ? ` · área congestionada: ${g.areaNodeIds.length} nodos` : ''}
              {g.areaDiversionReason?.startsWith('no-area-bypass') ? ' · sin desvío que evite el área' : ''}
              {g.arrival
                ? ` · preparación de salida: ${g.arrival.vesselKind === 'ferry' ? 'ferry' : 'crucero'} atraca a las ${g.arrival.dockingIso.slice(11, 16)}`
                : ''}
            </div>
            <table style={{ borderCollapse: 'collapse', fontSize: '0.72rem', inlineSize: '100%' }}>
              <thead>
                <tr style={small}>
                  <th style={{ ...cell, textAlign: 'left' }}>Plan</th>
                  <th style={cell}>Coste veh·h</th>
                  <th style={cell}>Δ coste</th>
                  <th style={cell}>Espera</th>
                  <th style={cell}>Cola pico</th>
                  <th style={cell}>Cola origen veh·h</th>
                  <th style={cell}>Salidas veh/h</th>
                  <th style={cell} title="Retraso dentro del área congestionada / fuera de ella">
                    Área / fuera veh·h
                  </th>
                  <th style={cell} />
                </tr>
              </thead>
              <tbody>
                <tr data-testid="plan-baseline" style={{ borderBlockEnd: '1px solid var(--border-subtle)' }}>
                  <td style={{ ...cell, textAlign: 'left' }}>No hacer nada</td>
                  <td style={cell}>{r1(b.score)}</td>
                  <td style={cell}>—</td>
                  <td style={cell}>{b.avgWaitSec}s</td>
                  <td style={cell}>{b.peakQueue}</td>
                  <td style={cell}>{r1(b.originQueueVehH)}</td>
                  <td style={cell}>{b.throughputVehH}</td>
                  <td style={cell} data-testid="plan-baseline-area">
                    {g.baselineArea ? `${r1(g.baselineArea.areaDelayVehH)} / ${r1(g.baselineArea.outsideDelayVehH)}` : '—'}
                  </td>
                  <td style={cell} />
                </tr>
                {rows.map((row) => (
                  <tr key={row.planId} data-testid="plan-row" style={{ opacity: row.recommended ? 1 : 0.65 }}>
                    <td style={{ ...cell, textAlign: 'left', whiteSpace: 'normal' }}>
                      <div>
                        #{row.rank} {row.label}{' '}
                        <span style={{ color: row.recommended ? 'var(--signal-green)' : 'var(--text-secondary)' }}>
                          {row.recommended ? 'recomendado' : 'no recomendado'}
                        </span>
                      </div>
                      <div style={small}>{row.actions.join(' · ')}</div>
                    </td>
                    <td style={cell}>{r1(row.metrics.score)}</td>
                    <td style={{ ...cell, color: deltaColor(row.delta.score) }}>
                      {signed(row.delta.score)} ({signed(-row.improvementPct, ' %')})
                    </td>
                    <td style={{ ...cell, color: deltaColor(row.delta.avgWaitSec) }}>
                      {row.metrics.avgWaitSec}s ({signed(row.delta.avgWaitSec)})
                    </td>
                    <td style={{ ...cell, color: deltaColor(row.delta.peakQueue) }}>
                      {row.metrics.peakQueue} ({signed(row.delta.peakQueue)})
                    </td>
                    <td style={{ ...cell, color: deltaColor(row.delta.originQueueVehH) }}>
                      {r1(row.metrics.originQueueVehH)} ({signed(row.delta.originQueueVehH)})
                    </td>
                    <td style={{ ...cell, color: deltaColor(row.delta.throughputVehH, false) }}>
                      {row.metrics.throughputVehH} ({signed(row.delta.throughputVehH)})
                    </td>
                    <td style={cell} data-testid="plan-area">
                      {row.areaDelayVehH !== undefined && row.outsideDelayVehH !== undefined
                        ? `${r1(row.areaDelayVehH)} / ${r1(row.outsideDelayVehH)}`
                        : '—'}
                      {row.vsBestNonDiversionPct !== undefined && (
                        <div style={small}>{signed(row.vsBestNonDiversionPct, ' %')} vs mejor sin desvío</div>
                      )}
                    </td>
                    <td style={{ ...cell, display: 'flex', gap: '0.25rem' }}>
                      {onApprove && (
                        <button type="button" className="btn" onClick={() => void guard(() => onApprove(row.planId))}>
                          Aprobar
                        </button>
                      )}
                      {onSchedule && (
                        <>
                          <input
                            type="time"
                            aria-label={`Hora de inicio de ${row.label}`}
                            style={input}
                            value={times[row.planId] ?? ''}
                            onChange={(e) => setTimes((t) => ({ ...t, [row.planId]: e.target.value }))}
                          />
                          <button
                            type="button"
                            className="btn"
                            disabled={!times[row.planId] || !datePart}
                            onClick={() =>
                              void guard(() => onSchedule(row.planId, `${datePart}T${times[row.planId]}:00${offsetPart}`))
                            }
                          >
                            Programar
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
      <ScheduledList title="Programados" items={planner?.scheduled ?? []} onCancel={onCancel ? (id) => void guard(() => onCancel(id)) : undefined} />
      <ScheduledList title="En curso" items={planner?.active ?? []} />
    </section>
  );
}
