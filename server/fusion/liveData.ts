import type { Express, RequestHandler } from 'express';
import type { SimulationState } from '../../shared/types.js';
import { GoogleProvider, googleObservations } from '../providers/google.js';
import type { GoogleSegmentLive } from '../providers/googleRoutes.js';
import type { ProviderRegistry } from '../providers/registry.js';
import type { LinkGeometry, PollResult, ProviderId, ProviderIncident, WeatherReading } from '../providers/types.js';
import type { Incident, LinkLiveFactor, ProviderStatus } from '../../shared/types.js';
import { fuseAll, ObservationStore, ttlFromProviders } from './fusion.js';
import { Poller } from './poller.js';

/**
 * FEAT-008 wiring between the provider poller, the fusion step and the engine
 * (T9, T10). The engine never sees provider data directly: only fused factors,
 * provider status, suggested incidents and the weather reading.
 */

/** The engine surface this module needs (kept narrow for tests). */
export interface LiveDataEngine {
  getState(): Pick<SimulationState, 'segments'>;
  getSchematicPaths(): Map<string, Array<{ lat: number; lng: number }>>;
  applyGoogleLiveData(live: Record<string, GoogleSegmentLive>): number;
  applyLiveFactors(factors: Iterable<LinkLiveFactor>): number;
  setProviderStatus(status: ProviderStatus[]): void;
  setIncidentSuggestions(incidents: ProviderIncident[]): void;
  setWeather(reading: WeatherReading | undefined, rainFactor?: number): void;
  confirmIncidentSuggestion(id: string): Incident | undefined;
  dismissIncidentSuggestion(id: string): boolean;
  logEvent(severity: 'info' | 'warning' | 'critical' | 'success', message: string): void;
}

export interface LiveDataOptions {
  engine: LiveDataEngine;
  registry: ProviderRegistry;
  /** Called after the engine changed (broadcast). */
  onChange?: () => void;
  /** Rain capacity factor (default 0.85). */
  rainFactor?: number;
  now?: () => number;
}

export interface LiveData {
  poller: Poller;
  store: ObservationStore;
  /** Re-fuses every link and pushes the result into the engine (also expires stale data). */
  refresh(): number;
  /** Feeds a manual Google sync (FEAT-001 endpoint) into the fusion. */
  ingestGoogle(live: Record<string, GoogleSegmentLive>): void;
  status(): ProviderStatus[];
  start(): void;
  stop(): void;
}

/** Links as providers see them: current (snapped) geometry plus the schematic path. */
export function linkGeometries(engine: LiveDataEngine): LinkGeometry[] {
  const schematic = engine.getSchematicPaths();
  return engine.getState().segments.map((seg) => ({
    linkId: seg.id,
    path: seg.path,
    ...(schematic.get(seg.id) ? { schematicPath: schematic.get(seg.id) } : {}),
  }));
}

/** Seconds between re-fusions that only expire stale observations (R9/R10). */
const REFRESH_MS = 60_000;

export function createLiveData(opts: LiveDataOptions): LiveData {
  const { engine, registry } = opts;
  const now = opts.now ?? Date.now;
  const store = new ObservationStore();
  const ttl = ttlFromProviders(registry.providers);
  const google = registry.providers.find((p): p is GoogleProvider => p instanceof GoogleProvider);
  let timer: ReturnType<typeof setInterval> | undefined;

  function refresh(): number {
    const ids = engine.getState().segments.map((s) => s.id);
    store.prune(now(), ttl);
    const fused = engine.applyLiveFactors(fuseAll(store, ids, now(), ttl).values());
    engine.setProviderStatus(poller.status());
    return fused;
  }

  function onResult(id: ProviderId, result: PollResult): void {
    if (id === 'google' && google) engine.applyGoogleLiveData(google.latestLive());
    if (result.incidents) engine.setIncidentSuggestions(poller.latestIncidents());
    if (result.weather) engine.setWeather(poller.latestWeather(), opts.rainFactor);
    refresh();
    opts.onChange?.();
  }

  const poller: Poller = new Poller({
    providers: registry.providers,
    disabled: registry.disabled,
    links: () => linkGeometries(engine),
    redact: registry.redact,
    store,
    now,
    onResult,
    onEvent: (e) => {
      if (e.kind === 'ok') return;
      engine.logEvent('warning', `Datos en vivo · ${e.provider}: ${registry.redact(e.message)}`);
      engine.setProviderStatus(poller.status());
      opts.onChange?.();
    },
  });
  engine.setProviderStatus(poller.status());

  return {
    poller,
    store,
    refresh,
    ingestGoogle(live) {
      store.upsert(googleObservations(live, now()));
      refresh();
    },
    status: () => poller.status(),
    start() {
      poller.start();
      if (!timer) {
        timer = setInterval(() => {
          refresh();
          opts.onChange?.();
        }, REFRESH_MS);
        timer.unref?.();
      }
    },
    stop() {
      poller.stop();
      if (timer) clearInterval(timer);
      timer = undefined;
    },
  };
}

export interface LiveDataRoutesOptions {
  engine: LiveDataEngine;
  live: () => LiveData | undefined;
  onChange: () => void;
  /** Request validation for the `:id` routes (FEAT-007 schema). */
  validateSuggestion: RequestHandler;
}

/** R13/R14 endpoints: provider status and operator confirmation of suggestions. */
export function registerLiveDataRoutes(app: Express, opts: LiveDataRoutesOptions): void {
  app.get('/api/providers', (_req, res) => {
    res.json({ providers: opts.live()?.status() ?? [] });
  });

  app.post('/api/incident-suggestions/:id/confirm', opts.validateSuggestion, (req, res) => {
    const incident = opts.engine.confirmIncidentSuggestion(String(req.params.id));
    if (!incident) {
      res.status(404).json({ error: 'Sugerencia no encontrada o ya gestionada' });
      return;
    }
    opts.engine.logEvent('warning', `Incidencia de ${incident.source} confirmada por el operador en ${incident.linkId}.`);
    opts.onChange();
    res.status(201).json({ incident });
  });

  app.post('/api/incident-suggestions/:id/dismiss', opts.validateSuggestion, (req, res) => {
    if (!opts.engine.dismissIncidentSuggestion(String(req.params.id))) {
      res.status(404).json({ error: 'Sugerencia no encontrada o ya gestionada' });
      return;
    }
    opts.onChange();
    res.json({ dismissed: req.params.id });
  });
}
