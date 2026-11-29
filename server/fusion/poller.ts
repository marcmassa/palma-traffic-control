import type {
  LinkGeometry,
  PollResult,
  Provider,
  ProviderId,
  ProviderIncident,
  ProviderStatus,
  ProviderStatusKind,
  WeatherReading,
} from '../providers/types.js';
import { ProviderError } from '../providers/types.js';
import { type Redactor, redactError } from '../security/redact.js';
import { ObservationStore } from './fusion.js';

/**
 * R11/R12 — per-provider scheduling with quota windows, a 10 s timeout and
 * exponential backoff (1 → 2 → 4 … ≤ 30 min). A failing provider never blocks
 * the others: every due provider runs concurrently and settles on its own.
 * Time comes from `now()` so tests drive it explicitly.
 */

export const POLL_TIMEOUT_MS = 10_000;
export const MIN_BACKOFF_MS = 60_000;
export const MAX_BACKOFF_MS = 30 * 60_000;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** Consecutive failures after which a provider is `down` instead of `degraded`. */
const DOWN_AFTER_FAILURES = 3;

export function nextBackoffMs(previousMs: number): number {
  return Math.min(MAX_BACKOFF_MS, Math.max(MIN_BACKOFF_MS, 2 * previousMs));
}

interface ProviderState {
  provider: Provider;
  nextDueAt: number;
  backoffMs: number;
  failures: number;
  minuteWindow: number;
  minuteCount: number;
  dayWindow: number;
  dayCount: number;
  status: ProviderStatusKind;
  lastSuccessAt?: number;
  lastError?: string;
  busy: boolean;
}

export interface PollerEvent {
  provider: ProviderId;
  kind: 'ok' | 'error' | 'quota';
  /** Already redacted (R3). */
  message: string;
}

export interface PollerOptions {
  providers: Provider[];
  disabled?: ProviderId[];
  links: () => LinkGeometry[];
  redact: Redactor;
  store?: ObservationStore;
  now?: () => number;
  timeoutMs?: number;
  onEvent?: (event: PollerEvent) => void;
  /** Called after each successful poll (e.g. to re-fuse and broadcast). */
  onResult?: (provider: ProviderId, result: PollResult) => void;
}

export class Poller {
  readonly store: ObservationStore;
  private readonly states: ProviderState[];
  private readonly disabled: ProviderId[];
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly opts: PollerOptions;
  private readonly incidents = new Map<ProviderId, ProviderIncident[]>();
  private weather?: WeatherReading;
  private timer?: ReturnType<typeof setInterval>;

  constructor(opts: PollerOptions) {
    this.opts = opts;
    this.store = opts.store ?? new ObservationStore();
    this.now = opts.now ?? Date.now;
    this.timeoutMs = opts.timeoutMs ?? POLL_TIMEOUT_MS;
    this.disabled = opts.disabled ?? [];
    const t = this.now();
    this.states = opts.providers.map((provider) => ({
      provider,
      nextDueAt: t,
      backoffMs: 0,
      failures: 0,
      minuteWindow: Math.floor(t / MINUTE_MS),
      minuteCount: 0,
      dayWindow: Math.floor(t / DAY_MS),
      dayCount: 0,
      status: 'ok',
      busy: false,
    }));
  }

  /** Polls every provider that is due; resolves when all of them settle. */
  async pollDue(): Promise<void> {
    const now = this.now();
    await Promise.all(this.states.filter((s) => !s.busy && s.nextDueAt <= now).map((s) => this.pollOne(s, now)));
  }

  start(intervalMs = 1000): void {
    if (this.timer) return;
    void this.pollDue();
    this.timer = setInterval(() => void this.pollDue(), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Latest incidents of every provider (each poll replaces that provider's list). */
  latestIncidents(): ProviderIncident[] {
    return [...this.incidents.values()].flat();
  }

  latestWeather(): WeatherReading | undefined {
    return this.weather;
  }

  status(): ProviderStatus[] {
    const now = this.now();
    const active = this.states.map((s): ProviderStatus => {
      this.rollWindows(s, now);
      return {
        id: s.provider.id,
        status: s.status,
        ...(s.lastSuccessAt !== undefined ? { lastSuccessIso: new Date(s.lastSuccessAt).toISOString() } : {}),
        requestsToday: s.dayCount,
        dailyLimit: s.provider.limits.perDay,
        ...(s.lastError ? { lastError: s.lastError } : {}),
      };
    });
    const off = this.disabled.map(
      (id): ProviderStatus => ({ id, status: 'disabled', requestsToday: 0, dailyLimit: 0 })
    );
    return [...active, ...off];
  }

  private rollWindows(s: ProviderState, now: number): void {
    const minute = Math.floor(now / MINUTE_MS);
    if (minute !== s.minuteWindow) {
      s.minuteWindow = minute;
      s.minuteCount = 0;
    }
    const day = Math.floor(now / DAY_MS);
    if (day !== s.dayWindow) {
      s.dayWindow = day;
      s.dayCount = 0;
    }
  }

  private emit(event: PollerEvent): void {
    this.opts.onEvent?.(event);
  }

  private async pollOne(s: ProviderState, now: number): Promise<void> {
    const p = s.provider;
    this.rollWindows(s, now);
    const links = this.opts.links();
    const cost = Math.max(1, p.requestCost?.(links) ?? 1);

    // R11: stop for the rest of the window once the limit would be passed.
    if (s.dayCount + cost > p.limits.perDay) {
      this.markQuota(s, (s.dayWindow + 1) * DAY_MS, 'límite diario alcanzado');
      return;
    }
    if (s.minuteCount + cost > p.limits.perMinute) {
      this.markQuota(s, (s.minuteWindow + 1) * MINUTE_MS, 'límite por minuto alcanzado');
      return;
    }
    s.minuteCount += cost;
    s.dayCount += cost;

    s.busy = true;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new ProviderError('timeout', 'tiempo de espera agotado'));
        controller.abort();
      }, this.timeoutMs);
    });
    try {
      const result = await Promise.race([p.poll(links, controller.signal), timeout]);
      this.accept(s, result);
    } catch (err) {
      this.fail(s, err);
    } finally {
      clearTimeout(timer);
      s.busy = false;
    }
  }

  private accept(s: ProviderState, result: PollResult): void {
    if (!result || typeof result !== 'object') throw new ProviderError('malformed', 'resultado vacío');
    const now = this.now();
    if (result.observations) this.store.upsert(result.observations);
    if (result.incidents) this.incidents.set(s.provider.id, result.incidents);
    if (result.weather) this.weather = result.weather;
    s.status = 'ok';
    s.failures = 0;
    s.backoffMs = 0;
    s.lastError = undefined;
    s.lastSuccessAt = now;
    // A once-only provider (poll interval 0) is not polled again after its first sync.
    s.nextDueAt = s.provider.pollOnce ? Number.POSITIVE_INFINITY : now + s.provider.pollSec * 1000;
    this.opts.onResult?.(s.provider.id, result);
  }

  private markQuota(s: ProviderState, until: number, message: string): void {
    if (s.status !== 'quota-exhausted') this.emit({ provider: s.provider.id, kind: 'quota', message });
    s.status = 'quota-exhausted';
    s.lastError = message;
    s.nextDueAt = until;
  }

  private fail(s: ProviderState, err: unknown): void {
    const now = this.now();
    const message = this.opts.redact(redactError(err, this.opts.redact));
    const kind = err instanceof ProviderError ? err.kind : 'http';
    s.failures++;
    s.lastError = message;

    if (kind === 'quota') {
      const retry = err instanceof ProviderError && err.retryAfterMs ? now + err.retryAfterMs : 0;
      this.markQuota(s, Math.max(retry, (Math.floor(now / MINUTE_MS) + 1) * MINUTE_MS), message);
      return;
    }
    if (kind === 'auth') {
      s.status = 'down';
      s.backoffMs = MAX_BACKOFF_MS;
    } else {
      s.backoffMs = nextBackoffMs(s.backoffMs);
      s.status = s.failures >= DOWN_AFTER_FAILURES ? 'down' : 'degraded';
    }
    s.nextDueAt = now + s.backoffMs;
    this.emit({ provider: s.provider.id, kind: 'error', message });
  }
}
