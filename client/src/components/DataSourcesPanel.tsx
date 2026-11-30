/** @jsxRuntime automatic @jsxImportSource react */
import { type CSSProperties, useState } from 'react';
import type {
  CorridorSegment,
  ProviderStatus,
  ProviderStatusKind,
  SuggestedIncident,
  WeatherState,
} from '../../../shared/types';

/** FEAT-008: live data providers, per-link attribution and incident suggestions (R13, R14, R16). */

const PROVIDER_NAMES: Record<string, string> = {
  google: 'Google Routes',
  tomtom: 'TomTom',
  here: 'HERE',
  dgt: 'DGT DATEX II',
  weather: 'Meteorología',
  'open-meteo': 'Open-Meteo',
  aemet: 'AEMET',
};

const STATUS_LABEL: Record<ProviderStatusKind, string> = {
  ok: 'OK',
  degraded: 'Degradado',
  down: 'Caído',
  'quota-exhausted': 'Cuota agotada',
  disabled: 'Desactivado',
};

const STATUS_COLOR: Record<ProviderStatusKind, string> = {
  ok: 'var(--accent-green, #22c55e)',
  degraded: 'var(--accent-amber, #f59e0b)',
  down: 'var(--accent-red, #ef4444)',
  'quota-exhausted': 'var(--accent-amber, #f59e0b)',
  disabled: 'var(--text-muted, #64748b)',
};

export const providerName = (id: string): string => PROVIDER_NAMES[id] ?? id;

/** One line per link: sources used, confidence and the disputed flag (R16). Empty without fused data. */
export function linkAttribution(seg: Pick<CorridorSegment, 'liveSource' | 'liveSources' | 'liveConfidence' | 'liveDisputed'>): string {
  if (seg.liveSource !== 'fused' || !seg.liveSources?.length) return seg.liveSource === 'simulation' ? 'Simulación' : '';
  const confidence = Math.round((seg.liveConfidence ?? 0) * 100);
  return `En vivo: ${seg.liveSources.map(providerName).join(' + ')} · confianza ${confidence}%${seg.liveDisputed ? ' · fuentes en desacuerdo' : ''}`;
}

/** True while at least one link carries fused data. */
export function hasLiveData(segments: Array<Pick<CorridorSegment, 'liveSource'>>): boolean {
  return segments.some((s) => s.liveSource === 'fused');
}

const card: CSSProperties = {
  background: 'var(--bg-surface)',
  border: '1px solid var(--border-subtle)',
  borderRadius: 'var(--radius-md)',
  padding: '0.6rem 0.75rem',
  display: 'grid',
  gap: '0.4rem',
  alignContent: 'start',
};
const small: CSSProperties = { fontSize: '0.72rem', color: 'var(--text-secondary)' };
const btn: CSSProperties = { minBlockSize: 24, padding: '0.1rem 0.5rem', fontSize: '0.72rem' };

interface DataSourcesPanelProps {
  providers?: ProviderStatus[];
  segments: CorridorSegment[];
  suggestedIncidents?: SuggestedIncident[];
  weather?: WeatherState;
  /** Called after a command so the dashboard refreshes its state. */
  onStateChanged?: () => void;
}

export function DataSourcesPanel({ providers = [], segments, suggestedIncidents = [], weather, onStateChanged }: DataSourcesPanelProps) {
  const [error, setError] = useState<string | null>(null);
  const live = segments.filter((s) => s.liveSource === 'fused');
  const disputed = live.filter((s) => s.liveDisputed);
  const segmentName = (id: string) => segments.find((s) => s.id === id)?.name ?? id;

  async function act(id: string, action: 'confirm' | 'dismiss') {
    setError(null);
    const res = await fetch(`/api/incident-suggestions/${encodeURIComponent(id)}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      setError(body.error ?? `Error ${res.status}`);
    }
    onStateChanged?.();
  }

  return (
    <section
      aria-label="Fuentes de datos en vivo"
      style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '0.6rem', marginBlockStart: '0.6rem' }}
    >
      <div style={card}>
        <strong style={{ fontSize: '0.8rem' }}>Fuentes de datos</strong>
        {!hasLiveData(segments) && (
          <div role="status" style={{ ...small, color: 'var(--accent-amber, #f59e0b)' }}>
            Sin datos en vivo: la red usa la simulación.
          </div>
        )}
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '0.2rem' }}>
          {providers.map((p) => (
            <li key={p.id} style={small} data-provider={p.id}>
              <span style={{ color: STATUS_COLOR[p.status], fontWeight: 600 }}>● {STATUS_LABEL[p.status]}</span>{' '}
              {providerName(p.id)}
              {p.status !== 'disabled' && (
                <>
                  {' '}
                  · {p.requestsToday}/{p.dailyLimit} hoy
                  {p.lastSuccessIso ? ` · último ${new Date(p.lastSuccessIso).toLocaleTimeString('es-ES')}` : ''}
                  {p.lastError && p.status !== 'ok' ? ` · ${p.lastError}` : ''}
                </>
              )}
            </li>
          ))}
        </ul>
        <div style={small}>
          {live.length} corredores con datos en vivo{disputed.length > 0 ? ` · ${disputed.length} en desacuerdo` : ''}
          {weather
            ? ` · ${providerName(weather.source)}: ${weather.precipitationMmH} mm/h${weather.raining ? ` (lluvia, capacidad ×${weather.capacityFactor})` : ''}`
            : ''}
        </div>
        {live.length > 0 && (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '0.15rem', maxBlockSize: 140, overflowY: 'auto' }}>
            {live.map((s) => (
              <li key={s.id} style={small} data-link={s.id}>
                <strong>{s.name}</strong> — {linkAttribution(s)}
              </li>
            ))}
          </ul>
        )}
        <div style={{ ...small, fontSize: '0.65rem' }}>Datos de tráfico © de cada proveedor; solo se guarda el último valor.</div>
      </div>

      <div style={card}>
        <strong style={{ fontSize: '0.8rem' }}>Incidencias sugeridas</strong>
        {suggestedIncidents.length === 0 && <div style={small}>Ninguna pendiente.</div>}
        {suggestedIncidents.map((s) => (
          <div key={s.id} style={{ ...small, display: 'grid', gap: '0.2rem' }} data-suggestion={s.id}>
            <span>
              <strong>{providerName(s.source)}</strong> · {segmentName(s.linkId)} ·{' '}
              {s.type === 'closure' ? 'corte' : `capacidad ${Math.round(s.capacityFactor * 100)}%`}
            </span>
            <span>{s.description}</span>
            <span style={{ display: 'flex', gap: '0.3rem' }}>
              <button type="button" className="btn" style={btn} onClick={() => void act(s.id, 'confirm')}>
                Confirmar
              </button>
              <button type="button" className="btn" style={btn} onClick={() => void act(s.id, 'dismiss')}>
                Descartar
              </button>
            </span>
          </div>
        ))}
        {error && (
          <div role="alert" style={{ ...small, color: 'var(--accent-red, #ef4444)' }}>
            {error}
          </div>
        )}
      </div>
    </section>
  );
}
