/** @jsxRuntime automatic @jsxImportSource react */
import { type CSSProperties, useState } from 'react';
import type {
  CorridorSegment,
  DiversionPlan,
  DynamicMessagePanel,
  Incident,
  IntersectionNode,
  Route,
} from '../../../shared/types';
import { minutes, type RouteSelection } from './RouteOverlay';

/** FEAT-004: route query, diversion plans and incidents for the operator. */

interface RoutePanelProps {
  intersections: IntersectionNode[];
  segments: CorridorSegment[];
  panels: DynamicMessagePanel[];
  incidents?: Incident[];
  activePlans?: DiversionPlan[];
  /** Routes to draw on the maps (null clears them). */
  onSelectionChange: (selection: RouteSelection | null) => void;
  /** Called after a command so the dashboard refreshes its state. */
  onStateChanged?: () => void;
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
const field: CSSProperties = {
  background: 'var(--bg-elevated)',
  color: 'var(--text-primary)',
  border: '1px solid var(--border-subtle)',
  borderRadius: 'var(--radius-sm)',
  padding: '0.2rem 0.35rem',
  fontSize: '0.75rem',
  minInlineSize: 0,
};
const row: CSSProperties = { display: 'flex', gap: '0.35rem', flexWrap: 'wrap', alignItems: 'center' };

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error || `Error HTTP ${res.status}`);
  return json;
}

const REASONS: Record<string, string> = {
  ok: 'Plan listo',
  'no-upstream-panel': 'Ningún panel PMV aguas arriba',
  'no-alternative': 'Sin ruta alternativa',
  'no-gain': 'Ninguna alternativa ahorra ≥ 10 % y 60 s',
  'not-congested': 'El corredor no está congestionado',
  'no-spare-capacity': 'Las alternativas no tienen capacidad libre',
};

export function RoutePanel({
  intersections,
  segments,
  panels,
  incidents = [],
  activePlans = [],
  onSelectionChange,
  onStateChanged,
}: RoutePanelProps) {
  const [from, setFrom] = useState(intersections[0]?.id ?? '');
  const [to, setTo] = useState(intersections[1]?.id ?? '');
  const [k, setK] = useState(3);
  const [routes, setRoutes] = useState<Route[] | null>(null);
  const [planLink, setPlanLink] = useState(segments[0]?.id ?? '');
  const [plan, setPlan] = useState<DiversionPlan | null>(null);
  const [incLink, setIncLink] = useState(segments[0]?.id ?? '');
  const [incType, setIncType] = useState<'closure' | 'capacity'>('closure');
  const [incFactor, setIncFactor] = useState(0.5);
  const [incDuration, setIncDuration] = useState(30);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const segName = (id: string) => segments.find((s) => s.id === id)?.name ?? id;
  const panelCode = (id: string) => panels.find((p) => p.id === id)?.code ?? id;

  async function guard(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const queryRoutes = () =>
    guard(async () => {
      const result = await request<Route[]>('GET', `/api/routes?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&k=${k}`);
      setRoutes(result);
      onSelectionChange(
        result.length > 0 ? { title: 'Consulta de rutas', primary: result[0], alternatives: result.slice(1) } : null
      );
    });

  const showPlan = (p: DiversionPlan) =>
    onSelectionChange({ title: `Plan ${p.id} · ${segName(p.targetLinkId)}`, primary: p.primary, alternatives: p.alternatives });

  const computePlan = () =>
    guard(async () => {
      const p = await request<DiversionPlan>('POST', '/api/plans', { targetLinkId: planLink });
      setPlan(p);
      showPlan(p);
    });

  const planAction = (id: string, action: 'apply' | 'revert') =>
    guard(async () => {
      try {
        await request('POST', `/api/plans/${encodeURIComponent(id)}/${action}`);
      } catch (e) {
        if (e instanceof Error && e.message === 'plan-stale') {
          throw new Error('El plan ha caducado (más de 60 s): vuelve a calcularlo.');
        }
        throw e;
      }
      onStateChanged?.();
    });

  const createIncident = () =>
    guard(async () => {
      await request('POST', '/api/incidents', {
        linkId: incLink,
        type: incType,
        capacityFactor: incType === 'closure' ? 0 : incFactor,
        ...(incDuration > 0 ? { durationMin: incDuration } : {}),
      });
      onStateChanged?.();
    });

  const removeIncident = (id: string) =>
    guard(async () => {
      await request('DELETE', `/api/incidents/${encodeURIComponent(id)}`);
      onStateChanged?.();
    });

  const nodeOptions = intersections.map((n) => (
    <option key={n.id} value={n.id}>
      {n.code} · {n.name}
    </option>
  ));
  const segOptions = segments.map((s) => (
    <option key={s.id} value={s.id}>
      {s.name} ({s.currentLoadPct}%)
    </option>
  ));

  return (
    <section
      aria-label="Guiado de rutas y planes de desvío"
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
        gap: '0.6rem',
        marginBlockStart: '0.6rem',
      }}
    >
      {/* Route query */}
      <div style={card}>
        <strong style={{ fontSize: '0.8rem' }}>Rutas alternativas</strong>
        <div style={row}>
          <label style={small}>
            Origen{' '}
            <select style={field} value={from} onChange={(e) => setFrom(e.target.value)}>
              {nodeOptions}
            </select>
          </label>
          <label style={small}>
            Destino{' '}
            <select style={field} value={to} onChange={(e) => setTo(e.target.value)}>
              {nodeOptions}
            </select>
          </label>
          <label style={small}>
            k{' '}
            <select style={field} value={k} onChange={(e) => setK(Number(e.target.value))}>
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn" disabled={busy || !from || !to} onClick={() => void queryRoutes()}>
            Calcular
          </button>
        </div>
        {routes && routes.length === 0 && <span style={small}>Sin ruta entre esos nodos.</span>}
        {routes && routes.length > 0 && (
          <ol style={{ margin: 0, paddingInlineStart: '1.1rem', fontSize: '0.75rem' }}>
            {routes.map((r, i) => (
              <li key={r.id}>
                {r.name} · {minutes(r.liveSec)} min ({(r.lengthM / 1000).toFixed(1)} km)
                {i > 0 && ` · +${minutes(r.liveSec - routes[0].liveSec)} min`}
              </li>
            ))}
          </ol>
        )}
      </div>

      {/* Diversion plans */}
      <div style={card}>
        <strong style={{ fontSize: '0.8rem' }}>Plan de desvío</strong>
        <div style={row}>
          <select style={{ ...field, flex: 1 }} aria-label="Corredor congestionado" value={planLink} onChange={(e) => setPlanLink(e.target.value)}>
            {segOptions}
          </select>
          <button type="button" className="btn" disabled={busy || !planLink} onClick={() => void computePlan()}>
            Calcular plan
          </button>
        </div>
        {plan && (
          <div style={{ display: 'grid', gap: '0.25rem', fontSize: '0.75rem' }}>
            <span style={small}>
              {REASONS[plan.reason] ?? plan.reason}
              {plan.expectedSavingSec > 0 && ` · ahorro medio ${minutes(plan.expectedSavingSec)} min`}
            </span>
            {plan.settings.map((s) => (
              <div key={s.panelId}>
                <strong>{panelCode(s.panelId)}</strong> {s.diversionPct}% · {s.message}
              </div>
            ))}
            <div style={row}>
              <button type="button" className="btn" disabled={busy} onClick={() => void planAction(plan.id, 'apply')}>
                Aplicar
              </button>
              <button type="button" className="btn" disabled={busy} onClick={() => showPlan(plan)}>
                Ver en mapa
              </button>
            </div>
          </div>
        )}
        {activePlans.length > 0 && (
          <div style={{ display: 'grid', gap: '0.25rem', fontSize: '0.75rem' }}>
            <span style={small}>Planes aplicados</span>
            {activePlans.map((p) => (
              <div key={p.id} style={row}>
                <span>
                  {p.id} · {segName(p.targetLinkId)} · {p.settings.filter((s) => s.diversionPct > 0).length} paneles
                </span>
                <button type="button" className="btn" disabled={busy} onClick={() => showPlan(p)}>
                  Ver
                </button>
                <button type="button" className="btn" disabled={busy} onClick={() => void planAction(p.id, 'revert')}>
                  Revertir
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Incidents */}
      <div style={card}>
        <strong style={{ fontSize: '0.8rem' }}>Incidencias</strong>
        <div style={row}>
          <select style={{ ...field, flex: 1 }} aria-label="Corredor afectado" value={incLink} onChange={(e) => setIncLink(e.target.value)}>
            {segOptions}
          </select>
          <select style={field} aria-label="Tipo" value={incType} onChange={(e) => setIncType(e.target.value as 'closure' | 'capacity')}>
            <option value="closure">Corte</option>
            <option value="capacity">Capacidad</option>
          </select>
          {incType === 'capacity' && (
            <label style={small}>
              Factor{' '}
              <input
                style={{ ...field, inlineSize: 56 }}
                type="number"
                min={0}
                max={1}
                step={0.1}
                value={incFactor}
                onChange={(e) => setIncFactor(Math.max(0, Math.min(1, Number(e.target.value))))}
              />
            </label>
          )}
          <label style={small}>
            Min{' '}
            <input
              style={{ ...field, inlineSize: 56 }}
              type="number"
              min={0}
              step={5}
              value={incDuration}
              onChange={(e) => setIncDuration(Math.max(0, Number(e.target.value)))}
            />
          </label>
          <button type="button" className="btn" disabled={busy || !incLink} onClick={() => void createIncident()}>
            Crear
          </button>
        </div>
        {incidents.length === 0 ? (
          <span style={small}>Sin incidencias activas.</span>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '0.2rem', fontSize: '0.75rem' }}>
            {incidents.map((i) => (
              <li key={i.id} style={row}>
                <span>
                  {i.type === 'closure' ? 'Corte' : `Capacidad ${Math.round(i.capacityFactor * 100)}%`} · {segName(i.linkId)}
                  {i.endsAtSimSec !== undefined && ` · hasta t=${Math.round(i.endsAtSimSec)} s`}
                </span>
                <button type="button" className="btn" disabled={busy} onClick={() => void removeIncident(i.id)}>
                  Retirar
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {error && (
        <div role="alert" style={{ ...small, color: '#f87171' }}>
          {error}
        </div>
      )}
    </section>
  );
}
