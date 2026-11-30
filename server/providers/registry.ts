import { createRedactor, type Redactor, secretsFromEnv } from '../security/redact.js';
import { DgtProvider } from './dgt.js';
import { GoogleProvider, type LiveNetworkFetcher } from './google.js';
import { HereProvider } from './here.js';
import { TomTomProvider } from './tomtom.js';
import { type FetchLike, PROVIDER_IDS, type Provider, type ProviderId, type ProviderLimits } from './types.js';
import { WeatherProvider } from './weather.js';

/**
 * R2/R11 — env-driven provider registry. A provider is instantiated only when
 * its key (or enable flag for keyless sources) is present; otherwise it is
 * listed as disabled and never called. Limits and poll interval come from
 * `<ID>_MAX_PER_MIN`, `<ID>_MAX_PER_DAY`, `<ID>_POLL_SEC`.
 */

type Env = Record<string, string | undefined>;

export const DEFAULT_TTL_MS = 15 * 60_000;

interface Defaults extends ProviderLimits {
  pollSec: number;
}

/** Conservative defaults (cost): see `.env.example` for the reasoning per provider. */
export const PROVIDER_DEFAULTS: Record<ProviderId, Defaults> = {
  google: { perMinute: 60, perDay: 4000, pollSec: 300 },
  tomtom: { perMinute: 60, perDay: 2400, pollSec: 900 },
  here: { perMinute: 10, perDay: 1000, pollSec: 300 },
  dgt: { perMinute: 2, perDay: 500, pollSec: 300 },
  weather: { perMinute: 5, perDay: 1000, pollSec: 600 },
};

function positiveInt(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const isZero = (v: string | undefined): boolean => typeof v === 'string' && v.trim() !== '' && Number(v) === 0;

/**
 * Google poll interval: `GOOGLE_POLL_SEC`, falling back to `GOOGLE_TRAFFIC_REFRESH_SEC`;
 * unset = 300 s. An explicit 0 in either means "sync once at start, then manual
 * only" (as `.env.example` documents) and is returned as 0.
 */
function googlePollSec(env: Env, fallback: number): number {
  if (isZero(env.GOOGLE_POLL_SEC) || isZero(env.GOOGLE_TRAFFIC_REFRESH_SEC)) return 0;
  return positiveInt(env.GOOGLE_POLL_SEC ?? env.GOOGLE_TRAFFIC_REFRESH_SEC, fallback);
}

/** Limits and poll interval of a provider; a Google `pollSec` of 0 = once at start, then manual only. */
export function readLimits(env: Env, id: ProviderId): Defaults {
  const prefix = id.toUpperCase();
  const d = PROVIDER_DEFAULTS[id];
  return {
    perMinute: positiveInt(env[`${prefix}_MAX_PER_MIN`], d.perMinute),
    perDay: positiveInt(env[`${prefix}_MAX_PER_DAY`], d.perDay),
    pollSec: id === 'google' ? googlePollSec(env, d.pollSec) : positiveInt(env[`${prefix}_POLL_SEC`], d.pollSec),
  };
}

const present = (v: string | undefined): v is string => typeof v === 'string' && v.trim() !== '';
const flagOn = (v: string | undefined): boolean => present(v) && /^(1|true|yes|on)$/i.test(v.trim());

export interface RegistryDeps {
  fetch?: FetchLike;
  now?: () => number;
  /** Google wraps `fetchLiveNetwork`, which uses the global fetch; tests inject this. */
  googleFetchNetwork?: LiveNetworkFetcher;
  /**
   * Providers that also need `<ID>_ENABLED=1` besides their key (cost guard for
   * the server bootstrap, e.g. TomTom's ~2500 requests/day free tier).
   */
  requireEnableFlag?: ProviderId[];
}

export interface ProviderRegistry {
  providers: Provider[];
  /** Known providers that are not configured: reported as `disabled`, never polled. */
  disabled: ProviderId[];
  /** Redactor built from every secret in the environment (R3). */
  redact: Redactor;
}

export function createProviderRegistry(env: Env, deps: RegistryDeps = {}): ProviderRegistry {
  const common = (id: ProviderId) => {
    const l = readLimits(env, id);
    return {
      limits: { perMinute: l.perMinute, perDay: l.perDay },
      pollSec: l.pollSec,
      ttlMs: DEFAULT_TTL_MS,
      fetch: deps.fetch,
      now: deps.now,
    };
  };
  const providers: Provider[] = [];
  const optIn = new Set(deps.requireEnableFlag ?? []);
  const allowed = (id: ProviderId) => !optIn.has(id) || flagOn(env[`${id.toUpperCase()}_ENABLED`]);

  const googleKey = env.GOOGLE_MAPS_API_KEY;
  if (present(googleKey) && allowed('google')) {
    const google = common('google');
    providers.push(
      new GoogleProvider({ ...google, pollOnce: google.pollSec === 0, apiKey: googleKey.trim(), fetchNetwork: deps.googleFetchNetwork })
    );
  }
  const tomtomKey = env.TOMTOM_API_KEY;
  if (present(tomtomKey) && allowed('tomtom')) providers.push(new TomTomProvider({ ...common('tomtom'), apiKey: tomtomKey.trim() }));

  const hereKey = env.HERE_API_KEY;
  if (present(hereKey) && allowed('here')) providers.push(new HereProvider({ ...common('here'), apiKey: hereKey.trim() }));

  if (flagOn(env.DGT_DATEX_ENABLED)) providers.push(new DgtProvider(common('dgt')));

  const weather = env.WEATHER_PROVIDER?.trim().toLowerCase();
  if (weather === 'open-meteo') {
    providers.push(new WeatherProvider({ ...common('weather'), kind: 'open-meteo' }));
  } else if (weather === 'aemet' && present(env.AEMET_API_KEY)) {
    providers.push(new WeatherProvider({ ...common('weather'), kind: 'aemet', aemetApiKey: env.AEMET_API_KEY.trim() }));
  }

  const enabled = new Set(providers.map((p) => p.id));
  return {
    providers,
    disabled: PROVIDER_IDS.filter((id) => !enabled.has(id)),
    redact: createRedactor(secretsFromEnv(env)),
  };
}
