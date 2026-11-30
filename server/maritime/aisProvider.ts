import { WebSocket } from 'ws';
import { createRedactor, type Redactor } from '../security/redact.js';

/**
 * FEAT-009 R1, R2, R16: AIS provider adapter. The first implementation is the
 * aisstream.io WebSocket stream, filtered by a bounding box around Mallorca.
 *
 * - The connection is made only from the server, and only when a key is configured.
 * - The key travels only in the subscription message to aisstream.io; every status
 *   text and error is redacted before it can reach a response, event or log (R2).
 * - The socket is receive-only: the subscription message is the one and only thing
 *   ever written to it (R16). There is no API to send anything to a vessel or beacon.
 * - Disconnects reconnect with backoff from 1 to 30 minutes; status `degraded` while
 *   retrying, `down` when the key is rejected or the backoff is at its maximum.
 */

export const AISSTREAM_URL = 'wss://stream.aisstream.io/v0/stream';
/** [[south, west], [north, east]] around Mallorca's coast and ports (aisstream order: lat, lng). */
export const MALLORCA_BBOX: [[number, number], [number, number]] = [
  [39.1, 2.2],
  [40.1, 3.6],
];
export const AIS_MESSAGE_TYPES = [
  'PositionReport',
  'StandardClassBPositionReport',
  'ExtendedClassBPositionReport',
  'ShipStaticData',
  'StaticDataReport',
  'AidsToNavigationReport',
] as const;
export const BACKOFF_MIN_MS = 60_000;
export const BACKOFF_MAX_MS = 30 * 60_000;

export type AisFeedStatusKind = 'ok' | 'degraded' | 'down';

export interface AisFeedStatus {
  status: AisFeedStatusKind;
  connected: boolean;
  /** Redacted (R2). */
  lastError?: string;
}

export interface AisProviderHandlers {
  onMessage(raw: unknown): void;
  onStatus?(status: AisFeedStatus): void;
}

export interface AisProvider {
  readonly id: string;
  start(handlers: AisProviderHandlers): void;
  stop(): void;
  status(): AisFeedStatus;
}

/** The subset of a WebSocket client the provider uses (tests pass a fake). */
export interface SocketLike {
  on(event: 'open', fn: () => void): unknown;
  on(event: 'message', fn: (data: unknown) => void): unknown;
  on(event: 'close', fn: () => void): unknown;
  on(event: 'error', fn: (err: Error) => void): unknown;
  send(data: string): void;
  close(): void;
}

export type SocketFactory = (url: string) => SocketLike;

/** aisstream.io subscription: key, bounding box and message types (R1). */
export function subscriptionMessage(apiKey: string, bbox = MALLORCA_BBOX): string {
  return JSON.stringify({
    APIKey: apiKey,
    BoundingBoxes: [bbox],
    FilterMessageTypes: [...AIS_MESSAGE_TYPES],
  });
}

export interface AisStreamOptions {
  apiKey: string;
  socketFactory?: SocketFactory;
  bbox?: [[number, number], [number, number]];
  backoffMinMs?: number;
  backoffMaxMs?: number;
  setTimer?: (fn: () => void, ms: number) => { unref?: () => void } | unknown;
  clearTimer?: (t: unknown) => void;
  /** Extra secrets to redact (all environment keys). */
  redact?: Redactor;
}

export class AisStreamProvider implements AisProvider {
  readonly id = 'aisstream';
  private readonly apiKey: string;
  private readonly factory: SocketFactory;
  private readonly bbox: [[number, number], [number, number]];
  private readonly minMs: number;
  private readonly maxMs: number;
  private readonly setTimer: NonNullable<AisStreamOptions['setTimer']>;
  private readonly clearTimer: NonNullable<AisStreamOptions['clearTimer']>;
  private readonly redact: Redactor;
  private handlers?: AisProviderHandlers;
  private socket?: SocketLike;
  private timer?: unknown;
  private backoffMs: number;
  private stopped = true;
  private current: AisFeedStatus = { status: 'degraded', connected: false };
  /** Connection attempts (tests). */
  connects = 0;

  constructor(opts: AisStreamOptions) {
    this.apiKey = opts.apiKey;
    this.factory = opts.socketFactory ?? ((url) => new WebSocket(url) as unknown as SocketLike);
    this.bbox = opts.bbox ?? MALLORCA_BBOX;
    this.minMs = opts.backoffMinMs ?? BACKOFF_MIN_MS;
    this.maxMs = opts.backoffMaxMs ?? BACKOFF_MAX_MS;
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout));
    const own = createRedactor([opts.apiKey]);
    const extra = opts.redact;
    this.redact = extra ? (text) => own(extra(text)) : own;
    this.backoffMs = this.minMs;
  }

  start(handlers: AisProviderHandlers): void {
    this.handlers = handlers;
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== undefined) this.clearTimer(this.timer);
    this.timer = undefined;
    const s = this.socket;
    this.socket = undefined;
    try {
      s?.close();
    } catch {
      /* already closed */
    }
  }

  status(): AisFeedStatus {
    return { ...this.current };
  }

  private setStatus(next: AisFeedStatus): void {
    this.current = next.lastError ? { ...next, lastError: this.redact(next.lastError).slice(0, 200) } : next;
    this.handlers?.onStatus?.(this.status());
  }

  private connect(): void {
    if (this.stopped) return;
    this.connects++;
    let socket: SocketLike;
    try {
      socket = this.factory(AISSTREAM_URL);
    } catch (err) {
      this.fail((err as Error).message);
      return;
    }
    this.socket = socket;
    socket.on('open', () => this.subscribe(socket));
    socket.on('message', (data) => this.receive(data));
    socket.on('error', (err) => {
      if (this.socket === socket) this.current = { ...this.current, lastError: this.redact(err?.message ?? 'error') };
    });
    socket.on('close', () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.fail(this.current.lastError ?? 'Conexión AIS cerrada');
    });
  }

  /** The only write to the AIS socket (R16): the subscription. */
  private subscribe(socket: SocketLike): void {
    socket.send(subscriptionMessage(this.apiKey, this.bbox));
    this.setStatus({ status: this.current.status === 'down' ? 'degraded' : this.current.status, connected: true });
  }

  private receive(data: unknown): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(typeof data === 'string' ? data : String(data));
    } catch {
      this.handlers?.onMessage({ malformed: true });
      return;
    }
    if (parsed && typeof parsed === 'object' && typeof (parsed as { error?: unknown }).error === 'string') {
      // aisstream.io reports a rejected key or subscription as `{"error": "..."}` and closes.
      this.current = { status: 'down', connected: false, lastError: this.redact((parsed as { error: string }).error) };
      this.backoffMs = this.maxMs;
      this.setStatus(this.current);
      return;
    }
    if (this.current.status !== 'ok') {
      this.backoffMs = this.minMs;
      this.setStatus({ status: 'ok', connected: true });
    }
    this.handlers?.onMessage(parsed);
  }

  private fail(message: string): void {
    if (this.stopped) return;
    const delay = this.backoffMs;
    const down = this.current.status === 'down' || delay >= this.maxMs;
    this.setStatus({ status: down ? 'down' : 'degraded', connected: false, lastError: message });
    this.backoffMs = Math.min(this.maxMs, this.backoffMs * 2);
    const t = this.setTimer(() => {
      this.timer = undefined;
      this.connect();
    }, delay);
    (t as { unref?: () => void } | undefined)?.unref?.();
    this.timer = t;
  }
}

/**
 * Provider from the environment (R1): `AISSTREAM_API_KEY` set and `AIS_PROVIDER`
 * empty or `aisstream`. Anything else: no provider, no connection.
 */
export function createAisProvider(
  env: Record<string, string | undefined>,
  opts: Omit<AisStreamOptions, 'apiKey'> = {}
): AisProvider | undefined {
  const kind = (env.AIS_PROVIDER ?? '').trim().toLowerCase();
  const key = (env.AISSTREAM_API_KEY ?? '').trim();
  if (!key || (kind !== '' && kind !== 'aisstream')) return undefined;
  return new AisStreamProvider({ ...opts, apiKey: key });
}
