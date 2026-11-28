/**
 * WebSocket client registry (FEAT-007 R9–R11, R13): protocol negotiation,
 * `init` on connect and on `resync`, per-client sequenced deltas, the legacy
 * full-state path for clients without `?v=2`, and backpressure.
 */
import type { DeltaPatch, DynamicState, SimulationState, WsMessage } from '../../shared/types.js';
import { diff, isEmptyPatch, splitState } from './protocol.js';

/** Unsent bytes above which a client's broadcasts are skipped (R13). */
export const MAX_BUFFERED_BYTES = 1024 * 1024;
/** Consecutive skipped broadcasts before a slow client is closed (R13). */
export const MAX_SKIPPED_BROADCASTS = 10;
/** Unknown client messages tolerated before closing (design, error handling). */
export const MAX_UNKNOWN_MESSAGES = 20;
/** Close code for a client that cannot keep up: "try again later". */
export const CLOSE_SLOW_CLIENT = 1013;
export const CLOSE_POLICY = 1008;

const OPEN = 1;

/** The part of a `ws` socket the hub uses (fakes in tests implement it). */
export interface HubSocket {
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

interface Client {
  socket: HubSocket;
  v2: boolean;
  seq: number;
  /** Dynamic state as of the last message this client was sent (its acknowledged base). */
  lastSent?: DynamicState;
  lastLegacyTick?: number;
  /** Version of the static network this client's last `init` carried. */
  networkVersion: number;
  skipped: number;
  unknown: number;
  bytesSent: number;
  messagesSent: number;
}

export interface HubOptions {
  /** Current full state (the engine's `getState`). */
  snapshot(): SimulationState;
  maxBufferedBytes?: number;
  maxSkipped?: number;
  /** Called once per broadcast with the state it sent (citizen push wake-ups). */
  onBroadcast?(state: SimulationState): void;
}

export interface ClientStats {
  v2: boolean;
  seq: number;
  skipped: number;
  bytesSent: number;
  messagesSent: number;
}

export class Hub {
  private readonly clients = new Map<HubSocket, Client>();
  private networkJson?: string;
  private networkVersion = 0;
  /** Snapshot of the last broadcast (shared base of every up-to-date client). */
  private current?: { state: SimulationState; dynamic: DynamicState };
  private readonly maxBuffered: number;
  private readonly maxSkipped: number;

  constructor(private readonly opts: HubOptions) {
    this.maxBuffered = opts.maxBufferedBytes ?? MAX_BUFFERED_BYTES;
    this.maxSkipped = opts.maxSkipped ?? MAX_SKIPPED_BROADCASTS;
  }

  get size(): number {
    return this.clients.size;
  }

  /** Registers a socket; v2 clients get `init`, legacy ones the full state (R9). */
  add(socket: HubSocket, v2: boolean): void {
    const client: Client = { socket, v2, seq: 0, networkVersion: 0, skipped: 0, unknown: 0, bytesSent: 0, messagesSent: 0 };
    this.clients.set(socket, client);
    const snap = this.refresh(this.opts.snapshot());
    if (v2) this.sendInit(client, snap.dynamic);
    else this.sendLegacy(client, snap.state);
  }

  remove(socket: HubSocket): void {
    this.clients.delete(socket);
  }

  stats(socket: HubSocket): ClientStats | undefined {
    const c = this.clients.get(socket);
    return c && { v2: c.v2, seq: c.seq, skipped: c.skipped, bytesSent: c.bytesSent, messagesSent: c.messagesSent };
  }

  /** A message from a client: `resync` → fresh `init` (R11); anything else is counted. */
  handleMessage(socket: HubSocket, raw: string): void {
    const client = this.clients.get(socket);
    if (!client) return;
    let msg: Partial<WsMessage> | undefined;
    try {
      msg = JSON.parse(raw) as Partial<WsMessage>;
    } catch {
      msg = undefined;
    }
    if (msg?.type === 'resync' && client.v2) {
      const snap = this.current ?? this.refresh(this.opts.snapshot());
      this.sendInit(client, snap.dynamic);
      return;
    }
    if (++client.unknown >= MAX_UNKNOWN_MESSAGES) {
      this.clients.delete(socket);
      socket.close(CLOSE_POLICY, 'too many unknown messages');
    }
  }

  /**
   * Sends every client what changed (R10). `force` also sends legacy clients a
   * state when the tick did not change (after an operator command).
   */
  broadcast(force = false): void {
    const snap = this.refresh(this.opts.snapshot());
    const patches = new Map<DynamicState, string | null>();
    let legacyPayload: string | undefined;

    for (const client of [...this.clients.values()]) {
      const { socket } = client;
      if (socket.readyState !== OPEN) continue;
      if (socket.bufferedAmount > this.maxBuffered) {
        // R13: skip this client; its base stays where it was so the next delta covers the gap.
        if (++client.skipped >= this.maxSkipped) {
          this.clients.delete(socket);
          socket.close(CLOSE_SLOW_CLIENT, 'client too slow');
        }
        continue;
      }
      client.skipped = 0;
      if (!client.v2) {
        if (force || client.lastLegacyTick !== snap.state.tick) {
          legacyPayload ??= JSON.stringify({ type: 'state', data: snap.state } satisfies WsMessage);
          this.send(client, legacyPayload);
          client.lastLegacyTick = snap.state.tick;
        }
        continue;
      }
      if (client.networkVersion !== this.networkVersion || !client.lastSent) {
        // Static data changed (e.g. corridors snapped by Google): a new init, not a delta (R9).
        this.sendInit(client, snap.dynamic);
        continue;
      }
      const base = client.lastSent;
      let patchJson = patches.get(base);
      if (patchJson === undefined) {
        const patch: DeltaPatch = diff(base, snap.dynamic);
        patchJson = isEmptyPatch(patch) ? null : JSON.stringify(patch);
        patches.set(base, patchJson);
      }
      if (patchJson === null) continue;
      client.seq++;
      this.send(client, `{"type":"delta","seq":${client.seq},"patch":${patchJson}}`);
      client.lastSent = snap.dynamic;
    }
    this.opts.onBroadcast?.(snap.state);
  }

  /** Closes every client (server shutdown). */
  closeAll(): void {
    for (const socket of this.clients.keys()) socket.close(1001, 'server shutting down');
    this.clients.clear();
  }

  private refresh(state: SimulationState): { state: SimulationState; dynamic: DynamicState } {
    const { network, dynamic } = splitState(state);
    const json = JSON.stringify(network);
    if (json !== this.networkJson) {
      this.networkJson = json;
      this.networkVersion++;
    }
    this.current = { state, dynamic };
    return this.current;
  }

  private sendInit(client: Client, dynamic: DynamicState): void {
    client.seq++;
    const init = `{"type":"init","seq":${client.seq},"network":${this.networkJson},"state":${JSON.stringify(dynamic)}}`;
    this.send(client, init);
    client.lastSent = dynamic;
    client.networkVersion = this.networkVersion;
  }

  private sendLegacy(client: Client, state: SimulationState): void {
    this.send(client, JSON.stringify({ type: 'state', data: state } satisfies WsMessage));
    client.lastLegacyTick = state.tick;
  }

  private send(client: Client, payload: string): void {
    client.socket.send(payload);
    client.bytesSent += Buffer.byteLength(payload);
    client.messagesSent++;
  }
}
