/** @jsxRuntime automatic @jsxImportSource react */
import { type CSSProperties, useState } from 'react';
import type {
  DayType,
  Forecast,
  ForecastAccuracy,
  IntersectionNode,
  Surge,
  SurgeType,
} from '../../../shared/types';

/** FEAT-005 R15: simulated clock, surge calendar and the 60-minute forecast timeline. */

export const SURGE_TYPE_LABELS: Record<SurgeType, string> = {
  cruise: 'Creuers',
  'airport-wave': 'Onada aeroport',
  football: 'Futbol',
  concert: 'Concert',
  market: 'Mercat',
  rain: 'Pluja',
  custom: 'Personalitzat',
};

const DAY_TYPE_LABELS: Record<DayType, string> = {
  weekday: 'Laborable',
  saturday: 'Dissabte',
  'sunday-holiday': 'Diumenge / festiu',
};

export interface TimelineEntry {
  nodeId: string;
  name: string;
  code: string;
  onsetMin: number;
  /** Local `HH:MM` of the onset. */
  onsetLabel: string;
  peakSaturationPct: number;
  peakQueue: number;
}

/** Timeline entries of a forecast, sorted by onset (R15). */
export function timelineEntries(forecast: Forecast | undefined, intersections: IntersectionNode[]): TimelineEntry[] {
  if (!forecast) return [];
  const byId = new Map(intersections.map((n) => [n.id, n]));
  const created = Date.parse(forecast.createdAtIso);
  return forecast.bottlenecks
    .map((b) => {
      const node = byId.get(b.nodeId);
      const onsetMin =
        b.onsetMin ?? (Number.isFinite(created) ? Math.max(0, (Date.parse(b.onsetIso) - created) / 60_000) : 0);
      return {
        nodeId: b.nodeId,
        name: node?.name ?? b.nodeId,
        code: node?.code ?? b.nodeId,
        onsetMin: Math.min(60, Math.max(0, onsetMin)),
        onsetLabel: b.onsetIso.slice(11, 16),
        peakSaturationPct: Math.round(b.peakSaturationPct),
        peakQueue: Math.round(b.peakQueue),
      };
    })
    .sort((a, b) => a.onsetMin - b.onsetMin);
}

/** Node id → onset minute, for the map markers (R15). */
export function predictedBottleneckMap(forecast: Forecast | undefined): Map<string, number> {
  const out = new Map<string, number>();
  for (const b of forecast?.bottlenecks ?? []) {
    out.set(b.nodeId, Math.round(b.onsetMin ?? 0));
  }
  return out;
}

export interface NewSurgeInput {
  type: SurgeType;
  label: string;
  startIso: string;
  endIso: string;
  originIds: string[];
  multiplier: number;
}

interface ForecastTimelineProps {
  forecast?: Forecast;
  accuracy?: ForecastAccuracy;
  calendar?: Surge[];
  simDateTime?: string;
  dayType?: DayType;
  intersections: IntersectionNode[];
  onSelectIntersection?: (id: string) => void;
  onSetClock?: (iso: string) => Promise<void> | void;
  onAddSurge?: (surge: NewSurgeInput) => Promise<void> | void;
  onRemoveSurge?: (id: string) => Promise<void> | void;
  onRunForecast?: () => Promise<void> | void;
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
const input: CSSProperties = {
  background: 'var(--bg-elevated)',
  color: 'var(--text-primary)',
  border: '1px solid var(--border-subtle)',
  borderRadius: 'var(--radius-sm)',
  padding: '0.2rem 0.35rem',
  fontSize: '0.75rem',
  minInlineSize: 0,
};

function satColor(pct: number): string {
  if (pct >= 85) return 'var(--signal-red)';
  if (pct >= 72) return 'var(--signal-amber)';
  return 'var(--signal-green)';
}

export function ForecastTimeline({
  forecast,
  accuracy,
  calendar = [],
  simDateTime,
  dayType,
  intersections,
  onSelectIntersection,
  onSetClock,
  onAddSurge,
  onRemoveSurge,
  onRunForecast,
}: ForecastTimelineProps) {
  const entries = timelineEntries(forecast, intersections);
  const [clockInput, setClockInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<NewSurgeInput & { originText: string }>({
    type: 'custom',
    label: '',
    startIso: '',
    endIso: '',
    originIds: [],
    originText: '',
    multiplier: 1.3,
  });

  const guard = async (fn: () => Promise<void> | void) => {
    try {
      setError(null);
      await fn();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const localDate = simDateTime ? simDateTime.slice(0, 10) : '';
  const localTime = simDateTime ? simDateTime.slice(11, 16) : '--:--';

  return (
    <section
      aria-label="Previsión de demanda"
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
        gap: '0.6rem',
        marginBlockStart: '0.6rem',
      }}
    >
      {/* Clock */}
      <div style={card}>
        <strong style={{ fontSize: '0.8rem' }}>Rellotge simulat</strong>
        <div style={{ fontFamily: 'var(--font-mono)', fontSize: '1.1rem' }} data-testid="sim-clock">
          {localDate} {localTime}
        </div>
        <span style={small}>{dayType ? DAY_TYPE_LABELS[dayType] : '—'} · Europe/Madrid</span>
        {onSetClock && (
          <form
            style={{ display: 'flex', gap: '0.35rem' }}
            onSubmit={(e) => {
              e.preventDefault();
              if (clockInput) void guard(() => onSetClock(clockInput));
            }}
          >
            <label htmlFor="forecast-clock-input" style={{ position: 'absolute', inlineSize: 1, blockSize: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>
              Saltar a fecha y hora
            </label>
            <input
              id="forecast-clock-input"
              type="datetime-local"
              style={{ ...input, flex: 1 }}
              value={clockInput}
              onChange={(e) => setClockInput(e.target.value)}
            />
            <button type="submit" className="btn">
              Saltar
            </button>
          </form>
        )}
      </div>

      {/* Forecast timeline */}
      <div style={card}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
          <strong style={{ fontSize: '0.8rem' }}>Previsió 60 min</strong>
          <span style={small}>
            {forecast
              ? `des de ${forecast.createdAtIso.slice(11, 16)} · ${forecast.wallMs} ms${forecast.usedLiveData ? ' · dades en viu' : ''}`
              : 'sense previsió'}
          </span>
          {onRunForecast && (
            <button type="button" className="btn" onClick={() => void guard(onRunForecast)}>
              Recalcular
            </button>
          )}
        </div>
        <div
          role="img"
          aria-label={`Línea de tiempo: ${entries.length} cuellos de botella previstos`}
          style={{
            position: 'relative',
            blockSize: 26,
            background: 'var(--bg-elevated)',
            borderRadius: 'var(--radius-sm)',
            overflow: 'hidden',
          }}
        >
          {[15, 30, 45].map((m) => (
            <span
              key={m}
              style={{
                position: 'absolute',
                insetInlineStart: `${(m / 60) * 100}%`,
                insetBlock: 0,
                borderInlineStart: '1px dashed var(--border-subtle)',
              }}
            />
          ))}
          {entries.map((e) => (
            <span
              key={e.nodeId}
              title={`${e.code} · ${e.onsetLabel} · ${e.peakSaturationPct}%`}
              style={{
                position: 'absolute',
                insetInlineStart: `calc(${(e.onsetMin / 60) * 100}% - 4px)`,
                insetBlockStart: 5,
                inlineSize: 8,
                blockSize: 16,
                borderRadius: 3,
                background: satColor(e.peakSaturationPct),
              }}
            />
          ))}
        </div>
        <div style={{ ...small, display: 'flex', justifyContent: 'space-between' }}>
          <span>+0</span>
          <span>+15</span>
          <span>+30</span>
          <span>+45</span>
          <span>+60 min</span>
        </div>
        {entries.length === 0 ? (
          <span style={small}>{forecast ? 'Cap coll d’ampolla previst en 60 min.' : 'Esperant la primera previsió…'}</span>
        ) : (
          <ol style={{ margin: 0, paddingInlineStart: '1.1rem', maxBlockSize: 150, overflowY: 'auto', fontSize: '0.75rem' }}>
            {entries.map((e) => (
              <li key={e.nodeId} data-testid="forecast-entry">
                <button
                  type="button"
                  onClick={() => onSelectIntersection?.(e.nodeId)}
                  style={{ background: 'none', border: 'none', color: 'inherit', padding: 0, cursor: 'pointer', textAlign: 'start' }}
                >
                  <strong>{e.onsetLabel}</strong> (+{Math.round(e.onsetMin)} min) · {e.name} · pic{' '}
                  <span style={{ color: satColor(e.peakSaturationPct) }}>{e.peakSaturationPct}%</span> · cua {e.peakQueue}
                </button>
              </li>
            ))}
          </ol>
        )}
        {accuracy && (
          <span style={small} data-testid="forecast-accuracy">
            Error mitjà 24 h:{' '}
            {accuracy.horizons
              .map((h) => `${h.horizonMin} min ${h.meanAbsErrorPct === null ? '—' : `${h.meanAbsErrorPct} pp`} (${h.samples})`)
              .join(' · ')}
          </span>
        )}
      </div>

      {/* Calendar editor */}
      <div style={{ ...card, gridColumn: '1 / -1' }}>
        <strong style={{ fontSize: '0.8rem' }}>Calendari d’esdeveniments</strong>
        <ul style={{ margin: 0, padding: 0, listStyle: 'none', maxBlockSize: 120, overflowY: 'auto', fontSize: '0.72rem' }}>
          {calendar.map((s) => (
            <li key={s.id} style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', paddingBlock: '0.1rem' }}>
              <span style={{ flex: 1, minInlineSize: 0 }}>
                <strong>{SURGE_TYPE_LABELS[s.type]}</strong> · {s.label} · {s.startIso.slice(0, 16).replace('T', ' ')} →{' '}
                {s.endIso.slice(11, 16)} · ×{s.multiplier}
              </span>
              {onRemoveSurge && (
                <button
                  type="button"
                  className="btn"
                  aria-label={`Eliminar ${s.label}`}
                  style={{ minBlockSize: 22, padding: '0 0.4rem' }}
                  onClick={() => void guard(() => onRemoveSurge(s.id))}
                >
                  ×
                </button>
              )}
            </li>
          ))}
        </ul>
        {onAddSurge && (
          <form
            style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', alignItems: 'center' }}
            onSubmit={(e) => {
              e.preventDefault();
              const originIds = draft.originText
                .split(',')
                .map((x) => x.trim())
                .filter(Boolean);
              void guard(() =>
                onAddSurge({
                  type: draft.type,
                  label: draft.label || SURGE_TYPE_LABELS[draft.type],
                  startIso: draft.startIso,
                  endIso: draft.endIso,
                  originIds,
                  multiplier: draft.multiplier,
                })
              );
            }}
          >
            <select
              aria-label="Tipo de evento"
              style={input}
              value={draft.type}
              onChange={(e) => setDraft({ ...draft, type: e.target.value as SurgeType })}
            >
              {(Object.keys(SURGE_TYPE_LABELS) as SurgeType[]).map((t) => (
                <option key={t} value={t}>
                  {SURGE_TYPE_LABELS[t]}
                </option>
              ))}
            </select>
            <input aria-label="Nombre" placeholder="Nom" style={{ ...input, inlineSize: 120 }} value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} />
            <input aria-label="Inicio" type="datetime-local" style={input} value={draft.startIso} onChange={(e) => setDraft({ ...draft, startIso: e.target.value })} />
            <input aria-label="Fin" type="datetime-local" style={input} value={draft.endIso} onChange={(e) => setDraft({ ...draft, endIso: e.target.value })} />
            <input
              aria-label="Orígenes (ids de nodo separados por comas)"
              placeholder="pm-espanya, isl-aeroport"
              list="forecast-node-ids"
              style={{ ...input, inlineSize: 170 }}
              value={draft.originText}
              onChange={(e) => setDraft({ ...draft, originText: e.target.value })}
            />
            <datalist id="forecast-node-ids">
              {intersections.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.name}
                </option>
              ))}
            </datalist>
            <input
              aria-label="Multiplicador"
              type="number"
              min={0.1}
              max={3}
              step={0.05}
              style={{ ...input, inlineSize: 64 }}
              value={draft.multiplier}
              onChange={(e) => setDraft({ ...draft, multiplier: Number(e.target.value) })}
            />
            <button type="submit" className="btn">
              Afegir
            </button>
          </form>
        )}
        {error && (
          <span role="alert" style={{ ...small, color: 'var(--signal-red)' }}>
            {error}
          </span>
        )}
      </div>
    </section>
  );
}
