import { pointAlongPath } from '../../shared/citizen.js';
import { attributionFor } from '../../shared/compliance.js';
import type { CitizenAdvisory, NetworkKPIs } from '../../shared/types.js';
import type { PalmaTrafficEngine } from '../trafficEngine.js';

/**
 * FEAT-010 R12, human decision 2026-11-29 (b): the citizen page's network
 * figures come from the simulation without Google (or any other) live link
 * factors. The operator keeps the fused values.
 *
 * Live factors only enter the KPIs through the dynamics: they slow vehicles on
 * a link (travel time), and that moves queues, waits and saturation later. A
 * recompute of the live state with the factors set to 1 would give the same
 * numbers. So a twin engine runs in lockstep: it starts as a clone of the live
 * engine with every live factor cleared, gets every command that changes the
 * simulated dynamics (steps, signal and panel commands, incidents, plans,
 * scenario, surges, metering, weather), and never gets live link factors.
 *
 * The commands are mirrored by wrapping them on the live instance only. The
 * wrappers look the twin up in a WeakMap by `this`, so clones made for forecasts
 * and plan evaluation (which copy own properties) run the plain methods.
 *
 * Human decision 2026-11-29 (c): the citizen advisories come from the twin too
 * (diversions and bottlenecks from its state; the twin gets the same panel and
 * plan commands). Google `live-jam` advisories never reach the citizen. Real
 * incidents appear only when a non-Google provider reported them and an
 * operator confirmed the suggestion, with the provider's attribution (R13).
 */

/** Public engine methods that change the simulated dynamics: replayed on the twin. */
export const MIRRORED_METHODS = [
  'step',
  'updateIntersectionTiming',
  'triggerBottleneckFlush',
  'updatePanel',
  'autoOverflowPanels',
  'setMode',
  'setScenario',
  'setPaused',
  'setSpeedMultiplier',
  'optimizeBottlenecks',
  'setWeather',
  'setIncidentSuggestions',
  'confirmIncidentSuggestion',
  'dismissIncidentSuggestion',
  'setClock',
  'addSurge',
  'removeSurge',
  'createPlan',
  'createAreaPlan',
  'applyPlan',
  'revertPlan',
  'createIncident',
  'removeIncident',
  'setMetering',
] as const;

/**
 * Public engine methods deliberately not replayed: reads, publication-only
 * setters, observers, and the live link data the citizen KPIs must not see.
 * `asPlanner` is wrapped separately (it runs both engines in planner mode).
 */
export const NOT_MIRRORED_METHODS = [
  // Live link data (Google / fused): never reaches the twin.
  'applyGoogleDelayFactors',
  'applyLiveFactors',
  'applyGoogleLiveData',
  'setLinkDelayFactors',
  'purgeExpiredGoogleContent',
  'setGoogleAutoRefresh',
  // Publication, observers and logging: no effect on the dynamics.
  'setAutopilotStatus',
  'setProviderStatus',
  // FEAT-009: maritime layer publication (its surges reach the twin through addSurge).
  'setMaritime',
  'setForecast',
  'setPlannerState',
  'setControlObserver',
  'onSignalTransition',
  'logEvent',
  'clone',
  'asPlanner',
  // Reads.
  'getState',
  'getTotals',
  'getRainCapacityFactor',
  'getIncidentSuggestions',
  'getSchematicPaths',
  'getGreenWaveSchedules',
  'getDemandMultiplier',
  'getSimMs',
  'getSimDateTime',
  'getCalendar',
  'getSurgeTargetIds',
  'getNodeLoads',
  'getLiveFactors',
  'getForecast',
  'hasNode',
  'hasLink',
  'getRoutes',
  'getPlan',
  'getCongestedArea',
  'getPanelPlan',
  'getPanelRoute',
  'getIncidents',
  'lastManualChange',
  'getMetering',
  'getLastStepDischargeByNode',
  'getOrigins',
  'getRunSample',
] as const;

/** Commands whose result carries an id the twin may number differently. */
const CREATES_ID = new Set<string>(['addSurge', 'createPlan', 'createAreaPlan', 'createIncident', 'confirmIncidentSuggestion']);
/** Commands whose first argument is such an id. */
const TAKES_ID = new Set<string>(['removeSurge', 'applyPlan', 'revertPlan', 'removeIncident']);

export type CitizenKpis = Pick<NetworkKPIs, 'activeBottlenecks' | 'avgWaitSeconds' | 'networkSaturationPct'>;

interface Mirror {
  twin: PalmaTrafficEngine;
  /** > 0 inside a mirrored call: nested public calls are not replayed twice. */
  depth: number;
  /** Bumped by every replayed command; the KPI cache is keyed by it. */
  version: number;
  cache?: { version: number; kpis: CitizenKpis };
  /** Live id → twin id, for surges, plans and incidents. */
  ids: Map<string, string>;
  /** Twin incident id → wall time and tick at which an operator confirmed its provider suggestion. */
  confirmed: Map<string, { ms: number; tick: number }>;
  advisoryCache?: { version: number; advisories: CitizenAdvisory[] };
  warned: boolean;
}

const mirrors = new WeakMap<object, Mirror>();

type AnyMethod = (this: unknown, ...args: unknown[]) => unknown;

function idOf(value: unknown): string | undefined {
  const id = (value as { id?: unknown } | undefined)?.id;
  return typeof id === 'string' ? id : undefined;
}

function copyArgs(args: unknown[]): unknown[] {
  try {
    return structuredClone(args);
  } catch {
    return args;
  }
}

function replay(mirror: Mirror, name: string, method: AnyMethod, args: unknown[], liveResult: unknown): void {
  const twinArgs = copyArgs(args);
  if (TAKES_ID.has(name) && typeof twinArgs[0] === 'string') {
    twinArgs[0] = mirror.ids.get(twinArgs[0]) ?? twinArgs[0];
  }
  try {
    const twinResult = method.apply(mirror.twin, twinArgs);
    const liveId = idOf(liveResult);
    const twinId = idOf(twinResult);
    if (CREATES_ID.has(name) && liveId && twinId) mirror.ids.set(liveId, twinId);
    if (name === 'confirmIncidentSuggestion' && twinId) {
      mirror.confirmed.set(twinId, { ms: clockOf(mirror.twin)(), tick: mirror.twin.getState().tick });
    }
  } catch (err) {
    // The twin only feeds the citizen figures: it never fails an operator command.
    if (!mirror.warned) {
      mirror.warned = true;
      console.warn(`[citizen-kpis] twin rejected ${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  } finally {
    mirror.version++;
  }
}

function clockOf(engine: PalmaTrafficEngine): () => number {
  const now = (engine as unknown as { now?: () => number }).now;
  return typeof now === 'function' ? () => now.call(engine) : Date.now;
}

/** Providers whose confirmed incidents may be shown to citizens: attributed and not Google (R12/R13). */
export function isCitizenIncidentSource(source: string): boolean {
  return source !== 'operator' && !source.startsWith('google') && attributionFor(source) !== undefined;
}

/** Provider incident advisories: only confirmed, non-Google, without any Google figure. */
function incidentAdvisories(m: Mirror): CitizenAdvisory[] {
  const twin = m.twin;
  const schematic = twin.getSchematicPaths();
  const segments = new Map(twin.getState().segments.map((s) => [s.id, s]));
  const live = new Set<string>();
  const out: CitizenAdvisory[] = [];
  for (const incident of twin.getIncidents()) {
    live.add(incident.id);
    const confirmed = m.confirmed.get(incident.id);
    if (confirmed === undefined || !isCitizenIncidentSource(incident.source)) continue;
    const seg = segments.get(incident.linkId);
    if (!seg) continue;
    const path = schematic.get(seg.id) ?? seg.path;
    const road = seg.name.replace(/\s*\(PM-\d+\)/g, '').trim();
    const attribution = attributionFor(incident.source)!.attribution;
    out.push({
      id: `incident-${incident.id}-${confirmed.ms.toString(36)}`,
      kind: 'incident',
      severity: incident.type === 'closure' ? 'critical' : 'warning',
      since: new Date(confirmed.ms).toISOString(),
      sinceTick: confirmed.tick,
      title: incident.type === 'closure' ? `Corte de tráfico en ${road}` : `Incidencia en ${road}`,
      detail:
        `${incident.type === 'closure' ? 'Vía cortada' : 'Capacidad reducida'} en ${road}, ` +
        `confirmado por el centro de control. ${attribution}.`,
      affectedRoad: road,
      location: pointAlongPath(path, 0.5),
      affectedSegmentId: seg.id,
      source: incident.source,
    });
  }
  for (const id of [...m.confirmed.keys()]) if (!live.has(id)) m.confirmed.delete(id);
  return out.sort((a, b) => b.since.localeCompare(a.since) || a.id.localeCompare(b.id));
}

/** Citizen advisories from the twin: diversions, confirmed provider incidents, bottlenecks. */
function buildCitizenAdvisories(m: Mirror): CitizenAdvisory[] {
  const twinAdvisories = m.twin.getState().advisories;
  // R12: no Google-derived kind, even if the twin was cloned while Google spans were present.
  const diversions = twinAdvisories.filter((a) => a.kind === 'diversion');
  const bottlenecks = twinAdvisories.filter((a) => a.kind === 'bottleneck');
  return [...diversions, ...incidentAdvisories(m), ...bottlenecks];
}

/**
 * Starts the simulation-only twin of `engine` (idempotent per engine) and
 * returns the reader of its KPIs, cached until the next replayed command.
 */
export function trackSimulationOnlyKpis(engine: PalmaTrafficEngine): {
  kpis(): CitizenKpis;
  /** Citizen advisories (decision 2026-11-29 c), cached until the next replayed command. */
  advisories(): CitizenAdvisory[];
  twin: PalmaTrafficEngine;
} {
  let mirror = mirrors.get(engine);
  if (!mirror) {
    const twin = engine.clone({ events: false, history: false });
    twin.onSignalTransition(undefined);
    twin.setLinkDelayFactors(Object.fromEntries(twin.getState().segments.map((s) => [s.id, undefined])));
    // Google geometry, spans and durations copied by the clone are dropped (R12): no live-jam on the twin.
    twin.purgeExpiredGoogleContent(-1);
    const created: Mirror = { twin, depth: 0, version: 0, ids: new Map(), confirmed: new Map(), warned: false };
    mirror = created;
    mirrors.set(engine, created);

    const proto = Object.getPrototypeOf(engine) as Record<string, AnyMethod>;
    const target = engine as unknown as Record<string, AnyMethod>;
    for (const name of MIRRORED_METHODS) {
      const method = proto[name];
      target[name] = function mirrored(this: unknown, ...args: unknown[]) {
        const m = mirrors.get(this as object);
        if (!m || m.depth > 0) return method.apply(this, args);
        m.depth++;
        let result: unknown;
        try {
          result = method.apply(this, args);
        } finally {
          m.depth--;
        }
        replay(m, name, method, args, result);
        return result;
      };
    }
    const asPlanner = proto.asPlanner;
    target.asPlanner = function mirroredAsPlanner(this: unknown, fn: unknown) {
      const m = mirrors.get(this as object);
      if (!m || m.depth > 0) return asPlanner.call(this, fn);
      // Commands inside `fn` are replayed one by one while the twin is in planner mode too.
      return asPlanner.call(this, () => asPlanner.call(m.twin, fn));
    };
  }
  const m = mirror;
  return {
    twin: m.twin,
    kpis() {
      if (m.cache?.version !== m.version) {
        const { activeBottlenecks, avgWaitSeconds, networkSaturationPct } = m.twin.getState().kpis;
        m.cache = { version: m.version, kpis: { activeBottlenecks, avgWaitSeconds, networkSaturationPct } };
      }
      return { ...m.cache.kpis };
    },
    advisories() {
      if (m.advisoryCache?.version !== m.version) {
        m.advisoryCache = { version: m.version, advisories: buildCitizenAdvisories(m) };
      }
      return structuredClone(m.advisoryCache.advisories);
    },
  };
}
