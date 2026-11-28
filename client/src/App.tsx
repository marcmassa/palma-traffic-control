import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Cpu,
  KeyRound,
  Layers,
  Map as MapIcon,
  Pause,
  Play,
  Sparkles,
  TrafficCone,
  Waves,
} from 'lucide-react';
import type {
  ControlMode,
  GreenWaveCorridorId,
  SimulationState,
  TrafficScenarioId,
} from '../../shared/types';
import { GoogleKeyModal } from './components/GoogleKeyModal';
import { GoogleMapsView } from './components/GoogleMapsView';
import { IntersectionInspector } from './components/IntersectionInspector';
import { PalmaSimulationMap } from './components/PalmaSimulationMap';

const STORAGE_GMAPS_KEY = 'palmaflow_gmaps_key';

export function App() {
  const envGoogleKey = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) ?? '';
  const [googleMapsKey, setGoogleMapsKey] = useState<string>(() => {
    return localStorage.getItem(STORAGE_GMAPS_KEY) || envGoogleKey;
  });

  const [state, setState] = useState<SimulationState | null>(null);
  const [connected, setConnected] = useState(false);
  const [selectedId, setSelectedId] = useState<string>('pm-arago');
  const [mapEngine, setMapEngine] = useState<'vector' | 'google'>(() =>
    googleMapsKey ? 'google' : 'vector'
  );
  const [showGoogleTraffic, setShowGoogleTraffic] = useState(true);
  const [showCorridors, setShowCorridors] = useState(true);
  const [keyModalOpen, setKeyModalOpen] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const wsRef = useRef<WebSocket | null>(null);

  const announce = useCallback((msg: string) => {
    setAnnouncement(msg);
  }, []);

  // Fetch initial snapshot + maintain live WebSocket connection
  useEffect(() => {
    let active = true;
    let reconnectTimer: number | undefined;

    fetch('/api/state')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: SimulationState | null) => {
        if (active && data) setState(data);
      })
      .catch(() => {});

    function connectWs() {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (active) setConnected(true);
      };

      ws.onmessage = (event) => {
        if (!active) return;
        try {
          const parsed = JSON.parse(event.data as string) as {
            type: string;
            data: SimulationState;
          };
          if (parsed.type === 'state' && parsed.data) {
            setState(parsed.data);
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        if (!active) return;
        setConnected(false);
        reconnectTimer = window.setTimeout(connectWs, 2000);
      };
    }

    connectWs();

    return () => {
      active = false;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, []);

  async function postJson<T = SimulationState>(url: string, body?: unknown): Promise<T> {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Error HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  }

  async function handleModeChange(mode: ControlMode, corridor?: GreenWaveCorridorId) {
    const next = await postJson<SimulationState>('/api/mode', {
      mode,
      greenWaveCorridor: corridor ?? state?.greenWaveCorridor,
    });
    setState(next);
    announce(`Modo cambiado a ${mode}`);
  }

  async function handleScenarioChange(scenario: TrafficScenarioId) {
    const next = await postJson<SimulationState>('/api/scenario', { scenario });
    setState(next);
    announce(`Escenario cambiado a ${scenario}`);
  }

  async function handleSimControl(opts: { paused?: boolean; speedMultiplier?: 1 | 2 | 5 }) {
    const next = await postJson<SimulationState>('/api/sim/control', opts);
    setState(next);
  }

  async function handleOptimize() {
    const res = await postJson<{ message: string; state: SimulationState }>('/api/optimize');
    setState(res.state);
    announce(res.message);
  }

  async function handleUpdateTiming(
    id: string,
    payload: {
      phaseDurations?: Record<string, number>;
      cycleOffsetSeconds?: number;
      activePhaseIndex?: number;
    }
  ) {
    const res = await postJson<{ state: SimulationState }>(
      `/api/intersections/${id}/timing`,
      payload
    );
    setState(res.state);
    announce(`Tiempos semafóricos actualizados en ${id}`);
  }

  async function handleFlushBottleneck(id: string) {
    const res = await postJson<{ state: SimulationState }>(`/api/intersections/${id}/flush`);
    setState(res.state);
    announce(`Descarga rápida activada en ${id}`);
  }

  function handleSaveGoogleKey(nextKey: string) {
    if (nextKey) {
      localStorage.setItem(STORAGE_GMAPS_KEY, nextKey);
      setGoogleMapsKey(nextKey);
      setMapEngine('google');
      announce('Google Maps API Key guardada y mapa activado');
    } else {
      localStorage.removeItem(STORAGE_GMAPS_KEY);
      setGoogleMapsKey(envGoogleKey);
      if (!envGoogleKey) {
        setMapEngine('vector');
      }
      announce('Modo simulador activado sin Google Maps API Key');
    }
  }

  async function handleSyncGoogleRoutes(key: string) {
    const res = await fetch('/api/google-traffic-sync', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(key ? { 'x-google-maps-key': key } : {}),
      },
    });
    const data = (await res.json()) as { error?: string; state?: SimulationState };
    if (!res.ok) {
      throw new Error(data.error || 'No se pudo sincronizar con Google Routes API');
    }
    if (data.state) {
      setState(data.state);
    }
  }

  const selectedNode = useMemo(() => {
    if (!state) return null;
    return state.intersections.find((n) => n.id === selectedId) ?? state.intersections[0];
  }, [state, selectedId]);

  if (!state || !selectedNode) {
    return (
      <div className="app-shell" style={{ placeItems: 'center', display: 'grid', gridTemplateColumns: '1fr' }}>
        <p style={{ color: 'var(--text-secondary)' }}>Conectando con PalmaFlow TMC...</p>
      </div>
    );
  }

  const waitClass =
    state.kpis.avgWaitSeconds >= 48 ? 'danger' : state.kpis.avgWaitSeconds >= 34 ? 'warn' : 'good';
  const satClass =
    state.kpis.networkSaturationPct >= 72
      ? 'danger'
      : state.kpis.networkSaturationPct >= 55
        ? 'warn'
        : 'good';

  return (
    <div className="app-shell">
      <a href="#main-map" className="skip-link visually-hidden">
        Ir al mapa de tráfico
      </a>

      <div className="visually-hidden" aria-live="polite">
        {announcement}
      </div>

      {/* Top Telemetry & Global Control Bar */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <TrafficCone size={20} />
          </div>
          <div>
            <h1 className="brand-title">PalmaFlow · Control Semafórico</h1>
            <p className="brand-subtitle">Palma de Mallorca · {state.simTimeLabel}h</p>
          </div>
          <span className={`status-pill ${connected ? '' : 'offline'}`}>
            <span className="status-dot" aria-hidden="true" />
            {connected ? 'EN VIVO' : 'RECONECTANDO'}
          </span>
        </div>

        <div className="kpi-strip" aria-label="Indicadores de red en tiempo real">
          <div className="kpi-chip">
            <span className="kpi-label">Espera media</span>
            <span className={`kpi-value ${waitClass}`}>{state.kpis.avgWaitSeconds}s</span>
          </div>
          <div className="kpi-chip">
            <span className="kpi-label">Saturación red</span>
            <span className={`kpi-value ${satClass}`}>{state.kpis.networkSaturationPct}%</span>
          </div>
          <div className="kpi-chip">
            <span className="kpi-label">Cuellos críticos</span>
            <span className={`kpi-value ${state.kpis.activeBottlenecks > 0 ? 'danger' : 'good'}`}>
              {state.kpis.activeBottlenecks} / {state.intersections.length}
            </span>
          </div>
          <div className="kpi-chip">
            <span className="kpi-label">Flujo evacuado</span>
            <span className="kpi-value">{state.kpis.throughputVehPerHour} veh/h</span>
          </div>
          <div className="kpi-chip">
            <span className="kpi-label">CO₂ ahorrado</span>
            <span className="kpi-value good">{state.kpis.estimatedCo2SavedKgPerHour} kg/h</span>
          </div>
        </div>

        <div className="topbar-actions">
          <button type="button" className="btn btn-primary" onClick={handleOptimize}>
            <Sparkles size={15} aria-hidden="true" />
            Optimizar Cuellos de Botella
          </button>
          <button type="button" className="btn" onClick={() => setKeyModalOpen(true)}>
            <KeyRound size={15} aria-hidden="true" />
            Google Maps API
          </button>
        </div>
      </header>

      {/* Main Interactive Map Region */}
      <main id="main-map" className="map-workspace" tabIndex={-1}>
        <div className="control-toolbar" role="region" aria-label="Controles de simulación y mapa">
          <div className="control-group">
            <label htmlFor="scenario-select" className="control-group-label">
              Escenario
            </label>
            <select
              id="scenario-select"
              className="select-input"
              value={state.scenario}
              onChange={(e) => handleScenarioChange(e.target.value as TrafficScenarioId)}
            >
              <option value="morning-peak">Hora Punta Matinal (08:15)</option>
              <option value="cruise-port">Creuers i Marítim (11:30)</option>
              <option value="rain-incident">Pluja i Retenció Ma-20 (18:10)</option>
              <option value="night-flow">Fluïdesa Nocturna (22:45)</option>
            </select>
          </div>

          <div className="control-group">
            <span className="control-group-label">Control</span>
            <div className="segmented" role="group" aria-label="Modo de regulación semafórica">
              <button
                type="button"
                aria-pressed={state.mode === 'manual'}
                onClick={() => handleModeChange('manual')}
              >
                Manual
              </button>
              <button
                type="button"
                aria-pressed={state.mode === 'adaptive'}
                onClick={() => handleModeChange('adaptive')}
              >
                <Cpu size={12} style={{ marginInlineEnd: 4, verticalAlign: -1 }} aria-hidden="true" />
                Adaptativo IA
              </button>
              <button
                type="button"
                aria-pressed={state.mode === 'green-wave'}
                onClick={() => handleModeChange('green-wave')}
              >
                <Waves size={12} style={{ marginInlineEnd: 4, verticalAlign: -1 }} aria-hidden="true" />
                Onda Verda
              </button>
            </div>

            {state.mode === 'green-wave' && (
              <>
                <label htmlFor="corridor-select" className="visually-hidden">
                  Corredor de onda verde
                </label>
                <select
                  id="corridor-select"
                  className="select-input"
                  value={state.greenWaveCorridor}
                  onChange={(e) =>
                    handleModeChange('green-wave', e.target.value as GreenWaveCorridorId)
                  }
                >
                  <option value="maritim-llevant">Marítim — Llevant (Ma-19)</option>
                  <option value="avingudes-ring">Anella d’Avingudes</option>
                  <option value="arago-manacor">Entrada Est (Aragó / Manacor)</option>
                </select>
              </>
            )}
          </div>

          <div className="control-group">
            <button
              type="button"
              className="btn"
              aria-label={state.paused ? 'Reanudar simulación' : 'Pausar simulación'}
              onClick={() => handleSimControl({ paused: !state.paused })}
            >
              {state.paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
              {state.paused ? 'Reanudar' : 'Pausar'}
            </button>

            <div className="segmented" role="group" aria-label="Velocidad de simulación">
              {([1, 2, 5] as const).map((spd) => (
                <button
                  key={spd}
                  type="button"
                  aria-pressed={state.speedMultiplier === spd}
                  onClick={() => handleSimControl({ speedMultiplier: spd })}
                >
                  {spd}x
                </button>
              ))}
            </div>
          </div>

          <div className="control-group" style={{ marginInlineStart: 'auto' }}>
            <div className="segmented" role="group" aria-label="Motor de mapa">
              <button
                type="button"
                aria-pressed={mapEngine === 'vector'}
                onClick={() => setMapEngine('vector')}
              >
                <MapIcon size={12} style={{ marginInlineEnd: 4, verticalAlign: -1 }} aria-hidden="true" />
                Mapa Simulador
              </button>
              <button
                type="button"
                aria-pressed={mapEngine === 'google'}
                onClick={() => {
                  if (!googleMapsKey) {
                    setKeyModalOpen(true);
                  } else {
                    setMapEngine('google');
                  }
                }}
              >
                Google Maps
              </button>
            </div>

            {mapEngine === 'google' && (
              <button
                type="button"
                className={`btn ${showGoogleTraffic ? 'btn-active' : ''}`}
                aria-pressed={showGoogleTraffic}
                onClick={() => setShowGoogleTraffic((v) => !v)}
              >
                <Layers size={14} aria-hidden="true" />
                Tráfico Live
              </button>
            )}

            <button
              type="button"
              className={`btn ${showCorridors ? 'btn-active' : ''}`}
              aria-pressed={showCorridors}
              onClick={() => setShowCorridors((v) => !v)}
            >
              Corredores
            </button>
          </div>
        </div>

        <div className="map-stage">
          {/* Quick bottleneck jump pills */}
          <div className="map-quick-bar" aria-label="Acceso rápido a intersecciones">
            {state.intersections.map((node) => (
              <button
                key={node.id}
                type="button"
                className={`map-quick-pill ${node.id === selectedNode.id ? 'selected' : ''} ${
                  node.isBottleneck ? 'bottleneck' : ''
                }`}
                onClick={() => setSelectedId(node.id)}
              >
                <span
                  className="legend-swatch"
                  style={{
                    background:
                      node.signalColor === 'GREEN'
                        ? '#22c55e'
                        : node.signalColor === 'AMBER'
                          ? '#f59e0b'
                          : '#ef4444',
                  }}
                />
                {node.code} · {node.saturationPct}%
              </button>
            ))}
          </div>

          {mapEngine === 'google' && googleMapsKey ? (
            <GoogleMapsView
              apiKey={googleMapsKey}
              intersections={state.intersections}
              segments={state.segments}
              selectedId={selectedNode.id}
              showGoogleTraffic={showGoogleTraffic}
              showCorridors={showCorridors}
              onSelectIntersection={setSelectedId}
              onFallbackToVectorMap={() => setMapEngine('vector')}
            />
          ) : (
            <PalmaSimulationMap
              intersections={state.intersections}
              segments={state.segments}
              selectedId={selectedNode.id}
              onSelectIntersection={setSelectedId}
              showCorridors={showCorridors}
            />
          )}

          <div className="map-overlay-legend" aria-label="Leyenda del mapa">
            <span className="legend-item">
              <span className="legend-swatch" style={{ background: '#22c55e' }} />
              Fluido (&lt;55%)
            </span>
            <span className="legend-item">
              <span className="legend-swatch" style={{ background: '#f59e0b' }} />
              Denso (55–74%)
            </span>
            <span className="legend-item">
              <span className="legend-swatch" style={{ background: '#ef4444' }} />
              Cuello de botella (≥75%)
            </span>
            {!googleMapsKey && (
              <button
                type="button"
                className="btn"
                style={{ minBlockSize: 24, padding: '0.1rem 0.5rem', fontSize: '0.72rem' }}
                onClick={() => setKeyModalOpen(true)}
              >
                Activar Google Maps en vivo
              </button>
            )}
          </div>
        </div>
      </main>

      {/* Right Bottleneck & Traffic Light Inspector */}
      <IntersectionInspector
        intersections={state.intersections}
        selectedNode={selectedNode}
        history={state.kpis.history}
        events={state.events}
        onSelectIntersection={setSelectedId}
        onUpdateTiming={handleUpdateTiming}
        onFlushBottleneck={handleFlushBottleneck}
      />

      <GoogleKeyModal
        open={keyModalOpen}
        currentKey={googleMapsKey}
        serverHasGoogleKey={state.serverHasGoogleKey}
        googleTrafficSyncedAt={state.googleTrafficSyncedAt}
        onClose={() => setKeyModalOpen(false)}
        onSaveKey={handleSaveGoogleKey}
        onSyncGoogleRoutes={handleSyncGoogleRoutes}
      />
    </div>
  );
}
