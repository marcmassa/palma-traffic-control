import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Compass,
  Cpu,
  GitFork,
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
  MapScope,
  SimulationState,
  TrafficScenarioId,
} from '../../shared/types';
import { GoogleKeyModal } from './components/GoogleKeyModal';
import { GoogleMapsView } from './components/GoogleMapsView';
import { IntersectionInspector, type InspectorTab } from './components/IntersectionInspector';
import { PalmaSimulationMap } from './components/PalmaSimulationMap';
import { MaritimePanel } from './components/MaritimePanel';
import { ForecastTimeline, predictedBottleneckMap, type NewSurgeInput } from './components/ForecastTimeline';
import { buildRouteOverlay, RouteOverlayLegend, type RouteSelection } from './components/RouteOverlay';
import { RoutePanel } from './components/RoutePanel';
import { PlanComparison } from './components/PlanComparison';
import { DataSourcesPanel } from './components/DataSourcesPanel';
import { Attributions, LegalLinks, SimulationDisclosure } from './compliance/SimulationDisclosure';
import { operatorAttributionIds } from './compliance/operatorAttributions';
import { StateStore, WS_PROTOCOL_VERSION } from './net/stateStore';

const STORAGE_GMAPS_KEY = 'proxffic_gmaps_key';
/** Key name used before the Proxffic rename; read once so a saved key is not lost. */
const LEGACY_STORAGE_GMAPS_KEY = 'palmaflow_gmaps_key';

/** Browser-key live sync cadence (each sync = 1 Routes API request per corridor). */
const CLIENT_LIVE_SYNC_MS = 5 * 60 * 1000;

export function App() {
  // `?.`: outside Vite (DOM tests under tsx) import.meta.env is undefined.
  const envGoogleKey = (import.meta.env?.VITE_GOOGLE_MAPS_API_KEY as string | undefined) ?? '';
  const [googleMapsKey, setGoogleMapsKey] = useState<string>(() => {
    const legacy = localStorage.getItem(LEGACY_STORAGE_GMAPS_KEY);
    if (legacy && !localStorage.getItem(STORAGE_GMAPS_KEY)) {
      localStorage.setItem(STORAGE_GMAPS_KEY, legacy);
    }
    localStorage.removeItem(LEGACY_STORAGE_GMAPS_KEY);
    return localStorage.getItem(STORAGE_GMAPS_KEY) || envGoogleKey;
  });

  const [state, setState] = useState<SimulationState | null>(null);
  const [connected, setConnected] = useState(false);
  const [selectedId, setSelectedId] = useState<string>('pm-arago');
  const [selectedPanelId, setSelectedPanelId] = useState<string | null>('pmv-ma13-marratxi');
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('signals');
  const [mapScope, setMapScope] = useState<MapScope>('mallorca');
  const [mapEngine, setMapEngine] = useState<'vector' | 'google'>(() =>
    googleMapsKey ? 'google' : 'vector'
  );
  const [showGoogleTraffic, setShowGoogleTraffic] = useState(true);
  const [showCorridors, setShowCorridors] = useState(true);
  const [keyModalOpen, setKeyModalOpen] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  /** FEAT-004 R14: routes of the selected plan or route query, drawn on both maps. */
  const [routeSelection, setRouteSelection] = useState<RouteSelection | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const announce = useCallback((msg: string) => {
    setAnnouncement(msg);
  }, []);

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
      const ws = new WebSocket(`${proto}//${window.location.host}/ws?v=${WS_PROTOCOL_VERSION}`);
      wsRef.current = ws;
      // v2 protocol: one init with the static network, then sequenced deltas (FEAT-007).
      const store = new StateStore({
        send: (data) => {
          if (ws.readyState === WebSocket.OPEN) ws.send(data);
        },
        onState: (next) => {
          if (active) setState(next);
        },
      });

      ws.onopen = () => {
        if (active) setConnected(true);
      };

      ws.onmessage = (event) => {
        if (!active || typeof event.data !== 'string') return;
        store.handleMessage(event.data);
      };

      ws.onclose = () => {
        if (active) setConnected(false);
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

  async function handleAutoOverflowPanels() {
    const res = await postJson<{ message: string; state: SimulationState }>(
      '/api/panels/auto-overflow'
    );
    setState(res.state);
    setInspectorTab('panels');
    announce(res.message);
  }

  async function handleUpdatePanel(
    panelId: string,
    payload: { diversionPct?: number; autoBalance?: boolean }
  ) {
    const res = await postJson<{ state: SimulationState }>(`/api/panels/${panelId}`, payload);
    setState(res.state);
    announce(`Panel ${panelId} actualizado`);
  }

  async function handleUpdateTiming(
    id: string,
    payload: {
      phaseDurations?: Record<string, number>;
      cycleOffsetSeconds?: number;
      activePhaseIndex?: number;
      gapSec?: number;
      allRedSec?: number;
      maxRedSec?: number;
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

  // FEAT-005: simulated clock, surge calendar and forecast.
  async function sendJson(method: 'POST' | 'DELETE', url: string, body?: unknown): Promise<void> {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Error HTTP ${res.status}`);
    }
    const fresh = await fetch('/api/state');
    if (fresh.ok) setState((await fresh.json()) as SimulationState);
  }

  // FEAT-006: action plans (approve, schedule, cancel) and the autopilot switch.
  async function handleApprovePlan(planId: string) {
    await sendJson('POST', `/api/plans/${encodeURIComponent(planId)}/approve`, {});
    announce('Plan aprobado y aplicado');
  }

  async function handleSchedulePlan(planId: string, startIso: string) {
    await sendJson('POST', `/api/plans/${encodeURIComponent(planId)}/schedule`, { startIso });
    announce(`Plan programado para ${startIso.slice(11, 16)}`);
  }

  async function handleCancelPlan(id: string) {
    await sendJson('DELETE', `/api/plans/scheduled/${encodeURIComponent(id)}`);
    announce('Plan programado cancelado');
  }

  async function handleToggleAutopilot(enabled: boolean) {
    await sendJson('POST', '/api/autopilot', { enabled });
    announce(`Piloto automático ${enabled ? 'activado' : 'desactivado'}`);
  }

  async function handleSetClock(iso: string) {
    await sendJson('POST', '/api/clock', { iso });
    announce(`Reloj simulado ajustado a ${iso.replace('T', ' ')}`);
  }

  async function handleAddSurge(surge: NewSurgeInput) {
    await sendJson('POST', '/api/calendar', surge);
    announce(`Evento añadido: ${surge.label}`);
  }

  async function handleRemoveSurge(id: string) {
    await sendJson('DELETE', `/api/calendar/${encodeURIComponent(id)}`);
    announce('Evento eliminado del calendario');
  }

  async function handleRunForecast() {
    await sendJson('POST', '/api/forecast');
    announce('Previsión recalculada');
  }

  function handleSelectIntersection(id: string) {
    setSelectedId(id);
    setInspectorTab('signals');
  }

  function handleSelectPanel(panelId: string) {
    setSelectedPanelId(panelId);
    setInspectorTab('panels');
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

  const segmentsForOverlay = state?.segments;
  const routeOverlay = useMemo(
    () => buildRouteOverlay(routeSelection, segmentsForOverlay ?? []),
    [routeSelection, segmentsForOverlay]
  );

  // Only the worst nodes go on the quick bar so it never covers the map
  const quickBarNodes = useMemo(() => {
    if (!state) return [];
    const pool = state.intersections.filter((n) =>
      mapScope === 'palma' ? n.kind === 'urban-signal' : true
    );
    return pool
      .filter((n) => n.isBottleneck || n.id === selectedId)
      .sort((a, b) => b.saturationPct - a.saturationPct)
      .slice(0, 6);
  }, [state, mapScope, selectedId]);

  // Live Google traffic from the browser key when the server has no key of its own
  const serverHasGoogleKey = state?.serverHasGoogleKey ?? false;
  const [liveSyncError, setLiveSyncError] = useState<string | null>(null);
  useEffect(() => {
    if (mapEngine !== 'google' || !googleMapsKey || serverHasGoogleKey) return;
    let cancelled = false;
    const run = () =>
      handleSyncGoogleRoutes(googleMapsKey)
        .then(() => !cancelled && setLiveSyncError(null))
        .catch((err: Error) => !cancelled && setLiveSyncError(err.message));
    void run();
    const timer = setInterval(run, CLIENT_LIVE_SYNC_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
    // handleSyncGoogleRoutes only depends on setState, which is stable.
  }, [mapEngine, googleMapsKey, serverHasGoogleKey]);

  if (!state || !selectedNode) {
    return (
      <div
        className="app-shell"
        style={{ placeItems: 'center', display: 'grid', gridTemplateColumns: '1fr' }}
      >
        <p style={{ color: 'var(--text-secondary)' }}>Conectando con Proxffic TMC...</p>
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
            <h1 className="brand-title">Proxffic · Control Insular y Palma</h1>
            <p className="brand-subtitle">
              Red Viaria de Mallorca · {state.simTimeLabel}h
            </p>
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
            <span className="kpi-label">Carga desviada PMV</span>
            <span className="kpi-value good">{state.kpis.divertedVehiclesPerHour} veh/h</span>
          </div>
          <div className="kpi-chip">
            <span className="kpi-label">CO₂ ahorrado</span>
            <span className="kpi-value good">{state.kpis.estimatedCo2SavedKgPerHour} kg/h</span>
          </div>
        </div>

        <div className="topbar-actions">
          <button type="button" className="btn btn-amber" onClick={handleAutoOverflowPanels}>
            <GitFork size={15} aria-hidden="true" />
            Desbordar Carga (PMV)
          </button>
          <button type="button" className="btn btn-primary" onClick={handleOptimize}>
            <Sparkles size={15} aria-hidden="true" />
            Optimizar Toda la Red
          </button>
          <button type="button" className="btn" onClick={() => setKeyModalOpen(true)}>
            <KeyRound size={15} aria-hidden="true" />
            Google Maps API
          </button>
        </div>
      </header>

      {/* Main Interactive Map Region */}
      <main id="main-map" className="map-workspace" tabIndex={-1}>
        {/* FEAT-010 R3/R13: simulation disclosure and provider attributions, always visible */}
        <div className="compliance-bar">
          <SimulationDisclosure />
          <Attributions ids={operatorAttributionIds(state, mapEngine === 'google')} />
          <LegalLinks />
        </div>
        <div className="control-toolbar" role="region" aria-label="Controles de simulación y mapa">
          <div className="control-group">
            <span className="control-group-label">Vista</span>
            <div className="segmented" role="group" aria-label="Ámbito geográfico">
              <button
                type="button"
                aria-pressed={mapScope === 'mallorca'}
                onClick={() => setMapScope('mallorca')}
              >
                <Compass size={12} style={{ marginInlineEnd: 4, verticalAlign: -1 }} aria-hidden="true" />
                Tota Mallorca
              </button>
              <button
                type="button"
                aria-pressed={mapScope === 'palma'}
                onClick={() => setMapScope('palma')}
              >
                Palma Ciutat
              </button>
            </div>
          </div>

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
              <option value="cruise-port">Creuers i Aeroport (11:30)</option>
              <option value="rain-incident">Pluja i Retenció Ma-20 (18:10)</option>
              <option value="weekend-beaches">Operació Platges i Serra (10:30)</option>
              <option value="night-flow">Fluïdesa Nocturna (22:45)</option>
            </select>
          </div>

          <div className="control-group">
            <span className="control-group-label">Semáforos</span>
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
                aria-pressed={state.mode === 'actuated'}
                onClick={() => handleModeChange('actuated')}
              >
                <Activity size={12} style={{ marginInlineEnd: 4, verticalAlign: -1 }} aria-hidden="true" />
                Actuado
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
              {state.paused ? (
                <Play size={14} aria-hidden="true" />
              ) : (
                <Pause size={14} aria-hidden="true" />
              )}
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
                Simulador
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

            {state.autopilot && (
              <span
                className={`live-chip ${state.autopilot.enabled ? 'on' : ''}`}
                title={
                  state.autopilot.lastDecision?.summary ??
                  'Piloto automático: evalúa planes sobre copias del motor antes de aplicarlos'
                }
              >
                <span className="live-dot" aria-hidden="true" />
                {state.autopilot.enabled
                  ? `Piloto auto · ${state.autopilot.activePlans.length} activos · ${state.autopilot.applied} aplicados`
                  : 'Piloto auto: apagado'}
              </span>
            )}

            <span
              className={`live-chip ${state.googleLiveSegments > 0 ? 'on' : ''} ${liveSyncError ? 'error' : ''}`}
              title={
                liveSyncError ??
                (state.googleLiveSegments > 0
                  ? `Routes API: ${state.googleLiveSegments} corredores sobre calles reales${
                      state.googleAutoRefreshSec ? ` · refresco cada ${Math.round(state.googleAutoRefreshSec / 60)} min` : ''
                    }`
                  : 'Sin datos en vivo de Google: usando modelo simulado')
              }
            >
              <span className="live-dot" aria-hidden="true" />
              {liveSyncError
                ? 'Google Live: error'
                : state.googleLiveSegments > 0
                  ? `Google Live ${state.googleTrafficSyncedAt ?? ''}`
                  : 'Simulado'}
            </span>
          </div>
        </div>

        <div className="map-stage">
          <div className="map-quick-bar" aria-label="Acceso rápido a nodos y accesos">
            {quickBarNodes.map((node) => (
              <button
                key={node.id}
                type="button"
                className={`map-quick-pill ${node.id === selectedNode.id ? 'selected' : ''} ${
                  node.isBottleneck ? 'bottleneck' : ''
                }`}
                onClick={() => handleSelectIntersection(node.id)}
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
              scope={mapScope}
              intersections={state.intersections}
              segments={state.segments}
              panels={state.panels}
              selectedId={selectedNode.id}
              selectedPanelId={selectedPanelId}
              showGoogleTraffic={showGoogleTraffic}
              showCorridors={showCorridors}
              onSelectIntersection={handleSelectIntersection}
              onSelectPanel={handleSelectPanel}
              onFallbackToVectorMap={() => setMapEngine('vector')}
              routeOverlay={routeOverlay}
              predictedBottlenecks={predictedBottleneckMap(state.forecast)}
              maritime={state.maritime}
            />
          ) : (
            <PalmaSimulationMap
              scope={mapScope}
              intersections={state.intersections}
              segments={state.segments}
              panels={state.panels}
              selectedId={selectedNode.id}
              selectedPanelId={selectedPanelId}
              onSelectIntersection={handleSelectIntersection}
              onSelectPanel={handleSelectPanel}
              showCorridors={showCorridors}
              predictedBottlenecks={predictedBottleneckMap(state.forecast)}
              routeOverlay={routeOverlay}
              maritime={state.maritime}
            />
          )}

          {routeSelection && (
            <RouteOverlayLegend
              title={routeSelection.title}
              lines={routeOverlay}
              onClear={() => setRouteSelection(null)}
            />
          )}

          <div className="map-overlay-legend" aria-label="Leyenda del mapa">
            <span className="legend-item">
              <span className="legend-swatch" style={{ background: '#22c55e' }} />
              Fluido (&lt;55%)
            </span>
            <span className="legend-item">
              <span className="legend-swatch" style={{ background: '#f59e0b' }} />
              Denso / PMV activo
            </span>
            <span className="legend-item">
              <span className="legend-swatch" style={{ background: '#ef4444' }} />
              Cuello crítico (≥75%)
            </span>
            <span className="legend-item">
              <span className="legend-swatch" style={{ background: '#22d3ee' }} />
              Ruta alternativa con desvío
            </span>
            <span className="legend-item">
              <span className="legend-swatch" style={{ background: '#a78bfa' }} />
              Cuello previsto (60 min)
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

        <MaritimePanel maritime={state.maritime} />

        <ForecastTimeline
          forecast={state.forecast}
          accuracy={state.forecastAccuracy}
          calendar={state.calendar}
          simDateTime={state.simDateTime}
          dayType={state.dayType}
          intersections={state.intersections}
          onSelectIntersection={handleSelectIntersection}
          onSetClock={handleSetClock}
          onAddSurge={handleAddSurge}
          onRemoveSurge={handleRemoveSurge}
          onRunForecast={handleRunForecast}
        />

        <PlanComparison
          planner={state.planner}
          autopilot={state.autopilot}
          intersections={state.intersections}
          simDateTime={state.simDateTime}
          onApprove={handleApprovePlan}
          onSchedule={handleSchedulePlan}
          onCancel={handleCancelPlan}
          onToggleAutopilot={handleToggleAutopilot}
        />

        <RoutePanel
          intersections={state.intersections}
          segments={state.segments}
          panels={state.panels}
          incidents={state.incidents}
          activePlans={state.activePlans}
          onSelectionChange={setRouteSelection}
          onStateChanged={() => {
            void fetch('/api/state')
              .then((res) => (res.ok ? (res.json() as Promise<SimulationState>) : null))
              .then((fresh) => {
                if (fresh) setState(fresh);
              });
          }}
        />

        <DataSourcesPanel
          providers={state.providers}
          segments={state.segments}
          suggestedIncidents={state.suggestedIncidents}
          weather={state.weather}
          onStateChanged={() => {
            void fetch('/api/state')
              .then((res) => (res.ok ? (res.json() as Promise<SimulationState>) : null))
              .then((fresh) => {
                if (fresh) setState(fresh);
              });
          }}
        />
      </main>

      {/* Right Bottleneck, Signal & PMV Diversion Inspector */}
      <IntersectionInspector
        activeTab={inspectorTab}
        onTabChange={setInspectorTab}
        intersections={state.intersections}
        segments={state.segments}
        originQueues={state.originQueues}
        panels={state.panels}
        selectedNode={selectedNode}
        selectedPanelId={selectedPanelId}
        history={state.kpis.history}
        events={state.events}
        onSelectIntersection={handleSelectIntersection}
        onSelectPanel={handleSelectPanel}
        onUpdateTiming={handleUpdateTiming}
        onFlushBottleneck={handleFlushBottleneck}
        onUpdatePanel={handleUpdatePanel}
        onAutoOverflowPanels={handleAutoOverflowPanels}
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
